/**
 * feastGeometry.ts —— 生日宴空间装饰的**纯几何规划**（无 three / DOM / window 依赖）。
 *
 * 为什么单独一层：
 *   · `FeastDecor.tsx` 只负责把这里的点/半径/颜色变成 Three 几何与 InstancedMesh；
 *   · 坐标（桌心、桌面半径、桌高、地面高度函数）由调用方传入，单测可以直接喂假地形；
 *   · 所有布点确定性（固定种子 + 整数哈希），同一份输入 ⇒ 同一幅构图，验收截图可复现。
 *
 * 构图约束（用户 m00001 任务）：
 *   · 主位在桌心 −Z 侧（`CAKE_STAND_XZ = [0, -10]`），全部落地物避开 −Z 扇区：
 *     灯架只在桌后 +Z 与左右外缘，中心只留头顶/蛋糕的净空；
 *   · XZ 是相对桌心的局部偏移，Y 是相对 `floorY`（桌面脚底基准，同 Banquet 的 `groundTop`）的高度；
 *   · 落地脚的 Y 全部从真实地形 `groundAt` 取，不会浮空或埋半截。
 */

export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

export interface FeastPlanOptions {
    /** 桌心世界坐标。 */
    tableX: number;
    tableZ: number;
    /** 圆桌半径 / 桌高（真实尺寸从 Banquet 导出）。 */
    tableR: number;
    tableH: number;
    /** 桌面脚底基准高度（= Banquet 的 groundTop 结果）。 */
    floorY: number;
    /** 世界地面高度函数（worldHeightCPU）。 */
    groundAt: (x: number, z: number) => number;
    /** 主位世界 XZ（只用于校验避开方向）。 */
    mainSeat: readonly [number, number];
}

export const FEAST_COLORS = {
    gold: '#e8c27c',
    goldDeep: '#a67a3c',
    champagne: '#ffd08a',
    warmWhite: '#fff2d6',
    roseDeep: '#8e2348',
    rose: '#c94168',
    roseLight: '#f07b93',
    blueIcy: '#bfe0ff',
    bluePeriwinkle: '#8f9ce8',
    violet: '#7669cf',
    blueDeep: '#5863b8',
    leafTeal: '#5e9fb8',
    leafBlue: '#6f8fd6',
    leafSilver: '#9cc6da',
    bark: '#4c3b60',
    indigoDeep: '#1d2654',
    indigo: '#27316a',
    indigoMid: '#2f4a86',
    tealTop: '#73aec4',
    silverTop: '#b7d9e4',
} as const;

export interface TubeSpec {
    points: Vec3[];
    radius: number;
    material: 'gold' | 'bark';
    radialSegments: number;
}

export interface BulbSpec {
    x: number;
    y: number;
    z: number;
    radius: number;
    color: string;
}

export interface StarSpec {
    x: number;
    y: number;
    z: number;
    size: number;
    yaw: number;
    color: string;
}

export interface CrystalSpec {
    x: number;
    y: number;
    z: number;
    size: number;
    yaw: number;
    color: string;
}

export interface RoseSpec {
    x: number;
    y: number;
    z: number;
    size: number;
    /** 花口朝向（+Z 为花口，归一化后由组件转四元数）。 */
    dir: Vec3;
    roll: number;
    color: string;
}

export interface BlueSpec {
    x: number;
    y: number;
    z: number;
    size: number;
    color: string;
}

export interface LeafSpec {
    x: number;
    y: number;
    z: number;
    len: number;
    wid: number;
    dir: Vec3;
    roll: number;
    color: string;
}

export interface BeadSpec {
    x: number;
    y: number;
    z: number;
    size: number;
    color: string;
    crystal: boolean;
}

export interface HaloSpec {
    x: number;
    y: number;
    z: number;
    radius: number;
    color: string;
    strength: number;
    plane: 'billboard' | 'xz';
}

export interface UrnSpec {
    x: number;
    y: number;
    z: number;
    scale: number;
}

/** 宴会布景的落地碰撞体（相对桌心/floorY 的局部坐标，与 trees/urns 同口径）。 */
export interface FeastColliderSpec {
    kind: 'tree' | 'urn' | 'arch';
    x: number;
    z: number;
    /** 水平半径（米）。 */
    r: number;
    /** 底面局部高度（相对 floorY）。 */
    y: number;
    /** 高度（米）。 */
    h: number;
}

export interface BlobSpec {
    x: number;
    y: number;
    z: number;
    r: number;
    tint: string;
}

export interface TreeSpec {
    x: number;
    z: number;
    baseY: number;
    scale: number;
    height: number;
    blobs: BlobSpec[];
    /** 灯串在树上的挂点（相对桌心 + floorY 的局部坐标）。 */
    anchor: Vec3;
}

export interface CrescentSpec {
    x: number;
    y: number;
    z: number;
    r: number;
    innerR: number;
    offset: number;
    depth: number;
}

export interface ChandelierSpec {
    x: number;
    y: number;
    z: number;
    ringR: number;
    ringY: number;
    finialY: number;
}

export interface FeastPlanStats {
    tubes: number;
    bulbs: number;
    stars: number;
    crystals: number;
    beads: number;
    roses: number;
    blues: number;
    leaves: number;
    halos: number;
    trees: number;
    /** 座位圈 / 椅背外沿估计（相对桌心）。 */
    seatRing: number;
    chairOuter: number;
    /** 所有落地物离椅背外沿的最小余量（米，正数 = 不压椅子）。 */
    minFootClear: number;
    /** 主位方向扇区里是否出现了落地物（false = 通过）。 */
    mainSeatBlocked: boolean;
}

export interface FeastPlan {
    floorY: number;
    tableH: number;
    tableR: number;
    rugRadius: number;
    mainApexY: number;
    crescent: CrescentSpec;
    chandelier: ChandelierSpec;
    tubes: TubeSpec[];
    bulbs: BulbSpec[];
    stars: StarSpec[];
    crystals: CrystalSpec[];
    beads: BeadSpec[];
    roses: RoseSpec[];
    blues: BlueSpec[];
    leaves: LeafSpec[];
    halos: HaloSpec[];
    urns: UrnSpec[];
    trees: TreeSpec[];
    /** 只含树干、花器底座、独立金属拱脚；桌面/蛋糕/花草/飘带/地毯不加碰撞。 */
    colliders: FeastColliderSpec[];
    stats: FeastPlanStats;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 0. 纯工具
 * ══════════════════════════════════════════════════════════════════════════ */

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

/** 确定性伪随机（mulberry32）：同一 seed 每次生成同一构图。 */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 无 sin 的整数哈希，用于确定性地挑颜色/微扰。 */
function hash01(i: number, salt: number): number {
    let t = Math.imul((i + 1) | 0, 0x9e3779b1 ^ (salt | 0)) >>> 0;
    t = Math.imul(t ^ (t >>> 15), 0x85ebca77) >>> 0;
    t = Math.imul(t ^ (t >>> 13), 0xc2b2ae3d) >>> 0;
    return (t ^ (t >>> 16)) >>> 0 === 0 ? 0 : ((t ^ (t >>> 16)) >>> 0) / 4294967296;
}

function mix3(a: Vec3, b: Vec3, t: number): Vec3 {
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), z: lerp(a.z, b.z, t) };
}

function norm3(x: number, y: number, z: number): Vec3 {
    const l = Math.hypot(x, y, z) || 1;
    return { x: x / l, y: y / l, z: z / l };
}

/** 与 Banquet.groundTop 同一采样口径：桌面 footprint 5×5 网格取最高点。 */
export function footprintTop(
    cx: number,
    cz: number,
    yaw: number,
    halfW: number,
    halfL: number,
    groundAt: (x: number, z: number) => number,
): number {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    let y = -Infinity;
    for (let i = -2; i <= 2; i++) {
        for (let j = -2; j <= 2; j++) {
            const u = (i / 2) * halfW;
            const v = (j / 2) * halfL;
            const h = groundAt(cx + u * c + v * s, cz - u * s + v * c);
            if (h > y) y = h;
        }
    }
    return Number.isFinite(y) ? y : 0;
}

/** 悬链线近似（抛物线垂坠）：两端点 + 中点下垂 sag。 */
export function swagPoints(a: Vec3, b: Vec3, sag: number, segments = 14): Vec3[] {
    const out: Vec3[] = [];
    for (let i = 0; i <= segments; i++) {
        const t = i / segments;
        const p = mix3(a, b, t);
        p.y -= sag * 4 * t * (1 - t);
        out.push(p);
    }
    return out;
}

/** 点采样到折线（用于灯串挂星/灯珠）。 */
export function samplePolyline(points: Vec3[], t: number): Vec3 {
    if (points.length === 0) return { x: 0, y: 0, z: 0 };
    if (points.length === 1) return { ...points[0] };
    const f = clamp01(t) * (points.length - 1);
    const i = Math.min(points.length - 2, Math.floor(f));
    return mix3(points[i], points[i + 1], f - i);
}

/** 折线长度（用于灯珠间距数）。 */
export function polylineLength(points: Vec3[]): number {
    let n = 0;
    for (let i = 1; i < points.length; i++) {
        n += Math.hypot(
            points[i].x - points[i - 1].x,
            points[i].y - points[i - 1].y,
            points[i].z - points[i - 1].z,
        );
    }
    return n;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 1. 主规划
 * ══════════════════════════════════════════════════════════════════════════ */

export function planFeastLayout(o: FeastPlanOptions): FeastPlan {
    const tableR = o.tableR;
    const tableH = o.tableH;
    const gAt = (x: number, z: number) => o.groundAt(o.tableX + x, o.tableZ + z) - o.floorY;
    const rand = mulberry32(0x5f3759df);

    const tubes: TubeSpec[] = [];
    const bulbs: BulbSpec[] = [];
    const stars: StarSpec[] = [];
    const crystals: CrystalSpec[] = [];
    const beads: BeadSpec[] = [];
    const roses: RoseSpec[] = [];
    const blues: BlueSpec[] = [];
    const leaves: LeafSpec[] = [];
    const halos: HaloSpec[] = [];
    const urns: UrnSpec[] = [];
    const trees: TreeSpec[] = [];
    const archFeet: Array<{ x: number; z: number; y: number; r: number }> = [];
    /** 记录拱架两端的落地脚；花器紧贴的脚在汇总时合并进花器。 */
    const addArchFeet = (pts: Vec3[], radius: number) => {
        if (pts.length < 2) return;
        for (const p of [pts[0], pts[pts.length - 1]]) {
            archFeet.push({ x: p.x, z: p.z, y: p.y, r: radius });
        }
    };

    let tubeSerial = 0;
    const addTube = (
        points: Vec3[],
        radius: number,
        material: TubeSpec['material'] = 'gold',
        radialSegments = 6,
    ) => {
        if (points.length < 2) return;
        tubes.push({ points, radius, material, radialSegments });
        tubeSerial++;
    };
    const addChain = (a: Vec3, b: Vec3, radius = 0.008) => addTube([a, b], radius, 'gold', 4);
    const addHalo = (
        x: number, y: number, z: number,
        radius: number, color: string, strength: number,
        plane: HaloSpec['plane'] = 'billboard',
    ) => {
        halos.push({ x, y, z, radius, color, strength, plane });
    };

    /* ── 颜色池 ─────────────────────────────────────────────────────────── */
    const ROSE_TINTS = [FEAST_COLORS.rose, FEAST_COLORS.rose, FEAST_COLORS.rose, FEAST_COLORS.roseLight, '#d64f73'];
    const BLUE_TINTS = [
        FEAST_COLORS.blueIcy, FEAST_COLORS.bluePeriwinkle, FEAST_COLORS.violet,
        FEAST_COLORS.blueDeep, '#a9c8f2',
    ];
    const LEAF_TINTS = [FEAST_COLORS.leafTeal, FEAST_COLORS.leafBlue, FEAST_COLORS.leafSilver, '#4f83b5'];
    const BULB_TINTS = [
        FEAST_COLORS.champagne, FEAST_COLORS.champagne, FEAST_COLORS.champagne,
        FEAST_COLORS.roseLight, FEAST_COLORS.champagne, FEAST_COLORS.blueIcy,
    ];
    const STAR_TINTS = [FEAST_COLORS.warmWhite, FEAST_COLORS.champagne, FEAST_COLORS.champagne, FEAST_COLORS.blueIcy];

    /* ── 弧形花架（桌后 +Z 的主拱 + 两侧外缘的副拱）─────────────────────── */
    const MAIN_W = 4.10;
    const MAIN_H = 4.90;
    const MAIN_Z = 3.65;
    const SIDE_W = 1.80;
    const SIDE_H = 3.55;
    const SIDE_X = 4.90;
    const SIDE_Z = 1.10;
    const SIDE_YAW = 0.48;

    const mainMap = (lx: number, ly: number, lz: number): Vec3 => ({ x: lx, y: ly, z: MAIN_Z + lz });
    const sideMap = (sign: number) => (lx: number, ly: number, lz: number): Vec3 => {
        const yaw = sign * SIDE_YAW;
        const c = Math.cos(yaw);
        const s = Math.sin(yaw);
        return {
            x: sign * SIDE_X + lx * c + lz * s,
            y: ly,
            z: SIDE_Z - lx * s + lz * c,
        };
    };

    const arch = (
        halfW: number, h: number, zOff: number,
        map: (lx: number, ly: number, lz: number) => Vec3,
        n = 44,
    ): Vec3[] => {
        const l = map(-halfW, 0, zOff);
        const r = map(halfW, 0, zOff);
        const g0 = gAt(l.x, l.z) - 0.04;
        const g1 = gAt(r.x, r.z) - 0.04;
        const out: Vec3[] = [];
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            const th = Math.PI * t;
            const base = lerp(g0, g1, t);
            out.push(map(
                -halfW * Math.cos(th),
                base + h * Math.pow(Math.sin(th), 0.86),
                zOff,
            ));
        }
        return out;
    };
    const at = (pts: Vec3[], t: number): Vec3 => samplePolyline(pts, t);

    const mainPts = arch(MAIN_W, MAIN_H, 0, mainMap, 48);
    addTube(mainPts, 0.062, 'gold', 6);
    addArchFeet(mainPts, 0.062);
    const mainInnerA = arch(3.62, 4.38, -0.16, mainMap, 44);
    addTube(mainInnerA, 0.031, 'gold', 5);
    addArchFeet(mainInnerA, 0.031);
    const mainInnerB = arch(3.12, 3.90, -0.30, mainMap, 40);
    addTube(mainInnerB, 0.018, 'gold', 4);
    addArchFeet(mainInnerB, 0.018);

    const sideL = arch(SIDE_W, SIDE_H, 0, sideMap(-1), 40);
    const sideR = arch(SIDE_W, SIDE_H, 0, sideMap(1), 40);
    addTube(sideL, 0.044, 'gold', 6);
    addTube(sideR, 0.044, 'gold', 6);
    addArchFeet(sideL, 0.044);
    addArchFeet(sideR, 0.044);
    const sideLInner = arch(1.50, 3.08, -0.12, sideMap(-1), 36);
    const sideRInner = arch(1.50, 3.08, -0.12, sideMap(1), 36);
    addTube(sideLInner, 0.022, 'gold', 5);
    addTube(sideRInner, 0.022, 'gold', 5);
    addArchFeet(sideLInner, 0.022);
    addArchFeet(sideRInner, 0.022);

    /* ── 卷草纹：主拱双肩 + 侧拱双肩的螺旋 ────────────────────────────── */
    const addSpiral = (
        cx: number, cy: number, cz: number,
        r0: number, r1: number, turns: number, dir: number, n = 26,
    ) => {
        const pts: Vec3[] = [];
        for (let i = 0; i <= n; i++) {
            const t = i / n;
            const a = dir * Math.PI * 2 * turns * t;
            const r = lerp(r0, r1, t);
            pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, z: cz });
        }
        addTube(pts, 0.02, 'gold', 4);
    };
    for (const sign of [-1, 1] as const) {
        const sh = at(mainPts, sign < 0 ? 0.19 : 0.81);
        addSpiral(sh.x - sign * 0.62, sh.y - 0.05, MAIN_Z - 0.09, 0.5, 0.03, 1.45, sign, 28);
        const hi = at(mainPts, sign < 0 ? 0.33 : 0.67);
        addSpiral(hi.x - sign * 0.45, hi.y - 0.10, MAIN_Z - 0.12, 0.34, 0.025, 1.2, -sign, 24);
    }
    for (const sign of [-1, 1] as const) {
        const pts = sign < 0 ? sideL : sideR;
        const map = sideMap(sign);
        for (const t of [0.22, 0.78]) {
            const p = at(pts, t);
            const lx = -SIDE_W * Math.cos(Math.PI * t) - sign * 0.36;
            const c = map(lx, p.y - 0.05, -0.09);
            addSpiral(c.x, c.y, c.z, 0.3, 0.025, 1.25, sign * (t < 0.5 ? 1 : -1), 22);
        }
    }

    /* ── 月牙顶饰 ─────────────────────────────────────────────────────── */
    const mainApex = at(mainPts, 0.5);
    const crescent: CrescentSpec = {
        x: 0,
        y: mainApex.y + 0.58,
        z: MAIN_Z + 0.02,
        r: 0.64,
        innerR: 0.46,
        offset: 0.30,
        depth: 0.12,
    };
    stars.push({
        x: 0, y: crescent.y + 0.02, z: MAIN_Z - 0.09,
        size: 0.17, yaw: 0, color: FEAST_COLORS.warmWhite,
    });
    addHalo(0, crescent.y + 0.02, MAIN_Z - 0.12, 0.62, FEAST_COLORS.champagne, 0.38);

    /* ── 吊星晶灯：中央吊灯 + 提臂 + 吊链 ────────────────────────────── */
    const arm: Vec3[] = [
        { x: 0, y: mainApex.y, z: MAIN_Z },
        { x: 0, y: mainApex.y + 0.16, z: 2.75 },
        { x: 0, y: mainApex.y - 0.10, z: 1.55 },
        { x: 0, y: mainApex.y - 0.28, z: 0.62 },
        { x: 0, y: mainApex.y - 0.34, z: 0 },
    ];
    addTube(arm, 0.034, 'gold', 6);
    addSpiral(0, mainApex.y - 0.34, 0, 0.16, 0.02, 1.1, 1, 18);
    const finialY = mainApex.y - 0.72;
    const ringY = mainApex.y - 1.04;
    const ringR = 0.62;
    const chandelier: ChandelierSpec = { x: 0, y: ringY, z: 0, ringR, ringY, finialY };
    addChain({ x: 0, y: mainApex.y - 0.34, z: 0 }, { x: 0, y: finialY + 0.08, z: 0 }, 0.014);
    beads.push({ x: 0, y: finialY, z: 0, size: 0.075, color: FEAST_COLORS.gold, crystal: false });
    for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const px = Math.cos(a) * ringR;
        const pz = Math.sin(a) * ringR;
        addChain({ x: px, y: ringY + 0.05, z: pz }, { x: 0, y: finialY - 0.03, z: 0 }, 0.007);
        addChain({ x: px, y: ringY - 0.03, z: pz }, { x: px, y: ringY - 0.30, z: pz }, 0.006);
        crystals.push({
            x: px, y: ringY - 0.42, z: pz,
            size: 0.15 + (i % 2) * 0.035, yaw: a,
            color: i % 2 ? FEAST_COLORS.blueIcy : FEAST_COLORS.bluePeriwinkle,
        });
        addHalo(px, ringY - 0.42, pz, 0.22, FEAST_COLORS.blueIcy, 0.28);
    }
    const ringPts: Vec3[] = [];
    for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * Math.PI * 2;
        ringPts.push({ x: Math.cos(a) * ringR, y: ringY, z: Math.sin(a) * ringR });
    }
    addTube(ringPts, 0.027, 'gold', 6);
    addChain({ x: 0, y: ringY, z: 0 }, { x: 0, y: ringY - 0.36, z: 0 }, 0.016);
    stars.push({
        x: 0, y: ringY - 0.62, z: 0,
        size: 0.36, yaw: 0, color: FEAST_COLORS.warmWhite,
    });
    addHalo(0, ringY - 0.62, 0, 1.05, FEAST_COLORS.champagne, 0.42);
    addHalo(0, ringY, 0, 1.55, FEAST_COLORS.champagne, 0.24);
    for (let i = 0; i < 8; i++) {
        const a = ((i + 0.5) / 8) * Math.PI * 2;
        const x = Math.cos(a) * (ringR + 0.015);
        const z = Math.sin(a) * (ringR + 0.015);
        bulbs.push({ x, y: ringY + 0.02, z, radius: 0.038, color: FEAST_COLORS.champagne });
        addHalo(x, ringY + 0.02, z, 0.2, FEAST_COLORS.champagne, 0.45);
    }

    /* ── 通用挂星 ─────────────────────────────────────────────────────── */
    const hangStar = (
        top: Vec3, drop: number, size: number,
        color: string = FEAST_COLORS.champagne, yaw = 0,
    ) => {
        const y = top.y - drop - size;
        addChain(top, { x: top.x, y: y + size, z: top.z }, 0.007);
        stars.push({ x: top.x, y, z: top.z, size, yaw, color });
        addHalo(top.x, y, top.z, size * 2.4, color === FEAST_COLORS.blueIcy ? FEAST_COLORS.blueIcy : FEAST_COLORS.champagne, 0.42);
    };
    const hangCrystal = (
        top: Vec3, drop: number, size: number, color: string = FEAST_COLORS.blueIcy,
    ) => {
        const y = top.y - drop - size;
        addChain(top, { x: top.x, y: y + size, z: top.z }, 0.006);
        crystals.push({ x: top.x, y, z: top.z, size, yaw: rand() * 6.28, color });
        addHalo(top.x, y, top.z, size * 2.2, color, 0.26);
    };

    /* ── 花团：玫瑰 + 银蓝花 + 叶片 ──────────────────────────────────── */
    let flowerSerial = 0;
    const addBlue = (x: number, y: number, z: number, size: number) => {
        flowerSerial++;
        blues.push({
            x, y, z, size,
            color: BLUE_TINTS[Math.floor(hash01(flowerSerial, 11) * BLUE_TINTS.length) % BLUE_TINTS.length],
        });
    };
    const addLeaf = (
        x: number, y: number, z: number, len: number,
        dir: Vec3, roll = (rand() - 0.5) * 0.9,
    ) => {
        flowerSerial++;
        leaves.push({
            x, y, z, len, wid: len * 0.37,
            dir,
            roll,
            color: LEAF_TINTS[Math.floor(hash01(flowerSerial, 23) * LEAF_TINTS.length) % LEAF_TINTS.length],
        });
    };
    /** 在中心点周围做一团花（玫瑰花口朝 dir 辅以放射）。 */
    const addCluster = (
        cx: number, cy: number, cz: number,
        radius: number, roseN: number, blueN: number, leafN: number,
        face: Vec3, scale = 1,
    ) => {
        for (let i = 0; i < roseN; i++) {
            const a = (i / roseN) * Math.PI * 2 + hash01(flowerSerial + i, 5) * 0.9;
            const rr = radius * (i === 0 ? 0 : 0.55 + hash01(flowerSerial + i, 7) * 0.4);
            const x = cx + Math.cos(a) * rr;
            const y = cy + Math.sin(a) * rr * 0.9;
            const z = cz + (hash01(flowerSerial + i, 9) - 0.5) * radius * 0.5;
            const size = (0.085 + hash01(flowerSerial + i, 13) * 0.045) * scale;
            const dir = norm3(face.x + Math.cos(a) * 0.32, face.y + Math.sin(a) * 0.32, face.z);
            roses.push({
                x, y, z, size, dir,
                roll: (hash01(flowerSerial + i, 17) - 0.5) * 1.4,
                color: ROSE_TINTS[Math.floor(hash01(flowerSerial + i, 19) * ROSE_TINTS.length) % ROSE_TINTS.length],
            });
        }
        for (let i = 0; i < blueN; i++) {
            const a = (i / blueN) * Math.PI * 2 + 0.7;
            const rr = radius * (0.6 + hash01(flowerSerial + i, 29) * 0.55);
            addBlue(
                cx + Math.cos(a) * rr,
                cy + Math.sin(a) * rr * 0.85 + 0.03,
                cz + (hash01(flowerSerial + i, 31) - 0.5) * radius * 0.55,
                0.038 * scale + hash01(flowerSerial + i, 37) * 0.022 * scale,
            );
        }
        for (let i = 0; i < leafN; i++) {
            const a = (i / leafN) * Math.PI * 2 + 0.25;
            const rr = radius * (0.35 + hash01(flowerSerial + i, 41) * 0.5);
            const dx = Math.cos(a);
            const dy = Math.sin(a) * 0.8;
            leaf(
                cx + dx * rr, cy + dy * rr, cz - radius * 0.25,
                (0.20 + hash01(flowerSerial + i, 43) * 0.12) * scale,
                norm3(dx + face.x * 0.4, dy + face.y * 0.4 + 0.15, face.z * 0.6 - 0.15),
            );
        }
    };
    function leaf(x: number, y: number, z: number, len: number, dir: Vec3) {
        addLeaf(x, y, z, len, dir);
    }

    /* ── 主拱花环（避开顶饰月牙与中心吊臂）─────────────────────────────── */
    const faceFront = { x: 0, y: 0.1, z: -1 };
    for (const sign of [-1, 1] as const) {
        for (const t of [0.105, 0.19, 0.275, 0.36, 0.44]) {
            const p = at(mainPts, sign < 0 ? t : 1 - t);
            const off = (hash01(Math.round(t * 1000) + (sign > 0 ? 77 : 0), 3) - 0.5) * 0.12;
            addCluster(p.x, p.y, MAIN_Z - 0.11 + off, 0.28, 3, 4, 4, faceFront, 1.03);
        }
    }
    // 中心花冠（月牙下方）
    for (let i = 0; i < 5; i++) {
        const x = lerp(-0.42, 0.42, i / 4);
        const y = mainApex.y + [0.12, 0.28, 0.16, 0.02, 0.2][i];
        roses.push({
            x, y, z: MAIN_Z - 0.16 + (i % 2) * 0.05,
            size: 0.10 + (i % 2) * 0.02,
            dir: norm3(x * 0.5, 0.15, -1),
            roll: (i - 2) * 0.2,
            color: ROSE_TINTS[i % ROSE_TINTS.length],
        });
    }
    for (let i = 0; i < 7; i++) {
        addBlue(-0.48 + i * 0.16, mainApex.y - 0.06 + (i % 2) * 0.16, MAIN_Z - 0.21, 0.042 + (i % 3) * 0.008);
    }
    for (let i = 0; i < 6; i++) {
        const dx = -0.5 + i * 0.2;
        addLeaf(dx, mainApex.y + 0.05 + (i % 2) * 0.14, MAIN_Z - 0.24, 0.24, norm3(Math.sign(dx || 1) * 0.8, 0.35, -0.5));
    }

    /* ── 侧拱花环 + 吊星/水晶 ─────────────────────────────────────────── */
    for (const sign of [-1, 1] as const) {
        const pts = sign < 0 ? sideL : sideR;
        const map = sideMap(sign);
        const face = norm3(sign * 0.25, 0.12, -1);
        for (const t of [0.16, 0.29, 0.42, 0.58, 0.71, 0.84]) {
            const p = at(pts, t);
            const c = map(-SIDE_W * Math.cos(Math.PI * t), p.y, -0.10);
            addCluster(c.x, c.y, c.z, 0.25, 2, 4, 3, face, 0.94);
        }
        hangStar(at(pts, 0.5), 0.34, 0.18, sign < 0 ? FEAST_COLORS.champagne : FEAST_COLORS.warmWhite, sign * 0.25);
        hangCrystal(at(pts, 0.30), 0.22, 0.10, FEAST_COLORS.blueIcy);
        hangCrystal(at(pts, 0.70), 0.22, 0.10, FEAST_COLORS.bluePeriwinkle);
    }

    /* ── 主拱吊星 + 水晶 ──────────────────────────────────────────────── */
    for (const sign of [-1, 1] as const) {
        const tStars: Array<[number, number, number]> = [[0.25, 0.34, 0.17], [0.34, 0.34, 0.20], [0.41, 0.48, 0.23]];
        tStars.forEach(([t, drop, size], i) => {
            const p = at(mainPts, sign < 0 ? t : 1 - t);
            hangStar(
                { x: p.x, y: p.y, z: MAIN_Z - 0.04 }, drop, size,
                i === 2 ? FEAST_COLORS.blueIcy : STAR_TINTS[(i + (sign > 0 ? 1 : 0)) % STAR_TINTS.length],
                sign * 0.22,
            );
        });
        const tCry: Array<[number, number, number]> = [[0.18, 0.22, 0.09], [0.30, 0.24, 0.11], [0.46, 0.28, 0.12]];
        for (const [t, drop, size] of tCry) {
            const p = at(mainPts, sign < 0 ? t : 1 - t);
            hangCrystal({ x: p.x, y: p.y, z: MAIN_Z - 0.05 }, drop, size, sign < 0 ? FEAST_COLORS.blueIcy : FEAST_COLORS.bluePeriwinkle);
        }
    }

    /* ── 树（桌外两侧各两棵，给灯串做挂点）─────────────────────────────── */
    const addTree = (x: number, z: number, h: number, s: number, seed: number) => {
        const baseY = gAt(x, z);
        const leanX = (x < 0 ? -1 : 1) * 0.26 * s;
        const leanZ = 0.1 * s;
        const trunkBase = { x, y: baseY - 0.05, z };
        const trunkMid = { x: x + leanX * 0.35, y: baseY + h * 0.34, z: z + leanZ * 0.35 };
        const trunkTop = { x: x + leanX, y: baseY + h * 0.60, z: z + leanZ };
        addTube([trunkBase, trunkMid, trunkTop], 0.17 * s, 'bark', 7);
        addTube([trunkMid, { x: trunkTop.x, y: trunkTop.y + 0.35, z: trunkTop.z }], 0.10 * s, 'bark', 6);

        const topY = baseY + h * 0.72;
        const defs: Array<{ dx: number; dy: number; dz: number; r: number; tint: string }> = [
            { dx: 0.0, dy: 0.45, dz: 0.0, r: 1.22, tint: FEAST_COLORS.indigo },
            { dx: -0.85, dy: 0.02, dz: 0.18, r: 1.02, tint: FEAST_COLORS.indigoMid },
            { dx: 0.9, dy: 0.10, dz: -0.12, r: 0.98, tint: FEAST_COLORS.tealTop },
            { dx: -0.25, dy: -0.45, dz: -0.55, r: 0.9, tint: FEAST_COLORS.indigoDeep },
            { dx: 0.35, dy: -0.4, dz: 0.6, r: 0.9, tint: FEAST_COLORS.indigoMid },
            { dx: 0.05, dy: 0.95, dz: 0.05, r: 0.78, tint: FEAST_COLORS.silverTop },
        ];
        const blobs: BlobSpec[] = defs.map((d, i) => {
            const jx = (hash01(seed + i, 51) - 0.5) * 0.28 * s;
            const jz = (hash01(seed + i, 53) - 0.5) * 0.28 * s;
            return {
                x: x + leanX + (d.dx + jx) * s,
                y: topY + (d.dy + (hash01(seed + i, 55) - 0.5) * 0.2) * s,
                z: z + leanZ + (d.dz + jz) * s,
                r: d.r * s,
                tint: d.tint,
            };
        });
        const branchHub = { x: trunkTop.x, y: trunkTop.y + 0.25, z: trunkTop.z };
        for (let i = 0; i < 4; i++) {
            const b = blobs[i + 1];
            addTube([
                branchHub,
                { x: (branchHub.x + b.x) * 0.5, y: (branchHub.y + b.y) * 0.5 + 0.12, z: (branchHub.z + b.z) * 0.5 },
                { x: b.x, y: b.y - b.r * 0.25, z: b.z },
            ], 0.045 * s, 'bark', 5);
        }

        const toTable = x < 0 ? 1 : -1;
        const anchor: Vec3 = {
            x: x + toTable * 0.92 * s,
            y: baseY + h * 0.66,
            z: z + 0.1,
        };
        trees.push({ x, z, baseY, scale: s, height: h, blobs, anchor });

        // 树冠里的暖星（挂在枝上，2~3 颗）
        const lanterns: Array<[number, number, number, number]> = [
            [-0.55, 0.55, 0.5, 0.13], [0.62, 0.42, 0.42, 0.11], [0.05, -0.42, 0.62, 0.10],
        ];
        const ln = s > 0.95 ? 3 : 2;
        for (let i = 0; i < ln; i++) {
            const [dx, dz, drop, size] = lanterns[i];
            const top = {
                x: x + leanX + dx * s,
                y: topY + 0.45 * s,
                z: z + leanZ + dz * s,
            };
            hangStar(top, drop * s, size * s, i === 1 ? FEAST_COLORS.blueIcy : FEAST_COLORS.champagne, i * 0.7 - 0.4);
        }
        addHalo(x, baseY + 0.06, z, 1.7 * s, FEAST_COLORS.champagne, 0.15, 'xz');
        // 树脚小花
        for (let i = 0; i < 5; i++) {
            const a = (i / 5) * Math.PI * 2 + seed;
            const rr = (0.35 + hash01(seed + i, 61) * 0.3) * s;
            addBlue(x + Math.cos(a) * rr, baseY + 0.10, z + Math.sin(a) * rr, 0.045 * s);
        }
        for (let i = 0; i < 3; i++) {
            const a = (i / 3) * Math.PI * 2 + seed + 0.4;
            addLeaf(x + Math.cos(a) * 0.5 * s, baseY + 0.12, z + Math.sin(a) * 0.5 * s, 0.28 * s, norm3(Math.cos(a), 0.5, Math.sin(a)));
        }
    };
    addTree(-8.8, 2.4, 5.2, 1.0, 3);
    addTree(8.8, 2.4, 5.2, 1.0, 9);
    addTree(-9.4, -1.4, 4.1, 0.86, 15);
    addTree(9.4, -1.4, 4.1, 0.86, 21);
    const bigTreeL = trees[0];
    const bigTreeR = trees[1];

    /* ── 灯串：主拱肩 → 侧拱顶 → 树；灯珠 + 灯串中段挂星 ───────────────── */
    const addString = (a: Vec3, b: Vec3, sag: number, starColor: string, withStar: boolean) => {
        const pts = swagPoints(a, b, sag, 18);
        addTube(pts, 0.0085, 'gold', 4);
        const len = polylineLength(pts);
        const n = Math.max(7, Math.round(len / 0.36));
        for (let i = 0; i < n; i++) {
            const t = (i + 0.5) / n;
            const p = samplePolyline(pts, t);
            const color = BULB_TINTS[(i + Math.round(sag * 100)) % BULB_TINTS.length];
            bulbs.push({ x: p.x, y: p.y - 0.055, z: p.z, radius: 0.042 + (i % 3) * 0.004, color });
            addHalo(p.x, p.y - 0.055, p.z, 0.23, color === FEAST_COLORS.champagne ? FEAST_COLORS.champagne : color, 0.44);
        }
        if (withStar) {
            const mid = samplePolyline(pts, 0.5);
            hangStar({ x: mid.x, y: mid.y, z: mid.z }, 0.30, 0.15, starColor, 0.3);
        }
    };
    for (const sign of [-1, 1] as const) {
        const sidePts = sign < 0 ? sideL : sideR;
        const sideApex = at(sidePts, 0.5);
        const shoulder = at(mainPts, sign < 0 ? 0.225 : 0.775);
        addString({ x: shoulder.x, y: shoulder.y, z: MAIN_Z - 0.03 }, { x: sideApex.x, y: sideApex.y, z: sideApex.z }, 0.52, FEAST_COLORS.champagne, true);
        const tree = sign < 0 ? bigTreeL : bigTreeR;
        addString({ x: sideApex.x, y: sideApex.y, z: sideApex.z }, { ...tree.anchor }, 0.62, FEAST_COLORS.blueIcy, true);
    }

    /* ── 落地金柱花瓮（主拱脚 ×2 + 侧拱外脚 ×2）───────────────────────── */
    const addUrn = (x: number, z: number, scale: number) => {
        const y = gAt(x, z);
        urns.push({ x, y, z, scale });
        // 花束中心压在瓮口上方一点，让最下层花瓣/叶片盖住金瓮沿（不悬空）
        const cy = y + 1.14 * scale;
        const faceUp = norm3(-x * 0.25, 0.65, -z * 0.25);
        // 6 朵玫瑰成球状花束
        for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2 + 0.4;
            const rr = i === 0 ? 0 : 0.30 * scale;
            const ox = Math.cos(a) * rr;
            const oz = Math.sin(a) * rr * 0.75;
            const oy = i === 0 ? 0.20 * scale : -0.02 * scale + (i % 2) * 0.12 * scale;
            roses.push({
                x: x + ox, y: cy + oy, z: z + oz,
                size: (0.11 + hash01(i, 71) * 0.035) * scale,
                dir: norm3(ox + faceUp.x * 0.6, oy + 0.4, oz + faceUp.z * 0.6),
                roll: (hash01(i, 73) - 0.5) * 1.2,
                color: ROSE_TINTS[Math.floor(hash01(i, 79) * ROSE_TINTS.length) % ROSE_TINTS.length],
            });
        }
        for (let i = 0; i < 11; i++) {
            const a = (i / 11) * Math.PI * 2 + 0.15;
            const rr = (0.22 + hash01(i, 83) * 0.26) * scale;
            addBlue(
                x + Math.cos(a) * rr, cy + (i % 3 - 1) * 0.09 * scale, z + Math.sin(a) * rr * 0.8,
                (0.042 + hash01(i, 89) * 0.02) * scale,
            );
        }
        for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2 + 0.3;
            const rr = (0.25 + hash01(i, 97) * 0.2) * scale;
            addLeaf(
                x + Math.cos(a) * rr, cy - 0.04 * scale + (i % 2) * 0.1 * scale, z + Math.sin(a) * rr,
                (0.30 + hash01(i, 101) * 0.12) * scale,
                norm3(Math.cos(a) * 0.9, i % 2 ? 0.75 : -0.35, Math.sin(a) * 0.9),
            );
        }
        // 垂下的两枝叶
        for (let i = 0; i < 2; i++) {
            const a = (i === 0 ? -0.7 : 0.7) + (x < 0 ? 2.6 : 3.6);
            addLeaf(x + Math.cos(a) * 0.36 * scale, cy - 0.12 * scale, z + Math.sin(a) * 0.36 * scale, 0.38 * scale,
                norm3(Math.cos(a) * 0.7, -0.8, Math.sin(a) * 0.7));
            addBlue(x + Math.cos(a) * 0.42 * scale, cy - 0.24 * scale, z + Math.sin(a) * 0.42 * scale, 0.04 * scale);
        }
        addHalo(x, cy + 0.05, z, 0.82 * scale, FEAST_COLORS.champagne, 0.24);
        addHalo(x, y + 0.06, z, 1.05 * scale, FEAST_COLORS.champagne, 0.14, 'xz');
    };
    addUrn(-MAIN_W, MAIN_Z, 1.0);
    addUrn(MAIN_W, MAIN_Z, 1.0);
    addUrn(sideL[0].x, sideL[0].z, 0.92);
    addUrn(sideR[40].x, sideR[40].z, 0.92);

    /* ── 桌缘装饰（仅 +Z 背侧与两侧，主位 −Z 留空）─────────────────────── */
    const RIM_HALF = 1.92;
    const rimPoint = (a: number, r: number, y: number): Vec3 => ({
        x: Math.sin(a) * r, y, z: Math.cos(a) * r,
    });
    const rimPts: Vec3[] = [];
    for (let i = 0; i <= 44; i++) {
        rimPts.push(rimPoint(lerp(-RIM_HALF, RIM_HALF, i / 44), tableR + 0.045, tableH - 0.055));
    }
    addTube(rimPts, 0.012, 'gold', 4);
    const beadN = 68;
    for (let i = 0; i < beadN; i++) {
        const a = lerp(-RIM_HALF + 0.04, RIM_HALF - 0.04, i / (beadN - 1));
        const p = rimPoint(a, tableR + 0.068, tableH - 0.035);
        beads.push({
            x: p.x, y: p.y, z: p.z,
            size: 0.015 + (i % 3) * 0.003,
            color: i % 4 === 0 ? FEAST_COLORS.roseLight : i % 4 === 2 ? FEAST_COLORS.blueIcy : FEAST_COLORS.champagne,
            crystal: false,
        });
    }
    const swagSegs = 9;
    for (let s = 0; s < swagSegs; s++) {
        const a0 = lerp(-RIM_HALF + 0.06, RIM_HALF - 0.06, s / swagSegs);
        const a1 = lerp(-RIM_HALF + 0.06, RIM_HALF - 0.06, (s + 1) / swagSegs);
        for (let i = 1; i < 7; i++) {
            const t = i / 7;
            const a = lerp(a0, a1, t);
            const p = rimPoint(a, tableR + 0.085, tableH - 0.075 - 0.17 * 4 * t * (1 - t));
            if (i % 2 === 0) {
                beads.push({ x: p.x, y: p.y, z: p.z, size: 0.016, color: FEAST_COLORS.gold, crystal: false });
            } else {
                crystals.push({
                    x: p.x, y: p.y, z: p.z, size: 0.04,
                    yaw: a, color: i % 4 === 1 ? FEAST_COLORS.blueIcy : FEAST_COLORS.roseLight,
                });
            }
        }
    }
    for (const a of [-1.62, -1.16, -0.72, -0.28, 0.28, 0.72, 1.16, 1.62]) {
        const p = rimPoint(a, tableR + 0.085, tableH - 0.005);
        const face = norm3(Math.sin(a) * 0.55, 0.35, Math.cos(a) * 0.55);
        addCluster(p.x, p.y, p.z, 0.085, 2, 3, 2, face, 0.52);
        addHalo(p.x, p.y + 0.04, p.z, 0.3, FEAST_COLORS.champagne, 0.18);
    }

    /* ── 桌下暖光地毯 + 中央暖光池 ──────────────────────────────────────
     * 贴图/草地的清草内圈是 `TABLE_R + 0.95`（venueClearance），地毯半径必须收在
     * 清草圈以内，否则草会从地毯外缘穿出来；纹理外缘再做透明羽化。 */
    const rugRadius = tableR + 0.90;
    addHalo(0, 0.07, 0, tableR * 1.18, FEAST_COLORS.champagne, 0.24, 'xz');
    // 花架后的环境暖光（让金色轮廓从深靛蓝背景里分离出来）
    addHalo(0, mainApex.y * 0.70, MAIN_Z + 0.35, 3.0, FEAST_COLORS.champagne, 0.10);

    /* ── 统计与净空校验 ───────────────────────────────────────────────── */
    const seatRing = tableR + 0.42;
    const chairOuter = seatRing + 0.30;
    let minFootClear = Infinity;
    let mainSeatBlocked = false;
    const checkFoot = (x: number, z: number, radius: number) => {
        const d = Math.hypot(x, z) - radius;
        if (d < minFootClear) minFootClear = d;
        // 主位方向（−Z）±60° 扇区不允许任何落地物
        const ang = Math.atan2(x, -z);
        if (Math.abs(ang) < Math.PI / 3) mainSeatBlocked = true;
    };
    for (const u of urns) checkFoot(u.x, u.z, 0.33 * u.scale);
    checkFoot(-MAIN_W, MAIN_Z, 0.10);
    checkFoot(MAIN_W, MAIN_Z, 0.10);
    checkFoot(sideL[0].x, sideL[0].z, 0.10);
    checkFoot(sideR[40].x, sideR[40].z, 0.10);
    checkFoot(sideL[40].x, sideL[40].z, 0.10);
    checkFoot(sideR[0].x, sideR[0].z, 0.10);
    for (const t of trees) checkFoot(t.x, t.z, 0.42 * t.scale);
    // 主位本身的坐标在 −Z：校验用真实主位方向而不是假定
    const mainDx = o.mainSeat[0] - o.tableX;
    const mainDz = o.mainSeat[1] - o.tableZ;
    if (mainDz < 0 && mainDx === 0) {
        // 当前会场标准朝向（+Z 背侧）；只有标准朝向才用上面的扇区判定
    } else if (mainDz > 0) {
        mainSeatBlocked = true; // 主位在 +Z 时本布局会挡主位 → 需调整
    }
    // 换算成「离椅背外沿还剩多少米」，正数 = 不压椅子
    const footGap = Number.isFinite(minFootClear) ? minFootClear - chairOuter : 0;

    /* ── 落地碰撞体 ─────────────────────────────────────────────────────
     * 树干按根部圆管半径 0.17×scale；花器按瓮身最大半径 0.33×scale、高 1.0×scale；
     * 拱脚按各自金属管半径，紧贴花器底座的（主拱外脚、侧拱外脚）合并进花器。
     * 拱门中间、主位 −Z 与桌椅/蛋糕/花草饰物全部不在此表。 */
    const colliders: FeastColliderSpec[] = [];
    for (const t of trees) {
        colliders.push({
            kind: 'tree', x: t.x, z: t.z, r: 0.17 * t.scale,
            y: t.baseY - 0.05, h: t.height,
        });
    }
    for (const u of urns) {
        colliders.push({
            kind: 'urn', x: u.x, z: u.z, r: 0.33 * u.scale,
            y: u.y, h: 1.0 * u.scale,
        });
    }
    for (const f of archFeet) {
        // 与花器同心的拱脚并进花器（只留一个窄碰撞体）。
        if (urns.some((u) => Math.hypot(u.x - f.x, u.z - f.z) < 0.03)) continue;
        if (colliders.some((c) => c.kind === 'arch' && Math.hypot(c.x - f.x, c.z - f.z) < 0.03)) continue;
        colliders.push({
            kind: 'arch', x: f.x, z: f.z, r: f.r, y: f.y,
            // 拱脚从地面起向上延伸；窄圆柱只覆盖脚部一段，避免把整根拱肋变成墙。
            h: 0.9,
        });
    }

    return {
        floorY: o.floorY,
        tableH,
        tableR,
        rugRadius,
        mainApexY: mainApex.y,
        crescent,
        chandelier,
        tubes,
        bulbs,
        stars,
        crystals,
        beads,
        roses,
        blues,
        leaves,
        halos,
        urns,
        trees,
        colliders,
        stats: {
            tubes: tubeSerial,
            bulbs: bulbs.length,
            stars: stars.length,
            crystals: crystals.length,
            beads: beads.length,
            roses: roses.length,
            blues: blues.length,
            leaves: leaves.length,
            halos: halos.length,
            trees: trees.length,
            seatRing,
            chairOuter,
            minFootClear: footGap,
            mainSeatBlocked,
        },
    };
}
