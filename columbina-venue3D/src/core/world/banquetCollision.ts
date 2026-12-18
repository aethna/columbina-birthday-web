import { QNUM } from '../utils/query';

const characterHeight = QNUM('charh', 1.62)!;
type Point = { x: number; y: number; z: number };
type Table = { visible: boolean; position: Point };
type Part = Table & { name: string; userData: { chairInner?: { scale: { x: number } } } };
type Root = Table & { children: Part[]; getObjectByName(name: string): Table | undefined };
type Banquet = { root: Root; table: Table; chairs: Part[]; radius: number; height: number };
let active: Banquet | undefined;

/** The table can preload during quests, or fail to load. Only register an actual table. */
export function mountBanquet(root: Root, radius: number, height: number) {
    const table = root.getObjectByName('banquet_table_0');
    if (!table) return;
    const chairs = root.children.filter(child => child.name.startsWith('banquet_chair_'));
    const entry = { root, table, chairs, radius, height };
    active = entry;
    return () => { if (active === entry) active = undefined; };
}

/** Only the player moves; never push the banquet NPCs or project the table onto other tiles. */
export function pushBanquet(p: Point, body: number) {
    if (!active || !active.root.visible || !active.table.visible) return false;
    // 桌椅只跟随实际挂载的桌组平移；不对空白副本凭空制造碰撞。
    const offset = active.root.position, table = active.table.position;
    const x = table.x + offset.x, y = table.y + offset.y, z = table.z + offset.z;
    const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz);
    const nx = d ? dx / d : 0, nz = d ? dz / d : -1;
    let limit = p.y < y + active.height && p.y + characterHeight > y ? active.radius + body : 0;
    // 椅子正对桌心。取 chair_painted_01 的半深（原模高 1 m），跟随坐姿校准后的实时缩放。
    // 沿桌心射线求与每把椅子的接触点，只推出一次，不把整圈封死，也不往桌内推。
    for (const chair of active.chairs) {
        const scale = chair.userData.chairInner?.scale.x, pos = chair.position;
        const base = pos.y + offset.y;
        if (!chair.visible || !scale || p.y >= base + scale || p.y + characterHeight <= base) continue;
        const cx = pos.x - table.x, cz = pos.z - table.z, along = cx * nx + cz * nz;
        const width2 = (body + .2822 * scale) ** 2 - (cx * nz - cz * nx) ** 2;
        if (along <= 0 || width2 <= 0) continue;
        const reach = Math.sqrt(width2);
        if (Math.max(d, limit) >= along - reach) limit = Math.max(limit, along + reach);
    }
    if (d >= limit) return false;
    p.x = x + nx * (limit + 1e-6);
    p.z = z + nz * (limit + 1e-6);
    return true;
}
