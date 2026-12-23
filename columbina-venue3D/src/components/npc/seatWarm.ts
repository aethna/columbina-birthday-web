/**
 * seatWarm —— 站姿阶段「坐姿轻档材质」的渐进预热（Three r182 WebGPU / TSL）。
 *
 * 背景（性能 P1 真实流程）：委托阶段 14 人都是站姿原 MMD；入席换桌后 14 人全是
 * proxy，回场走到中距（full 档 → light 档）时，14 个轻档材质（每人的若干 bucket）
 * 在同一帧里首次建管线，实测 13.4 s 走路里有 12 帧 > 50 ms、最长 708 ms。
 *
 * 做法：把 `createSeatLodRig` 提前到站姿加载完成时建好（缓存在共享会话里，坐姿
 * 直接复用同一个 rig / Skeleton hook），并在委托阶段（`delivered < 11`，不与宴会
 * 道具预热抢时）利用 **主场景的真实渲染管线** 预热轻档材质：
 *   · 每帧至多 1 个 bucket；
 *   · 复用原来那个轻量 SkinnedMesh（同一个 geometry / 材质数组 / Skeleton），不新
 *     建材质、不调用 `compileAsync`（副场景与后处理 renderTarget 的管线缓存键不同）；
 *   · 把该 mesh 临时挂到 scene 直接子级（避免站姿 holder 被 proxy/hidden 隐藏或
 *     父级缩放影响），`frustumCulled = false`，`geometry.drawRange` 收成
 *     `{ start: <该 bucket 的 group.start>, count: 0 }`，只让当前 bucket 的材质
 *     `visible = true`。
 *     r182 的 `Renderer._renderObjectDirect` 会先走 `Nodes/Geometries/Bindings/
 *     Pipelines.updateForRender` 建好管线再 `backend.draw`；`RenderObject.
 *     getDrawParameters()` 对 `drawRange.count === 0` 返回 `vertexCount = 0`
 *     （不是 null），WebGPU 的 `drawIndexed(0, ...)` 不产生任何图元/像素，`info`
 *     里 triangles 加 0。
 *   · 下一帧开头（或清理/取消/回退时）先隐藏、恢复 drawRange / 材质 visible /
 *     frustumCulled / 局部矩阵 / matrixAutoUpdate 并挂回原父级；站姿原 MMD 的
 *     姿态、显隐、贴图、共用骨骼一概不碰。
 *
 * 只在「站姿 + 全员 ready + 常规 NPC 共享会话 + 坐姿 LOD 开启 + 预热开关开」
 * 时由 NpcCrowd 创建；优先在静止阅读对话时预热，跑动/快速转镜帧不预热。
 * 这个模块只依赖 THREE 的类型（type-only import），可在 node --test 里直接跑。
 */
import type * as THREE from 'three/webgpu';

export interface NpcSeatWarmThresholds {
    /** 仅 `delivered.length < maxDeliveredExclusive` 时跑（宴会道具预热从 >= 11 开始）。 */
    maxDeliveredExclusive: number;
    /** 超过这个相机线速度/角速度就跳过本帧（跑动/快速转镜）。 */
    fastMoveSpeed: number;
    fastTurnSpeed: number;
    /** 非阅读对话时，只有相机几乎静止才允许预热。 */
    idleMoveSpeed: number;
    idleTurnSpeed: number;
}

export const NPC_SEAT_WARM_DEFAULTS: Readonly<NpcSeatWarmThresholds> = Object.freeze({
    maxDeliveredExclusive: 11,
    fastMoveSpeed: 0.6,
    fastTurnSpeed: 0.35,
    idleMoveSpeed: 0.12,
    idleTurnSpeed: 0.08,
});

export type SeatWarmReason =
    | 'off' | 'sit' | 'not-ready' | 'late' | 'moving'
    | 'reading' | 'idle' | 'no-targets' | 'done';

export interface NpcSeatWarmView {
    /** 预热开关（`?npcseatwarm=0` 或非共享会话/未开 LOD 时为 false）。 */
    enabled: boolean;
    /** 站姿阶段（`!sit`）。 */
    stand: boolean;
    /** 站姿全员加载完成（L.ready）。 */
    ready: boolean;
    /** 已交付委托数。 */
    delivered: number;
    /** 阅读对话中（`useGameStore2.getState().dialog != null`）。 */
    dialog: boolean;
    /** 与上一帧相机采样的间隔（秒）；首帧为 0。 */
    dt: number;
    /** 与上一帧相机采样的位移（米）。 */
    move: number;
    /** 与上一帧相机采样的朝向变化（弧度）。 */
    turn: number;
}

export interface NpcSeatWarmDecision {
    allow: boolean;
    reason: SeatWarmReason;
}

/**
 * 纯函数门控：何时允许预热。
 *   · 未开启 / 非站姿 / 未 ready / delivered 已 >= 11 ⇒ 不预热；
 *   · 首帧或相机速度超过 fast 阈值 ⇒ 不预热（不挤占跑动/快速转镜帧）；
 *   · 阅读对话中（且相机不快）⇒ 立即预热（最高优先级）；
 *   · 否则仅在几乎静止时预热（尽早开始，但不打断连续移动）。
 */
export function decideSeatWarm(
    view: NpcSeatWarmView,
    t: NpcSeatWarmThresholds = NPC_SEAT_WARM_DEFAULTS,
): NpcSeatWarmDecision {
    if (view.enabled !== true) return { allow: false, reason: 'off' };
    if (view.stand !== true) return { allow: false, reason: 'sit' };
    if (view.ready !== true) return { allow: false, reason: 'not-ready' };
    const delivered = typeof view.delivered === 'number' && Number.isFinite(view.delivered)
        ? Math.max(0, view.delivered) : NaN;
    const limit = Number.isFinite(t.maxDeliveredExclusive) ? t.maxDeliveredExclusive : NPC_SEAT_WARM_DEFAULTS.maxDeliveredExclusive;
    if (!(delivered < limit)) return { allow: false, reason: 'late' };
    const dt = typeof view.dt === 'number' && Number.isFinite(view.dt) && view.dt > 0 ? view.dt : 0;
    if (!(dt > 0)) return { allow: false, reason: 'moving' };
    const move = typeof view.move === 'number' && Number.isFinite(view.move) && view.move > 0 ? view.move : 0;
    const turn = typeof view.turn === 'number' && Number.isFinite(view.turn) && view.turn > 0 ? view.turn : 0;
    const moveSpeed = move / dt;
    const turnSpeed = turn / dt;
    const fastMove = Number.isFinite(t.fastMoveSpeed) ? Math.max(0, t.fastMoveSpeed) : NPC_SEAT_WARM_DEFAULTS.fastMoveSpeed;
    const fastTurn = Number.isFinite(t.fastTurnSpeed) ? Math.max(0, t.fastTurnSpeed) : NPC_SEAT_WARM_DEFAULTS.fastTurnSpeed;
    if (moveSpeed > fastMove || turnSpeed > fastTurn) return { allow: false, reason: 'moving' };
    if (view.dialog === true) return { allow: true, reason: 'reading' };
    const idleMove = Number.isFinite(t.idleMoveSpeed) ? Math.max(0, t.idleMoveSpeed) : NPC_SEAT_WARM_DEFAULTS.idleMoveSpeed;
    const idleTurn = Number.isFinite(t.idleTurnSpeed) ? Math.max(0, t.idleTurnSpeed) : NPC_SEAT_WARM_DEFAULTS.idleTurnSpeed;
    if (moveSpeed <= idleMove && turnSpeed <= idleTurn) return { allow: true, reason: 'idle' };
    return { allow: false, reason: 'moving' };
}

/** 与 SeatedLod.SeatLodRig 结构兼容（只读视图，方便单测直接传入真 rig）。 */
export interface SeatWarmRig {
    readonly mesh: THREE.SkinnedMesh;
    readonly original: THREE.SkinnedMesh;
    readonly bucketCount: number;
    readonly bucketMaterials: THREE.Material[];
    sync(): void;
}

export interface SeatWarmTarget {
    readonly id: string;
    readonly rig: SeatWarmRig;
}

export interface SeatWarmCounters {
    /** 预热器是否存在（共享会话 + 站姿 LOD + 开关全开）。 */
    enabled: boolean;
    /** URL 开关 `?npcseatwarm` 是否允许（1 = 开）。 */
    flag: boolean;
    /** 参与预热的角色数与桶总数。 */
    rigs: number;
    buckets: number;
    /** 已完成「零图元预热帧」并恢复的桶数。 */
    warmed: number;
    /** 已挂出预热帧的累计次数（含当前帧）。 */
    frames: number;
    restores: number;
    failures: number;
    /** 因跑动/快速转镜等门控跳过的帧数。 */
    skipped: number;
    /** 当前帧是否有桶暂挂（等待渲染后下一帧/清理时恢复）。 */
    active: boolean;
    lastId: string | null;
    lastBucket: number;
    reason: SeatWarmReason;
}

export interface SeatWarmRunner {
    setTargets(targets: readonly SeatWarmTarget[]): void;
    /** 每帧调用一次：先恢复上一帧暂挂状态，再按门控挂出下一个桶；返回本帧是否预热。 */
    step(view: NpcSeatWarmView): boolean;
    /** 立即恢复暂挂状态（不丢进度）。 */
    restore(): void;
    /** 恢复并清空目标/进度（切阶段、卸载、取消、回退）。 */
    clear(): void;
    isArmed(): boolean;
    counters(): SeatWarmCounters;
}

interface ArmedBucket {
    rig: SeatWarmRig;
    bucket: number;
    parent: THREE.Object3D | null;
    visible: boolean;
    frustumCulled: boolean;
    matrixAutoUpdate: boolean;
    drawRangeStart: number;
    drawRangeCount: number;
    materialVisible: boolean[];
    matrix: THREE.Matrix4;
}

interface BucketPair {
    id: string;
    rig: SeatWarmRig;
    bucket: number;
}

/** 与 r182 RenderObject.getDrawParameters 同样的交集口径，便于单测直接断言「零图元」。
 *  返回 null 表示 r182 会直接跳过 draw（count < 0 或 Infinity），否则返回顶点数。 */
export function seatWarmDrawCount(
    drawRange: { start: number; count: number },
    group: { start: number; count: number } | null,
): number | null {
    let first = Math.max(0, drawRange.start);
    let last = drawRange.start + drawRange.count;
    if (group) {
        first = Math.max(first, group.start);
        last = Math.min(last, group.start + group.count);
    }
    if (!Number.isFinite(last) || last - first < 0) return null;
    return last - first;
}

export function createSeatWarmRunner(
    scene: THREE.Scene,
    options: { flag?: boolean } = {},
): SeatWarmRunner {
    const targets: SeatWarmTarget[] = [];
    let pairs: BucketPair[] = [];
    let cursor = 0;
    let armed: ArmedBucket | null = null;
    let warmed = 0;
    let frames = 0;
    let restores = 0;
    let failures = 0;
    let skipped = 0;
    let lastId: string | null = null;
    let lastBucket = -1;
    let reason: SeatWarmReason = 'off';
    const flag = options.flag !== false;

    function restoreArmed(): void {
        const a = armed;
        if (!a) return;
        armed = null;
        const { rig } = a;
        const mesh = rig.mesh;
        try {
            mesh.visible = false;
            const geometry = mesh.geometry;
            geometry.drawRange.start = a.drawRangeStart;
            geometry.drawRange.count = a.drawRangeCount;
            const mats = rig.bucketMaterials;
            for (let i = 0; i < mats.length; i++) {
                mats[i].visible = i < a.materialVisible.length ? a.materialVisible[i] : true;
            }
            mesh.frustumCulled = a.frustumCulled;
            mesh.matrixAutoUpdate = a.matrixAutoUpdate;
            mesh.matrix.copy(a.matrix);
            if (a.parent) a.parent.add(mesh);
            else mesh.removeFromParent();
            rig.sync();
            if (typeof a.visible === 'boolean') mesh.visible = a.visible;
            mesh.frustumCulled = a.frustumCulled;
            mesh.matrixAutoUpdate = a.matrixAutoUpdate;
            restores++;
            warmed++;
        } catch {
            failures++;
        }
    }

    function findGroup(rig: SeatWarmRig, bucket: number): { start: number; count: number } | null {
        const groups = rig.mesh.geometry?.groups ?? [];
        for (const g of groups) {
            if ((g.materialIndex ?? 0) === bucket && g && Number.isFinite(g.start) && g.count > 0) {
                return { start: g.start, count: g.count };
            }
        }
        return null;
    }

    function arm(next: BucketPair): boolean {
        const rig = next.rig;
        const mesh = rig?.mesh;
        const original = rig?.original;
        if (!mesh || !original || !rig.sync || mesh.parent == null || !mesh.geometry) return false;
        if (!(rig.bucketCount > next.bucket) || !Array.isArray(rig.bucketMaterials)) return false;
        if (rig.bucketMaterials.length < rig.bucketCount) return false;
        // 轻量索引已释放（rig 被 dispose）则不再预热。
        if (mesh.geometry.index == null) return false;
        const group = findGroup(rig, next.bucket);
        if (!group) return false;
        if (!Number.isFinite(group.start) || typeof mesh.matrix?.clone !== 'function') return false;
        let saved: ArmedBucket | null = null;
        try {
            // 先与站姿原网格对齐局部矩阵/图层/层级，再保存可恢复状态。
            rig.sync();
            const geometry = mesh.geometry;
            const mats = rig.bucketMaterials;
            saved = {
                rig,
                bucket: next.bucket,
                parent: mesh.parent,
                visible: mesh.visible,
                frustumCulled: mesh.frustumCulled,
                matrixAutoUpdate: mesh.matrixAutoUpdate,
                drawRangeStart: geometry.drawRange.start,
                drawRangeCount: geometry.drawRange.count,
                materialVisible: mats.map((m) => m.visible !== false),
                matrix: mesh.matrix.clone(),
            };

            // drawRange.start = 该 bucket 的 group.start、count = 0：
            // drawParams 交集仍是 0 个顶点（顶点数 0 时 r182 仍会建管线，但 draw 不产出图元）。
            geometry.drawRange.start = group.start;
            geometry.drawRange.count = 0;
            for (let i = 0; i < mats.length; i++) mats[i].visible = i === next.bucket;
            mesh.frustumCulled = false;
            mesh.visible = true;
            mesh.matrixAutoUpdate = false;

            // 暂挂为 scene 直接子级：站姿 holder 即使被 proxy/hidden 隐藏或换位也不妨碍预热。
            scene.add(mesh);
            mesh.matrix.copy(scene.matrixWorld).invert().multiply(original.matrixWorld);
            mesh.matrixWorld.copy(original.matrixWorld);
            mesh.matrixWorldNeedsUpdate = false;
            armed = saved;
            return true;
        } catch {
            // 中途失败也要尽量把状态恢复干净，不留半挂载的网格。
            try {
                if (saved) {
                    const geometry = mesh.geometry;
                    geometry.drawRange.start = saved.drawRangeStart;
                    geometry.drawRange.count = saved.drawRangeCount;
                    const mats = rig.bucketMaterials;
                    for (let i = 0; i < mats.length; i++) {
                        mats[i].visible = i < saved.materialVisible.length ? saved.materialVisible[i] : true;
                    }
                    mesh.frustumCulled = saved.frustumCulled;
                    mesh.matrixAutoUpdate = saved.matrixAutoUpdate;
                    if (saved.parent) saved.parent.add(mesh);
                    else mesh.removeFromParent();
                    rig.sync();
                    mesh.visible = saved.visible;
                } else {
                    mesh.visible = false;
                    mesh.removeFromParent();
                }
            } catch { /* ignore */ }
            if (armed && armed.rig === rig) armed = null;
            return false;
        }
    }

    function setTargets(list: readonly SeatWarmTarget[]): void {
        restoreArmed();
        targets.length = 0;
        pairs = [];
        cursor = 0;
        warmed = 0;
        frames = 0;
        restores = 0;
        failures = 0;
        skipped = 0;
        lastId = null;
        lastBucket = -1;
        reason = 'idle';
        for (const t of list ?? []) {
            if (t && t.rig && typeof t.rig.bucketCount === 'number' && t.rig.bucketCount > 0) targets.push(t);
        }
        let maxBuckets = 0;
        for (const t of targets) maxBuckets = Math.max(maxBuckets, Math.floor(t.rig.bucketCount));
        // 轮转：先给每个人预热第 0 个桶，再第 1 个……避免总是同一个人先齐。
        for (let b = 0; b < maxBuckets; b++) {
            for (const t of targets) {
                if (b < t.rig.bucketCount) pairs.push({ id: t.id, rig: t.rig, bucket: b });
            }
        }
    }

    function step(view: NpcSeatWarmView): boolean {
        if (armed) restoreArmed();
        if (!pairs.length || cursor >= pairs.length) {
            reason = pairs.length ? 'done' : 'no-targets';
            return false;
        }
        const decision = decideSeatWarm(view);
        if (!decision.allow) {
            reason = decision.reason;
            skipped++;
            return false;
        }
        let attempts = 0;
        while (cursor < pairs.length && attempts < pairs.length) {
            const next = pairs[cursor++];
            attempts++;
            if (arm(next)) {
                frames++;
                lastId = next.id;
                lastBucket = next.bucket;
                reason = decision.reason;
                return true;
            }
            failures++;
        }
        reason = 'done';
        return false;
    }

    function restore(): void {
        restoreArmed();
    }

    function clear(): void {
        restoreArmed();
        targets.length = 0;
        pairs = [];
        cursor = 0;
        reason = 'off';
    }

    return {
        setTargets,
        step,
        restore,
        clear,
        isArmed: () => armed !== null,
        counters: () => ({
            enabled: true,
            flag,
            rigs: targets.length,
            buckets: pairs.length,
            warmed,
            frames,
            restores,
            failures,
            skipped,
            active: armed !== null,
            lastId,
            lastBucket,
            reason,
        }),
    };
}
