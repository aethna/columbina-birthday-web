/**
 * primeApproach —— 站姿走近预热模型的「真实 renderTarget 异步编译」（Three r182 WebGPU）。
 *
 * 已实测的路径（真实 Edge 同场景 A/B）：走近 proxy/hidden NPC 的首绘完整 PMX 长帧
 * 2225/1625 ms；纯零图元同步预热虽降到 92/417 ms，但留下 12/24 个 >50 ms 慢帧。
 * 在 PostFX 主 pass 内对**同一个 scene**、**同一个离屏 renderTarget**调用 r182
 * `compileAsync`（不 await），再以原同步路径绘制（只把该零图元网格暂隐，防同步重复编译）：
 * 实测 26/275 ms、慢帧 0/2。
 *
 * 约束（与 approachWarm 的交接合同）：
 *   · 只认 scene 的直接子节点里**唯一一个** isSkinnedMesh、visible、geometry.groups
 *     只剩 1 组（count > 0）、drawRange.count === 0 的模型；座位轻量角色的
 *     material[0].userData.npcSeatLodMaterial 必须排除。可见的完整模型绝不匹配、绝不隐藏。
 *   · 只在真实 WebGPU 后端已初始化、compileAsync / getRenderTarget 存在、且当前
 *     renderTarget 是真实离屏 RenderTarget 时工作；不换副场景、不主动切 target。
 *   · 围绕单次 `pp.pipeline.render()` 临时包一层 gl.render；进入实际 gl.render(s,c) 时
 *     仅当 s === scene 且当前有真实离屏 target：同步保存 children → 换成
 *     [原预热 mesh, ...直接灯光]（不改 parent）→ 调 compileAsync（不 await）→
 *     finally 还原 children 原数组引用 → 暂设 mesh.visible=false（保存原值）→
 *     原 render.call(this,s,c) → finally 还原 visible。全部同步返回前完成。
 *   · 非相关帧不挂钩；已在挂钩调用中（嵌套）直接走原 render；钩子安装/编译/承诺失败
 *     均捕获并停止对该 renderer 挂钩，后续帧走原同步路径；钩子退出时按原属性描述符/
 *     原继承关系严格恢复 gl.render。
 *
 * 只依赖 THREE 的类型（type-only import），可在 node --test 里直接跑。
 */
import type * as THREE from 'three/webgpu';

/** 座位轻量角色（SeatedLod）的材质带此标记；无论有几个材料，任一命中即排除。 */
function isSeatLodMaterial(mesh: THREE.SkinnedMesh): boolean {
    const raw: unknown = (mesh as any).material;
    const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const material of list) {
        const userData = (material as any)?.userData;
        if (userData && userData.npcSeatLodMaterial) return true;
    }
    return false;
}

/**
 * 唯一可异步预编译的零图元站姿模型。多个候选时返回 null（不猜、不误隐藏）。
 * 这里要求 parent === scene：只接受 approachWarm 暂挂到 scene 直接子级的那个网格。
 */
export function isPrimeApproachMesh(
    obj: THREE.Object3D | null | undefined,
    scene: THREE.Scene,
): obj is THREE.SkinnedMesh {
    if (!obj || (obj as any).isSkinnedMesh !== true) return false;
    if (obj.parent !== scene) return false;
    if (obj.visible !== true) return false;
    const geometry = (obj as any).geometry;
    if (!geometry || !Array.isArray(geometry.groups) || geometry.groups.length !== 1) return false;
    const group = geometry.groups[0];
    if (!group || !(group.count > 0)) return false;
    if (!geometry.drawRange || geometry.drawRange.count !== 0) return false;
    if (isSeatLodMaterial(obj as THREE.SkinnedMesh)) return false;
    return true;
}

export function findPrimeApproachMesh(scene: THREE.Scene | null | undefined): THREE.SkinnedMesh | null {
    if (!scene || !Array.isArray((scene as any).children)) return null;
    let found: THREE.SkinnedMesh | null = null;
    for (const child of scene.children) {
        if (!isPrimeApproachMesh(child, scene)) continue;
        if (found) return null; // 只处理单个预热模型
        found = child;
    }
    return found;
}

/** 某个 renderer 的异步编译承诺失败（或同步抛错）后，永久退回原同步路径。 */
const failed = new WeakSet<object>();
/** 当前是否已有一次 runPrimeApproach 挂钩；禁止嵌套挂钩。 */
let hookActive = false;

function markFailed(gl: object, err: unknown): void {
    if (failed.has(gl)) return;
    failed.add(gl);
    try {
        console.warn('[postfx] NPC 异步预编译失败，退回原同步路径：', err);
    } catch {
        // console 不可用也不影响回退。
    }
}

/**
 * 围绕一次同步 `render()`（PostFX 的 `pp.pipeline.render()`）临时挂钩 gl.render。
 * 任一前提不满足或出错时直接调用原 `render()`；不修改任何跨帧状态。
 */
export function runPrimeApproach(
    gl: THREE.WebGPURenderer,
    scene: THREE.Scene,
    render: () => void,
    enabled = true,
): void {
    const anyGl = gl as any;
    if (
        enabled !== true
        || hookActive
        || !anyGl
        || typeof anyGl.render !== 'function'
        || typeof anyGl.compileAsync !== 'function'
        || typeof anyGl.getRenderTarget !== 'function'
        || typeof anyGl.hasInitialized !== 'function'
        || failed.has(anyGl)
        || anyGl.hasInitialized() !== true
        || anyGl.backend?.isWebGPUBackend !== true
    ) {
        render();
        return;
    }

    let mesh: THREE.SkinnedMesh | null = null;
    try {
        mesh = findPrimeApproachMesh(scene);
    } catch {
        mesh = null;
    }
    if (!mesh) {
        render();
        return;
    }

    const prevRender: (...args: any[]) => any = anyGl.render;
    const ownDesc = Object.getOwnPropertyDescriptor(anyGl, 'render');
    const targetMesh = mesh;

    const wrapper = function (this: unknown, s: THREE.Scene, c: THREE.Camera) {
        if (this !== gl) return prevRender.call(this, s, c);
        let target: any = null;
        try {
            target = anyGl.getRenderTarget();
        } catch {
            target = null;
        }
        if (
            s !== scene
            || !target
            || target.isRenderTarget !== true
            || !isPrimeApproachMesh(targetMesh, scene)
        ) {
            return prevRender.call(this, s, c);
        }

        let attempted = false;
        let children: THREE.Object3D[] | null = null;
        try {
            children = s.children;
            const lights: THREE.Object3D[] = [];
            for (const child of children) {
                if (child && (child as any).isLight === true) lights.push(child);
            }
            // 只换数组引用、不改 parent；compileAsync 同步前缀遍历完立刻还原。
            s.children = [targetMesh, ...lights];
            const pending = anyGl.compileAsync(s, c);
            attempted = true;
            if (pending && typeof pending.then === 'function') {
                pending.then(undefined, (err: unknown) => markFailed(anyGl, err));
            }
        } catch (err) {
            // 同步失败：本帧直接走原同步渲染；之后该 renderer 不再挂钩。
            markFailed(anyGl, err);
        } finally {
            if (children) s.children = children;
        }

        if (!attempted) return prevRender.call(this, s, c);

        const visible = targetMesh.visible;
        try {
            // 防原同步 render 再次对该零图元做同步编译；仅隐藏这一个已验证候选。
            targetMesh.visible = false;
            return prevRender.call(this, s, c);
        } finally {
            targetMesh.visible = visible;
        }
    };

    try {
        anyGl.render = wrapper;
    } catch {
        // 属性不可写：走原路径，不留半挂钩。
        restoreRender();
        render();
        return;
    }
    hookActive = true;
    try {
        render();
    } finally {
        hookActive = false;
        restoreRender();
    }

    function restoreRender(): void {
        try {
            if (ownDesc) Object.defineProperty(anyGl, 'render', ownDesc);
            else delete anyGl.render;
        } catch {
            // 恢复尽力而为；正常情况下 Object3D/renderer 的属性都可写可删。
        }
    }
}
