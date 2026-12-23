/**
 * 角色解析接触阴影（轻量，零 draw / 零纹理 / 零光源）：脚下深小软椭圆 +
 * 沿月光背向的略长淡投影，直接乘在「地形」和「草材质」的最终反照率上，
 * 不经过湖面/水面材质。位置与强度由 Terrain.tsx 的 useFrame 每帧写入共享 uniform。
 *
 * WGSL 预算：只在既有片元颜色里加少量标量运算（约 30 条 ALU），不新增 varying、
 * sampler、绘制调用或后处理。
 */
import * as THREE from 'three'
import { float, vec2, uniform, oneMinus, smoothstep, max, length, clamp } from 'three/tsl'
import { WORLD_SIZE, WORLD_DEPTH, tdiff, tdiffZ } from '../worldWrap'

/* 形状常量（CPU 纯逻辑与 GPU 共用同一组数）。单位：米。 */
export const CONTACT_FOOT_ALONG = 0.46 // 脚下小椭圆沿影向的半长
export const CONTACT_FOOT_ACROSS = 0.34
export const CONTACT_CAST_ALONG = 0.95 // 背月淡投影半长（比脚下椭圆长）
export const CONTACT_CAST_ACROSS = 0.34
export const CONTACT_CAST_OFFSET = 0.58 // 淡投影中心沿影向偏移
export const CONTACT_CAST_GATE = 0.35 // 影向起点淡入（避免影子跑到迎月一侧）
export const CONTACT_FOOT_AMOUNT = 0.34 // 脚下最深遮暗比例
export const CONTACT_CAST_AMOUNT = 0.16 // 淡投影最深处遮暗比例
export const CONTACT_FADE_START = 0.06 // 起跳高度内仍算贴地
export const CONTACT_FADE_END = 1.45 // 超过该离地高度完全消失

/* 会场夜间的柔灰玫瑰收色（只作用于会场、夜间、非绿草区；昼色与其他分区不变）。 */
export const VENUE_NIGHT_SOFT_ROSE = '#6b5560'
export const VENUE_NIGHT_SOIL_MIX = 0.72 // 地形裸土收色比例
export const VENUE_NIGHT_ROOT_MIX = 0.55 // 草根收色比例（仅草根段）

/** 共享 uniform：角色世界坐标（与 wrapped 地面/草世界坐标做环面最短差）。 */
export const uCharacterContact = uniform(new THREE.Vector3(0, 0, 0))
export const uCharacterContactStrength = uniform(0.0)

/** GPU 版环面差：|d| ≤ 周期/2，周期边界处连续。 */
function torusDelta(a: any, b: any, period: number): any {
    const d = a.sub(b)
    return d.sub(float(period).mul(d.div(period).add(0.5).floor()))
}

/**
 * TSL：接触阴影乘子（1 = 无影，<1 = 遮暗）。
 * xz 可以是已折回基本域的 worldXZ，也可以是原始 vWorldPos.xz —— 内部做环面最短差。
 */
export function characterContactFactor(xz: any, sunDir: any): any {
    const dx = torusDelta(xz.x, uCharacterContact.x, WORLD_SIZE)
    const dz = torusDelta(xz.y, uCharacterContact.z, WORLD_DEPTH)
    const horiz = vec2(sunDir.x, sunDir.z)
    const hl = length(horiz)
    const safeH = max(hl, float(1e-4))
    // 月光来向的反方向 = 影子伸长方向（水平单位向量）。
    const sx = horiz.x.div(safeH).negate()
    const sz = horiz.y.div(safeH).negate()
    const along = dx.mul(sx).add(dz.mul(sz))
    const across = dz.mul(sx).sub(dx.mul(sz))

    const footQ = length(vec2(along.div(float(CONTACT_FOOT_ALONG)), across.div(float(CONTACT_FOOT_ACROSS))))
    const foot = oneMinus(smoothstep(float(0.18), float(1.0), footQ))

    const castAlong = along.sub(float(CONTACT_CAST_OFFSET))
    const castQ = length(vec2(castAlong.div(float(CONTACT_CAST_ALONG)), across.div(float(CONTACT_CAST_ACROSS))))
    const castEll = oneMinus(smoothstep(float(0.10), float(1.0), castQ))
    // 只在背月那半边出现，且月亮贴近天顶（水平分量过小）时不画拉长投影。
    const castNear = smoothstep(float(0.0), float(CONTACT_CAST_GATE), along)
    const moonGate = smoothstep(float(0.06), float(0.22), hl)
    const cast = castEll.mul(castNear).mul(moonGate).mul(float(CONTACT_CAST_AMOUNT))

    const occlusion = max(foot.mul(float(CONTACT_FOOT_AMOUNT)), cast)
    const strength = clamp(uCharacterContactStrength, float(0.0), float(1.0))
    return oneMinus(occlusion.mul(strength))
}

/** CPU 纯逻辑镜像：返回遮暗量（0..1，未乘强度），供测试验证形状/方向/边缘平滑。 */
export function contactShadowShape(dx: number, dz: number, sunX = 0, sunZ = 1): number {
    const smooth = (a: number, b: number, x: number) => {
        const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
        return t * t * (3 - 2 * t)
    }
    const hl = Math.hypot(sunX, sunZ)
    const sx = hl > 1e-4 ? -sunX / hl : 0
    const sz = hl > 1e-4 ? -sunZ / hl : 0
    const along = dx * sx + dz * sz
    const across = dz * sx - dx * sz
    const footQ = Math.hypot(along / CONTACT_FOOT_ALONG, across / CONTACT_FOOT_ACROSS)
    const foot = 1 - smooth(0.18, 1.0, footQ)
    const castQ = Math.hypot((along - CONTACT_CAST_OFFSET) / CONTACT_CAST_ALONG, across / CONTACT_CAST_ACROSS)
    const castEll = 1 - smooth(0.10, 1.0, castQ)
    const castNear = smooth(0, CONTACT_CAST_GATE, along)
    const moonGate = smooth(0.06, 0.22, hl)
    const cast = castEll * castNear * moonGate * CONTACT_CAST_AMOUNT
    return Math.max(foot * CONTACT_FOOT_AMOUNT, cast)
}

/** 接触阴影的世界坐标最短差（供测试/外部查询）。 */
export function contactTorusDelta(ax: number, az: number, bx: number, bz: number): { dx: number; dz: number } {
    return { dx: tdiff(ax, bx), dz: tdiffZ(az, bz) }
}

/** 离地高度 → 强度：贴地 1，跳起平滑衰减，CONTACT_FADE_END 以上为 0。 */
export function contactHeightFade(height: number): number {
    if (!Number.isFinite(height)) return 0
    if (height <= CONTACT_FADE_START) return 1
    if (height >= CONTACT_FADE_END) return 0
    const t = (height - CONTACT_FADE_START) / (CONTACT_FADE_END - CONTACT_FADE_START)
    return 1 - t * t * (3 - 2 * t)
}

export interface ContactStrengthInput {
    visible?: boolean
    hidden?: boolean
    riding?: boolean
    mode?: string
    y?: number
    groundY?: number
    teleport?: boolean
    pendingTeleport?: boolean
    swimWeight?: number
    glideWeight?: number
}

/** 纯逻辑：由角色状态得到接触阴影强度（0..1）。游泳/乘车船/隐藏/滑翔/传送为 0。 */
export function contactStrength(input: ContactStrengthInput): number {
    if (input.hidden || input.visible === false || input.riding) return 0
    const mode = input.mode ?? 'ground'
    if (mode === 'swim' || mode === 'glide') return 0
    if ((input.swimWeight ?? 0) > 0.02 || (input.glideWeight ?? 0) > 0.02) return 0
    if (input.teleport || input.pendingTeleport) return 0
    return contactHeightFade((input.y ?? 0) - (input.groundY ?? 0))
}

const _contactWorld = new THREE.Vector3()

/**
 * 每帧同步：从角色对象读取世界位置与运动状态，写入共享 uniform。
 * player 可以是 Group / MmdCharacter 外层组；不可见（含祖先）、乘车船、游泳、滑翔、
 * 传送期间强度归零。未挂角色时也归零。
 */
export function syncCharacterContactUniform(player: any): void {
    if (!player || typeof player.getWorldPosition !== 'function') {
        uCharacterContactStrength.value = 0
        return
    }
    let hidden = false
    for (let o: any = player; o; o = o.parent) {
        if (o.visible === false) {
            hidden = true
            break
        }
    }
    const ud = player.userData || {}
    const m = ud.locomotion || ud.motion || {}
    const strength = contactStrength({
        hidden,
        riding: ud.riding,
        mode: m.mode,
        y: m.y,
        groundY: m.groundY,
        teleport: m.teleport,
        pendingTeleport: m.pendingTeleport,
        swimWeight: m.swimWeight,
        glideWeight: m.glideWeight,
    })
    if (strength <= 0) {
        uCharacterContactStrength.value = 0
        return
    }
    player.getWorldPosition(_contactWorld)
    if (!Number.isFinite(_contactWorld.x) || !Number.isFinite(_contactWorld.z)) {
        uCharacterContactStrength.value = 0
        return
    }
    uCharacterContact.value.set(_contactWorld.x, _contactWorld.y, _contactWorld.z)
    uCharacterContactStrength.value = strength
}
