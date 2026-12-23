/**
 * banquetWarm.ts —— 宴会桌道具的「首绘预热」：零图元 draw + 真实主渲染管线。
 *
 * 诊断（P1）：真实流程里最后委托交付时距离宴会约 45 min，NPC 14 人 228 ms 已挂完，
 * 但桌上摆设（GLB 材质 / 贴图）首次出图最长 2380 ms —— 全部集中到 `visible=true`
 * 的第一帧。这里把这段时间摊到已有 `nearFeast`（已交 11 项后提前准备桌）那一段：
 * 桌子已加载、合批完成，但整组 `visible=false`。每帧最多挑 **1 个**静态 Mesh：
 *   · `scene.attach(mesh)` 临时挂到主 scene（保留世界变换，不改组内其他东西）；
 *   · `frustumCulled = false`，保证它进入主渲染列表；
 *   · `geometry.setDrawRange(0, 0)`，`r182 Renderer._renderObjectDirect()` 会先
 *     走 `_nodes.updateBefore` / `updateForRender` / `_pipelines.updateForRender`
 *     再 `backend.draw()`；draw 的 count=0，管线/绑定/贴图就位但一个像素都不出。
 *   下一帧（或阶段切换 / 卸载 / 关闭开关）里立刻完整还原：父子关系与原始
 *   children 下标、本地 position/quaternion/scale、visible、frustumCulled、
 *   geometry.drawRange。不调用 `compileAsync()`（副场景 target 与主渲染不一致，
 *   实测失败）。
 *
 * 安全边界：
 *   · 只认 `root` 子树内「当 root 可见时也会被画出来的」静态 Mesh（跳过
 *     SkinnedMesh / morph / BatchedMesh / 材质数组 / 无 position / 已 drawRange=0）；
 *   · **严格排除与 root 之外共享的几何**：scene 里 root 之外任何对象（含隐藏）
 *     引用同一 `geometry` 就跳过；step 时再查一次，防止期间被别的组件挂进场景。
 *     root 内部共享（例如 ③ 合批后隐藏的原 Mesh 与 InstancedMesh 共用几何）可以
 *     接受：预热那一帧整组隐藏，渲染的只有 DrawRange=0 的这一个 Mesh，还原后
 *     再交还全部几何使用方；
 *   · 不碰 root.visible，不提前 mountBanquet / 碰撞 / 可交互；
 *   · 每帧最多 1 个；外部（Banquet.tsx）负责只在小节拍内调用（移动中降频）。
 *
 * 纯模型层：只 import 'three'，可在 node:test 里直接构造场景断言。
 */
import * as THREE from 'three';

export type BanquetWarmKind = 'opaque' | 'transparent';

export interface BanquetWarmCandidate {
    mesh: THREE.Mesh;
    kind: BanquetWarmKind;
}

export interface BanquetWarmPlan {
    /** 预热顺序：不透明在前、透明在后；同 material+geometry 的重复普通 Mesh 只留 1 个。 */
    candidates: BanquetWarmCandidate[];
    skippedShared: number;
    skippedSpecial: number;
}

export interface BanquetWarmStats {
    enabled: boolean;
    active: boolean;
    /** 计划预热的候选数。 */
    total: number;
    /** 已成功临时挂载过的次数（= 已消耗的候选数）。 */
    warmed: number;
    /** 队列里还没预热的候选数。 */
    pending: number;
    skipped: number;
    skippedShared: number;
    skippedSpecial: number;
    /** 累计还原次数（含次帧还原与阶段切换/卸载还原）。 */
    restored: number;
    /** 至少执行过一次预热挂载的帧数（与 warmed 同增；独立留着给探针区分）。 */
    frames: number;
    lastMesh: string;
    lastKind: BanquetWarmKind | '';
    lastAt: number;
    /** 当前正临时挂着（drawRange=0）的 mesh 名；还原后为空串。 */
    current: string;
}

export interface BanquetWarmOptions {
    root: THREE.Object3D;
    scene: THREE.Scene;
    /** false = 完全不动作（`?bprewarm=0` 时组件不建 session）。 */
    enabled?: boolean;
}

export interface BanquetWarmSession {
    readonly root: THREE.Object3D;
    readonly stats: BanquetWarmStats;
    snapshot(): BanquetWarmStats;
    /** 重新扫描 root 并丢弃旧队列（会先还原当前临时 mesh）。 */
    refresh(): BanquetWarmPlan;
    /**
     * 推进一帧：先还原上一帧临时挂着的 mesh，再从队列里挑 1 个合法候选挂上
     * （drawRange=0）。返回本帧是否挂上了新候选。
     * `camera` 仅用于 layers 测试：相机看不到的 mesh 留到之后（例如月球层切镜头）。
     */
    step(camera: THREE.Camera, nowMs: number): boolean;
    /** 立刻还原当前临时挂着的 mesh；没有则返回 false。 */
    restore(): boolean;
    /** 还原 + 清队列 + stats.enabled=false。组件卸载 / StrictMode 清理前调用。 */
    dispose(): void;
}

function isUnder(o: THREE.Object3D, root: THREE.Object3D): boolean {
    let p: THREE.Object3D | null = o;
    while (p) {
        if (p === root) return true;
        p = p.parent;
    }
    return false;
}

function visibleUnderRoot(mesh: THREE.Object3D, root: THREE.Object3D): boolean {
    let o: THREE.Object3D | null = mesh;
    while (o && o !== root) {
        if (!o.visible) return false;
        o = o.parent;
    }
    return o === root;
}

/**
 * root 之外（整个 scene，含隐藏对象）是否还有对象引用同一 geometry。
 * 导出给测试与 step 时复检；不会把 root 内部共享算作外部共享。
 */
export function hasExternalGeometryUse(
    scene: THREE.Scene,
    root: THREE.Object3D,
    geometry: THREE.BufferGeometry,
): boolean {
    let external = false;
    scene.traverse((o) => {
        if (external) return;
        const g = (o as THREE.Object3D & { geometry?: THREE.BufferGeometry }).geometry;
        if (g !== geometry) return;
        if (isUnder(o, root)) return;
        external = true;
    });
    return external;
}

/** 不透明（含 alphaTest=0、NormalBlending、depthWrite 正常）—— 其余归透明档，排在后面。 */
function isOpaqueMaterial(m: THREE.Material): boolean {
    const mm = m as THREE.Material & {
        transparent?: boolean;
        alphaTest?: number;
        depthWrite?: boolean;
        blending?: THREE.Blending;
    };
    if (mm.transparent === true) return false;
    if (typeof mm.alphaTest === 'number' && mm.alphaTest > 0) return false;
    if (mm.depthWrite === false) return false;
    if (typeof mm.blending === 'number' && mm.blending !== THREE.NormalBlending) return false;
    return true;
}

/**
 * 扫描 root，给出可安全预热的静态 Mesh 列表。
 * 注意：**故意忽略 root 自己的 `visible`**（预热时它正是 false）；root 之下的
 * `visible=false` 节点及其整棵子树仍会被排除（正式显示时它们也不会被画）。
 */
export function planBanquetWarm(scene: THREE.Scene, root: THREE.Object3D): BanquetWarmPlan {
    /* root 之外的几何占用先一次性收集（含隐藏对象）。 */
    const external = new Set<string>();
    scene.traverse((o) => {
        if (isUnder(o, root)) return;
        const g = (o as THREE.Object3D & { geometry?: THREE.BufferGeometry }).geometry;
        if (g) external.add(g.uuid);
    });

    const opaque: BanquetWarmCandidate[] = [];
    const transparent: BanquetWarmCandidate[] = [];
    const seen = new Set<string>();
    let skippedShared = 0;
    let skippedSpecial = 0;

    const consider = (o: THREE.Object3D): void => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) { skippedSpecial++; return; }
        if ((mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh === true) { skippedSpecial++; return; }
        if (mesh.morphTargetInfluences) { skippedSpecial++; return; }

        const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
        if (!geometry || !geometry.getAttribute || geometry.getAttribute('position') === undefined) {
            skippedSpecial++;
            return;
        }
        if (geometry.drawRange.count === 0) { skippedSpecial++; return; }

        const material = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(material) || !material || material.isMaterial !== true) {
            skippedSpecial++;
            return;
        }
        if (external.has(geometry.uuid)) { skippedShared++; return; }

        const inst = (mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh === true;
        /* InstancedMesh 的管线 key 含 object.uuid ⇒ 每个实例批单独预热；普通 Mesh
         * 同 material+geometry 共享管线，去重省步骤。 */
        const sig = inst
            ? `i|${mesh.uuid}|${material.uuid}|${geometry.uuid}`
            : `m|${material.uuid}|${geometry.uuid}`;
        if (seen.has(sig)) return;
        seen.add(sig);
        const kind: BanquetWarmKind = isOpaqueMaterial(material) ? 'opaque' : 'transparent';
        (kind === 'opaque' ? opaque : transparent).push({ mesh, kind });
    };

    const visit = (o: THREE.Object3D, isRoot: boolean): void => {
        if (!isRoot && !o.visible) return;
        if (!isRoot) consider(o);
        for (const c of o.children) visit(c, false);
    };
    visit(root, true);

    return {
        candidates: opaque.concat(transparent),
        skippedShared,
        skippedSpecial,
    };
}

interface ActiveWarm {
    mesh: THREE.Mesh;
    geometry: THREE.BufferGeometry;
    parent: THREE.Object3D;
    index: number;
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    scale: THREE.Vector3;
    visible: boolean;
    frustumCulled: boolean;
    drawStart: number;
    drawCount: number;
}

export function createBanquetWarm(options: BanquetWarmOptions): BanquetWarmSession {
    const root = options.root;
    const scene = options.scene;
    const enabled = options.enabled !== false;

    const stats: BanquetWarmStats = {
        enabled,
        active: false,
        total: 0,
        warmed: 0,
        pending: 0,
        skipped: 0,
        skippedShared: 0,
        skippedSpecial: 0,
        restored: 0,
        frames: 0,
        lastMesh: '',
        lastKind: '',
        lastAt: 0,
        current: '',
    };

    let queue: BanquetWarmCandidate[] = [];
    let planned = false;
    let active: ActiveWarm | null = null;
    let disposed = false;

    const restoreActive = (): boolean => {
        const rec = active;
        if (!rec) return false;
        active = null;
        const mesh = rec.mesh;
        rec.geometry.setDrawRange(rec.drawStart, rec.drawCount);
        mesh.frustumCulled = rec.frustumCulled;
        mesh.visible = rec.visible;
        if (mesh.parent !== rec.parent) {
            mesh.removeFromParent();
            const idx = Math.min(rec.index, rec.parent.children.length);
            rec.parent.children.splice(idx, 0, mesh);
            mesh.parent = rec.parent;
        }
        mesh.position.copy(rec.position);
        mesh.quaternion.copy(rec.quaternion);
        mesh.scale.copy(rec.scale);
        mesh.updateMatrix();
        mesh.updateWorldMatrix(true, false);
        stats.active = false;
        stats.restored++;
        stats.current = '';
        return true;
    };

    const refresh = (): BanquetWarmPlan => {
        restoreActive();
        const plan = planBanquetWarm(scene, root);
        queue = plan.candidates.slice();
        stats.total = queue.length;
        stats.pending = queue.length;
        stats.skippedShared = plan.skippedShared;
        stats.skippedSpecial = plan.skippedSpecial;
        stats.skipped = plan.skippedShared + plan.skippedSpecial;
        planned = true;
        return plan;
    };

    const ensurePlan = (): void => {
        if (!planned) refresh();
    };

    const step = (camera: THREE.Camera, nowMs: number): boolean => {
        if (!enabled || disposed) return false;
        ensurePlan();
        /* 上一帧挂的 mesh 必须在这一帧的渲染前还原；随后最多再挂 1 个新的。 */
        restoreActive();

        let attempts = queue.length;
        while (attempts-- > 0 && queue.length > 0) {
            const cand = queue.shift() as BanquetWarmCandidate;
            const mesh = cand.mesh;
            if (!isUnder(mesh, root) || !visibleUnderRoot(mesh, root)) {
                stats.skipped++;
                stats.skippedSpecial++;
                continue;
            }
            const geometry = mesh.geometry as THREE.BufferGeometry | null;
            if (!geometry || geometry.drawRange.count === 0) {
                stats.skipped++;
                stats.skippedSpecial++;
                continue;
            }
            /* 计划之后可能有外部组件挂进来共用几何 ⇒ 每次挂之前复检。 */
            if (hasExternalGeometryUse(scene, root, geometry)) {
                stats.skipped++;
                stats.skippedShared++;
                continue;
            }
            if (!camera.layers.test(mesh.layers)) {
                /* 当前相机层看不到它（如月球层切镜头）⇒ 留到之后的帧，不消耗。 */
                queue.push(cand);
                continue;
            }
            const parent = mesh.parent;
            if (!parent) {
                stats.skipped++;
                stats.skippedSpecial++;
                continue;
            }
            const index = parent.children.indexOf(mesh);
            if (index < 0) {
                stats.skipped++;
                stats.skippedSpecial++;
                continue;
            }

            const rec: ActiveWarm = {
                mesh,
                geometry,
                parent,
                index,
                position: mesh.position.clone(),
                quaternion: mesh.quaternion.clone(),
                scale: mesh.scale.clone(),
                visible: mesh.visible,
                frustumCulled: mesh.frustumCulled,
                drawStart: geometry.drawRange.start,
                drawCount: geometry.drawRange.count,
            };

            /* attach 保留世界变换；随后整棵 root 仍是 visible=false，渲染列表里
             * 只有这 1 个（drawRange=0）的 mesh 会被主相机看到。 */
            scene.attach(mesh);
            mesh.frustumCulled = false;
            geometry.setDrawRange(0, 0);
            active = rec;

            stats.active = true;
            stats.frames++;
            stats.warmed++;
            stats.pending = queue.length;
            stats.lastMesh = mesh.name || mesh.parent?.name || '(mesh)';
            stats.lastKind = cand.kind;
            stats.lastAt = nowMs;
            stats.current = stats.lastMesh;
            return true;
        }
        stats.pending = queue.length;
        return false;
    };

    return {
        root,
        stats,
        snapshot: () => ({ ...stats }),
        refresh,
        step,
        restore: () => restoreActive(),
        dispose: () => {
            if (disposed) return;
            disposed = true;
            restoreActive();
            queue = [];
            stats.pending = 0;
            stats.enabled = false;
        },
    };
}
