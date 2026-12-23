import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { dot, float, mix, normalView, normalize, positionViewDirection, positionWorld, pow, smoothstep, texture, uv, vec3 } from 'three/tsl';
import { QCOL, QNUM, QSTR } from '../../core/utils/query';
import { SKY_MODE, MOON_ON, VENUE } from '../../core/venuePalette';
import { uTime } from '../../core/shaders/uniforms';
import { uSkyBlend, uVacuumNight } from '../../core/shaders/uniforms';
import { uStarIntensity } from '../../core/shaders/uniforms';
import {
    TEYVAT_AXIAL_TILT_DEG,
    TEYVAT_DEFAULT_YAW_DEG,
    TEYVAT_RADIUS,
    TEYVAT_SHADE_FLOOR,
    TEYVAT_SHADE_GAIN,
    TEYVAT_SHADE_LIGHT_VIEW,
    TEYVAT_SHADE_RIM,
    TEYVAT_SHADE_RIM_POWER,
    TEYVAT_SHADE_SOFT_HI,
    TEYVAT_SHADE_SOFT_LO,
    TEYVAT_TEXTURE_URL,
    teyvatOrbitPosition,
    teyvatSpinRadians,
} from './teyvat';
import {
    TEYVAT_AIR_AMBIENT_COLOR,
    TEYVAT_AIR_AMBIENT_POWER,
    TEYVAT_AIR_AMBIENT_STRENGTH,
    TEYVAT_AIR_OCEAN_COOL_HI,
    TEYVAT_AIR_OCEAN_COOL_LO,
    TEYVAT_AIR_OCEAN_DARK_HI,
    TEYVAT_AIR_OCEAN_DARK_LO,
    TEYVAT_AIR_OCEAN_LIFT_COLOR,
    TEYVAT_AIR_OCEAN_LIFT_STRENGTH,
    TEYVAT_AIR_RIM_LIT_COLOR,
    TEYVAT_AIR_RIM_NIGHT_COLOR,
    TEYVAT_AIR_RIM_NIGHT_GAIN,
    TEYVAT_AIR_RIM_POWER,
    TEYVAT_AIR_RIM_STRENGTH,
    TEYVAT_AIR_WARM_DESAT,
    TEYVAT_AIR_WARM_DIM,
    TEYVAT_AIR_WARM_HI,
    TEYVAT_AIR_WARM_LO,
    parseAirglowSwitch,
    planetAirWeight,
    uPlanetAir,
    uPlanetAirDir,
} from './planetAir';

/* ===== 会场天空 =====
 *
 * ★ 缺省是**星夜**（参考库 False Earth 的 `StarrySky`），不是亮青天。
 *   用户 m05233：「会场本就是霜月，月亮上的天，本就是夜空。所以，原网页的夜空
 *   我们可以直接用。」——所以 `night` 模式下这个组件**只负责月亮**，
 *   天穹交给参考库原本的星空。
 *
 * ?sky=night（缺省）星空 + 月亮；?sky=day 亮青天渐变 + 月亮；?sky=fe 纯参考库画面
 * ?sky0..sky3=rrggbb  覆盖白天四档天色
 * ?moon=0   关掉月亮
 * ?fog=0.011 ?fcol=c4f7f0  雾密度与雾色（只在 day 模式生效）
 */

export { SKY_MODE };

/** 四档天色的缺省值 —— 见 core/venuePalette.ts */
const STOPS: Array<[number, string, string]> = [
    [0.00, 'sky0', VENUE.sky[0]],   // 天顶：青绿
    [0.40, 'sky1', VENUE.sky[1]],   // 中段：亮青
    [0.72, 'sky2', VENUE.sky[2]],   // 近地平：淡青
    [1.00, 'sky3', VENUE.sky[3]],   // 地平：与雾同色
];

const FOG_COLOR = QCOL('fcol', VENUE.fog.color)!;
const FOG_DENSITY = QNUM('fog', VENUE.fog.density)!;
const PLANET_COLOR = QCOL('planet', VENUE.planet)!;

function const3(hex: string) {
    const c = new THREE.Color(hex);
    return vec3(c.r, c.g, c.b);
}

/** 亮青天渐变 —— 只在 `?sky=day` 生效 */
export function VenueSky() {
    const { scene } = useThree();
    const day = SKY_MODE === 'day';

    useEffect(() => {
        if (!day) return;
        const prevBg = scene.backgroundNode;
        const prevFog = scene.fog;

        const cols = STOPS.map(([, key, dflt]) => const3(QCOL(key, dflt)!));
        // t：0 = 天顶，0.5 = 地平，1 = 天底 —— 与老线那张 4×256 渐变 canvas 的 v 对齐
        const dir = (positionWorld as any).normalize();
        const t = float(0.5).sub(dir.y.mul(0.5)).clamp(0, 1);
        let col: any = cols[0];
        col = mix(col, cols[1], smoothstep(STOPS[0][0], STOPS[1][0], t));
        col = mix(col, cols[2], smoothstep(STOPS[1][0], STOPS[2][0], t));
        col = mix(col, cols[3], smoothstep(STOPS[2][0], STOPS[3][0], t));

        scene.backgroundNode = col;
        scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);

        return () => {
            scene.backgroundNode = prevBg;
            scene.fog = prevFog;
        };
    }, [scene, day]);

    return null;
}

/** 月亮 / 远景星球 —— 星夜与白天都摆，只有 `?sky=fe` 不摆。
 *  天空里那颗大球已经从「真实地球」换成**提瓦特星球**（素材、UV 与周期记录见 `./teyvat.ts`
 *  顶部注释与 `public/venue/teyvat/manifest.json`）：源 `texture.jpg` 是 8192×4096 的等距柱状投影
 *  贴图（原图只留公用区），`scripts/teyvat.mjs` 用本机 ffmpeg 离线缩到 2048×1024 的
 *  `public/venue/teyvat/texture.jpg` 再打包。PMX 原始 UV 就是同一套经纬映射，所以运行时用
 *  `SphereGeometry + rotateY(-π/2)` 复现原 UV
 *  （`geometry.rotateY(-π/2)` 把 three 球体的 u=0 从 −X 对到 −Z，正好与 PMX 的
 *  `u = 0.75 − atan2(z,x)/2π` 逐点一致），不加载 2.1 MB 的 PMX 网格。
 *
 *  运动由共享世界时间 `uTime.value` 驱动（`?tfreeze=<秒>` 定格、`?tspeed=` 缩放；
 *  纯函数在 `./teyvat.ts`）：
 *    · 自转：绕自身 Y 轴（再叠轴向倾角），周期 `TEYVAT_SPIN_PERIOD` = 120 s；
 *    · 公转：天空轨道中心 = 镜头中心（`skyRef` 每帧 `position.copy(camera.position)` 平移跟随；
 *      偏移 `teyvatOrbitPosition(t)` 用世界轴，方向只随时间走、不随相机朝向转）——
 *      半径 `TEYVAT_ORBIT_RADIUS` = 170、高出镜头 `TEYVAT_ORBIT_HEIGHT` = 31.5、
 *      周期 `TEYVAT_ORBIT_PERIOD` = 360 s；角大小/仰角在行走升降时恒定，不随走近骤大或穿过。
 *    初见可见性（规划者 20:08 裁定，相机执行者把开场俯角调到 5~6°、画幅顶缘 ≥16.5°）：
 *      星球半径 15.5、中心仰角 10.50°、张角 10.29°、顶缘 15.64° ⇒ 上缘在画幅内（NDC ≤ 0.98）；
 *      底缘 5.36° 会被前景列车顶部（仰角约 8.2°）自然遮挡约 22%（允许的「底部被列车自然遮挡一点」）。
 *      16:9 / 16:10 / 4:3 / 9:16 / 9:19.5 的 t=0 都在画内；16:9 前 12 s、9:16 前 6 s、9:19.5 前 3 s 都在画内
 *      （竖屏水平视场窄，之后随公转转出画）。
 *
 * 球面明暗（单次绘制，WebGPU/TSL）：缺省材质是 `MeshBasicNodeMaterial`，`colorNode` =
 *   `texture(surface, uv()).rgb × teyvatShade`——视空间固定光向（左上亮、右下暗）+ 边缘微亮（rim），
 *   系数见 `./teyvat.ts` 的 TEYVAT_SHADE_* 与纯函数 `teyvatShade`。光向固定在视空间，
 *   不随 mesh 自转 ⇒ 自转时光向不随贴图转；系数上限 1.04+0.055 不曝白，也不受会场太阳影响。
 *   `?earthlit=1` 仍可换回受光 standard 材质看晨昏线对照（会被曝白，旧版注释里的 205,201,197 结论仍适用）。
 *
 * ⚠️ 贴图必须用 `TextureLoader.load()` 的同步返回值（见 `useSkyTexture` 的注释），
 *    不能等图片到了再 setState —— 否则材质已编译成「无贴图」程序，球面会一直纯白。
 *
 * 开关（沿用旧版名字，方便 A/B 与验收脚本）：
 *   ?earth=0        关掉贴图，回到纯色白圆盘 + 淡蓝背面薄壳（与旧版 earth=0 同一套几何）
 *   ?earthlit=1     改用受光材质（有晨昏线，但会曝白）
 *   ?earthmap=      换地表贴图 URL（缺省 `/venue/teyvat/texture.jpg`）
 *   ?earthsize=15.5 半径（缺省 15.5；`?moonsize=` 作兼容别名）
 *   ?earthrot=97    绕 Y 轴朝向（度，缺省 97 = 把提瓦特大陆绿色腹地对准开场镜头）
 *   ?earthtilt=23.4 自转轴倾角（度，缺省 23.4）
 *   ?planet2=0      关掉远景小星球
 *   ?airglow=0      关掉球面大气边缘/夜侧冷光与夜空外晕/低空色带，退回原样式
 *   旧版的 `?cloudmap=` 已废弃：提瓦特素材没有云层，旧地球云贴图不再被引用。
 */
const MOON_LEGACY = QSTR('moonsize') !== null ? (QNUM('moonsize', TEYVAT_RADIUS) ?? TEYVAT_RADIUS) : null;

const EARTH_ON = QNUM('earth', 1)! > 0;
/** 用受光的 standard 材质（有晨昏线但会被曝白）/ basic 材质（原色直出）。缺省 basic。 */
const EARTH_LIT = QNUM('earthlit', 0)! > 0;
const EARTH_R = QNUM('earthsize', MOON_LEGACY ?? TEYVAT_RADIUS)!;
/** 缺省朝向：提瓦特大陆腹地（u≈0.63 / v≈0.64）正对开场镜头。`?earthrot=` 可覆写。 */
const EARTH_ROT = QNUM('earthrot', TEYVAT_DEFAULT_YAW_DEG)!;
const EARTH_TILT = QNUM('earthtilt', TEYVAT_AXIAL_TILT_DEG)!;
const EARTH_MAP = QSTR('earthmap') ?? TEYVAT_TEXTURE_URL;

/** 远景那颗无名小星球（老线就有）。`?planet2=0` 关掉。 */
const PLANET2_ON = QNUM('planet2', 1)! > 0;

/** 球面大气/夜空外晕：`?airglow=0` 独立退回原样式；earth=0 / moon=0 / sky=fe / earthlit=1
 *  时共享权重为 0（隐藏星球不留下外晕鬼影，受光材质诊断保持原路径）。 */
const AIRGLOW_ON = parseAirglowSwitch(typeof window !== 'undefined' ? window.location.search : '');
uPlanetAir.value = planetAirWeight({
    airglowOn: AIRGLOW_ON,
    earthOn: EARTH_ON,
    moonOn: MOON_ON,
    earthLit: EARTH_LIT,
    skyMode: SKY_MODE,
});
{
    // 首帧渲染前先给出 t=0 的相机→球心世界方向；之后由 MoonPropsInner 的 useFrame 逐帧写入。
    const p0 = teyvatOrbitPosition(0);
    uPlanetAirDir.value.set(p0[0], p0[1], p0[2]).normalize();
}

/** 同步返回一个 Texture 对象、图片到货后自己补 `needsUpdate`。
 *
 *  ⚠️ **不要写成 `useState` + `setTex`**：第一帧 `map` 还是 `undefined`，
 *  材质据此编好了一份「没有贴图节点」的程序；等图片到了再把 `material.map`
 *  赋上去，three 不会因为这一句就重建程序（`Material.setValues` 不碰
 *  `needsUpdate`）⇒ **球面永远是纯白**，`?earthrot=` 转多少度都一样。
 *  `TextureLoader.load()` 是**同步返回 Texture 实例**的（空图，图到了自己
 *  `needsUpdate=true`），所以材质从第一帧起就带着贴图节点。 */
function useSkyTexture(url: string, srgb = true) {
    const tex = useMemo(() => {
        const t = new THREE.TextureLoader().load(url, (tex) => {
            tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            tex.anisotropy = 4;
            tex.needsUpdate = true;
        }, undefined, () => { /* 图没到就当没有，别把整个场景打死 */ });
        t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        t.anisotropy = 4;
        return t;
    }, [url, srgb]);
    // WebGPU / three r182：卸载或换 URL 时必须显式释放 GPU 那边的纹理资源。
    useEffect(() => () => tex.dispose(), [tex]);
    return tex;
}

export function MoonProps() {
    if (SKY_MODE === 'fe' || !MOON_ON) return null;
    return <MoonPropsInner />;
}

function MoonPropsInner() {
    const k = EARTH_R / 26;          // 老线的月亮半径是 26
    const surface = useSkyTexture(EARTH_MAP, true);
    /** 单次绘制内的球面明暗：贴图色 × (左上来光漫射 + 边缘微亮)。光向固定在视空间，
     *  法线 normalView 对球体只取决于世界位置的方向（自转不改变球面法线场），
     *  所以自转时明暗不跟贴图转。`fog=false` 保持原「天空星球不吃场景雾」的行为。 */
    const shadedMat = useMemo(() => {
        const L = TEYVAT_SHADE_LIGHT_VIEW;
        const n = normalize(normalView);
        const ndl = dot(n, vec3(L[0], L[1], L[2]));
        // 夜色权重：沿用大气共享权重，白昼 / 真空 / ?airglow=0 时仍走下面的原明暗式，逐项不变。
        const airW = float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight)).mul(uPlanetAir);
        // 原地/白昼明暗（保留旧式）。
        const t = smoothstep(TEYVAT_SHADE_SOFT_LO, TEYVAT_SHADE_SOFT_HI, ndl);
        const baseDay = float(TEYVAT_SHADE_FLOOR).add(t.mul(TEYVAT_SHADE_GAIN - TEYVAT_SHADE_FLOOR));
        // 会场夜色：同一 N·L 收紧明暗弧线，暗面沉到约 0.40、亮面保持贴图细节，不再整球一个亮度。
        const ndlNight = ndl.mul(1.22).sub(0.16).clamp(-1, 1);
        const tNight = smoothstep(TEYVAT_SHADE_SOFT_LO, TEYVAT_SHADE_SOFT_HI, ndlNight);
        const nightFloor = TEYVAT_SHADE_FLOOR * 0.54;
        const nightGain = TEYVAT_SHADE_GAIN * 0.98;
        const baseNight = float(nightFloor).add(tNight.mul(nightGain - nightFloor));
        const base = mix(baseDay, baseNight, airW);
        const ndv = dot(n, positionViewDirection).clamp(0, 1);
        const rimDay = pow(float(1).sub(ndv), TEYVAT_SHADE_RIM_POWER).mul(TEYVAT_SHADE_RIM);
        // 夜色边缘：更贴边的窄银青亮边（只占最外圈），白天切回旧 rim。
        const rimNight = pow(float(1).sub(ndv), TEYVAT_SHADE_RIM_POWER + 1.4).mul(TEYVAT_SHADE_RIM * 1.25);
        const rim = mix(rimDay, rimNight, airW);
        const mat = new MeshBasicNodeMaterial();
        mat.fog = false;
        mat.colorNode = texture(surface, uv()).rgb.mul(base.add(rim));

        // ── 大气边缘 / 夜侧冷色环境光 / 暖黄与过黑海洋微调（共享 uniform；节点只建一次） ──
        // airW（见上）：白天（uSkyBlend=1）与真空（uVacuumNight=1）连续淡出到 0；?airglow=0 或星球隐藏时 uPlanetAir=0。
        const shaded: any = mat.colorNode;

        // 略收刺眼暖黄：对 r−b 大的暖色轻度靠向亮度并稍压亮度，贴图细节不模糊。
        const luma = dot(shaded, vec3(0.2126, 0.7152, 0.0722));
        const warm = smoothstep(float(TEYVAT_AIR_WARM_LO), float(TEYVAT_AIR_WARM_HI), shaded.r.sub(shaded.b))
            .mul(TEYVAT_AIR_WARM_DESAT);
        const graded = mix(shaded, vec3(luma, luma, luma).mul(TEYVAT_AIR_WARM_DIM), warm);

        // 过黑海洋：暗且偏蓝绿的区域轻加冷色抬升。
        const dark = float(1).sub(smoothstep(float(TEYVAT_AIR_OCEAN_DARK_LO), float(TEYVAT_AIR_OCEAN_DARK_HI), luma));
        const cool = smoothstep(float(TEYVAT_AIR_OCEAN_COOL_LO), float(TEYVAT_AIR_OCEAN_COOL_HI), shaded.b.sub(shaded.r));
        const oceanLift = vec3(
            TEYVAT_AIR_OCEAN_LIFT_COLOR[0],
            TEYVAT_AIR_OCEAN_LIFT_COLOR[1],
            TEYVAT_AIR_OCEAN_LIFT_COLOR[2],
        ).mul(dark.mul(cool).mul(TEYVAT_AIR_OCEAN_LIFT_STRENGTH));

        // 夜侧冷色环境光：(1−t)^POWER，越靠暗面越明显。
        const nightSide = pow(float(1).sub(t), TEYVAT_AIR_AMBIENT_POWER).mul(TEYVAT_AIR_AMBIENT_STRENGTH);
        const ambient = vec3(
            TEYVAT_AIR_AMBIENT_COLOR[0],
            TEYVAT_AIR_AMBIENT_COLOR[1],
            TEYVAT_AIR_AMBIENT_COLOR[2],
        ).mul(nightSide);

        // 薄大气边缘：贴边幂次（内圈趋零），受光侧青白更亮、夜侧淡蓝更弱 ⇒ 环绕非均匀。
        const limb = pow(float(1).sub(ndv), TEYVAT_AIR_RIM_POWER);
        const rimColor = mix(
            vec3(TEYVAT_AIR_RIM_NIGHT_COLOR[0], TEYVAT_AIR_RIM_NIGHT_COLOR[1], TEYVAT_AIR_RIM_NIGHT_COLOR[2]),
            vec3(TEYVAT_AIR_RIM_LIT_COLOR[0], TEYVAT_AIR_RIM_LIT_COLOR[1], TEYVAT_AIR_RIM_LIT_COLOR[2]),
            t,
        );
        const rimGain = limb
            .mul(float(TEYVAT_AIR_RIM_NIGHT_GAIN).add(float(1 - TEYVAT_AIR_RIM_NIGHT_GAIN).mul(t)))
            .mul(TEYVAT_AIR_RIM_STRENGTH);
        const airRim = rimColor.mul(rimGain);

        const withAir = graded.add(oceanLift).add(ambient).add(airRim);
        mat.colorNode = mix(shaded, withAir, airW);
        // ── 白昼空中透视：正午亮底上给球面少量蓝青天光（中心约 8%，边缘渐强到约 34%），
        //    暗部略多吸收、亮部保留贴图细节 ⇒ 减弱纯黑剪影边，又不把大陆纹理糊成一片蓝。
        //    权重与夜间 airW 互补且受旧开关约束：夜晚 uSkyBlend=0 ⇒ 0；真空/星图区由 uStarIntensity 关掉；
        //    ?airglow=0 / earth=0 / moon=0 / sky=fe / earthlit=1 ⇒ uPlanetAir=0 ⇒ 0（原路径逐项不变）。
        const dayAirW = uSkyBlend.mul(float(1).sub(uVacuumNight)).mul(float(1).sub(uStarIntensity)).mul(uPlanetAir);
        const dayLimb = pow(float(1).sub(ndv), float(1.8));
        const dayHaze = float(0.08).add(dayLimb.mul(0.26)).mul(float(1).sub(luma.mul(0.35)));
        const dayFilled = mix(shaded, vec3(0.34, 0.56, 0.86), dayHaze);
        mat.colorNode = mix(mat.colorNode, dayFilled, dayAirW);
        return mat;
    }, [surface]);
    useEffect(() => () => shadedMat.dispose(), [shadedMat]);
    const geometry = useMemo(() => {
        const g = new THREE.SphereGeometry(EARTH_R, 64, 48);
        g.rotateY(-Math.PI / 2);       // 对齐 PMX 原 UV（u=0 在 −Z，u 随 +X→+Z 递增）
        return g;
    }, []);
    useEffect(() => () => geometry.dispose(), [geometry]);
    const skyRef = useRef<THREE.Group>(null);
    const orbitRef = useRef<THREE.Group>(null);
    const spinRef = useRef<THREE.Group>(null);
    const tilt = THREE.MathUtils.degToRad(EARTH_TILT);
    const yaw = THREE.MathUtils.degToRad(EARTH_ROT);

    // ★ 用共享 `uTime` 而不是 R3F 墙钟：`uTime` 在 `?tfreeze=<秒>` 下被
    //   `WorldController.tsx` 钉成 T_FREEZE（公转/自转一起定格，截图可复现），
    //   也受 `?tspeed=` 缩放 —— 与 Stars.tsx 同一条世界时间线。
    useFrame(({ camera }) => {
        const t = uTime.value;
        // 天空轨道中心 = 镜头中心：整组平移到相机位置 ⇒ 行走/升降时角大小、仰角恒定；
        // 偏移用世界轴，方向只随时间公转，不跟相机朝向转。
        if (skyRef.current) skyRef.current.position.copy(camera.position);
        const pos = teyvatOrbitPosition(t);
        // 共享给夜空背景外晕：相机→球心的世界方向（轨道中心随相机平移 ⇒ 与相机位置无关）。
        uPlanetAirDir.value.set(pos[0], pos[1], pos[2]).normalize();
        if (orbitRef.current) orbitRef.current.position.set(pos[0], pos[1], pos[2]);
        if (spinRef.current) spinRef.current.rotation.y = teyvatSpinRadians(t);
    });

    return (
        <group>
            {/* ── 天空组：平移到镜头位置（轨道中心跟随镜头）；方向仍是世界轴，不随相机朝向转 ── */}
            <group ref={skyRef}>
                {/* ── 主角：提瓦特星球（相对镜头中心的天空轨道公转 + 自转）────── */}
                <group ref={orbitRef} position={teyvatOrbitPosition(0)}>
                    {EARTH_ON ? (
                        <group rotation={[0, yaw, tilt]}>
                            <group ref={spinRef}>
                                <mesh geometry={geometry} material={EARTH_LIT ? undefined : shadedMat}>
                                    {/* 缺省：node 材质（贴图 × 视空间固定明暗 + 边缘微亮），一次绘制；
                                     *  `?earthlit=1` 才用 standard 看晨昏线。 */}
                                    {EARTH_LIT ? (
                                        <meshStandardMaterial
                                            map={surface}
                                            roughness={1}
                                            metalness={0}
                                            fog={false}
                                        />
                                    ) : null}
                                </mesh>
                            </group>
                        </group>
                    ) : (
                        <group ref={spinRef}>
                            <mesh>
                                <sphereGeometry args={[EARTH_R, 48, 32]} />
                                <meshBasicMaterial color={VENUE.moon} fog={false} />
                            </mesh>
                            <mesh>
                                <sphereGeometry args={[34 * k, 32, 24]} />
                                <meshBasicMaterial
                                    color={PLANET_COLOR}
                                    transparent
                                    opacity={0.14}
                                    fog={false}
                                    side={THREE.BackSide}
                                />
                            </mesh>
                        </group>
                    )}
                </group>
            </group>

            {/* ── 远景小星球（另一颗，不动；`?planet2=0` 关掉）────────── */}
            {PLANET2_ON ? (
                <mesh position={[150, 96, -320]}>
                    <sphereGeometry args={[9 * k, 32, 24]} />
                    <meshBasicMaterial color={PLANET_COLOR} transparent opacity={0.22} fog={false} />
                </mesh>
            ) : null}
        </group>
    );
}
