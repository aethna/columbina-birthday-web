/**
 * 草原夜色微粒（V03 空气流动 / 尺度感）：暖金飞萤 + 极少银蓝星尘。
 *
 * - 全场只合批成**一个** InstancedBufferGeometry + 一个 SpriteNodeMaterial（一次 draw call），
 *   没有新灯、没有后处理；复用 flower/meadowField 的「屏幕朝向小片 + TSL 位置/缩放/透明度」机制，
 *   以及 gardenGeometry 的种子随机/地形高度取法。
 * - 锚点固定在场会环内（半径 8~35 m，y = worldHeightCPU + 悬停高度）；运动只是锚点附近的
 *   小幅度风漂/轻颤/上下浮动，**不是跟随镜头**。跨世界接缝由 WorldController 的 VisGate
 *   平移整组（与 MoonGarden 相同的机制），所以 x=768/544 副本处仍有同一批光点。
 * - 服从：可见性（enableEnv / `?firefly=0`）、昼夜（night^2，白天归零）、太空（相机在月面
 *   权重内归零）、世界循环（VisGate 的 tdiff/tdiffZ 包络与远端停绘）。
 * - 近相机 1.4→4.2 m 淡到 0 并收小（转镜不贴屏、不近镜放大），22→38 m 淡出（R_VIS 以内）。
 * - 径向平滑衰减（uv 半径的 halo 幂）→ 没有硬方框；alpha 只在慢呼吸中变化，不做高频闪烁。
 * - 开场观察窗的布点只在构建时按固定的 16:9 开场机位算一次（世界坐标），之后不读相机。
 */

import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import {
    attribute,
    cameraPosition,
    clamp,
    float,
    length,
    min,
    modelWorldMatrix,
    normalize,
    sin,
    smoothstep,
    uniform,
    uv,
    vec2,
    vec3,
    vec4,
} from 'three/tsl';
import { uTime, uWindDir, uWindStrength } from '../../core/shaders/uniforms';
import { regionWeights, worldHeightCPU } from '../../core/worldRegions';
import { SkyClock, sunStateFor } from '../../core/sky/sunCycle';
import { QNUM } from '../../core/utils/query';
import { SPAWN_XZ } from '../../core/game/layout';
import { openingView } from '../camera/openingView';

/** `?firefly=0` 可做 A/B（不影响其它任何开关）。 */
const LIGHTS_ON = QNUM('firefly', 1)! > 0;

const TAU = Math.PI * 2;
/** 会场环内：内圈让开长桌/角色中心，外圈留在会场核心（62 - 24 羽化 = 38）以内。 */
const RING_INNER = 8;
const RING_OUTER = 35;
/** 暖金飞萤总数（含开场窗内 21 颗）与银蓝星尘总数（含开场窗内 1 颗）。 */
const FIREFLIES = 72;
const STARDUST = 8;

/**
 * 开场窗（玩家出生点、朝桌面方向）的 7 撮飞萤：两侧 5 撮 + 中央 1 撮（6.4~16.2 m）+ 1 撮远景（24 m）。
 * `[视深(m), NDC 横坐标]`；每撮 3 颗 → 视野内 21 颗飞萤 + 1 颗星尘（约 12~24 颗的目标区间）。
 */
const OPENING_SLOTS: ReadonlyArray<readonly [number, number]> = [
    [6.4, -0.60], [7.2, 0.62],
    [10.2, -0.68], [11.0, 0.05], [15.0, -0.45], [16.2, 0.52],
    [24.0, 0.30],
];
const OPENING_GOLD = OPENING_SLOTS.length * 3;
const OPENING_DUST = 1;

/** 与 App 默认一致的开场 fov / 画幅：只用于把开场窗换算成世界锚点（不参与每帧逻辑）。 */
const OPENING_FOV = 45;
const OPENING_ASPECT = 16 / 9;

type LightSeed = {
    x: number;
    y: number;
    z: number;
    r: number;
    g: number;
    b: number;
    intensity: number;
    size: number;
    rate: number;
    amp: number;
    phase: number;
};

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 确定性布点：同一份种子永远得到同一批世界锚点（不随画幅/镜头/帧号变化）。 */
function planMeadowLights(): LightSeed[] {
    const rnd = mulberry32(0x5eedf1e5);
    const view = openingView(OPENING_ASPECT);
    const camX = SPAWN_XZ[0] + view.x;
    const camZ = SPAWN_XZ[1] + view.z;
    const dx = view.leadX - view.x;
    const dz = view.leadZ - view.z;
    const hlen = Math.hypot(dx, dz);
    const fx = dx / hlen, fz = dz / hlen;
    const rx = fz, rz = -fx;
    const tanH = Math.tan((OPENING_FOV * Math.PI) / 360) * OPENING_ASPECT;
    /** 水平视深 / NDC 横坐标（不含俯仰），只做布点避让用。 */
    const frame = (x: number, z: number) => {
        const ddx = x - camX, ddz = z - camZ;
        const depth = ddx * fx + ddz * fz;
        return { depth, ndcX: depth > 0.01 ? (ddx * rx + ddz * rz) / (depth * tanH) : 9 };
    };

    const out: LightSeed[] = [];

    // 一颗暖金飞萤。同撮共享 phase / baseH / 尺寸档 → 一起呼吸、同向摇曳，但个体略有错开。
    const gold = (x: number, z: number, baseH: number, spread: number, sizeBase: number, rate: number, phase: number) => {
        const a = rnd() * TAU;
        const rad = Math.sqrt(rnd()) * spread;
        const px = x + Math.cos(a) * rad;
        const pz = z + Math.sin(a) * rad;
        const warm = rnd();
        out.push({
            x: px,
            z: pz,
            // 贴草海：0.5~1.5 m 离地（草尖约 0.8 m），下探不穿地。
            y: worldHeightCPU(px, pz) + Math.max(0.5, baseH + (rnd() - 0.5) * 0.44),
            // 暖金：中心偏亮黄、边缘偏琥珀，亮度只做轻微个体差。
            r: 1.0 + warm * 0.14,
            g: 0.58 + warm * 0.12,
            b: 0.20 + rnd() * 0.08,
            intensity: 0.72 + rnd() * 0.3,
            size: sizeBase * (0.8 + rnd() * 0.4),
            rate: rate * (0.85 + rnd() * 0.3),
            amp: 0.75 + rnd() * 0.5,
            phase: phase + (rnd() - 0.5) * 0.7,
        });
    };
    const dust = (x: number, z: number) => {
        const c = 0.5 + rnd() * 0.2;
        out.push({
            x,
            z,
            y: worldHeightCPU(x, z) + 1.05 + rnd() * 0.55,
            // 极少银蓝星尘：不扎堆、略高、略小、呼吸更慢。
            r: c * 0.92,
            g: c * 1.06,
            b: c * 1.6,
            intensity: 0.5 + rnd() * 0.25,
            size: 0.10 + rnd() * 0.06,
            rate: 0.25 + rnd() * 0.25,
            amp: 0.5,
            phase: rnd() * TAU,
        });
    };

    // ① 开场观察窗：7 撮 × 3 颗，两侧 + 中景 + 远景，形成近中远的尺度层次。
    for (const [depth, ndcX] of OPENING_SLOTS) {
        const d = depth * (0.93 + rnd() * 0.14);
        const nx = ndcX + (rnd() - 0.5) * 0.1;
        const x = camX + fx * d + rx * nx * d * tanH;
        const z = camZ + fz * d + rz * nx * d * tanH;
        const phase = rnd() * TAU;
        const baseH = 0.78 + rnd() * 0.42;
        const spread = 0.8 + rnd() * 0.5;
        const sizeBase = 0.17 + rnd() * 0.07;
        const rate = 0.32 + rnd() * 0.36;
        for (let i = 0; i < 3; i++) gold(x, z, baseH, spread, sizeBase, rate, phase);
    }
    {
        const d = 13.0 * (0.92 + rnd() * 0.16);
        const nx = -0.22 + (rnd() - 0.5) * 0.1;
        dust(camX + fx * d + rx * nx * d * tanH, camZ + fz * d + rz * nx * d * tanH);
    }

    // ② 其余位置环绕整个会场（开场窗之外）：转身/走动时也有光点，但不会把开场塞满。
    const ambientVisible = (x: number, z: number) => {
        if (Math.hypot(x - SPAWN_XZ[0], z - SPAWN_XZ[1]) <= 5.5) return false; // 不给角色脸前糊光点
        if (Math.hypot(x - camX, z - camZ) <= 6.5) return false;               // 不在开场镜头近处
        const f = frame(x, z);
        return !(f.depth > 3 && f.depth < 40 && Math.abs(f.ndcX) < 1.35);      // 开场窗已有固定布点
    };
    let ambient = FIREFLIES - OPENING_GOLD;
    for (let guard = 0; ambient > 0 && guard < 4000; guard++) {
        const a = rnd() * TAU;
        const rr = RING_INNER + Math.sqrt(rnd()) * (RING_OUTER - RING_INNER);
        const cx = Math.cos(a) * rr, cz = Math.sin(a) * rr;
        if (!ambientVisible(cx, cz)) continue;
        const phase = rnd() * TAU;
        const baseH = 0.75 + rnd() * 0.5;
        const spread = 0.8 + rnd() * 1.4;
        const count = Math.min(3 + Math.floor(rnd() * 3), ambient);
        const sizeBase = 0.17 + rnd() * 0.08;
        const rate = 0.32 + rnd() * 0.4;
        for (let i = 0; i < count; i++) gold(cx, cz, baseH, spread, sizeBase, rate, phase);
        ambient -= count;
    }
    let ambientDust = STARDUST - OPENING_DUST;
    for (let guard = 0; ambientDust > 0 && guard < 800; guard++) {
        const a = rnd() * TAU;
        const rr = RING_INNER + Math.sqrt(rnd()) * (RING_OUTER - RING_INNER);
        const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
        if (!ambientVisible(x, z)) continue;
        dust(x, z);
        ambientDust--;
    }
    return out;
}

function buildMeadowLights() {
    const seeds = planMeadowLights();
    const n = seeds.length;
    const base = new Float32Array(n * 4);
    const tint = new Float32Array(n * 4);
    const shape = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
        const s = seeds[i];
        base.set([s.x, s.y, s.z, s.phase], i * 4);
        tint.set([s.r, s.g, s.b, s.intensity], i * 4);
        shape.set([s.size, s.rate, s.amp, 0], i * 4);
    }

    // 与 meadowField 的光晕同一套路：一个 1×1 平面 + 每实例中心/颜色/形态，材质负责屏幕朝向。
    const plane = new THREE.PlaneGeometry(1, 1);
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.index = plane.index;
    for (const key of ['position', 'normal', 'uv'] as const) geometry.setAttribute(key, plane.getAttribute(key));
    geometry.instanceCount = n;
    geometry.setAttribute('aBase', new THREE.InstancedBufferAttribute(base, 4));
    geometry.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
    geometry.setAttribute('aShape', new THREE.InstancedBufferAttribute(shape, 4));

    const fade = uniform(0.0);
    const material = new THREE.SpriteNodeMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
    });

    const aBase = attribute('aBase', 'vec4');
    const aTint = attribute('aTint', 'vec4');
    const aShape = attribute('aShape', 'vec4');
    const phase = aBase.w;
    const amp = aShape.z;

    // 共用世界风向（与草/雾同一根 uniform）：整批光点沿同一方向摆，不各自乱飘。
    const wind = normalize(uWindDir.add(vec2(1e-4, 0.0)));
    const cross = vec2(wind.y.negate(), wind.x);
    const breeze = min(uWindStrength, float(6.0)).mul(0.07).add(0.1);

    // 沿风漂移 = 两个慢正弦的合成（约 ±0.3~0.4 m），锚点不动 → 不跟镜头、不随相机走。
    const sway = sin(uTime.mul(0.62).add(phase)).mul(0.7)
        .add(sin(uTime.mul(1.07).add(phase.mul(2.3))).mul(0.3));
    const drift = wind.mul(breeze.mul(amp).mul(sway));
    // 侧向轻颤 + 上下浮动（几厘米），飞萤的「悬停不稳」感。
    const flutter = cross.mul(
        sin(uTime.mul(1.9).add(phase.mul(3.1))).mul(0.05)
            .add(sin(uTime.mul(3.1).add(phase.mul(1.7))).mul(0.022)),
    ).mul(amp);
    const lift = sin(uTime.mul(0.85).add(phase.mul(1.9))).mul(0.085)
        .add(sin(uTime.mul(2.15).add(phase.mul(0.6))).mul(0.028)).mul(amp);

    const local = aBase.xyz.add(vec3(drift.x, lift, drift.y)).add(vec3(flutter.x, 0.0, flutter.y));
    const world = modelWorldMatrix.mul(vec4(local, 1.0)).xyz;
    const dist = length(world.sub(cameraPosition));
    const nearK = smoothstep(1.4, 4.2, dist);
    const farK = smoothstep(22.0, 38.0, dist).oneMinus();

    // 呼吸渐隐：慢正弦平方，谷底 0.18 不熄、峰顶 1；同撮相位接近 → 一起呼吸。
    const pulse = sin(uTime.mul(aShape.y).add(phase.mul(1.7))).mul(0.5).add(0.5);
    const breathe = pulse.mul(pulse).mul(0.82).add(0.18);

    // 径向衰减：r=1 处 halo 恰为 0，四角被 clamp 掉 → 没有硬边，也没有方形底。
    const r = length(uv().sub(0.5)).mul(2.0);
    const halo = clamp(r.oneMinus(), 0.0, 1.0);
    const core = halo.pow(8.0);

    material.positionNode = local;
    material.scaleNode = aShape.x.mul(nearK.mul(0.6).add(0.4)).mul(pulse.mul(0.1).add(0.92));
    material.colorNode = aTint.xyz.mul(core.mul(1.8).add(0.5));
    material.opacityNode = aTint.w.mul(breathe).mul(nearK).mul(farK).mul(fade).mul(halo.pow(2.4));
    material.needsUpdate = true;

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'meadow-lights';
    mesh.frustumCulled = false;
    // 首帧前不提交绘制（fade=0 时本来也全透明）。
    mesh.visible = false;

    const dispose = () => {
        geometry.dispose();
        material.dispose();
    };
    return { mesh, fade, dispose };
}

export function MeadowLights({ visible = true }: { visible?: boolean }) {
    const lights = useMemo(buildMeadowLights, []);
    useEffect(() => () => lights.dispose(), [lights]);

    useFrame(({ camera, clock }) => {
        if (!LIGHTS_ON || !visible) {
            lights.mesh.visible = false;
            return;
        }
        // 幂等：WorldController 本帧已 advance 过时这里 dt=0，只读当前小时。
        const sky = sunStateFor(SkyClock.advance(clock.elapsedTime));
        const night = 1 - sky.dayness;
        // 月面/真空里没有飞萤：与雾共用同一份区域权重。
        const moon = regionWeights(camera.position.x, camera.position.z).moon;
        const strength = night * night * (1 - moon);
        lights.fade.value = strength;
        lights.mesh.visible = strength > 0.02;
    });

    return <primitive object={lights.mesh} />;
}
