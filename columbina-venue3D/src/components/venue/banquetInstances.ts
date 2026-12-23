/**
 * banquetInstances.ts —— 宴会桌 ③「零食 / 饮料 / 果盘」的静态合批。
 *
 * 背景：③ 的摆件是 `getAsset(...).clone(true)` 出来的，同一素材被摆多次时
 * 每个 clone 里的 Mesh 共享同一个 `geometry` 与 `material`，但每件仍各占一次
 * draw call。本模块在摆位完成后，把满足条件的重复件按
 * `geometry.uuid + material.uuid` 分组，每组合成 1 个 `THREE.InstancedMesh`。
 *
 * 边界（刻意保守）：
 *   · 只处理调用方显式传入的 ③ 分组（`userData.banquetProp` 标记的 root 直接子组
 *     也可自动收集）；不碰桌子 / 蛋糕 / 椅子 / 接触影 / 烛光贴片 / 人物。
 *   · 只合批「静态 + 单材质 + 不透明标准受光材质 + 非负缩放」的 Mesh；
 *     透明 / alphaTest / 半透明 / 非标准材质 / 数组材质 / 动态节点 / 蒙皮 /
 *     morph / 负缩放全部跳过，保持原样可见。
 *   · 同组只有 1 件的组合（含各种单件道具）跳过，不合批。
 *   · 实例矩阵以 **root 局部系**烘焙（`inverse(root.matrixWorld) * mesh.matrixWorld`），
 *     InstancedMesh 挂在一个恒等变换的 `banquet_instanced` 组下。
 *     root 之后整组跨区域平移/旋转时，实例随 root 一起走，不会漂移。
 *     （root 只平移、不缩放；实例均为正等比缩放，法线朝向与材质外观与原 Mesh 一致。）
 *   · 原 Mesh 只 `visible = false` 并保留在原分组里（分组名、层级、userData 不变），
 *     逻辑与诊断仍可按原名字查到；`disposeBanquetInstances()` 只释放
 *     InstancedMesh 自己的实例缓冲（`InstancedMesh.dispose()`），
 *     绝不 dispose 共享的 geometry / material / texture。
 */
import * as THREE from 'three';

/** 实例容器名（root 的直接子组，恒等变换）。 */
export const BANQUET_INSTANCED_HOLDER = 'banquet_instanced';
/** 未显式传 groups 时，按 root 直接子组上的这个 userData 标记收集 ③ 摆件组。 */
export const BANQUET_PROP_FLAG = 'banquetProp';

type AnyMaterial = THREE.Material & {
    transparent?: boolean;
    opacity?: number;
    alphaTest?: number;
    depthWrite?: boolean;
    blending?: THREE.Blending;
    transmission?: number;
    isMeshStandardMaterial?: boolean;
    isMeshPhysicalMaterial?: boolean;
    isMeshStandardNodeMaterial?: boolean;
    isMeshPhysicalNodeMaterial?: boolean;
};

export type BanquetInstanceSkipReason =
    | 'non-static'
    | 'array-material'
    | 'special-mesh'
    | 'transparent-or-alpha'
    | 'special-material'
    | 'negative-scale'
    | 'single';

export interface BanquetInstanceStats {
    /** 新建的 InstancedMesh 数（= 共享几何材质组合数）。 */
    instancedCount: number;
    /** 被隐藏并收进实例的原始 Mesh 数。 */
    batchedMeshes: number;
    /** 估算节省的 draw call 数 = batchedMeshes - instancedCount。 */
    savedDraws: number;
    /** 被跳过的件（透明/特殊/非静态/负缩放/单件），仅诊断用。 */
    skipped: { name: string; reason: BanquetInstanceSkipReason }[];
    /** 每个实例组的名字、材质与实例数。 */
    batches: { name: string; count: number; material: string }[];
}

export interface BanquetInstanceOptions {
    /** false = 完全不动（`?binst=0` 回退），返回全零统计。 */
    enabled?: boolean;
    /** ③ 摆件的分组列表；缺省从 root 直接子组里找带 `banquetProp` 标记的组。 */
    groups?: THREE.Object3D[];
}

/** 该材质是否可安全合批：不透明、非 alphaTest、标准受光、无透射。 */
export function isBanquetInstanceMaterial(material: unknown): material is AnyMaterial {
    if (!material || Array.isArray(material)) return false;
    const m = material as AnyMaterial;
    if (m.isMaterial !== true) return false;
    const standard = m.isMeshStandardMaterial === true
        || m.isMeshPhysicalMaterial === true
        || m.isMeshStandardNodeMaterial === true
        || m.isMeshPhysicalNodeMaterial === true;
    if (!standard) return false;
    if (m.transparent === true) return false;
    if (typeof m.opacity === 'number' && m.opacity < 1) return false;
    if (typeof m.alphaTest === 'number' && m.alphaTest > 0) return false;
    if (m.depthWrite === false) return false;
    if (m.blending !== undefined && m.blending !== THREE.NormalBlending) return false;
    if (typeof m.transmission === 'number' && m.transmission > 0) return false;
    return true;
}

function materialSkipReason(material: unknown): BanquetInstanceSkipReason | null {
    if (Array.isArray(material)) return 'array-material';
    const m = material as AnyMaterial | null;
    if (!m) return 'special-material';
    if (m.transparent === true
        || (typeof m.opacity === 'number' && m.opacity < 1)
        || (typeof m.alphaTest === 'number' && m.alphaTest > 0)
        || m.depthWrite === false
        || (m.blending !== undefined && m.blending !== THREE.NormalBlending)) {
        return 'transparent-or-alpha';
    }
    if (!isBanquetInstanceMaterial(m)) return 'special-material';
    return null;
}

function isStaticPath(mesh: THREE.Object3D, stopAt: THREE.Object3D): boolean {
    let o: THREE.Object3D | null = mesh;
    while (o) {
        const u = o.userData as { dynamic?: boolean; banquetDynamic?: boolean; banquetStatic?: boolean } | undefined;
        if (u && (u.dynamic === true || u.banquetDynamic === true || u.banquetStatic === false)) return false;
        if (o === stopAt) break;
        o = o.parent;
    }
    return true;
}

interface Entry {
    mesh: THREE.Mesh;
    matrix: THREE.Matrix4;
}

interface Bucket {
    geometry: THREE.BufferGeometry;
    material: AnyMaterial;
    entries: Entry[];
}

/**
 * 以 root 为参考系，把 ③ 里重复的不透明静态 Mesh 合批成 InstancedMesh。
 * 原 Mesh 仅隐藏、不移动、不删除；分组名与层级保持不变。
 */
export function batchBanquetInstances(
    root: THREE.Object3D,
    options: BanquetInstanceOptions = {},
): BanquetInstanceStats {
    const stats: BanquetInstanceStats = {
        instancedCount: 0,
        batchedMeshes: 0,
        savedDraws: 0,
        skipped: [],
        batches: [],
    };
    if (options.enabled === false) return stats;

    root.updateMatrixWorld(true);
    const rootInverse = new THREE.Matrix4().copy(root.matrixWorld).invert();

    const groups = options.groups
        ? [...options.groups]
        : root.children.filter((c) => c.userData && c.userData[BANQUET_PROP_FLAG]);

    const buckets = new Map<string, Bucket>();

    for (const group of groups) {
        group.traverse((o) => {
            if (o === group) return;
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh) return;
            if ((o as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) return;
            if (mesh.visible === false) return;

            const label = `${group.name}/${mesh.name || '(mesh)'}`;
            if (!isStaticPath(mesh, group)) {
                stats.skipped.push({ name: label, reason: 'non-static' });
                return;
            }
            if ((mesh as THREE.SkinnedMesh).isSkinnedMesh
                || mesh.morphTargetInfluences
                || (mesh.geometry && Object.keys(mesh.geometry.morphAttributes ?? {}).length > 0)) {
                stats.skipped.push({ name: label, reason: 'special-mesh' });
                return;
            }
            const material = mesh.material as THREE.Material | THREE.Material[];
            const matReason = materialSkipReason(material);
            if (matReason) {
                stats.skipped.push({ name: label, reason: matReason });
                return;
            }
            if (!mesh.geometry || !mesh.geometry.getAttribute('position')) {
                stats.skipped.push({ name: label, reason: 'special-mesh' });
                return;
            }
            /* 负缩放（镜像）会让实例法线/面朝向与原本不一致 ⇒ 跳过；退化矩阵同样跳过。 */
            if (!(mesh.matrixWorld.determinant() > 0)) {
                stats.skipped.push({ name: label, reason: 'negative-scale' });
                return;
            }

            const mat = material as AnyMaterial;
            const key = `${mesh.geometry.uuid}|${mat.uuid}`;
            let bucket = buckets.get(key);
            if (!bucket) {
                bucket = { geometry: mesh.geometry, material: mat, entries: [] };
                buckets.set(key, bucket);
            }
            const local = new THREE.Matrix4().multiplyMatrices(rootInverse, mesh.matrixWorld);
            bucket.entries.push({ mesh, matrix: local });
        });
    }

    let holder: THREE.Group | null = null;
    const ensureHolder = (): THREE.Group => {
        if (holder) return holder;
        const existing = root.children.find((c) => c.name === BANQUET_INSTANCED_HOLDER);
        if (existing) {
            holder = existing as THREE.Group;
        } else {
            holder = new THREE.Group();
            holder.name = BANQUET_INSTANCED_HOLDER;
            holder.userData.banquetInstancedRoot = true;
            root.add(holder);
        }
        return holder;
    };

    let seq = 0;
    for (const bucket of buckets.values()) {
        if (bucket.entries.length < 2) {
            const only = bucket.entries[0];
            stats.skipped.push({
                name: `${only.mesh.parent?.name ?? '(group)'}/${only.mesh.name || '(mesh)'}`,
                reason: 'single',
            });
            continue;
        }
        const materialName = (bucket.material.name || 'material').replace(/[^a-zA-Z0-9_]+/g, '_');
        const instName = `banquet_inst_${materialName}_${seq++}`;
        const inst = new THREE.InstancedMesh(bucket.geometry, bucket.material, bucket.entries.length);
        inst.name = instName;
        inst.castShadow = false;
        inst.receiveShadow = false;
        inst.userData.banquetInstanceMesh = true;
        inst.userData.banquetSourceMeshes = bucket.entries.map((e) => e.mesh);
        for (let i = 0; i < bucket.entries.length; i++) {
            const e = bucket.entries[i];
            inst.setMatrixAt(i, e.matrix);
            /* 原 Mesh 仅隐藏：分组名、层级、几何/材质引用全部保留，便于逻辑与诊断。 */
            e.mesh.visible = false;
            e.mesh.userData.banquetInstancedBy = instName;
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        ensureHolder().add(inst);
        stats.instancedCount++;
        stats.batchedMeshes += bucket.entries.length;
        stats.savedDraws += bucket.entries.length - 1;
        stats.batches.push({
            name: instName,
            count: bucket.entries.length,
            material: bucket.material.name || '',
        });
    }

    if (stats.instancedCount > 0) {
        root.userData.banquetInstanceStats = {
            instancedCount: stats.instancedCount,
            batchedMeshes: stats.batchedMeshes,
            savedDraws: stats.savedDraws,
        };
        root.updateMatrixWorld(true);
    }
    return stats;
}

/**
 * 释放本模块创建的实例资源：
 *   · 恢复原 Mesh 可见性（便于回退/诊断）；
 *   · 调用 `InstancedMesh.dispose()` —— 只释放实例自己的 instanceMatrix / 颜色等 GPU 缓冲；
 *   · 不调用 geometry.dispose() / material.dispose()，共享的几何、材质、贴图不受影响。
 */
export function disposeBanquetInstances(root: THREE.Object3D): number {
    const instances: THREE.InstancedMesh[] = [];
    root.traverse((o) => {
        const inst = o as THREE.InstancedMesh;
        if (inst.isInstancedMesh && o.userData && o.userData.banquetInstanceMesh) instances.push(inst);
    });
    for (const inst of instances) {
        const sources = inst.userData.banquetSourceMeshes as THREE.Mesh[] | undefined;
        if (Array.isArray(sources)) {
            for (const src of sources) {
                if (src.userData && src.userData.banquetInstancedBy === inst.name) {
                    src.visible = true;
                    delete src.userData.banquetInstancedBy;
                }
            }
        }
        delete inst.userData.banquetSourceMeshes;
        inst.dispose();
        inst.removeFromParent();
    }
    const holder = root.children.find((c) => c.name === BANQUET_INSTANCED_HOLDER);
    if (holder && holder.children.length === 0) holder.removeFromParent();
    if (root.userData) delete root.userData.banquetInstanceStats;
    return instances.length;
}
