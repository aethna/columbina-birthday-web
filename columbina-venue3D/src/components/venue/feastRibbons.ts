/**
 * feastRibbons.ts —— 生日宴两侧副拱的「提瓦特式」节庆垂饰：银白/青蓝飘带、
 * 长短错落双燕尾锦旗、靛蓝内衬、金边、星月金纹、结扣与暖白花束。
 * 单 Mesh 合批 + 顶点色；只挂两侧副拱，不碰中央主拱与人物区。
 * 侧拱参数与 feastGeometry.ts 的 SIDE_W/SIDE_H/SIDE_X/SIDE_Z/SIDE_YAW 同步。
 */
import * as THREE from 'three/webgpu';

type RGB = readonly [number, number, number];
type P = { x: number; y: number; z: number };
type Pal = { hi: RGB; lo: RGB; edge: RGB; back: RGB };
type Mode = 'main' | 'back' | 'edgeL' | 'edgeR';

export interface FeastRibbonContext { tableX: number; tableZ: number; floorY: number; groundAt: (x: number, z: number) => number; }
export interface FeastRibbonResult { mesh: THREE.Mesh; pieces: number; }

const SIDE_W = 1.8, SIDE_H = 3.55, SIDE_X = 4.9, SIDE_Z = 1.1, SIDE_YAW = 0.48;
const PI = Math.PI, TAU = PI * 2;
const p = (x: number, y: number, z: number): P => ({ x, y, z });
const rgb = (hex: string): RGB => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const GOLD = rgb('#e6bf78'), GOLD_HI = rgb('#f6dfa6'), GOLD_DARK = rgb('#8a6630');
const WARM = rgb('#fff1d6'), WARM_LOW = rgb('#ffe2bd');
const LEAF = rgb('#3d93a8'), LEAF_HI = rgb('#7bbcc5'), LEAF_LO = rgb('#2a6f8d');
const MOON: Pal = { hi: rgb('#f7f6ea'), lo: rgb('#d4ebed'), edge: rgb('#4d9fbd'), back: rgb('#273273') };
const TEAL: Pal = { hi: rgb('#b3e3e4'), lo: rgb('#3f90af'), edge: rgb('#274f88'), back: rgb('#202b66') };

function smoothNormals(g: THREE.BufferGeometry): void {
    const pos = g.getAttribute('position') as THREE.BufferAttribute, n = g.getAttribute('normal') as THREE.BufferAttribute;
    const sums = new Map<string, number[]>(), key = (i: number) => `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    for (let i = 0; i < pos.count; i++) {
        const k = key(i), s = sums.get(k) ?? [0, 0, 0];
        s[0] += n.getX(i); s[1] += n.getY(i); s[2] += n.getZ(i); sums.set(k, s);
    }
    for (let i = 0; i < pos.count; i++) {
        const s = sums.get(key(i))!, l = Math.hypot(s[0], s[1], s[2]) || 1;
        n.setXYZ(i, s[0] / l, s[1] / l, s[2] / l);
    }
    n.needsUpdate = true;
}

export function buildFeastRibbonMesh(ctx: FeastRibbonContext): FeastRibbonResult | null {
    const pos: number[] = [], col: number[] = [];
    let toWorld: (q: P) => P = (q) => q;
    const add = (a: P, b: P, c: P, ca: RGB, cb: RGB = ca, cc: RGB = cb) => {
        for (const [q, color] of [[a, ca], [b, cb], [c, cc]] as const) {
            const w = toWorld(q);
            pos.push(w.x, w.y, w.z); col.push(color[0], color[1], color[2]);
        }
    };

    // 一片布：main 为正色（中亮边深），back 为靛蓝内衬，edgeL/R 为金边。
    const fabric = (center: (v: number) => P, width: (v: number) => number, rows: number, pal: Pal,
        o: { mode?: Mode; twist?: number; cup?: number; trim?: number } = {}) => {
        const mode = o.mode ?? 'main', cols = mode === 'edgeL' || mode === 'edgeR' ? [-1, 1] : [-1, 0, 1];
        const grid: Array<Array<{ p: P; c: RGB }>> = [];
        for (let i = 0; i <= rows; i++) {
            const v = i / rows, c0 = center(v), w = width(v), tw = (o.twist ?? 0) * Math.sin(v * PI * 1.5 + 0.3);
            const cs = Math.cos(tw), sn = Math.sin(tw), row: Array<{ p: P; c: RGB }> = [];
            for (const u of cols) {
                let off = 0, zoff = 0, c = GOLD;
                if (mode === 'main') { off = (u * w) / 2; zoff = -(o.cup ?? 0) * (1 - u * u); c = mix(mix(pal.hi, pal.lo, v), pal.edge, Math.abs(u) * 0.62); }
                else if (mode === 'back') { off = u * w * 0.46; zoff = 0.022; c = pal.back; }
                else { const bw = o.trim ?? 0.012, s = mode === 'edgeL' ? -1 : 1; off = s * (w / 2 - bw / 2) + (u * bw) / 2; zoff = -0.007; }
                row.push({ p: p(c0.x + off * cs, c0.y, c0.z + off * sn + zoff), c });
            }
            grid.push(row);
        }
        for (let i = 0; i < rows; i++) for (let j = 0; j < cols.length - 1; j++) {
            const a = grid[i][j], b = grid[i][j + 1], c = grid[i + 1][j], d = grid[i + 1][j + 1];
            add(a.p, b.p, c.p, a.c, b.c, c.c); add(b.p, d.p, c.p, b.c, d.c, c.c);
        }
    };
    const cloth = (center: (v: number) => P, width: (v: number) => number, rows: number, pal: Pal,
        o: { twist?: number; cup?: number; trim?: number } = {}) => {
        for (const mode of ['main', 'back', 'edgeL', 'edgeR'] as const) fabric(center, width, rows, pal, { ...o, mode });
    };

    const diamond = (c: P, r: number, color: RGB) => {
        const v = [p(c.x + r, c.y, c.z), p(c.x - r, c.y, c.z), p(c.x, c.y + r, c.z), p(c.x, c.y - r, c.z), p(c.x, c.y, c.z - r), p(c.x, c.y, c.z + r)];
        for (const f of [[2, 0, 4], [2, 4, 1], [3, 4, 0], [3, 1, 4], [2, 5, 0], [2, 1, 5], [3, 0, 5], [3, 5, 1]]) add(v[f[0]], v[f[1]], v[f[2]], color);
    };
    const star = (c: P, r: number, color: RGB, rot = 0) => {
        for (let k = 0; k < 8; k++) {
            const a1 = rot + (k * PI) / 4, a2 = a1 + PI / 4, r1 = k % 2 ? r * 0.4 : r, r2 = k % 2 ? r : r * 0.4;
            add(c, p(c.x + Math.cos(a2) * r2, c.y + Math.sin(a2) * r2, c.z), p(c.x + Math.cos(a1) * r1, c.y + Math.sin(a1) * r1, c.z), color);
        }
    };
    const crescent = (c: P, r: number, color: RGB, rot = 0) => {
        let po: P | null = null, pin: P | null = null;
        for (let i = 0; i <= 10; i++) {
            const t = i / 10, a = rot - PI * 0.68 + PI * 1.36 * t, th = Math.max(r * 0.04, r * 0.44 * Math.pow(Math.sin(PI * t), 0.65));
            const o = p(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r, c.z), inn = p(c.x + Math.cos(a) * (r - th), c.y + Math.sin(a) * (r - th), c.z);
            if (po && pin) { add(po, pin, o, color); add(o, pin, inn, color); } po = o; pin = inn;
        }
    };
    const flower = (c: P, r: number, rot: number) => {
        for (let k = 0; k < 5; k++) {
            const a = rot + (k * TAU) / 5, al = a - 0.42, ar = a + 0.42;
            const tip = p(c.x + Math.cos(a) * r, c.y + Math.sin(a) * r, c.z), base = p(c.x + Math.cos(a) * r * 0.12, c.y + Math.sin(a) * r * 0.12, c.z);
            const pl = p(c.x + Math.cos(al) * r * 0.58, c.y + Math.sin(al) * r * 0.58, c.z - 0.004), pr = p(c.x + Math.cos(ar) * r * 0.58, c.y + Math.sin(ar) * r * 0.58, c.z - 0.004);
            add(base, pl, tip, WARM_LOW, WARM, WARM); add(base, tip, pr, WARM_LOW, WARM, WARM);
        }
        diamond(p(c.x, c.y, c.z - 0.018), r * 0.2, GOLD_HI);
    };
    const leaf = (x: number, y: number, z: number, len: number, ang: number) => {
        const dx = Math.cos(ang), dy = Math.sin(ang), nx = -dy, ny = dx, base = p(x, y, z), tip = p(x + dx * len, y + dy * len, z);
        const l = p(x + dx * len * 0.5 + nx * len * 0.2, y + dy * len * 0.5 + ny * len * 0.2, z + 0.008);
        const r = p(x + dx * len * 0.5 - nx * len * 0.2, y + dy * len * 0.5 - ny * len * 0.2, z + 0.008);
        add(base, l, tip, LEAF, LEAF_HI, LEAF); add(base, tip, r, LEAF, LEAF, LEAF_LO);
    };
    const bow = (a: P, s: number) => {
        for (const dir of [-1, 1] as const) {
            const center = (v: number): P => p(a.x + dir * s * (0.02 + 0.13 * v), a.y + s * (0.05 * Math.sin(PI * v) - 0.015 * v) + (dir < 0 ? s * 0.006 : 0), a.z - 0.008 - s * 0.012 * Math.sin(PI * v));
            fabric(center, (v) => s * (0.02 + 0.08 * Math.sin(PI * (0.08 + 0.84 * v))), 5, { hi: GOLD_HI, lo: GOLD, edge: GOLD, back: GOLD_DARK }, { mode: 'main', twist: 0.2 });
        }
        diamond(p(a.x, a.y, a.z - 0.015), 0.04 * s, GOLD_HI);
    };

    const streamer = (a: P, len: number, w: number, pal: Pal, phase: number) => {
        const center = (v: number): P => p(a.x + Math.sin(phase + v * 3.1) * 0.05 * v + 0.018 * Math.sin(phase * 1.7 + v * 5.3) * v, a.y - len * v, a.z - 0.012 + 0.045 * Math.sin(phase * 1.3 + v * 5.1) * v * v);
        const width = (v: number) => w * (0.8 + 0.2 * Math.sin(phase + v * 4.2)) * (1 - 0.34 * v);
        cloth(center, width, 12, pal, { twist: 0.4, cup: 0.012, trim: 0.01 });
        bow(a, 0.75);
        const m = center(0.18), tip = center(1);
        star(p(m.x, m.y, m.z - 0.05), Math.min(0.045, w * 0.42), GOLD_HI, phase * 0.2);
        diamond(p(tip.x, tip.y - 0.05, tip.z - 0.01), 0.032, GOLD);
    };
    const banner = (a: P, len: number, w: number, pal: Pal, phase: number) => {
        const bodyLen = len * 0.82;
        const center = (v: number): P => p(a.x + 0.035 * Math.sin(phase * 0.7 + v * 2.2) * v + 0.02 * Math.sin(phase + v * 4) * v, a.y - bodyLen * v, a.z - 0.01 + 0.025 * Math.sin(phase + v * 4.5) * v);
        const width = (v: number) => w * (0.9 + 0.1 * Math.cos(2.2 * v + phase));
        cloth(center, width, 9, pal, { twist: 0.1, cup: 0.035, trim: 0.014 });
        const end = center(1);
        for (const dir of [-1, 1] as const) {
            const tailLen = len * (dir < 0 ? 0.17 : 0.2);
            const tc = (v: number): P => p(end.x + dir * w * 0.255 + dir * 0.015 * Math.sin(v * 2.8 + phase) * v, end.y - tailLen * v, end.z - 0.004 + 0.02 * Math.sin(v * 3.4 + phase + dir) * v);
            const tw = (v: number) => w * 0.33 * (1 - 0.88 * Math.pow(v, 1.6)) + 0.004;
            cloth(tc, tw, 7, dir < 0 ? MOON : TEAL, { twist: 0.24, cup: 0.01, trim: 0.008 });
        }
        bow(a, 1);
        const s = center(0.32), cr = center(0.54);
        star(p(s.x, s.y, s.z - 0.06), Math.min(0.085, w * 0.19), GOLD_HI, phase * 0.3);
        crescent(p(cr.x, cr.y, cr.z - 0.06), Math.min(0.058, w * 0.13), GOLD, -0.4 + phase * 0.2);
    };
    const bouquet = (a: P, phase: number) => {
        const bx = a.x, by = a.y - 0.04, bz = a.z - 0.03;
        leaf(bx - 0.02, by - 0.02, bz + 0.02, 0.22, PI * 1.08); leaf(bx + 0.02, by - 0.02, bz + 0.02, 0.2, PI * 1.95);
        for (const [dx, dy, r, rot] of [[-0.1, 0.01, 0.09, 0.3], [0.1, 0.03, 0.095, 1.1], [0, -0.075, 0.075, 2]] as const) flower(p(bx + dx, by + dy, bz - 0.02), r, phase + rot);
        diamond(p(bx, by + 0.08, bz + 0.01), 0.035, GOLD);
    };

    let pieces = 0;
    for (const sign of [-1, 1] as const) {
        const yaw = sign * SIDE_YAW, c = Math.cos(yaw), s = Math.sin(yaw);
        toWorld = (q: P): P => p(sign * SIDE_X + q.x * c + q.z * s, q.y, SIDE_Z - q.x * s + q.z * c);
        const gAt = (q: P) => ctx.groundAt(ctx.tableX + q.x, ctx.tableZ + q.z) - ctx.floorY - 0.04;
        const g0 = gAt(toWorld(p(-SIDE_W, 0, 0))), g1 = gAt(toWorld(p(SIDE_W, 0, 0)));
        const arch = (t: number, zOff = 0): P => p(-SIDE_W * Math.cos(PI * t), g0 + (g1 - g0) * t + SIDE_H * Math.pow(Math.sin(PI * t), 0.86), zOff);
        const anc = (t: number) => arch(t, -0.15);
        const streams: Array<[number, number, number, Pal]> = sign < 0
            ? [[0.21, 1.12, 0.105, MOON], [0.34, 1.42, 0.082, TEAL], [0.66, 1.64, 0.1, MOON], [0.79, 1.12, 0.088, TEAL]]
            : [[0.21, 1.18, 0.1, MOON], [0.34, 1.3, 0.086, TEAL], [0.66, 1.52, 0.094, MOON], [0.79, 1.18, 0.084, TEAL]];
        const banners: Array<[number, number, number, Pal]> = sign < 0
            ? [[0.27, 1.3, 0.42, MOON], [0.4, 1.06, 0.25, TEAL], [0.6, 1.38, 0.26, MOON], [0.74, 1.44, 0.43, TEAL]]
            : [[0.27, 1.38, 0.43, MOON], [0.4, 1.12, 0.26, TEAL], [0.6, 1.3, 0.25, MOON], [0.74, 1.5, 0.42, TEAL]];
        for (const [t, len, w, pal] of streams) { streamer(anc(t), len, w, pal, t * 9 + sign * 0.6); pieces++; }
        for (const [t, len, w, pal] of banners) { banner(anc(t), len, w, pal, t * 11 + sign * 0.4); pieces++; }
        bouquet(arch(0.235, -0.18), sign * 0.3 + 0.4); bouquet(arch(0.765, -0.18), sign * 0.3 + 1.6); pieces += 2;
    }
    if (!pos.length) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals(); smoothNormals(geo); geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff, vertexColors: true, side: THREE.DoubleSide, roughness: 0.58, metalness: 0.14,
        emissive: new THREE.Color('#1b2242'), emissiveIntensity: 0.22,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'feast_ribbons'; mesh.castShadow = false; mesh.receiveShadow = false;
    return { mesh, pieces };
}
