/**
 * approachWarm —— 站姿阶段「首次走近 proxy/hidden 角色」的全材质渐进预热（Three r182 WebGPU / TSL）。
 *
 * 背景（_logs/dsh-review/gracebase.log）：Edge 高画质 2304×1296 首次步行接近站姿 NPC，
 * 从远景 proxy 切到 full 的那一帧首次建全部材质管线，cost-freminet 在 37.5 m 卡 2219 ms、
 * 爱诺卡 1617 ms。LOD / 完整规格与动作都不动，只把「真实 model.mesh 的逐材质首建」
 * 拆到接近前的每一帧（每帧至多一个材质组，零图元）。
 *
 * 做法与 seatWarm 同源：
 *   · 站姿全员 ready 后接管每人真实的 model.mesh（原网格、原材质、原 Skeleton）；
 *   · 只对仍 proxy/hidden、从未升过 full 且在当前预热范围内的角色按距离稳定排序；
 *     范围按当前投影/满模阈值算：max(minRange=60 m, 满模对应距离 + lead=30 m)；
 *   · 每帧至多挂出一组：在 prepareRender 及其重置之后、PostFX 主 pass 之前，
 *     临时把几何的 groups 引用换成只含原 group 的单元素数组，drawRange.start =
 *     group.start / count = 0，并把网格暂搁到 scene 直接子级（避开 holder 隐藏）。
 *     r182 RenderObject.getDrawParameters() 交集是 0 个顶点，仍会走
 *     Pipelines.updateForRender 建好该材质的管线，但 drawIndexed(0, ...) 不产图元/像素；
 *     groups 只含目标组，所以别的材质不参与本帧，也不改任何原材质的 visible/属性。
 *     原分组数组与 drawRange 只换引用、不原地改元素；共享几何（exclusive=false）直接跳过。
 *   · 网格的全部直接子节点（影子 caster 等）暂隐、castShadow 暂关，避免任何旁路可见；
 *     下一帧最前 / 切换 / 异常 / 卸载时严格恢复父级与原 children 索引、矩阵、visible、
 *     frustumCulled、matrixAutoUpdate/castShadow、children 显隐、groups 引用与 drawRange。
 *
 * 站姿时原 seatWarm 的坐姿轻档预热保持原样独立运行；两者每帧各至多挂一个网格，
 * 本模块不读写 seatWarm 的任何状态。切换坐姿（stand=false）立即停用并恢复。
 * 这个模块只依赖 THREE 的类型（type-only import），可在 node --test 里直接跑。
 */
import type * as THREE from 'three/webgpu';
import type { NpcLodTier } from './NpcLod';

export interface NpcApproachThresholds {
    /** 预热范围下限（米）。 */
    minRange: number;
    /** 在满模对应距离前多少米开始预热。 */
    lead: number;
}

export const NPC_APPROACH_DEFAULTS: Readonly<NpcApproachThresholds> = Object.freeze({
    minRange: 60,
    lead: 30,
});

export type ApproachWarmReason =
    | 'off' | 'sit' | 'not-ready' | 'lod-off' | 'no-projection' | 'no-targets' | 'idle'
    | 'far' | 'done' | 'full' | 'shared' | 'warm' | 'failed';

export interface NpcApproachTarget {
    readonly id: string;
    readonly mesh: THREE.SkinnedMesh;
    /** 角色世界身高（米），用于按当前投影求满模对应距离。 */
    readonly height: number;
    /** 几何是否只被这一名角色使用；false 时绝不临时替换 geometry.groups。 */
    readonly exclusive?: boolean;
}

export interface NpcApproachEntry {
    readonly id: string;
    readonly tier: NpcLodTier;
    readonly dist: number;
}

export interface NpcApproachWarmView {
    /** `?npcapproach=0` / 条件不满足时为 false。 */
    enabled: boolean;
    /** 站姿阶段（`!sit`）。 */
    stand: boolean;
    /** 站姿全员加载完成（L.ready）。 */
    ready: boolean;
    /** 远端 LOD 是否开启；关闭时没有 proxy/hidden 可预热。 */
    lod?: boolean;
    /** 当前投影焦长（px）；非透视/不可用传 0（不预热）。 */
    focalPx: number;
    /** 满模档的投影像素阈值（proxy→full 上沿）与对应距离阈值。 */
    backPx: number;
    backDist: number;
    /** 当前各角色档位与相机中心距（来自本帧 LOD 结果）。 */
    entries: readonly NpcApproachEntry[];
}

export interface ApproachWarmCounters {
    enabled: boolean;
    flag: boolean;
    ready: boolean;
    targets: number;
    groups: number;
    /** 已完成（下一帧恢复并计入）的材质组数。 */
    warmed: number;
    /** 已挂出预热帧的累计次数（含当前帧）。 */
    frames: number;
    restores: number;
    failures: number;
    skipped: number;
    active: boolean;
    lastId: string | null;
    lastGroup: number;
    lastMaterialIndex: number;
    reason: ApproachWarmReason;
    /** 已升过 full（之后不再预热）的人数与已完成预热的人数。 */
    full: number;
    done: number;
}

export interface ApproachWarmRunner {
    setTargets(targets: readonly NpcApproachTarget[]): void;
    /** 每帧最前调用：严格恢复上一帧暂挂的网格与几何状态；幂等。 */
    restore(): void;
    /** 只读判断本帧是否有可预热的组（会记录 full 观察，不挂载、不计数 warmed）。 */
    wants(view: NpcApproachWarmView): boolean;
    /** prepareRender 及其重置之后、真实主 pass 之前调用：一帧至多挂出一组零图元预热。 */
    step(view: NpcApproachWarmView): boolean;
    /** 恢复并清空目标（切阶段、卸载、取消、回退）。 */
    clear(): void;
    counters(): ApproachWarmCounters;
}

/** 预热距离上限：至少 minRange，并在满模对应距离前 lead 米开始。 */
export function npcApproachRange(
    fullDist: number,
    t: NpcApproachThresholds = NPC_APPROACH_DEFAULTS,
): number {
    const lead = Number.isFinite(t.lead) ? Math.max(0, t.lead) : NPC_APPROACH_DEFAULTS.lead;
    const minRange = Number.isFinite(t.minRange) ? Math.max(0, t.minRange) : NPC_APPROACH_DEFAULTS.minRange;
    const fd = Number.isFinite(fullDist) ? Math.max(0, fullDist) : 0;
    return Math.max(minRange, fd + lead);
}

/** 按当前投影/满模阈值求「升到 full 的最远距离」（px 阈值距离与距离阈值取更远者）。 */
export function npcApproachFullDistance(
    height: number,
    focalPx: number,
    backPx: number,
    backDist: number,
): number {
    const h = Number.isFinite(height) ? Math.max(0, height) : 0;
    const f = Number.isFinite(focalPx) ? Math.max(0, focalPx) : 0;
    const px = Number.isFinite(backPx) && backPx > 0 ? backPx : 90;
    const d = Number.isFinite(backDist) ? Math.max(0, backDist) : 12;
    return Math.max(d, f > 0 ? h * f / px : 0);
}

type GeometryGroup = { start: number; count: number; materialIndex?: number };
type MaterialLike = THREE.Material;

interface GroupCandidate {
    group: GeometryGroup;
    groupIndex: number;
    materialIndex: number;
    material: MaterialLike;
}

interface TargetState {
    id: string;
    mesh: THREE.SkinnedMesh;
    height: number;
    exclusive: boolean;
    order: number;
    warmed: Set<MaterialLike>;
    totalGroups: number;
    everFull: boolean;
}

interface ArmedState {
    target: TargetState;
    candidate: GroupCandidate;
    parent: THREE.Object3D;
    childIndex: number;
    visible: boolean;
    frustumCulled: boolean;
    matrixAutoUpdate: boolean;
    matrixWorldNeedsUpdate: boolean;
    castShadow: boolean;
    matrix: THREE.Matrix4;
    matrixWorld: THREE.Matrix4;
    groups: GeometryGroup[];
    drawRangeStart: number;
    drawRangeCount: number;
    children: THREE.Object3D[];
    childVisible: boolean[];
}

function meshMaterials(mesh: THREE.SkinnedMesh): MaterialLike[] {
    const raw: unknown = mesh.material;
    if (Array.isArray(raw)) return raw.filter((m): m is MaterialLike => Boolean(m));
    return raw ? [raw as MaterialLike] : [];
}

function countTargetGroups(mesh: THREE.SkinnedMesh): number {
    const geometry = mesh.geometry;
    if (!geometry || !Array.isArray(geometry.groups)) return 0;
    const mats = meshMaterials(mesh);
    const seen = new Set<MaterialLike>();
    for (const group of geometry.groups) {
        if (!group || !(group.count > 0) || !Number.isFinite(group.start)) continue;
        const mat = mats[group.materialIndex ?? 0];
        if (!mat || mat.visible === false) continue;
        seen.add(mat);
    }
    return seen.size;
}

function firstPendingGroup(state: TargetState): GroupCandidate | null {
    const mesh = state.mesh;
    if (!mesh || mesh.parent == null) return null;
    const geometry = mesh.geometry;
    if (!geometry || !Array.isArray(geometry.groups)) return null;
    const mats = meshMaterials(mesh);
    for (let i = 0; i < geometry.groups.length; i++) {
        const group = geometry.groups[i];
        if (!group || !(group.count > 0) || !Number.isFinite(group.start)) continue;
        const materialIndex = group.materialIndex ?? 0;
        const material = mats[materialIndex];
        if (!material || material.visible === false) continue;
        if (state.warmed.has(material)) continue;
        return { group, groupIndex: i, materialIndex, material };
    }
    return null;
}

type Selection = { state: TargetState; candidate: GroupCandidate } | { reason: ApproachWarmReason };

export function createApproachWarmRunner(
    scene: THREE.Scene,
    options: { flag?: boolean; thresholds?: Partial<NpcApproachThresholds> } = {},
): ApproachWarmRunner {
    const flag = options.flag !== false;
    const thresholds: NpcApproachThresholds = {
        minRange: Number.isFinite(options.thresholds?.minRange)
            ? Math.max(0, options.thresholds!.minRange!) : NPC_APPROACH_DEFAULTS.minRange,
        lead: Number.isFinite(options.thresholds?.lead)
            ? Math.max(0, options.thresholds!.lead!) : NPC_APPROACH_DEFAULTS.lead,
    };
    const states: TargetState[] = [];
    const stateById = new Map<string, TargetState>();
    let armed: ArmedState | null = null;
    let warmed = 0, frames = 0, restores = 0, failures = 0, skipped = 0;
    let lastId: string | null = null;
    let lastGroup = -1;
    let lastMaterialIndex = -1;
    let lastReady = false;
    let reason: ApproachWarmReason = 'off';
    function gate(view: NpcApproachWarmView): ApproachWarmReason | null {
        if (view?.enabled !== true) return 'off';
        if (view.stand !== true) return 'sit';
        if (view.ready !== true) return 'not-ready';
        if (view.lod === false) return 'lod-off';
        if (!(Number.isFinite(view.focalPx) && view.focalPx > 0)) return 'no-projection';
        if (!states.length) return 'no-targets';
        if (!Array.isArray(view.entries) || view.entries.length === 0) return 'no-targets';
        return null;
    }

    function syncFull(view: NpcApproachWarmView): void {
        const entries = view.entries;
        if (!Array.isArray(entries)) return;
        for (const entry of entries) {
            if (!entry || entry.tier !== 'full') continue;
            const state = stateById.get(entry.id);
            if (state) state.everFull = true;
        }
    }

    function select(view: NpcApproachWarmView): Selection {
        let best: { state: TargetState; candidate: GroupCandidate; dist: number } | null = null;
        let far = false, shared = false;
        for (const entry of view.entries) {
            if (!entry) continue;
            const state = stateById.get(entry.id);
            if (!state || state.everFull || entry.tier === 'full') continue;
            const candidate = firstPendingGroup(state);
            if (!candidate) continue;
            if (state.exclusive !== true) {
                shared = true;
                continue;
            }
            const dist = entry.dist;
            if (!(Number.isFinite(dist) && dist > 0)) { far = true; continue; }
            const fullDist = npcApproachFullDistance(state.height, view.focalPx, view.backPx, view.backDist);
            const range = npcApproachRange(fullDist, thresholds);
            if (!(dist <= range)) { far = true; continue; }
            if (!best || dist < best.dist || (dist === best.dist && state.order < best.state.order)) {
                best = { state, candidate, dist };
            }
        }
        if (best) return { state: best.state, candidate: best.candidate };
        if (far) return { reason: 'far' };
        if (shared) return { reason: 'shared' };
        let fullCount = 0;
        for (const state of states) if (state.everFull) fullCount++;
        if (states.length > 0 && fullCount === states.length) return { reason: 'full' };
        return { reason: states.length > 0 ? 'done' : 'no-targets' };
    }

    function restoreSaved(a: ArmedState, countWarm: boolean): boolean {
        const mesh = a.target.mesh;
        try {
            const geometry = mesh.geometry;
            if (geometry) {
                geometry.groups = a.groups;
                geometry.drawRange.start = a.drawRangeStart;
                geometry.drawRange.count = a.drawRangeCount;
            }
            for (let i = 0; i < a.children.length; i++) {
                a.children[i].visible = a.childVisible[i];
            }
            mesh.castShadow = a.castShadow;
            mesh.visible = a.visible;
            mesh.frustumCulled = a.frustumCulled;
            mesh.matrixAutoUpdate = a.matrixAutoUpdate;
            mesh.matrix.copy(a.matrix);
            mesh.matrixWorld.copy(a.matrixWorld);
            mesh.matrixWorldNeedsUpdate = a.matrixWorldNeedsUpdate;
            mesh.removeFromParent();
            if (a.parent) {
                a.parent.add(mesh);
                const at = a.parent.children.indexOf(mesh);
                if (at >= 0 && at !== a.childIndex) {
                    a.parent.children.splice(at, 1);
                    const index = Math.max(0, Math.min(a.childIndex, a.parent.children.length));
                    a.parent.children.splice(index, 0, mesh);
                }
            }
            if (countWarm) {
                if (!a.target.warmed.has(a.candidate.material)) a.target.warmed.add(a.candidate.material);
                restores++;
                warmed++;
            }
            return true;
        } catch {
            failures++;
            return false;
        }
    }

    function restoreArmed(): void {
        const a = armed;
        if (!a) return;
        armed = null;
        restoreSaved(a, true);
    }

    function arm(state: TargetState, candidate: GroupCandidate): boolean {
        const mesh = state.mesh;
        const geometry = mesh.geometry;
        const parent = mesh.parent;
        if (!parent || parent === scene || !geometry || !Array.isArray(geometry.groups)) return false;
        if (parent.children.indexOf(mesh) < 0) return false;
        const children = mesh.children.slice();
        const childVisible = children.map((child) => child.visible);
        let saved: ArmedState | null = null;
        try {
            // 先完整快照，再动任何共享/场景状态；异常时可原样回滚。
            saved = {
                target: state,
                candidate,
                parent,
                childIndex: parent.children.indexOf(mesh),
                visible: mesh.visible,
                frustumCulled: mesh.frustumCulled,
                matrixAutoUpdate: mesh.matrixAutoUpdate,
                matrixWorldNeedsUpdate: mesh.matrixWorldNeedsUpdate,
                castShadow: mesh.castShadow,
                matrix: mesh.matrix.clone(),
                matrixWorld: mesh.matrixWorld.clone(),
                groups: geometry.groups,
                drawRangeStart: geometry.drawRange.start,
                drawRangeCount: geometry.drawRange.count,
                children,
                childVisible,
            };
            for (const child of children) child.visible = false;
            geometry.groups = [candidate.group];
            geometry.drawRange.start = candidate.group.start;
            geometry.drawRange.count = 0;
            mesh.castShadow = false;
            mesh.frustumCulled = false;
            mesh.visible = true;
            mesh.matrixAutoUpdate = false;
            scene.add(mesh);
            const world = saved.matrixWorld;
            try {
                const inv = scene.matrixWorld.clone().invert();
                mesh.matrix.copy(inv).multiply(world);
            } catch {
                // 场景矩阵不可用时退回世界矩阵口径，至少与 seatWarm 一致。
                mesh.matrix.copy(world);
            }
            mesh.matrixWorld.copy(world);
            mesh.matrixWorldNeedsUpdate = false;
            armed = saved;
            frames++;
            lastId = state.id;
            lastGroup = candidate.groupIndex;
            lastMaterialIndex = candidate.materialIndex;
            reason = 'warm';
            return true;
        } catch {
            if (saved) restoreSaved(saved, false);
            if (armed === saved) armed = null;
            return false;
        }
    }

    function setTargets(list: readonly NpcApproachTarget[]): void {
        restoreArmed();
        states.length = 0;
        stateById.clear();
        warmed = 0; frames = 0; restores = 0; failures = 0; skipped = 0;
        lastId = null; lastGroup = -1; lastMaterialIndex = -1;
        reason = 'idle';
        for (const target of list ?? []) {
            if (!target || !target.id || !target.mesh || stateById.has(target.id)) continue;
            const state: TargetState = {
                id: target.id,
                mesh: target.mesh,
                height: Number.isFinite(target.height) ? Math.max(0, target.height) : 0,
                exclusive: target.exclusive !== false,
                order: states.length,
                warmed: new Set(),
                totalGroups: countTargetGroups(target.mesh),
                everFull: false,
            };
            states.push(state);
            stateById.set(state.id, state);
        }
    }

    function wants(view: NpcApproachWarmView): boolean {
        lastReady = view?.ready === true;
        if (gate(view)) return false;
        syncFull(view);
        return 'state' in select(view);
    }

    function step(view: NpcApproachWarmView): boolean {
        if (armed) restoreArmed();
        lastReady = view?.ready === true;
        const denied = gate(view);
        if (denied) {
            reason = denied;
            skipped++;
            return false;
        }
        syncFull(view);
        const selection = select(view);
        if (!('state' in selection)) {
            reason = selection.reason;
            return false;
        }
        if (!arm(selection.state, selection.candidate)) {
            reason = 'failed';
            failures++;
            return false;
        }
        return true;
    }

    function clear(): void {
        restoreArmed();
        states.length = 0;
        stateById.clear();
        reason = 'off';
    }

    function counters(): ApproachWarmCounters {
        let fullCount = 0, doneCount = 0;
        for (const state of states) {
            if (state.everFull) { fullCount++; continue; }
            if (!firstPendingGroup(state)) doneCount++;
        }
        let groups = 0;
        for (const state of states) groups += state.totalGroups;
        return {
            enabled: true,
            flag,
            ready: lastReady,
            targets: states.length,
            groups,
            warmed,
            frames,
            restores,
            failures,
            skipped,
            active: armed !== null,
            lastId,
            lastGroup,
            lastMaterialIndex,
            reason,
            full: fullCount,
            done: doneCount,
        };
    }

    return { setTargets, restore: restoreArmed, wants, step, clear, counters };
}
