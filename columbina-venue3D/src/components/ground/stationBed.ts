/**
 * 站台铺装下方「近地渲染床」——只改渲染出来的地形顶点，不改逻辑世界。
 *
 * 背景：四站原始铺砖（stops[].paving）按 worldHeightCPU + TILE.height(0.1) 建在
 * 坡地上。主审对每站各采 2214 条射线，实测**砖顶高出 CPU 地表** 0.077~0.13 m
 * （坡地插值误差，CPU 与碰撞是对的）。实拍可见近处 GPU 地表盖住地砖，但没有量出
 * GPU 地表的实际海拔。修法是只在 Terrain 的顶点阶段，把**铺装矩形内部**的地表
 * 顶点往下压（预留 ≥0.5 m 余量），让地砖重新露出来：
 *
 *   · 矩形内按到最近边的距离 s 平滑下沉：s=0（矩形边）处深度为 0，与铺装外的正常
 *     地面完全连续 ⇒ 外沿不会露空、不会出缝；外沿仍由 0.28 m 厚的地砖侧面盖住。
 *   · 离开边缘 0.45 m 后达到基础深度（≥ 0.50 m，留足余量）；更靠中部再按站级加
 *     「核心」深度（琉璃谷最深），满足「中部可更深」。
 *   · 每站深度不同（STATION_BED_LEVELS），覆盖 4 个站台；未列出的站回落默认档。
 *   · 不改几何拓扑、不 discard、不挖空：顶点仍是一个完整连续曲面，只是局部更低。
 *   · 纯顶点代数（每条轴一次点积）；s≤0（铺装矩形外）时 smoothstep 恒为 0 ⇒ 零
 *     影响。无纹理采样、无新 uniform、无逐帧 CPU 工作，Terrain 材质构建时一次成型。
 *
 * CPU 镜像 stationBedDepth(x,z) 与 TSL stationBedDepthNode(xz) 用同一组常数与
 * 同一套环面最短差（与 pavingHeight 相同），测试直接对 CPU 镜像取样。
 */
import { abs, float, max, min, smoothstep } from 'three/tsl'
import { stops, RAIL_ON } from '../../core/world/railway'
import { tdiff, tdiffZ, WORLD_DEPTH, WORLD_SIZE } from '../../core/worldWrap'

export type StationBedLevel = { readonly base: number; readonly core: number }

/** 从铺装矩形边向内多深开始达到基础下沉量（m）。 */
export const STATION_BED_EDGE_SOFT = 0.45
/** 中部「核心」加深区的起止距离（m，仍按到矩形边的距离计）。 */
export const STATION_BED_CORE_START = 1.15
export const STATION_BED_CORE_END = 2.05

/** 逐站级别（单位：米）。四站基础深度都 ≥ 0.5、中心深度互不相同，琉璃谷最深。 */
export const STATION_BED_LEVELS: Readonly<Record<string, StationBedLevel>> = {
    霜月原: { base: 0.50, core: 0.04 },
    残月峡: { base: 0.52, core: 0.08 },
    花海湖: { base: 0.54, core: 0.12 },
    琉璃谷: { base: 0.58, core: 0.22 },
}

/** 四站之外的保底档（同样留足 ≥0.5 m 的基础余量）。 */
export const STATION_BED_FALLBACK: StationBedLevel = { base: 0.50, core: 0.04 }

export function stationBedLevel(name: string): StationBedLevel {
    return STATION_BED_LEVELS[name] ?? STATION_BED_FALLBACK
}

const smooth01 = (t: number) => {
    const x = t < 0 ? 0 : t > 1 ? 1 : t
    return x * x * (3 - 2 * x)
}

/** 到铺装矩形边界的「内侧距离」：>0 在矩形内，=0 在边上，<0 在外。 */
function insideDistance(x: number, z: number, p: (typeof stops)[number]['paving']): number {
    const dx = tdiff(x, p.center.x), dz = tdiffZ(z, p.center.z)
    const u = Math.abs(dx * p.right.x + dz * p.right.z)
    const v = Math.abs(dx * p.along.x + dz * p.along.z)
    return Math.min(p.halfWidth - u, p.halfLength - v)
}

/**
 * CPU 镜像：该点地形的**渲染下沉量**（m，0 = 不动；只用于校验/探针）。
 * 作用范围严格是 stops[].paving 的铺装矩形内部；逻辑高度 worldHeightCPU 不变。
 */
export function stationBedDepth(x: number, z: number): number {
    if (!RAIL_ON) return 0
    let depth = 0
    for (const stop of stops) {
        const s = insideDistance(x, z, stop.paving)
        if (s <= 0) continue
        const level = stationBedLevel(stop.name)
        const edge = smooth01(s / STATION_BED_EDGE_SOFT)
        const core = smooth01((s - STATION_BED_CORE_START) / (STATION_BED_CORE_END - STATION_BED_CORE_START))
        const d = edge * (level.base + level.core * core)
        if (d > depth) depth = d
    }
    return depth
}

/** GPU 版环面最短差，和 CPU 的 tdiff/tdiffZ 同一口径（跨接缝的环面副本同样生效）。 */
function torusDelta(a: any, center: number, period: number): any {
    const d = a.sub(float(center))
    return d.sub(float(period).mul(d.div(period).add(0.5).floor()))
}

/**
 * TSL：顶点阶段的渲染下沉量（m）。输入是**未折回的**世界 xz（与 getWorldHeight 相同）。
 * s ≤ 0（铺装矩形外）时 smoothstep 恒为 0，结果恰好 0，不改任何铺装外地面。
 */
export function stationBedDepthNode(xz: any): any {
    let depth: any = float(0.0)
    if (!RAIL_ON) return depth
    for (const stop of stops) {
        const p = stop.paving
        const level = stationBedLevel(stop.name)
        const dx = torusDelta(xz.x, p.center.x, WORLD_SIZE)
        const dz = torusDelta(xz.y, p.center.z, WORLD_DEPTH)
        const u = abs(dx.mul(float(p.right.x)).add(dz.mul(float(p.right.z))))
        const v = abs(dx.mul(float(p.along.x)).add(dz.mul(float(p.along.z))))
        const s = min(float(p.halfWidth).sub(u), float(p.halfLength).sub(v))
        /* smoothstep 在 s≤0 时恒为 0 ⇒ 铺装外零影响；不分支，也不引入额外 uniform。 */
        const edge = smoothstep(float(0.0), float(STATION_BED_EDGE_SOFT), s)
        const core = smoothstep(float(STATION_BED_CORE_START), float(STATION_BED_CORE_END), s)
        depth = max(depth, edge.mul(float(level.base).add(core.mul(float(level.core)))))
    }
    return depth
}
