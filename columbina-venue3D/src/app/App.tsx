import { Environment } from "@react-three/drei";
import { FramePacer, RenderScale, initialScale, qualityProfile, samplePlan } from '../core/quality';
import { protectLateDisposal } from '../core/r182Cleanup';
import { Soundtrack } from '../ui/AudioButton';
import { LevaWrapper, AudioManager, KeyboardMapper } from "@core";
import { Canvas, useLoader, useThree } from "@react-three/fiber";
import { Component, useEffect, Suspense, type ReactNode } from "react";
import { releaseBasisLoader } from '@core/hooks/useKTX2Texture';
import { DirectionalLight } from "../components/DirectionalLight";
import { WebGPURenderer } from "three/webgpu";
import Effects from "../components/Effects/Effects";
import { useGameStore } from "../core/store/gameStore";
import { CameraViewControl } from "../components/camera/CameraViewControl";
import { DeviceDetector } from "../core/utils/DeviceDetector";
import { UI } from "../ui/UI";
import { WorldController } from "../components/WorldController";
import * as THREE from "three/webgpu";
import { input, keyBindings } from "../core/input/controls";
import { CursorKey } from "../core/input/CursorKey";
import { PointerHold } from "../core/input/PointerHold";
import { useShortcut } from "@core/hooks/useShortcut";
import { AudioLoader } from 'three';
import { QS, QNUM, QVEC } from '../core/utils/query';
import DevStamp from '../components/DevStamp';
import { worldHeightCPU } from '../core/worldRegions';
import { moon } from '../core/world/moonPanel';
import { compareCharacterRenderOrder } from '../core/characterRenderLayer';

/** ★★ 开发版状态角标开关：缺省**关**（2026-10-24 用户 12 轮任务4「左下角提示框去掉」）。
 *  需要自查功能是否生效时用 `?stamp=1` 临时打开 —— 组件本身一行没删，
 *  只是不再默认画在玩家画面上。 */
const STAMP_ON = QNUM('stamp', 0)! > 0;

/**
 * ★★★ 后处理链二选一（2026-10-17 修）。
 *
 * 背景：本项目曾有**两条**后处理链同时挂着 ——
 *   · `components/PostFX.tsx`：自研 TSL 管线（ACES 色调映射 + 辉光 + 径向光柱），
 *     `useFrame(cb, 1)` 接管渲染，2026-10-13 按用户 m04061 的反馈精调过阈值；
 *   · `components/Effects/Effects.tsx`：更早的链（Reinhard + DOF + SMAA），
 *     同样 `useFrame(cb, 1)` 接管渲染，2026-10-11 之后没再更新。
 *
 * 两条链都拿 priority = 1 ⇒ R3F 只按挂载顺序依次回调、**不会互斥**，于是：
 *   ① 同一帧把整个场景完整光栅化两遍（外加各自 bloom / DOF / SMAA 的若干 pass）；
 *   ② `PostFX` 先渲染、`Effects` 后渲染 ⇒ **最终上屏的是 Effects 的图**，
 *      `PostFX` 里那些精调过的 ACES 与阈值 1.15 实际上一直被覆盖掉；
 *   ③ 两个 toneMapping（ACES vs Reinhard）与两套曝光语义（线性 vs `^4`）打架。
 *
 * 现在缺省只留 `PostFX`（更新的那条、WebGPU 原生 TSL、带实测注释）。
 * 想回到旧链做 A/B 对照就加 `?pple=1` —— 旧链保留不删，因为它还带着 DOF / SMAA
 * 两个 `PostFX` 目前没有的效果，将来若要移植过来可以当参照。
 */
const LEGACY_PP = QNUM('pple', 0)! > 0;

useLoader.preload(AudioLoader,
    ['/audio/fs_grass1.mp3',
        '/audio/fs_grass2.mp3',
        '/audio/fs_grass3.mp3',
        '/audio/fs_grass4.mp3',
        '/audio/fs_grass5.mp3']);

/* ===== 验收机位（URL 参数，保证截图可复现） =====
 * ?dpr=1         锁定像素比并关掉自适应缩放
 * ?cam=x,y,z     固定机位（给了它就不挂 CameraViewControl，改由 StaticLook 定视点）
 * ?look=x,y,z    固定视点
 * ?fov=52        视场角
 */
const FIX_DPR = QNUM('dpr',0)>0 ? QNUM('dpr') : null;
const FIX_CAM = QS.get('cam') ? QVEC('cam', [20, 20, 30]) : null;
const FIX_LOOK = QVEC('look', [0, 0, 0]);
const FIX_FOV = QNUM('fov', 45);
export { FIX_DPR, FIX_CAM, FIX_LOOK, FIX_FOV };
/** 固定机位时景深该对焦到哪 —— 默认取「机位到视点」的距离，也可用 ?focus= 覆盖。
 *  不这么做的话，没有角色时 autofocus 永远不更新，focusDist 停在 0，整屏糊掉。 */
export const FOCUS_DIST: number | null = (() => {
    const v = QNUM('focus');
    if (v !== null) return v;
    if (!FIX_CAM) return null;
    return Math.hypot(FIX_CAM[0] - FIX_LOOK[0], FIX_CAM[1] - FIX_LOOK[1], FIX_CAM[2] - FIX_LOOK[2]);
})();

function StaticLook({ target }: { target: [number, number, number] }) {
    const { camera } = useThree();
    useEffect(() => {
        camera.lookAt(target[0], target[1], target[2]);
        camera.updateMatrixWorld(true);
    }, [camera, target]);
    return null;
}

/** 仅装饰性资源可局部失败；不吞掉世界、主角或渲染管线的错误。 */
class OptionalAsset extends Component<{name:string; children:ReactNode}> {
    state={failed:false};
    static getDerivedStateFromError() { return {failed:true}; }
    componentDidCatch(error:Error) { console.warn(`[optional:${this.props.name}]`, error); }
    render() { return this.state.failed ? null : <Suspense fallback={null}>{this.props.children}</Suspense>; }
}

/** 诊断钩子：把 scene / renderer / camera 挂到 window.__dsh，供无头截图脚本 --eval 读取。
 *  这样「光标没法看控制台」也能程序化验证场景内容（对象类型计数、光照、草材质 envMap 等）。 */
function Diag() {
    const { scene, gl, camera } = useThree();
    useEffect(() => {
        const w = window as any;
        /* ★ 地形高度探针：无头脚本用 window.__dshProbe(x,z) 读 CPU 高度，
           用来给 ?cam= 定落地高度（换周期丘陵之后丘陵峰值变了，
           写死 y=1.7 会把相机埋进土里 —— 出图会看到「地面在头顶上」）。 */
        w.__dshProbe = (x: number, z: number) => worldHeightCPU(x, z);
        const lights: any[] = [];
        const shortMeshes: any[] = [];
        const counts: Record<string, number> = {};
        scene.traverse((o: any) => {
            counts[o.type] = (counts[o.type] || 0) + 1;
            if (o.isLight) lights.push({ type: o.type, intensity: o.intensity, pos: o.position.toArray().map((n: number) => +n.toFixed(3)) });
            const pos = o.geometry?.attributes?.position;
            if (o.isMesh && pos && pos.count <= 32) {
                shortMeshes.push({
                    verts: pos.count,
                    indexCount: o.geometry.index ? o.geometry.index.count : 0,
                    count: o.count,
                    hasIndirect: !!o.geometry.indirect,
                    envMap: o.material?.envMap ? 'yes' : 'no',
                    roughness: o.material?.roughness,
                    metalness: o.material?.metalness,
                });
            }
        });
        w.__dsh = {
            THREE, scene, gl, camera, quality: qualityProfile,
            counts: () => counts,
            env: () => (scene.environment ? (scene.environment as any).name || 'yes' : 'none'),
            lights: () => lights,
            grass: () => shortMeshes,
            render: () => gl.info?.render ?? null,
        };
        console.log('[dsh] diag ready');
        return () => {
            if(w.__dsh?.gl===gl) { delete w.__dsh; delete w.__dshProbe; }
            // StrictMode 在同一个 tick 内重挂；只有真正卸载后才终止 worker。
            queueMicrotask(()=>{if(w.__dsh?.gl!==gl) releaseBasisLoader(gl);});
        };
    }, [scene, gl, camera]);
    return null;
}

const startScale = () => initialScale(qualityProfile, innerWidth, innerHeight, FIX_DPR);

function FrameDriver() {
    const advance = useThree(s => s.advance);
    const setDpr = useThree(s => s.setDpr);
    const clock = useThree(s => s.clock);
    useEffect(() => {
        const cap = qualityProfile.maxFrameRate;
        const pacer = new FramePacer(cap);
        const makeScale = () => new RenderScale(startScale(), cap, FIX_DPR !== null);
        let scale = makeScale(), id = 0;
        const resize = () => { scale=makeScale(); setDpr(scale.value); };
        const tick = (now:number) => {
            if (document.hidden || useGameStore.getState().gpuError) return;
            const dt = pacer.tick(now);
            if (dt !== null) {
                const prev = scale.value;
                if (useGameStore.getState().isGameStarted) scale.observe(dt*1000);
                if (prev !== scale.value) setDpr(scale.value);
                // R3F 9.8 的 never 模式以秒做差。只推进本画布，不接管全局 rAF。
                try { advance(clock.elapsedTime + dt, true); }
                catch (e) {
                    console.error('[render]',e);
                    useGameStore.getState().setGpuError('RESOURCE');
                    return;
                }
            }
            id=requestAnimationFrame(tick);
        };
        const visibility=()=>{
            cancelAnimationFrame(id); pacer.pause();
            if (!document.hidden) id=requestAnimationFrame(tick);
        };
        visibility();
        document.addEventListener('visibilitychange',visibility);
        window.addEventListener('resize',resize);
        return ()=>{
            cancelAnimationFrame(id);
            document.removeEventListener('visibilitychange',visibility);
            window.removeEventListener('resize',resize);
        };
    }, [advance, clock, setDpr]);
    return null;
}

export default function App() {

    const toggleCameraMode = useGameStore((state) => state.toggleCameraMode);
    const setGpuError = useGameStore((state) => state.setGpuError);
    const setAudioListener = useGameStore((state) => state.setAudioListener);
    const gpuError = useGameStore((state) => state.gpuError);

    useShortcut('c', () => {
        if (!moon.locked) toggleCameraMode();
    });

    return <>
        <LevaWrapper collapsed={true} initialHidden={true} />
        <DeviceDetector />
        <UI />
        <KeyboardMapper input={input} keyMap={keyBindings} />
        {/* ★ 按住 ALT 呼出鼠标指针 + 冻结转视角（用户 m05698）。只挂全局监听、返回 null，
            和 `<KeyboardMapper/>` 同一套路。见 src/core/input/CursorKey.tsx 顶部注释。 */}
        <CursorKey />
        {/* ★★ 互动期间强制呼出鼠标指针 + 冻结视角与人物移动（用户 m00002，2026-10-17）。
            四个界面（信纸 / 对话框 / 合影 / 相册）打开时占住指针，关掉即释放；
            F 键互动那一类由 `core/game/interact.ts` 自己占。同样只挂订阅、返回 null。 */}
        <PointerHold />
        {/* ★★ 开发版状态角标：缺省**关**，`?stamp=1` 打开。把「哪份代码 / 功能开关 / URL 里带了什么参数」
            直接画在屏幕上 —— 验收者开不了 F12，这是唯一能自查「功能到底有没有生效」的窗口。
            见 src/components/DevStamp.tsx 顶部的长注释。
            ★ 2026-10-24（12 轮任务4）：用户说「左下角提示框去掉」⇒ 缺省不再挂。 */}
        {STAMP_ON && <DevStamp />}


        {!gpuError && (
            <Canvas
                camera={{
                    fov: FIX_FOV,
                    near: 0.1,
                    far: 200,
                    position: FIX_CAM ?? [20, 20, 30]
                }}
                frameloop="never"
                gl={async (canvas) => {
                    const renderer = new WebGPURenderer({
                        ...canvas as any,
                        powerPreference: "high-performance",
                        antialias: samplePlan(qualityProfile, QNUM).canvas,
                        alpha: true,
                    });
                    renderer.setClearColor('#000000');
                    renderer.autoClear = true;
                    // renderer.inspector = new Inspector();
                    // 人物层级排序：头发永远在背部衣物之上（见 characterRenderLayer.ts）。
                    renderer.setOpaqueSort(compareCharacterRenderOrder);
                    renderer.setTransparentSort(()=>0);
                    try {
                        await renderer.init();
                        protectLateDisposal(renderer, THREE.REVISION);
                        // r182 exposes the native device after init; WebGL fallback has neither property.
                        const {device,isWebGPUBackend}=renderer.backend as typeof renderer.backend & {
                            device?:GPUDevice; isWebGPUBackend?:boolean;
                        };
                        if (!isWebGPUBackend || !device || device.limits.maxStorageBufferBindingSize < qualityProfile.grassAxis**2*64) {
                            throw Error('Native WebGPU storage unavailable');
                        }
                        device.lost.then(({reason}:{reason:string})=>{
                            if (reason!=='destroyed') setGpuError('LOST');
                        });
                        device.addEventListener('uncapturederror',({error})=>{
                            if (error.constructor.name==='GPUOutOfMemoryError') setGpuError('OOM');
                        });
                    } catch (err) {
                        console.error('[WebGPU]',err);
                        setGpuError('INIT');
                        if (renderer.hasInitialized()) renderer.dispose();
                        throw err;
                    }
                    return renderer;
                }}
                dpr={startScale()}
            >
                <FrameDriver />
                <OptionalAsset name="audio">
                    <AudioManager onListenerCreated={setAudioListener} />
                    <Soundtrack />
                </OptionalAsset>
                <Diag />

                <WorldController />

                <color attach="background" args={['#000000']} />
                {FIX_CAM ? <StaticLook target={FIX_LOOK} /> : <CameraViewControl />}
                <DirectionalLight />
                <OptionalAsset name="environment">
                    <Environment
                        files="/textures/potsdamer_platz_1k_nb.hdr"
                        environmentIntensity={0.5}
                    />
                </OptionalAsset>
                <Suspense fallback={null}>
                    {/* 后处理只挂一条：缺省 PostFX（由 WorldController 内部挂载），
                        `?pple=1` 才换回旧链 —— 理由见文件头部 LEGACY_PP 的长注释。
                        ⚠️ 两条同时挂会让场景每帧渲两遍、且后跑的覆盖先跑的色调映射。 */}
                    {LEGACY_PP && <Effects />}
                </Suspense>
            </Canvas>
        )}
    </>
}
