/**
 * seatTier —— 宴会坐姿「中景材质 LOD」的纯逻辑（不依赖 three / DOM，node --test 可直接跑）。
 *
 * 背景：高画质 party2 14 人距相机 7~12 m、投影 160~380 px 时已裁掉描边壳，
 * 每个 NPC 仍有几十个 MMD 材质组（共 765 draws / 53 fps）。这里不改几何代理，
 * 而是为同一份完整原型网格建一份轻量索引与材质：
 *   1. 距离滞回分档：full（原 MMD）↔ light（低变体材质）；
 *      仅 full 档且非焦点时参与；近于 restoreDist(4m) 恢复原 MMD，
 *      远于 lightDist(5m) 用轻材质，中间带保持上一档防抖。
 *   2. 按原 geometry groups 归并：diffuseMap 对象身份 + 渲染状态 + 柔和色调
 *      全部相同的组复用同一个 bucket（隐藏/描边/不写色/全透明组跳过）。
 *   3. 按 bucket 连续重排索引：只新建索引 BufferAttribute，顶点属性全部沿用
 *      原网格的 BufferAttribute（position/normal/uv/skinIndex/skinWeight…），
 *      这样 draw 数从「原材质组数」降到「bucket 数」。
 */

export type NpcSeatMaterialTier = 'full' | 'light';

export interface NpcSeatLodThresholds {
    /** light → full 的距离阈值（米，含）。 */
    restoreDist: number;
    /** full → light 的距离阈值（米，含）。 */
    lightDist: number;
}

export const NPC_SEAT_LOD_DEFAULTS: Readonly<NpcSeatLodThresholds> = Object.freeze({
    restoreDist: 4,
    lightDist: 5,
});

export interface NpcSeatLodView {
    /** 相机到角色中心的距离（米，与 __npc.lod() 的 dist 同口径）。 */
    dist: number;
    /** 当前互动/对话/任务焦点：永远恢复原 MMD。 */
    focus?: boolean;
    /** false 时永远 full（`?npcseatlod=0` / 非 sit / 非 full 档）。 */
    enabled?: boolean;
}

/**
 * 材质 LOD 状态机（纯函数）。`previous === undefined` 视为初始 full。
 * 非法距离回退 full（不隐藏原 MMD）；滞回带 (restoreDist, lightDist)
 * 内保持上一档，走过边界不来回翻。
 */
export function resolveNpcSeatMaterialTier(
    previous: NpcSeatMaterialTier | undefined,
    view: NpcSeatLodView,
    t: NpcSeatLodThresholds = NPC_SEAT_LOD_DEFAULTS,
): NpcSeatMaterialTier {
    if (view.enabled === false || view.focus === true) return 'full';
    if (typeof view.dist !== 'number' || !Number.isFinite(view.dist)) return 'full';
    const dist = Math.max(0, view.dist);
    const lightDist = Number.isFinite(t.lightDist) ? Math.max(0, t.lightDist) : NPC_SEAT_LOD_DEFAULTS.lightDist;
    const restoreRaw = Number.isFinite(t.restoreDist) ? Math.max(0, t.restoreDist) : NPC_SEAT_LOD_DEFAULTS.restoreDist;
    const restoreDist = Math.min(restoreRaw, lightDist);
    if (previous === 'light') return dist <= restoreDist ? 'full' : 'light';
    return dist >= lightDist ? 'light' : 'full';
}

/* ── light → 非焦点近景 full 的短稳定门槛 ───────────────────────────────────
 * 直跳宴会时相机快速扫过 4m 内的角色，如果立刻切回原 MMD 会一次性编译全部
 * 复杂材质（实测 360° 预检最长 9.8s）。这里要求「相机稳定或慢速移动」持续
 * 约 0.18s 才恢复；焦点（对话/任务/互动）仍立即恢复，不等稳定。 */
export const NPC_SEAT_RESTORE_DEFAULTS = Object.freeze({
    /** 连续稳定多少秒后 light → full（非焦点近景）。 */
    hold: 0.18,
    /** 单帧最多计入的稳定时长：单次长帧（卡顿/切后台）不会独自凑满 0.18s。 */
    maxStep: 0.05,
    /** 视为「慢速正常行走」的相机世界位移速度上限（m/s，步行约 3.26 m/s）。 */
    maxMoveSpeed: 4.5,
    /** 视为「慢速/停稳」的相机朝向变化速度上限（rad/s）。 */
    maxTurnSpeed: 1.5,
});

export interface NpcSeatRestoreThresholds {
    hold: number;
    maxStep: number;
    maxMoveSpeed: number;
    maxTurnSpeed: number;
}

export interface NpcSeatRestoreView {
    /** 该角色处于 light 档、full 档可见、非焦点，且 dist <= restoreDist。 */
    near: boolean;
    /** 焦点：立即恢复原 MMD，不等稳定。 */
    focus?: boolean;
    /** false：立即恢复原 MMD（禁用/非 sit 等回退）。 */
    enabled?: boolean;
    /** 与上一帧相机采样相比的位置变化（米）。 */
    move?: number;
    /** 与上一帧相机采样相比的朝向变化（弧度）。 */
    turn?: number;
    /** 与上一帧的间隔（秒）；首帧/冻结为 0。 */
    dt?: number;
}

export interface NpcSeatRestoreGate {
    /** 本帧是否允许 light → full。 */
    restore: boolean;
    /** 焦点/禁用：调用方应立刻恢复而不是等待稳定。 */
    immediate: boolean;
    /** 更新后的稳定累计秒数（供下次调用与探针）。 */
    hold: number;
    /** 本帧相机是否因快速移动/转动被判为不稳定。 */
    movingFast: boolean;
}

/**
 * 恢复门槛纯函数。规则：
 *   · focus / enabled=false / near=false ⇒ 不累计（immediate 仅焦点/禁用为真）；
 *   · 相机位移速度 > maxMoveSpeed 或朝向角速度 > maxTurnSpeed ⇒ 判不稳定、清零；
 *   · 稳定帧累计 min(dt, maxStep)，达到 hold 才 restore=true；
 *     ⇒ 单次长帧最多加 maxStep(0.05s) < hold(0.18s)，不会误触发。
 */
export function stepNpcSeatRestoreGate(
    previousHold: number,
    view: NpcSeatRestoreView,
    t: NpcSeatRestoreThresholds = NPC_SEAT_RESTORE_DEFAULTS,
): NpcSeatRestoreGate {
    if (view.enabled === false || view.focus === true) {
        return { restore: true, immediate: true, hold: 0, movingFast: false };
    }
    if (view.near !== true) return { restore: false, immediate: false, hold: 0, movingFast: false };
    const holdTarget = Number.isFinite(t.hold) && t.hold > 0 ? t.hold : NPC_SEAT_RESTORE_DEFAULTS.hold;
    const maxStepRaw = Number.isFinite(t.maxStep) && t.maxStep > 0 ? t.maxStep : NPC_SEAT_RESTORE_DEFAULTS.maxStep;
    const maxStep = Math.min(maxStepRaw, holdTarget);
    const maxMove = Number.isFinite(t.maxMoveSpeed) ? Math.max(0, t.maxMoveSpeed) : NPC_SEAT_RESTORE_DEFAULTS.maxMoveSpeed;
    const maxTurn = Number.isFinite(t.maxTurnSpeed) ? Math.max(0, t.maxTurnSpeed) : NPC_SEAT_RESTORE_DEFAULTS.maxTurnSpeed;
    const dtRaw = typeof view.dt === 'number' && Number.isFinite(view.dt) && view.dt > 0 ? view.dt : 0;
    const credited = Math.min(dtRaw, maxStep);
    const speedDt = Math.max(dtRaw, 1 / 240);
    const move = typeof view.move === 'number' && Number.isFinite(view.move) ? Math.max(0, view.move) : 0;
    const turn = typeof view.turn === 'number' && Number.isFinite(view.turn) ? Math.max(0, view.turn) : 0;
    const movingFast = move / speedDt > maxMove || turn / speedDt > maxTurn;
    const prev = Number.isFinite(previousHold) && previousHold > 0 ? previousHold : 0;
    const hold = movingFast ? 0 : Math.min(holdTarget, prev + credited);
    return { restore: !movingFast && hold >= holdTarget, immediate: false, hold, movingFast };
}

export type SeatVec3 = [number, number, number];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => clamp(v, 0, 1);

function readTriplet(value: unknown, fallback: readonly [number, number, number]): SeatVec3 {
    const v = Array.isArray(value) || ArrayBuffer.isView(value as ArrayBufferView)
        ? (value as ArrayLike<number>) : null;
    const out: SeatVec3 = [fallback[0], fallback[1], fallback[2]];
    if (!v || v.length < 3) return out;
    for (let i = 0; i < 3; i++) {
        const n = Number(v[i]);
        if (Number.isFinite(n)) out[i] = clamp01(n);
    }
    return out;
}

/**
 * 低变体材质的柔和冷暖色调（线性乘数，通道均在 [0.62, 1]）：
 * 取原 MMD 材质 diffuse/ambient 的色相方向（最高通道归一）并抬到可读亮度带，
 * 再叠一点随色相方向变化的暖/冷偏移。贴图颜色仍然是主色，这里只防止
 * 夜景下全黑、同时避免无贴图材质纯白爆掉。
 */
export function seatSoftTint(diffuse: unknown, ambient: unknown): SeatVec3 {
    const d = readTriplet(diffuse, [0.82, 0.82, 0.82]);
    const a = readTriplet(ambient, [0.35, 0.35, 0.35]);
    const combined: SeatVec3 = [
        0.7 * d[0] + 0.3 * a[0],
        0.7 * d[1] + 0.3 * a[1],
        0.7 * d[2] + 0.3 * a[2],
    ];
    const ref = Math.max(combined[0], combined[1], combined[2], 1e-6);
    const lum = clamp01(0.2126 * combined[0] + 0.7152 * combined[1] + 0.0722 * combined[2]);
    const gain = 0.82 + 0.18 * lum;
    const warmth = clamp((d[0] - d[2]) * 0.03, -0.03, 0.03);
    const raw: SeatVec3 = [
        (0.55 + 0.45 * (combined[0] / ref)) * gain + warmth,
        (0.55 + 0.45 * (combined[1] / ref)) * gain,
        (0.55 + 0.45 * (combined[2] / ref)) * gain - warmth,
    ];
    return [clamp(raw[0], 0.62, 1), clamp(raw[1], 0.62, 1), clamp(raw[2], 0.62, 1)];
}

export interface SeatLodGroup {
    start: number;
    count: number;
    materialIndex?: number;
}

/** 从原渲染材质抽取的、影响「能否合并 / 怎么画」的全部字段。 */
export interface SeatSourceMaterial {
    index: number;
    visible: boolean;
    /** userData.mmdTslOutlineMaterial（额外描边壳层）：轻量网格一律跳过。 */
    outline: boolean;
    colorWrite: boolean;
    /** diffuse 贴图对象本身（userData.mmdTslTextureReferences.diffuseMap 或 map），按对象身份比较。 */
    map: object | null;
    transparent: boolean;
    blending: number;
    alphaTest: number;
    opacity: number;
    side: number;
    depthWrite: boolean;
    depthTest: boolean;
    forceSinglePass: boolean;
    charLayer: number;
    tint: SeatVec3;
}

export interface SeatLodRange {
    start: number;
    count: number;
}

/** 合并后的一个材质桶：同一 diffuseMap + 同一渲染状态 + 同一色调 = 一次 draw。 */
export interface SeatLodBucket {
    key: string;
    map: object | null;
    state: {
        transparent: boolean;
        blending: number;
        alphaTest: number;
        opacity: number;
        side: number;
        depthWrite: boolean;
        depthTest: boolean;
        forceSinglePass: boolean;
        charLayer: number;
    };
    tint: SeatVec3;
    ranges: SeatLodRange[];
    count: number;
    sourceMaterials: number[];
}

export interface SeatLodPlan {
    buckets: SeatLodBucket[];
    totalCount: number;
    sourceGroups: number;
    skippedGroups: number;
}

const quant = (v: number, scale: number) => (Number.isFinite(v) ? Math.round(v * scale) / scale : 0);

/** 保留组：可见、非描边、写色、非全透明；其余视为隐藏材质跳过。 */
export function seatMaterialUsable(m: SeatSourceMaterial | null | undefined): m is SeatSourceMaterial {
    if (!m) return false;
    if (m.visible === false || m.outline === true || m.colorWrite === false) return false;
    if (!(m.opacity > 0)) return false;
    return true;
}

/**
 * 把原 geometry groups 规划成若干材质桶（纯函数）。
 * ⚠️ 色调也进 key：相同贴图但原 diffuse/ambient 不同的材质不能合并，否则丢原颜色。
 */
export function planSeatMaterialLod(
    groups: readonly SeatLodGroup[],
    materials: readonly (SeatSourceMaterial | null | undefined)[],
): SeatLodPlan {
    const byIndex = new Map<number, SeatSourceMaterial>();
    for (const m of materials) {
        if (m && Number.isFinite(m.index)) byIndex.set(m.index, m);
    }
    const mapIds = new Map<object, number>();
    let nextMapId = 1;
    const buckets: SeatLodBucket[] = [];
    const bucketByKey = new Map<string, SeatLodBucket>();
    let totalCount = 0;
    let skippedGroups = 0;

    for (const g of groups) {
        if (!g || !Number.isFinite(g.start) || !Number.isFinite(g.count)) { skippedGroups++; continue; }
        const start = Math.trunc(g.start);
        const count = Math.trunc(g.count);
        if (start < 0 || count <= 0) { skippedGroups++; continue; }
        const m = byIndex.get(Math.trunc(g.materialIndex ?? 0));
        if (!seatMaterialUsable(m)) { skippedGroups++; continue; }

        let mapId = 0;
        if (m.map) {
            const known = mapIds.get(m.map);
            if (known === undefined) { mapId = nextMapId++; mapIds.set(m.map, mapId); }
            else mapId = known;
        }
        const tintKey = m.tint.map((v) => quant(v, 1000)).join(',');
        const stateKey = [
            m.transparent ? 't' : 'o',
            quant(m.blending, 1),
            quant(m.alphaTest, 10000),
            quant(m.opacity, 1000),
            quant(m.side, 1),
            m.depthWrite ? 'dw1' : 'dw0',
            m.depthTest ? 'dt1' : 'dt0',
            m.forceSinglePass ? 'sp1' : 'sp0',
            quant(m.charLayer, 1),
            tintKey,
        ].join('|');
        const key = `m${mapId}|${stateKey}`;
        let bucket = bucketByKey.get(key);
        if (!bucket) {
            bucket = {
                key,
                map: m.map,
                state: {
                    transparent: m.transparent,
                    blending: m.blending,
                    alphaTest: m.alphaTest,
                    opacity: m.opacity,
                    side: m.side,
                    depthWrite: m.depthWrite,
                    depthTest: m.depthTest,
                    forceSinglePass: m.forceSinglePass,
                    charLayer: m.charLayer,
                },
                tint: [m.tint[0], m.tint[1], m.tint[2]],
                ranges: [],
                count: 0,
                sourceMaterials: [],
            };
            bucketByKey.set(key, bucket);
            buckets.push(bucket);
        }
        bucket.ranges.push({ start, count });
        bucket.count += count;
        if (bucket.sourceMaterials.indexOf(m.index) < 0) bucket.sourceMaterials.push(m.index);
        totalCount += count;
    }

    return { buckets, totalCount, sourceGroups: groups.length, skippedGroups };
}

/**
 * 按 bucket 顺序生成新索引（bucket 内保持原 group/顶点顺序）。
 * 只复制索引，不复制顶点属性；16/32 位按顶点数选择。
 */
export function buildSeatLodIndex(
    plan: SeatLodPlan,
    readSourceIndex: (offset: number) => number,
    vertexCount: number,
): { index: Uint16Array | Uint32Array; groups: SeatLodGroup[] } {
    const wide = !(Number.isFinite(vertexCount) && vertexCount > 0 && vertexCount <= 65535);
    const total = Math.max(0, Math.trunc(plan.totalCount));
    const index = wide ? new Uint32Array(total) : new Uint16Array(total);
    const groups: SeatLodGroup[] = [];
    let cursor = 0;
    for (let b = 0; b < plan.buckets.length; b++) {
        const bucket = plan.buckets[b];
        const groupStart = cursor;
        for (const r of bucket.ranges) {
            for (let k = 0; k < r.count; k++) {
                const v = readSourceIndex(r.start + k);
                index[cursor++] = v;
            }
        }
        if (cursor > groupStart) {
            groups.push({ start: groupStart, count: cursor - groupStart, materialIndex: b });
        }
    }
    return { index, groups };
}
