/**
 * decorCollision —— 会场布景（FeastDecor 的树/花器/拱脚、MoonGarden 开场自然树干）
 * 的独立碰撞注册表。
 *
 * 为什么独立于 `banquetCollision.ts`：
 *   · 布景可能比桌椅先建好、也可能在桌椅未挂载时单独存在；
 *   · 每条碰撞记录跟着「显示它的根节点」走：根节点或任一祖先不可见（含 VisGate
 *     远距停绘）时不挡人，根节点随相机移到最近副本时碰撞跟着平移；
 *   · 卸载/重开由 release 注销，不留下隐形碰撞。
 *
 * 只挡玩家（与 pushBanquet 同一约定），不改 NPC、地形或投影。
 */

import { QNUM } from '../utils/query';

/** 与 banquetCollision / MmdCharacter 的 CHAR_H 同口径；只用于「角色脚到头的竖直区间」判断。 */
const CHARACTER_HEIGHT = QNUM('charh', 1.62)!;

export interface DecorRoot {
    visible: boolean;
    position: { x: number; y: number; z: number };
    parent: DecorRoot | null;
}

/** 局部坐标（相对根节点）的竖直圆柱碰撞体；y 是底面相对根节点的高度。 */
export interface DecorCollider {
    x: number;
    z: number;
    r: number;
    /** 底面局部高度；缺省 0。 */
    y?: number;
    /** 高度；缺省 = 不限高度（竖直方向始终阻挡）。 */
    h?: number;
}

interface DecorEntry {
    root: DecorRoot;
    colliders: readonly DecorCollider[];
}

let entries: DecorEntry[] = [];

/** 根节点自身和所有祖先都可见才算真正显示（VisGate 只改祖先的 visible）。 */
function shown(root: DecorRoot): boolean {
    for (let o: DecorRoot | null = root; o; o = o.parent) {
        if (!o.visible) return false;
    }
    return true;
}

/** 根节点到世界原点的平移（这些根节点只有平移，没有旋转/缩放）。 */
function offset(root: DecorRoot): { x: number; y: number; z: number } {
    let x = 0, y = 0, z = 0;
    for (let o: DecorRoot | null = root; o; o = o.parent) {
        x += o.position.x;
        y += o.position.y;
        z += o.position.z;
    }
    return { x, y, z };
}

/**
 * 注册一组随根节点显隐/平移的碰撞体。
 * @returns 幂等的注销函数；旧实例的注销不会误删新实例。
 */
export function registerDecorColliders(
    root: DecorRoot,
    colliders: readonly DecorCollider[],
): () => void {
    const list = colliders.filter((c) => (
        Number.isFinite(c.x) && Number.isFinite(c.z) && Number.isFinite(c.r) && c.r > 0
    ));
    if (!list.length) return () => {};
    const entry: DecorEntry = { root, colliders: list };
    entries.push(entry);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const i = entries.indexOf(entry);
        if (i >= 0) entries.splice(i, 1);
    };
}

/** 当前真正显示的布景碰撞体总数（角色帧的门槛判据；隐藏的布景不参与）。 */
export function decorColliderCount(): number {
    let n = 0;
    for (const e of entries) if (shown(e.root)) n += e.colliders.length;
    return n;
}

/**
 * 把玩家从所有显示中的布景碰撞体里推出（只改 x/z）。
 * 返回是否发生过推出；多次通过用于两个紧邻碰撞体（花器与拱脚、左树与桌面
 * 的交替推出在 MmdCharacter 的帧循环里继续收敛）。
 */
export function pushDecor(p: { x: number; y: number; z: number }, body: number): boolean {
    if (!entries.length) return false;
    let hit = false;
    // 两轮：同一组里花器和紧邻拱脚的排除圆可能相交，先让后推的那个不把点送回前一个里。
    for (let pass = 0; pass < 2; pass++) {
        let passHit = false;
        for (const entry of entries) {
            if (!shown(entry.root)) continue;
            const o = offset(entry.root);
            for (const c of entry.colliders) {
                const baseY = o.y + (c.y ?? 0);
                if (c.h !== undefined && (p.y >= baseY + c.h || p.y + CHARACTER_HEIGHT <= baseY)) continue;
                const x = o.x + c.x;
                const z = o.z + c.z;
                const dx = p.x - x;
                const dz = p.z - z;
                const d = Math.hypot(dx, dz);
                const limit = c.r + body;
                if (d >= limit) continue;
                const nx = d > 1e-9 ? dx / d : 0;
                const nz = d > 1e-9 ? dz / d : -1;
                p.x = x + nx * (limit + 1e-6);
                p.z = z + nz * (limit + 1e-6);
                hit = true;
                passHit = true;
            }
        }
        if (!passHit) break;
    }
    return hit;
}
