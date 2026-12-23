/* ===== 月夜云层（Background.tsx 夜空背景节点的加色层）=====
 *
 * 素材：public/art/mooncloud-v1.png —— 2172×724（3:1）纯黑底加色贴图：正中上方空，
 * 两侧（u≈0.15 / 0.85）是银青边靛蓝云顶、下方粉紫晚霞。黑底加 0 ⇒ 星空/星球/外晕全部保留；
 * 云层只加在 scene.backgroundNode 上，不新增 pass / 网格 / 灯光，不阻塞启动（贴图异步加载，
 * 失败时 Background 不叠云层）。
 *
 * 世界球面视线方向（Background 的 viewDir = positionWorld.normalize()，不随相机平移）：
 *   · 方位 az = atan2(dir.x, dir.z)：整圈 MOONCLOUD_TILES 个周期（取偶数 6，云带更向开场中间收）；
 *   · 相邻周期镜像平铺（偶数片正放、奇数片左右翻）：周期边界两侧采到同一条贴图边，
 *     2π 处周期数 6 为偶数也能接回 ⇒ 整圈无缝、无交叉淡化拖影，只需一次贴图采样；
 *   · 开场 16:9 机位 yaw≈-0.56 rad，星球 t=0 方位 -π/4≈-0.785 rad（画面中上略右）：
 *     云图「正中上方空」对准 MOONCLOUD_CENTER_AZ=-0.56 rad，两侧云带（距中心 0.35 周期
 *     ≈±21°）落在星球两侧并伸进 16:9 画面（半水平视场≈36.4°）；
 *   · 垂直 v = MOONCLOUD_V_OFFSET + MOONCLOUD_V_SCALE·dir.y（V_SCALE=2.75、V_OFFSET=0.14）：
 *     画面上缘 dir.y≈0.26 → v≈0.855（银蓝云顶边），列车上方 dir.y≈0.143 → v≈0.53
 *     （暮紫远云），云层收进画面中段；v=1 约在 18.8° 仰角，再高自然归零；
 *     TextureLoader 默认 flipY=true ⇒ v=1 是图片顶边（纯黑底）、v=0 是图片底边（低空云带），
 *     v>1 夹到顶边黑底 ⇒ 云顶以上自然归零，不会上下颠倒；
 *     低于地平线/高于云顶用 smoothstep 连续淡出，v 夹到 [0,1]（贴图 ClampToEdge）；
 *     天顶/天底淡到 0，且 atan 的 z 加 epsilon，避免 (0,0) 处产生 NaN（兼容上下极点）；
 *   · 微慢飘动：u 叠 uTime·MOONCLOUD_DRIFT（≈0.0003 周期/秒 ≈ 1.6°/min，几分钟内不显大片重复），
 *     v 叠两个缓慢正弦；
 *   · 避免重复明显：镜像交替 + 亮度/起伏用奇数次方位谐波（整圈 360° 周期、相隔 180° 的片不同）；
 *   · 亮度/分层：贴图 sRGB 解码后线性加色 × MOONCLOUD_BRIGHTNESS，云顶略抬，粉紫晚霞带
 *     略提红蓝、压一点绿 ⇒ 月下粉紫与银青云顶层次更明显；
 *     再由 Background 乘 nightW（白昼 uSkyBlend=1 / 真空 uVacuumNight=1 连续淡出）。
 *
 * 纯数值常量与 moonCloudU/moonCloudV 供测试/调参；TSL 节点在 moonCloudLayer 里按同一组常量构造。
 */
import * as THREE from 'three'
import { atan, dot, float, floor, fract, mix, mod, sin, smoothstep, texture, vec2, vec3 } from 'three/tsl'
import { uTime } from '../../core/shaders/uniforms'

export const MOONCLOUD_URL = '/art/mooncloud-v1.png'
/** 整圈方位重复次数：必须为偶数，镜像平铺才能整圈接缝闭合。 */
export const MOONCLOUD_TILES = 6
/** 云图「正中上方空」对准的世界方位（弧度，atan2(x,z)）；开场 16:9 yaw=-0.56、星球 t=0=-0.785。 */
export const MOONCLOUD_CENTER_AZ = -0.56
/** v = V_OFFSET + V_SCALE·dir.y（dir.y = sin 仰角）：dir.y=0.26 → v≈0.855 银蓝云顶，0.143 → v≈0.53 暮紫。 */
export const MOONCLOUD_V_SCALE = 2.75
export const MOONCLOUD_V_OFFSET = 0.14
/** 飘动：周期/秒（≈1.6°/min）与两条 v 起伏（幅值 / 时间角速度）。 */
export const MOONCLOUD_DRIFT = 0.0003
export const MOONCLOUD_WAVE_V = 0.035
export const MOONCLOUD_WAVE_V2 = 0.018
export const MOONCLOUD_WAVE_T = 0.045
export const MOONCLOUD_WAVE_T2 = 0.03
/** 线性加色亮度（贴图 sRGB 解码后）。 */
export const MOONCLOUD_BRIGHTNESS = 0.74
/** 仰角淡入/淡出（dir.y 区间）：地平线以下不出现；云顶以上到天顶前归零。 */
export const MOONCLOUD_HORIZON_LO = 0.02
export const MOONCLOUD_HORIZON_HI = 0.085
export const MOONCLOUD_ZENITH_LO = 0.34
export const MOONCLOUD_ZENITH_HI = 0.50

/** 异步加载月夜云贴图（sRGB、ClampToEdge、mip + 各向异性 4）；失败 reject，由调用方降级。 */
export async function loadMoonCloudTexture(): Promise<THREE.Texture> {
  const t = await new THREE.TextureLoader().loadAsync(MOONCLOUD_URL)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.magFilter = THREE.LinearFilter
  t.anisotropy = 4
  t.needsUpdate = true
  return t
}

/** 方位→贴图 u（纯数值版，与 moonCloudLayer 的 TSL 逐项一致）：镜像平铺，周期边界连续。 */
export function moonCloudU(az: number, time: number): { u: number; mirror: number } {
  const period = (Math.PI * 2) / MOONCLOUD_TILES
  const x = (az - MOONCLOUD_CENTER_AZ) / period + 0.5 + time * MOONCLOUD_DRIFT
  const tile = Math.floor(x)
  const f = x - tile
  const mirror = ((tile % 2) + 2) % 2
  return { u: mirror === 0 ? f : 1 - f, mirror }
}

/** 仰角→贴图 v（含缓慢起伏；纯数值版）。 */
export function moonCloudV(dirY: number, az: number, time: number): number {
  const wave = Math.sin(az * 3 + time * MOONCLOUD_WAVE_T) * MOONCLOUD_WAVE_V
    + Math.sin(az * 5 - time * MOONCLOUD_WAVE_T2) * MOONCLOUD_WAVE_V2
  return MOONCLOUD_V_OFFSET + MOONCLOUD_V_SCALE * dirY + wave
}

/** 月夜云层加色节点：dir = 世界球面视线方向（已归一化），map = 已就绪的云贴图。
 *  返回线性 RGB 节点（黑底处加 0）；白昼/真空淡出由调用方乘 nightW。 */
export function moonCloudLayer(dir: any, map: any) {
  const t = uTime
  const az = atan(dir.x, dir.z.add(1e-5))
  const x = az.sub(MOONCLOUD_CENTER_AZ)
    .mul(MOONCLOUD_TILES / (Math.PI * 2))
    .add(0.5)
    .add(t.mul(MOONCLOUD_DRIFT))
  const tile = floor(x)
  const f = fract(x)
  const mirror = mod(tile, 2)
  const u = mix(f, float(1).sub(f), mirror)
  const wave = sin(az.mul(3).add(t.mul(MOONCLOUD_WAVE_T))).mul(MOONCLOUD_WAVE_V)
    .add(sin(az.mul(5).sub(t.mul(MOONCLOUD_WAVE_T2))).mul(MOONCLOUD_WAVE_V2))
  const vRaw = dir.y.mul(MOONCLOUD_V_SCALE).add(MOONCLOUD_V_OFFSET).add(wave)
  const v = vRaw.clamp(0, 1)
  const horizon = smoothstep(float(MOONCLOUD_HORIZON_LO), float(MOONCLOUD_HORIZON_HI), dir.y)
  const zenith = float(1).sub(smoothstep(float(MOONCLOUD_ZENITH_LO), float(MOONCLOUD_ZENITH_HI), dir.y))
  // 分层：云顶银青边略抬、低部晚霞略压；方位奇次谐波让相隔 180° 的重复片亮度不同。
  const topLift = smoothstep(float(0.58), float(0.88), vRaw).mul(0.20).add(0.90)
  // 粉紫晚霞带（v≈0.12~0.58）略提红蓝、压一点绿 ⇒ 月下暮紫更明显，与银青云顶拉开层次。
  const pinkBand = smoothstep(float(0.12), float(0.26), vRaw)
    .mul(float(1).sub(smoothstep(float(0.42), float(0.58), vRaw)))
  // 上缘银蓝（v≈0.62~0.92）提蓝压红，和暮紫带分开。
  const silverBand = smoothstep(float(0.62), float(0.86), vRaw)
  const grade = mix(
    mix(vec3(0.97, 0.97, 1.0), vec3(1.14, 0.90, 1.14), pinkBand),
    vec3(0.88, 1.0, 1.12),
    silverBand,
  )
  const azimuthGain = float(1).add(sin(az.add(0.7)).mul(0.14)).add(sin(az.mul(3).sub(0.4)).mul(0.08))
  const gain = float(MOONCLOUD_BRIGHTNESS).mul(horizon).mul(zenith).mul(topLift).mul(azimuthGain)
  return texture(map, vec2(u, v)).rgb.mul(grade).mul(gain)
}

/** ===== 白昼云层（Background.tsx 白天背景的加色层）=====
 *  只复用月夜云「同一次」线性采样 cloudSample（不新增 texture/贴图/球体）：
 *  用其线性亮度分出受光云顶（暖白）与青蓝云影，亮度越高越白，保留云图自身的起伏与层次；
 *  亮度线性放大 DAYCLOUD_GAIN 后夹到 [0,1]，避免白昼加色过曝；不引入新的噪声或采样。
 *  dayW 由调用方给（白昼且非真空/非星图区、airglow 开），夜晚为 0 ⇒ 夜间观感逐项不变。 */
export const DAYCLOUD_GAIN = 1.9
export const DAYCLOUD_CORE_LO = 0.02
export const DAYCLOUD_CORE_HI = 0.16
export const DAYCLOUD_SHADOW_COLOR: readonly [number, number, number] = [0.30, 0.46, 0.64]
export const DAYCLOUD_LIGHT_COLOR: readonly [number, number, number] = [0.96, 0.96, 0.98]

/** 白昼云层加色节点：cloudSample = 月夜云同一次采样结果（线性 RGB），dayW = 白昼权重。 */
export function dayCloudLayer(cloudSample: any, dayW: any) {
  const luma = dot(cloudSample, vec3(0.2126, 0.7152, 0.0722))
  const core = smoothstep(float(DAYCLOUD_CORE_LO), float(DAYCLOUD_CORE_HI), luma)
  const tone = mix(
    vec3(DAYCLOUD_SHADOW_COLOR[0], DAYCLOUD_SHADOW_COLOR[1], DAYCLOUD_SHADOW_COLOR[2]),
    vec3(DAYCLOUD_LIGHT_COLOR[0], DAYCLOUD_LIGHT_COLOR[1], DAYCLOUD_LIGHT_COLOR[2]),
    core,
  )
  return tone.mul(luma.mul(DAYCLOUD_GAIN).clamp(0, 1)).mul(dayW)
}
