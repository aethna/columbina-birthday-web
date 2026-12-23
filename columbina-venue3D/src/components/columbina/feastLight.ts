/**
 * feastLight.ts —— 宴会角色融景：蜂蜜暖烛反光 + 下部渐暗（路线A-webgpu 月夜美术重构）。
 *
 * 只改角色材质的 colorNode（RGB），不新增灯/纹理/几何/绘制，不改 alpha / opacityNode /
 * 透明 / 骨骼 / 动画 / 模型资源：
 *  · 方向取自「片元世界位置 → 圆桌中心 + 烛高」再乘世界法线：只有朝向烛光的半面吃到
 *    蜂蜜香槟金暖反光（柔补光 + 窄缎面/亮点），背光面保持冷月色，不整体染黄。
 *  · 下部渐暗：按世界高度在 [baseY + 10%H, baseY + 56%H] 内平滑压暗并偏冷紫，
 *    让坐姿人物下半身融进深靛蓝夜色与桌影；头脸（> 56%H）完全不压。
 *  · 全部效果乘「夜晚且非真空」权重（与 moonRim/characterShade 同式）；`?feastlight=0` 回退。
 *  · 冷边光（moonRim/characterShade 以及 SeatedLod 的冷/暖月光分层）全部保留，本文件只叠增量。
 *  · 只服务「已预热的 SeatedLod 坐姿桶材质」；极近景全模保持既有暖光/环境与原材质，不在
 *    切入时替换全模 colorNode（避免首次帧编译抖动 + 稳态回退）。
 *  · 桌心缺省值 = core/game/layout.ts 的 BANQUET_XZ；NpcCrowd 传入真实坐标（?bx= 可移动桌心）。
 */
import {
    cameraPosition, clamp, dot, float, max, mix, normalWorld, normalize, positionWorld, pow,
    smoothstep, uniform, vec3,
} from 'three/tsl';
import { uSkyBlend, uVacuumNight } from '../../core/shaders/uniforms.ts';

/** 线性空间颜色与时间窗。honey/champagne 是暖烛主色；lowerShadow 是下部冷紫压暗目标。 */
export const FEAST_LIGHT = {
    honey: [1.0, 0.72, 0.38] as const,
    champagne: [1.0, 0.88, 0.64] as const,
    lowerShadow: [0.58, 0.60, 0.84] as const,
    /** 缺省桌心（与 core/game/layout.ts 的 BANQUET_XZ 一致；运行时由调用方传真实值）。 */
    tableX: 0,
    tableZ: -6.61,
    /** 烛火高度（世界 y）：桌面 0.78 m + 烛身/火苗约 0.28 m。 */
    candleY: 1.06,
    /** 下部渐暗的归一化高度窗口（0 = 脚底，1 = 头顶）。 */
    lowerStart: 0.10,
    lowerEnd: 0.56,
} as const;

/** 增益：轻量坐姿桶没有完整受光，给略微明显的烛感。 */
export const FEAST_LIGHT_GAIN = {
    seat: { fill: 0.13, spec: 0.30, lower: 0.46 },
} as const;

export type FeastLightGain = { fill: number; spec: number; lower: number };

/** `?feastlight=0` 回退（默认开启）；仅认查询串里的显式 0。 */
export function isFeastLightEnabled(search: string | undefined | null): boolean {
    return !/[?&]feastlight=0(?:&|$)/.test(search ?? '');
}

export function readFeastLightEnabled(): boolean {
    return typeof location === 'undefined' ? true : isFeastLightEnabled(location.search);
}

/**
 * 宴会总闸（共享 uniform）：由 NpcCrowd 每帧按 sit 写 1/0。
 * 防止坐姿驻留模型的材质被复用到站姿时残留「蜂蜜烛光 / 下部渐暗」（非宴会阶段必须为 0）。
 */
export const uFeastActive = uniform(1.0);

export function setFeastActive(on: boolean): void {
    uFeastActive.value = on ? 1 : 0;
}

/** 夜 / 非真空权重（与 moonRim.ts / characterShade.ts 同一表达式）。 */
export function feastNightWeight(): any {
    return float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight)).clamp(0, 1);
}

/** 每个角色/每套坐姿 LOD 共享的一份 uniform：脚底世界 y 与身高（米）。 */
export interface FeastUniforms {
    baseY: any;
    height: any;
}

export function createFeastUniforms(baseY = 0, height = 1.62): FeastUniforms {
    return {
        baseY: uniform(Number.isFinite(baseY) ? baseY : 0),
        height: uniform(Number.isFinite(height) ? Math.max(0.05, height) : 1.62),
    };
}

/** 每帧/就位时更新世界高度基准。 */
export function setFeastBase(u: FeastUniforms | null | undefined, baseY: number, height: number): void {
    if (!u) return;
    if (Number.isFinite(baseY)) u.baseY.value = baseY;
    if (Number.isFinite(height)) u.height.value = Math.max(0.05, height);
}

export interface FeastTable {
    x?: number;
    z?: number;
    candleY?: number;
}

/**
 * 给一份已有 rgb（线性空间）叠加宴会蜂蜜烛光 + 下部渐暗。
 * 返回 vec3；alpha 由调用方原样保留。
 */
export function buildFeastLightRgb(
    rgb: any,
    gain: FeastLightGain,
    uniforms: FeastUniforms,
    table: FeastTable = {},
): any {
    const tx = Number.isFinite(table.x) ? table.x as number : FEAST_LIGHT.tableX;
    const tz = Number.isFinite(table.z) ? table.z as number : FEAST_LIGHT.tableZ;
    const cy = Number.isFinite(table.candleY) ? table.candleY as number : FEAST_LIGHT.candleY;

    const n = normalize(normalWorld);
    const p = positionWorld;
    const toCandle = normalize(vec3(tx, cy, tz).sub(p));
    const toView = normalize(cameraPosition.sub(p));
    const halfDir = normalize(toCandle.add(toView));
    const night = feastNightWeight().mul(uFeastActive);

    // 朝向烛光的半面才有暖补光（平方衰减：侧身弱、背光为 0）。
    const ndl = clamp(dot(n, toCandle), 0, 1);
    const fill = vec3(...FEAST_LIGHT.honey).mul(ndl.mul(ndl)).mul(gain.fill).mul(night);
    // 缎面 / 珠宝细亮点：窄高光只落在法线对准半角的方向。
    const spec = vec3(...FEAST_LIGHT.champagne)
        .mul(pow(clamp(dot(n, halfDir), 0, 1), 30))
        .mul(gain.spec)
        .mul(night);

    // 下部渐暗：按角色「脚底 → 头顶」的高度归一化，低处偏冷紫压暗，高处不动。
    const h = clamp(p.y.sub(uniforms.baseY).div(max(uniforms.height, 0.05)), 0, 1);
    const lowerW = float(1).sub(smoothstep(FEAST_LIGHT.lowerStart, FEAST_LIGHT.lowerEnd, h)).mul(night);
    const darkMul = mix(vec3(1, 1, 1), vec3(...FEAST_LIGHT.lowerShadow), lowerW.mul(gain.lower));

    return rgb.mul(darkMul).add(fill).add(spec);
}
