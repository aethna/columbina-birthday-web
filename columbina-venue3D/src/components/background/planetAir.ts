/* ===== 提瓦特星球：球面大气边缘 / 夜侧冷光 + 夜空外晕（共享纯数值层） =====
 *
 * 目的（`_logs/dsh-review/runs/20261222-221636-moonwalk/spawn.png` 的「硬贴球」）：
 *   · 球面内部（不新增几何/绘制）：贴边薄大气边缘（受光侧青白、夜侧淡蓝，非均匀），
 *     夜侧叠冷色环境光，微调暖黄与过黑海洋，贴图细节保持不变；
 *   · 夜空背景（Background.tsx）：沿星球**实际轨道世界方向**加同色柔和外晕，
 *     低空再加一条沿星球方位的淡薰衣草蓝空气色带；
 *   · `?airglow=0` 时权重为 0，球面与背景都退回原表达式；白天（uSkyBlend=1）与
 *     真空（uVacuumNight=1）由同一组共享 uniform 连续淡出，earth=0 / moon=0 / sky=fe /
 *     earthlit=1 时权重为 0（无鬼影、材质诊断不受影响）。
 *
 * 本文件只放常量、纯函数与两个共享 uniform；TSL 表达式在 VenueSky.tsx / Background.tsx
 * 里按同一组常量书写，`tests/planet-air.test.mjs` 逐项核对数值与源码接线。
 */
import { uniform, vec3 } from 'three/tsl';
import {
    TEYVAT_ORBIT_HEIGHT,
    TEYVAT_ORBIT_RADIUS,
    TEYVAT_RADIUS,
    TEYVAT_SHADE_SOFT_HI,
    TEYVAT_SHADE_SOFT_LO,
    teyvatOrbitPosition,
} from './teyvat.ts';

/* ---------- 共享 uniform（两个组件同一实例，每帧只写数值，不重建节点） ---------- */
/** 大气/外晕总权重：1 = 开启且星球可见；0 = ?airglow=0 或 earth=0 / moon=0 / sky=fe / earthlit=1。
 *  由 VenueSky.tsx 模块初始化时按查询参数写入；缺省 0 保证单独挂载背景时也不会出现鬼影。 */
export const uPlanetAir = uniform(0.0);
/** 世界空间、从相机指向星球球心的单位向量（= normalize(teyvatOrbitPosition(t))）。
 *  轨道中心跟随相机平移，所以该方向与相机位置无关、只随时间公转；MoonProps 的 useFrame 直接写 `.value`。 */
export const uPlanetAirDir = uniform((() => {
    const p = teyvatOrbitPosition(0);
    const len = Math.hypot(p[0], p[1], p[2]);
    return vec3(p[0] / len, p[1] / len, p[2] / len);
})());

/* ---------- 球面大气与配色微调 ---------- */
/** 受光侧边缘色（淡青白）。 */
export const TEYVAT_AIR_RIM_LIT_COLOR: readonly [number, number, number] = [0.62, 0.84, 1.0];
/** 夜侧边缘色（淡蓝）。 */
export const TEYVAT_AIR_RIM_NIGHT_COLOR: readonly [number, number, number] = [0.18, 0.36, 0.72];
/** 边缘贴边幂次：越大越薄（只在最外圈可见）。 */
export const TEYVAT_AIR_RIM_POWER = 3.2;
/** 边缘峰值叠加强度（线性空间）。 */
export const TEYVAT_AIR_RIM_STRENGTH = 0.26;
/** 夜侧边缘相对受光侧的强度比例（非均匀：受光侧更亮、夜侧更弱）。 */
export const TEYVAT_AIR_RIM_NIGHT_GAIN = 0.55;

/** 夜侧冷色环境光颜色（线性）。 */
export const TEYVAT_AIR_AMBIENT_COLOR: readonly [number, number, number] = [0.11, 0.19, 0.36];
/** 夜侧环境光峰值强度。 */
export const TEYVAT_AIR_AMBIENT_STRENGTH = 0.24;
/** 夜侧权重幂次（n^POWER，越大越集中在暗面）。 */
export const TEYVAT_AIR_AMBIENT_POWER = 2.0;

/** 暖黄判定：r−b 的 smoothstep 区间（0 无不收，1 最收起）。 */
export const TEYVAT_AIR_WARM_LO = 0.06;
export const TEYVAT_AIR_WARM_HI = 0.34;
/** 暖色向亮度去饱和的最大混合比例（克制）。 */
export const TEYVAT_AIR_WARM_DESAT = 0.24;
/** 暖色目标亮度系数（略压刺眼金黄色）。 */
export const TEYVAT_AIR_WARM_DIM = 0.94;

/** 过黑海洋：暗部掩码（luma 低于 LO → 1，高于 HI → 0）。 */
export const TEYVAT_AIR_OCEAN_DARK_LO = 0.015;
export const TEYVAT_AIR_OCEAN_DARK_HI = 0.14;
/** 海洋冷色判定（b−r 的 smoothstep 区间）。 */
export const TEYVAT_AIR_OCEAN_COOL_LO = 0.0;
export const TEYVAT_AIR_OCEAN_COOL_HI = 0.12;
/** 海洋抬升色与强度（暗且偏蓝绿的区域轻加冷光）。 */
export const TEYVAT_AIR_OCEAN_LIFT_COLOR: readonly [number, number, number] = [0.28, 0.46, 0.74];
export const TEYVAT_AIR_OCEAN_LIFT_STRENGTH = 0.09;

/* ---------- 背景外晕 & 低空空气色带 ---------- */
const ORBIT_DISTANCE = Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT);
const PLANET_ANGULAR_RADIUS = Math.asin(Math.min(1, TEYVAT_RADIUS / ORBIT_DISTANCE));
/** 星球圆面边缘的视角余弦（= cos(asin(R / D))，缺省 15.5 / 172.894）。 */
export const PLANET_AIR_HALO_INNER_COS = Math.cos(PLANET_ANGULAR_RADIUS);
/** 外晕外缘余弦：约 2.35 倍星球视角半径（≈12.1°），此处严格归零。 */
export const PLANET_AIR_HALO_OUTER_COS = Math.cos(PLANET_ANGULAR_RADIUS * 2.35);
/** 外晕色（与球面边缘同族：淡蓝/青白）与峰值强度。 */
export const PLANET_AIR_HALO_COLOR: readonly [number, number, number] = [0.40, 0.60, 0.90];
export const PLANET_AIR_HALO_STRENGTH = 0.080;

/** 低空淡薰衣草蓝空气色带：颜色、强度，以及沿星球方位的不对称权重（0.3 背侧 → 1.0 迎侧）。 */
export const PLANET_AIR_BAND_COLOR: readonly [number, number, number] = [0.115, 0.105, 0.20];
export const PLANET_AIR_BAND_STRENGTH = 0.14;
export const PLANET_AIR_BAND_BASE = 0.30;
export const PLANET_AIR_BAND_AZ = 0.70;

function clamp01(x: number): number {
    return x < 0 ? 0 : x > 1 ? 1 : x;
}
function smoothstep(lo: number, hi: number, x: number): number {
    const t = clamp01((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
}

/** `?airglow=0` → false（独立关闭）；缺省/1/非法值 → true。与 QNUM(...,1)>0 语义一致。 */
export function parseAirglowSwitch(search: string | URLSearchParams | null | undefined): boolean {
    if (!search) return true;
    const params = typeof search === 'string' ? new URLSearchParams(search) : search;
    const raw = params.get('airglow');
    if (raw === null || raw === '') return true;
    const n = Number(raw);
    return Number.isFinite(n) ? n > 0 : true;
}

/** 共享 uniform 的权重（0/1）：开关关闭或星球隐藏/诊断模式时一律 0。 */
export function planetAirWeight(o: {
    airglowOn?: boolean;
    earthOn?: boolean;
    moonOn?: boolean;
    earthLit?: boolean;
    skyMode?: string;
}): number {
    const on = o.airglowOn !== false
        && o.earthOn !== false
        && o.moonOn !== false
        && o.earthLit !== true
        && o.skyMode !== 'fe';
    return on ? 1 : 0;
}

/** 球面受光程度 t（与 teyvatShade 的 base 项同一 smoothstep），0 = 夜侧，1 = 受光侧。 */
export function teyvatAirLit(ndl: number): number {
    return smoothstep(TEYVAT_SHADE_SOFT_LO, TEYVAT_SHADE_SOFT_HI, ndl);
}

/** 薄大气边缘的加色 RGB（|ndl| 方向余弦已由调用方算好；ndv = N·V）。 */
export function teyvatAirRim(ndl: number, ndv: number): [number, number, number] {
    const lit = teyvatAirLit(ndl);
    const limb = Math.pow(1 - clamp01(ndv), TEYVAT_AIR_RIM_POWER);
    const gain = limb * TEYVAT_AIR_RIM_STRENGTH
        * (TEYVAT_AIR_RIM_NIGHT_GAIN + (1 - TEYVAT_AIR_RIM_NIGHT_GAIN) * lit);
    return [
        (TEYVAT_AIR_RIM_NIGHT_COLOR[0] + (TEYVAT_AIR_RIM_LIT_COLOR[0] - TEYVAT_AIR_RIM_NIGHT_COLOR[0]) * lit) * gain,
        (TEYVAT_AIR_RIM_NIGHT_COLOR[1] + (TEYVAT_AIR_RIM_LIT_COLOR[1] - TEYVAT_AIR_RIM_NIGHT_COLOR[1]) * lit) * gain,
        (TEYVAT_AIR_RIM_NIGHT_COLOR[2] + (TEYVAT_AIR_RIM_LIT_COLOR[2] - TEYVAT_AIR_RIM_NIGHT_COLOR[2]) * lit) * gain,
    ];
}

/** 夜侧冷色环境光加色 RGB（(1−lit)^POWER × 颜色 × 强度）。 */
export function teyvatAirAmbient(ndl: number): [number, number, number] {
    const night = Math.pow(1 - teyvatAirLit(ndl), TEYVAT_AIR_AMBIENT_POWER) * TEYVAT_AIR_AMBIENT_STRENGTH;
    return [
        TEYVAT_AIR_AMBIENT_COLOR[0] * night,
        TEYVAT_AIR_AMBIENT_COLOR[1] * night,
        TEYVAT_AIR_AMBIENT_COLOR[2] * night,
    ];
}

/** 地表色微调（输入=原贴图×原明暗的线性 RGB）：略收暖黄、轻抬过黑海洋。 */
export function teyvatAirGrade(rgb: readonly [number, number, number]): [number, number, number] {
    const [r, g, b] = rgb;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const warm = smoothstep(TEYVAT_AIR_WARM_LO, TEYVAT_AIR_WARM_HI, r - b) * TEYVAT_AIR_WARM_DESAT;
    const dim = luma * TEYVAT_AIR_WARM_DIM;
    const gr = r + (dim - r) * warm;
    const gg = g + (dim - g) * warm;
    const gb = b + (dim - b) * warm;
    const dark = 1 - smoothstep(TEYVAT_AIR_OCEAN_DARK_LO, TEYVAT_AIR_OCEAN_DARK_HI, luma);
    const cool = smoothstep(TEYVAT_AIR_OCEAN_COOL_LO, TEYVAT_AIR_OCEAN_COOL_HI, b - r);
    const lift = dark * cool * TEYVAT_AIR_OCEAN_LIFT_STRENGTH;
    return [
        gr + TEYVAT_AIR_OCEAN_LIFT_COLOR[0] * lift,
        gg + TEYVAT_AIR_OCEAN_LIFT_COLOR[1] * lift,
        gb + TEYVAT_AIR_OCEAN_LIFT_COLOR[2] * lift,
    ];
}

/** 完整球面大气后的线性 RGB（贴图×原明暗 → 微调 → 海洋抬升 → 夜侧环境光 → 边缘）。 */
export function teyvatAirSurface(
    shaded: readonly [number, number, number],
    ndl: number,
    ndv: number,
): [number, number, number] {
    const g = teyvatAirGrade(shaded);
    const a = teyvatAirAmbient(ndl);
    const r = teyvatAirRim(ndl, ndv);
    return [g[0] + a[0] + r[0], g[1] + a[1] + r[1], g[2] + a[2] + r[2]];
}

/** 背景外晕因子：dot 从外缘余弦→球缘余弦先 smoothstep 再平方（0→1，边上亮、向外快速指数感淡出）；
 *  更内侧饱和且被不透明球体遮住；外缘严格 0、全程连续。 */
export function planetAirHalo(dotDir: number): number {
    if (!Number.isFinite(dotDir)) return 0;
    const s = smoothstep(PLANET_AIR_HALO_OUTER_COS, PLANET_AIR_HALO_INNER_COS, dotDir);
    return s * s;
}

/** 低空空气色带标量权重：低仰角淡入淡出 × 沿星球水平方位的不对称（背侧弱、迎侧强）× 强度。 */
export function planetAirBand(viewDirY: number, planetAz: number): number {
    const low = 1 - smoothstep(-0.02, 0.30, viewDirY);
    const az = Math.max(0, Math.min(1, planetAz));
    return low * (PLANET_AIR_BAND_BASE + PLANET_AIR_BAND_AZ * az * az) * PLANET_AIR_BAND_STRENGTH;
}
