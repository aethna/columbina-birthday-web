/**
 * artGrade —— 「日系动画手绘月夜」的全局美术调色（TSL 节点，内联进 PostFX 的同一 output 节点）。
 *
 * 目标：深靛蓝空间 + 银青月光高光 + 蜂蜜暖灯 + 蓝紫远景空气色；不改渲染策略、不加 pass / RTT。
 *
 * 生效范围（`artNightWeight`）：
 *   `(1 - uSkyBlend) * (1 - uVacuumNight) * active`
 *   · 白昼 uSkyBlend=1 ⇒ 0（白天保持自然，不走滤镜）
 *   · 太空 / 月面真空 uVacuumNight=1 ⇒ 0（星球、星空、月球区不被染色）
 *   · active 由 PostFX 每帧按 moon.dark 写入：月夜过场 / MOON_LAYER 帧为 0（不影响太空与截图路径）
 *
 * 所有常数都在线性空间（tone mapping 之前）；全部是 2~3 次 smoothstep + 乘加，无循环采样。
 */
import { float, mix, smoothstep, vec3 } from 'three/tsl';

/** 深靛蓝暗部抬升（R 也留一点 ⇒ 阴影不死黑、肤色不发绿） */
const LIFT = vec3(0.0045, 0.0060, 0.0140);
/** 银青月光高光偏移（只作用于低饱和亮部） */
const COOL = vec3(-0.010, 0.004, 0.018);
/** 蜂蜜灯火 / 暖肤色补一点金，避免被冷调压成白 */
const WARM = vec3(0.010, 0.005, 0.0008);
/** 远景蓝紫空气色（线性空间，加色）。近景 16 m 内为 0，95 m 满 */
const HAZE = vec3(0.030, 0.032, 0.082);
/** 高光柔肩强度（保色相压缩，1.45 线性亮度以上逐步生效） */
const SHOULDER = 0.15;
/** 远景空气色最大占比 */
const FAR_MAX = 0.9;

/** 仅「会场 · 夜 · 常规帧」为 1；白昼 / 真空 / 过场为 0。 */
export function artNightWeight(skyBlend: any, vacuumNight: any, active: any): any {
    return float(1).sub(skyBlend).mul(float(1).sub(vacuumNight)).mul(active);
}

/**
 * @param color 线性空间 vec3 节点（bloom / rays 叠加后的画面）
 * @param nightW artNightWeight 的结果
 * @param viewDist 相机到像素的视距（米，可选；null 时不做深度空气色）
 * @param linearDepth 线性深度 0..1（用于排除天空 / 星球，可选）
 */
export function artGrade(color: any, nightW: any, viewDist: any = null, linearDepth: any = null): any {
    // 感知亮度（线性空间）
    const y = color.r.mul(0.2126).add(color.g.mul(0.7152)).add(color.b.mul(0.0722)).max(0.0001);
    // 暖灯保护：R-B 明显为正的蜂蜜色（灯火、被暖光照到的肤色）不跟着冷调走。
    const warm = smoothstep(0.02, 0.18, color.r.sub(color.b));
    const coolW = smoothstep(0.30, 0.85, y).mul(warm.mul(0.85).oneMinus());
    const liftW = float(1).sub(smoothstep(0.02, 0.22, y)).mul(warm.mul(0.5).oneMinus());
    // 低中间调轻压一点 ⇒ 暗部抬了也不发灰，近 / 中景保留对比。
    const dip = smoothstep(0.03, 0.20, y).mul(float(1).sub(smoothstep(0.24, 0.62, y)));
    // 高光柔肩：保色相地压一点顶部，不把最亮处直接切平。
    const y2 = y.sub(smoothstep(0.62, 1.45, y).mul(y.sub(0.62)).mul(SHOULDER)).max(0.0001);

    let g: any = color.mul(y2.div(y)).mul(float(1).sub(dip.mul(0.045)));
    g = g.add(LIFT.mul(liftW));
    g = g.add(COOL.mul(coolW));
    g = g.add(WARM.mul(warm).mul(smoothstep(0.06, 0.42, y)));

    if (viewDist && linearDepth) {
        const far = smoothstep(16, 95, viewDist);
        // linearDepth → 1 的是天空背景 / 星球远景：保持清晰，不叠空气色。
        const notSky = float(1).sub(smoothstep(0.86, 0.98, linearDepth));
        g = g.add(HAZE.mul(far.mul(notSky).mul(nightW).mul(FAR_MAX)));
    }

    return mix(color, g, nightW);
}
