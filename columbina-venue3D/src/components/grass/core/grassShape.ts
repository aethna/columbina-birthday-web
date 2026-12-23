/**
 * 草叶「叶形 / 朝向 / 风摆」风格参数（路线A r182 WebGPU）。
 *
 * - 默认开启；URL 传 `?gshape=0` 逐位回退到旧叶形、旧风朝向牵引与旧顶点摆动。
 * - 这里是无 TSL 依赖的数值模型 + 常量；着色器引用同一组常量，下面的纯函数只给
 *   node 单测当口径镜像，运行时不会调用。
 * - 不改：色彩/夜色/接触阴影/绿红分区、草根位置、草高、密度、LOD、渲染档、
 *   绘制缓冲布局；也不新增噪声采样、三角形、draw 或 varying。
 */
import { QNUM } from '../../../core/utils/query';

/** 默认开启；`?gshape=0` 回退。 */
export const GRASS_SHAPE_ON = QNUM('gshape', 1)! > 0;

// ── 叶形：根加宽、叶尖收束（沿用旧 uBaseWidth / uTipThin 控制）──
/** 根部加宽量：新根宽 = uBaseWidth + 此值；旧型根宽只有 uBaseWidth。 */
export const GRASS_LEAF_ROOT_GAIN = 0.55;
/** 轻微肩部：让下段更饱满，同时保持叶尖单调收束。 */
export const GRASS_LEAF_SHOULDER = 0.25;

// ── 更挺拔：只压低静态拱弯、抬高下/中段控制点；p3（草尖高度）不动 ──
/** 按 bladeType 0/1/2 取值的控制点高度系数。 */
export const GRASS_LEAF_UP_1: readonly number[] = [0.44, 0.42, 0.40];
export const GRASS_LEAF_UP_2: readonly number[] = [0.82, 0.80, 0.77];
/** 按 bladeType 0/1/2 取值的静态拱弯系数（乘 bend）。 */
export const GRASS_LEAF_ARCH_1: readonly number[] = [0.22, 0.26, 0.30];
export const GRASS_LEAF_ARCH_2: readonly number[] = [0.48, 0.55, 0.62];

// ── 风：把 0..~4.5 的原始风强压成柔和、可呼吸的幅度 ──
/** softenWind(w) = w / (1 + w * 此值)。0.34：比首轮 0.55 稍松，保留少量向风弯曲。 */
export const GRASS_WIND_SOFT = 0.34;
/** 顺风朝向只留少量牵引（旧型相当于 1.0）；避免整片草被转到同一条线。 */
export const GRASS_WIND_FACING_SCALE = 0.32;

// ── 用已有簇/叶种子打散同向排列（弧度）──
export const GRASS_YAW_BLADE = 0.85;
export const GRASS_YAW_CLUMP = 0.55;

// ── 顶点摆动：更短的空间波 + 簇内同相呼吸 + 叶间错峰 ──
export const GRASS_SWAY_WAVE = 0.34;
export const GRASS_SWAY_GAIN = 1.2;
export const GRASS_SWAY_HIGH = 0.5;

/** 旧叶形宽度曲线（与改前 material 同式）。 */
export function legacyLeafWidthFactor(t: number, baseWidth: number, tipThin: number) {
    return (t + baseWidth) * Math.pow(1 - t, tipThin);
}

/** 新叶形宽度曲线：根更宽、下段更饱满、上段/叶尖更快收束。 */
export function shapedLeafWidthFactor(t: number, baseWidth: number, tipThin: number) {
    const k = Math.max(0, Math.min(1, t));
    return (baseWidth + GRASS_LEAF_ROOT_GAIN) * Math.pow(1 - k, tipThin) * (1 - k * GRASS_LEAF_SHOULDER);
}

const TYPE_INDEX = (type: number) => (type === 0 ? 0 : type === 1 ? 1 : 2);

/** 旧 Bezier 控制点（改前 getBezierControlPoints 的同口径镜像）。 */
export function legacyLeafControlPoints(type: number, height: number, bend: number) {
    const i = TYPE_INDEX(type);
    const y1 = [0.40, 0.35, 0.30][i];
    const y2 = [0.75, 0.70, 0.65][i];
    const z1 = [0.5, 0.6, 0.7][i];
    const z2 = [0.7, 0.8, 1.0][i];
    return {
        p1: [0, height * y1, bend * z1],
        p2: [0, height * y2, bend * z2],
        p3: [0, height, 0],
    };
}

/** 新 Bezier 控制点：p1/p2 更靠上、拱弯更小；p3 与草根位置完全不抬。 */
export function shapedLeafControlPoints(type: number, height: number, bend: number) {
    const i = TYPE_INDEX(type);
    return {
        p1: [0, height * GRASS_LEAF_UP_1[i], bend * GRASS_LEAF_ARCH_1[i]],
        p2: [0, height * GRASS_LEAF_UP_2[i], bend * GRASS_LEAF_ARCH_2[i]],
        p3: [0, height, 0],
    };
}

/** 柔和风强：0→0，单调递增，原 0..4.5 压到约 0..1.78。 */
export function softenWind(raw: number) {
    const w = Math.max(0, raw);
    return w / (1 + w * GRASS_WIND_SOFT);
}

/** 用已有逐叶/逐簇种子打散朝向（0 = 种子在 0.5 时无偏移）。 */
export function yawDispersion(leafSeed: number, clumpSeed: number) {
    return (leafSeed - 0.5) * GRASS_YAW_BLADE + (clumpSeed - 0.5) * GRASS_YAW_CLUMP;
}

/** 新顶点摆动的相位：短空间波 + 簇相位 + 叶相位（均为已有种子/世界坐标）。 */
export function shapedSwayPhase(
    x: number, z: number, dirX: number, dirZ: number,
    leafSeed: number, clumpSeed: number,
) {
    const len = Math.hypot(dirX, dirZ) || 1;
    const wave = ((x * dirX + z * dirZ) / len) * GRASS_SWAY_WAVE;
    return wave + clumpSeed * 6.28318 * 0.55 + leafSeed * 6.28318 * 0.28;
}
