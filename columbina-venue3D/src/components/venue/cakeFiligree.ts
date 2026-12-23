/**
 * cakeFiligree.ts —— 生日宴蛋糕的程序化花丝层（纯几何 + 顶点色，零贴图、零灯、零透明）。
 *
 * 坐标用蛋糕 GLB 局部系（minY = -0.955），由调用方按 ?bcake 的总高系数 s 缩放，
 * 并与蛋糕本体一样再抬 CAKE_LIFT_Y*s 落到桌面（只缩放一次、只抬升一次）。
 * 位置来自实测各层包络 CakeFiligreeTiers，贴包络外缘加余量，避免悬空/穿模。
 * 默认不自发光（emissive 黑、强度 0）；输出一份可合并 BufferGeometry，
 * 在 Banquet.tsx 与已有月相合进同一个 Mesh + 共享材质，不新增 cake 侧 draw。
 */
import * as THREE from 'three';

export type RGB = readonly [number, number, number];

const TAU = Math.PI * 2;
const GOLD_HI: RGB = [0.96, 0.86, 0.63];
const GOLD: RGB = [0.84, 0.66, 0.36];
const GOLD_DK: RGB = [0.55, 0.39, 0.17];
const CREAM: RGB = [0.98, 0.92, 0.82];
const PEARL_HI: RGB = [1.0, 0.95, 0.86];
const PEARL_LO: RGB = [0.82, 0.74, 0.62];
const ICE_HI: RGB = [0.78, 0.92, 0.98];
const ICE: RGB = [0.56, 0.79, 0.90];
const ICE_DK: RGB = [0.30, 0.52, 0.68];

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export interface Vec3 {
    x: number;
    y: number;
    z: number;
}

/** 一层蛋糕的实测包络（局部系）：中心 + 半轴。 */
export interface LayerEnv {
    cx: number;
    cz: number;
    rx: number;
    rz: number;
}

/** 各层包络（Banquet.tsx 在对应高度用 cakeEnvelope 实测后传入）。 */
export interface CakeFiligreeTiers {
    baseRim: LayerEnv;
    tier1: LayerEnv;
    tier1Low?: LayerEnv;
    tier1Mid?: LayerEnv;
    tier1Top?: LayerEnv;
    tier2: LayerEnv;
    tier2Low?: LayerEnv;
    tier2Top?: LayerEnv;
    tier3: LayerEnv;
    tier3Low?: LayerEnv;
}

export interface CakeFiligreeOptions {
    tiers: CakeFiligreeTiers;
    topY: number;
    baseY: number;
}

/* ── 真实 GLB 落位常量（Wedding_Cake_3tier_CCBY3.glb 实测）──────────────────
 * 模型原始 bbox y ∈ [-0.955, 1.012]，总高 1.967（含 0.955 以上自带的小顶饰）。
 * 蛋糕本体 clone 落位：`scale = CAKE_H / CAKE_MODEL_H`、`position.y = 0.955 * scale`
 * （把模型底面 -0.955 抬到桌面 y=0）。装饰几何一律用**模型局部系**构建（minY=-0.955），
 * 再套用与本体完全相同的 scale + lift ⇒ 只缩放一次、只抬升一次，本体与装饰不会错层。 */
export const CAKE_MODEL_H = 1.967;
/** 模型最低点 y 的绝对值：落位时必须上抬 `CAKE_LIFT_Y * scale`。 */
export const CAKE_LIFT_Y = 0.955;
export const CAKE_MIN_Y = -0.955;
/** 最上层蛋糕的**上表面**（模型局部 y）：真实 GLB 实测 0.955，往上 1.012 是顶饰小柱尖。 */
export const CAKE_TOP_FACE_Y = 0.955;
/** 整模最高点（顶饰小柱尖，模型局部 y）。 */
export const CAKE_MODEL_TOP_Y = 1.012;

export interface CakePlacement {
    scale: number;
    liftY: number;
}
/** 蛋糕总高（米）→ 与本体一致的落位变换（scale + y 抬升）。 */
export function cakePlacement(totalHeight: number): CakePlacement {
    const scale = totalHeight / CAKE_MODEL_H;
    return { scale, liftY: CAKE_LIFT_Y * scale };
}
/** 模型局部 y → 蛋糕组（原点 = 桌面）y；只应用一次 scale+lift。 */
export function cakePlacedY(localY: number, p: CakePlacement): number {
    return localY * p.scale + p.liftY;
}

/* ── 顶冠（月面帽 / 月牙 / 星芒）共享布局（模型局部系）────────────────────── */
export interface CakeCrownLayout {
    capR: number;
    capY: number;
    crownY: number;
    crescentR: number;
    starY: number;
    starR: number;
    starDepth: number;
    starOffsetX: number;
}
/**
 * 月面帽（上半球）底圈坐在顶层上表面 `CAKE_TOP_FACE_Y`（不再悬在顶饰尖 1.012 上）；
 * 月牙最低点留 `0.12R` 净空高于帽顶，冠星落在月牙凹口上方。
 */
export function cakeCrownLayout(topRx: number, topRz: number): CakeCrownLayout {
    const topR = (topRx + topRz) / 2;
    const capR = topR * 0.72;
    const capY = CAKE_TOP_FACE_Y - 0.002;   // 底圈略压进顶面 2 mm，避免一条悬空缝
    const crescentR = capR * 0.90;
    const crownY = capY + capR + crescentR * 1.12; // 月牙最低点 = 帽顶 + 0.12R
    return {
        capR, capY, crownY, crescentR,
        starY: crownY + crescentR * 0.16,
        starR: crescentR * 0.40,
        starDepth: crescentR * 0.10,
        starOffsetX: crescentR * 0.10,
    };
}

/* ── 月相腰带（8 枚月相徽 + 深色细轨道环）布局（模型局部系）───────────────── */
export interface MoonBandLayout {
    cx: number;
    cz: number;
    y: number;
    radius: number;
    phaseR: number;
    pad: number;
}
/** 腰带挂在第二层（中层，模型局部 y ∈ [-0.10, 0.45]）的上部墙面，不再悬在层间空洞。 */
export const MOON_BAND_Y = 0.36;
/** 环面与中层实测包络之间的净空（模型局部单位，约 1.9 cm 实物）。 */
export const MOON_BAND_PAD = 0.024;
/**
 * 以中层实测包络（tier2Top）为准：环心跟随该层中心，半径 = 最大半轴 + 净空。
 * 圆形环半径取 max(rx, rz) ⇒ 任一角度都在椭圆截面之外；不回退到旧版 ×1.24 的大圈。
 */
export function moonBandLayout(
    tiers: CakeFiligreeTiers | null | undefined,
    envMid?: { rx: number; rz: number } | null,
): MoonBandLayout {
    const e = tiers ? (tiers.tier2Top ?? tiers.tier2) : null;
    const rx = e ? e.rx : (envMid ? envMid.rx : 0.45);
    const rz = e ? e.rz : (envMid ? envMid.rz : 0.45);
    const r = Math.max(rx, rz);
    /* 与花丝同口径：实测截面斜向最多再鼓 2.4%，圆环取 max 半轴 ×1.024 + 净空。 */
    const RING_K = 1.024;
    return {
        cx: e ? e.cx : 0,
        cz: e ? e.cz : 0,
        y: MOON_BAND_Y,
        radius: r * RING_K + MOON_BAND_PAD,
        phaseR: r * 0.20,
        pad: MOON_BAND_PAD,
    };
}

/** 通用三角汤构造器：position + color + index，颜色是最终线性色。 */
export class DecorGeometryBuilder {
    readonly pos: number[] = [];
    readonly col: number[] = [];
    readonly idx: number[] = [];

    get triangles(): number {
        return this.idx.length / 3;
    }

    vertex(p: Vec3, c: RGB): number {
        const i = this.pos.length / 3;
        this.pos.push(p.x, p.y, p.z);
        this.col.push(clamp01(c[0]), clamp01(c[1]), clamp01(c[2]));
        return i;
    }

    addTri(a: Vec3, ca: RGB, b: Vec3, cb: RGB, c: Vec3, cc: RGB): void {
        const i = this.vertex(a, ca);
        this.vertex(b, cb);
        this.vertex(c, cc);
        this.idx.push(i, i + 1, i + 2);
    }

    addQuad(a: Vec3, ca: RGB, b: Vec3, cb: RGB, c: Vec3, cc: RGB, d: Vec3, cd: RGB): void {
        const i = this.vertex(a, ca);
        this.vertex(b, cb);
        this.vertex(c, cc);
        this.vertex(d, cd);
        this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
    }

    /** 追加一份 Three 几何并烘焙矩阵；base 为统一色（useVertexColor 时再乘顶点色）。 */
    addGeometry(
        geo: THREE.BufferGeometry,
        matrix: THREE.Matrix4,
        base: RGB,
        useVertexColor = false,
    ): number {
        const g = geo.index ? geo.toNonIndexed() : geo;
        const p = g.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (!p) return 0;
        const vcAttr = useVertexColor
            ? (g.getAttribute('color') as THREE.BufferAttribute | undefined)
            : undefined;
        const v = new THREE.Vector3();
        const start = this.pos.length / 3;
        for (let i = 0; i < p.count; i++) {
            v.fromBufferAttribute(p, i).applyMatrix4(matrix);
            let r = base[0], gg = base[1], b = base[2];
            if (vcAttr) {
                r *= vcAttr.getX(i);
                gg *= vcAttr.getY(i);
                b *= vcAttr.getZ(i);
            }
            this.pos.push(v.x, v.y, v.z);
            this.col.push(clamp01(r), clamp01(gg), clamp01(b));
        }
        for (let i = 0; i < p.count; i++) this.idx.push(start + i);
        return p.count / 3;
    }

    /** 追加一份已是最终色的几何（position + color + index）。 */
    appendGeometry(geo: THREE.BufferGeometry): number {
        const p = geo.getAttribute('position') as THREE.BufferAttribute | undefined;
        const c = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
        const ix = geo.index;
        if (!p || !c) return 0;
        const start = this.pos.length / 3;
        for (let i = 0; i < p.count; i++) {
            this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
            this.col.push(clamp01(c.getX(i)), clamp01(c.getY(i)), clamp01(c.getZ(i)));
        }
        if (ix) {
            for (let i = 0; i < ix.count; i++) this.idx.push(start + ix.getX(i));
        } else {
            for (let i = 0; i < p.count; i++) this.idx.push(start + i);
        }
        return (ix ? ix.count : p.count) / 3;
    }

    toGeometry(): THREE.BufferGeometry {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
        geo.setIndex(this.idx);
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        return geo;
    }
}

/** 共享装饰材质：顶点色、双面、非透明、默认无自发光。 */
export function createDecorMaterial(): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        side: THREE.DoubleSide,
        roughness: 0.88,
        metalness: 0.08,
        emissive: new THREE.Color(0, 0, 0),
        emissiveIntensity: 0,
        transparent: false,
        depthWrite: true,
    });
}

/* ── 包络上的极坐标与局部切平面 ─────────────────────────────────────────── */
/**
 * 层壁外缘半径（从层中心量起）。⚠️ 实测（Wedding_Cake_3tier_CCBY3.glb 逐层扫描）：
 * 各层截面不是标准椭圆 —— 对角方向比 bbox 半轴最多再鼓 2.4%（底托环更大），
 * 按椭圆公式算会在斜向切进奶油/裱花里。改用「最大半轴 × 1.024」的圆环 + pad，
 * 保证 0..2π 任一角度都在该层实测包络之外（金边/新月/水滴/珠串同口径）。
 */
function ellRadius(e: LayerEnv, _a: number, pad = 0): number {
    return Math.max(e.rx, e.rz) * 1.024 + pad;
}

function surfacePoint(e: LayerEnv, a: number, pad: number, y: number): Vec3 {
    const r = ellRadius(e, a, pad);
    return { x: e.cx + Math.cos(a) * r, y, z: e.cz + Math.sin(a) * r };
}

function tangentFrame(e: LayerEnv, a: number, pad: number, y: number): {
    base: Vec3; T: Vec3; U: Vec3; N: Vec3;
} {
    const base = surfacePoint(e, a, pad, y);
    return {
        base,
        T: { x: -Math.sin(a), y: 0, z: Math.cos(a) },
        U: { x: 0, y: 1, z: 0 },
        N: { x: Math.cos(a), y: 0, z: Math.sin(a) },
    };
}

function at(base: Vec3, T: Vec3, U: Vec3, N: Vec3, t: number, u: number, n = 0): Vec3 {
    return {
        x: base.x + T.x * t + U.x * u + N.x * n,
        y: base.y + T.y * t + U.y * u + N.y * n,
        z: base.z + T.z * t + U.z * u + N.z * n,
    };
}

/* ── 构件 ──────────────────────────────────────────────────────────────── */

/** 香槟金衬边：绕层壁一圈的窄金带（竖向条带，双面材质）。 */
function addGoldBand(
    b: DecorGeometryBuilder, e: LayerEnv, y: number, height: number, pad: number, seg = 48,
): void {
    let prevTop: Vec3 | null = null;
    let prevBot: Vec3 | null = null;
    for (let i = 0; i <= seg; i++) {
        const a = (i === seg ? 0 : i / seg) * TAU;
        const top = surfacePoint(e, a, pad, y + height * 0.5);
        const bot = surfacePoint(e, a, pad, y - height * 0.5);
        if (prevTop && prevBot) {
            b.addQuad(prevBot, GOLD_DK, prevTop, GOLD_HI, top, GOLD_HI, bot, GOLD);
        }
        prevTop = top;
        prevBot = bot;
    }
}

/** 奶油珍珠：八面体低模珠（8 tris），上亮下暗。 */
function addPearl(b: DecorGeometryBuilder, c: Vec3, r: number): void {
    const ring: Vec3[] = [];
    for (let i = 0; i < 4; i++) {
        const da = (i / 4) * TAU;
        ring.push({ x: c.x + Math.cos(da) * r, y: c.y, z: c.z + Math.sin(da) * r });
    }
    const top: Vec3 = { x: c.x, y: c.y + r * 1.08, z: c.z };
    const bot: Vec3 = { x: c.x, y: c.y - r * 1.08, z: c.z };
    for (let i = 0; i < 4; i++) {
        const a = ring[i], d = ring[(i + 1) % 4];
        b.addTri(top, PEARL_HI, a, CREAM, d, CREAM);
        b.addTri(bot, PEARL_LO, a, CREAM, d, PEARL_LO);
    }
}

/** 四尖小星镶嵌，贴面微凸。dir=-1 作下垂星坠。 */
function addTinyStar(
    b: DecorGeometryBuilder, e: LayerEnv, a: number, y: number, pad: number, r: number, dir = 1,
): void {
    const { base, T, U, N } = tangentFrame(e, a, pad, y);
    const c = at(base, T, U, N, 0, 0, 0.004);
    const tipU = at(base, T, U, N, 0, dir * r * 1.1);
    const tipD = at(base, T, U, N, 0, -dir * r * 0.7);
    const tipL = at(base, T, U, N, -r * 0.62, 0);
    const tipR = at(base, T, U, N, r * 0.62, 0);
    b.addTri(c, GOLD_HI, tipU, GOLD_HI, tipL, GOLD);
    b.addTri(c, GOLD_HI, tipU, GOLD_HI, tipR, GOLD_HI);
    b.addTri(c, GOLD_HI, tipD, GOLD, tipL, GOLD);
    b.addTri(c, GOLD, tipD, GOLD, tipR, GOLD_HI);
}

/** 浅金新月镶嵌：贴层壁的平面月牙。 */
function addCrescentGem(
    b: DecorGeometryBuilder, e: LayerEnv, a: number, y: number, pad: number, R: number,
): void {
    const { base, T, U, N } = tangentFrame(e, a, pad, y);
    const d = R * 0.34;
    const rin = R * 0.80;
    const steps = 6;
    let pOuter: Vec3 | null = null;
    let pInner: Vec3 | null = null;
    let pcOuter: RGB = GOLD_HI;
    let pcInner: RGB = GOLD_DK;
    for (let i = 0; i <= steps; i++) {
        const th = Math.PI / 2 + (i / steps) * Math.PI;
        const ct = Math.cos(th), st = Math.sin(th);
        const sIn = d * ct + Math.sqrt(Math.max(0, rin * rin - d * d * st * st));
        const outer = at(base, T, U, N, R * ct, R * st);
        const inner = at(base, T, U, N, sIn * ct, sIn * st, 0.002);
        const co: RGB = i === 0 || i === steps ? GOLD_HI : GOLD;
        const ci: RGB = i === 0 || i === steps ? GOLD_HI : GOLD_DK;
        if (pOuter && pInner) {
            b.addQuad(pOuter, pcOuter, pInner, pcInner, inner, ci, outer, co);
        }
        pOuter = outer;
        pInner = inner;
        pcOuter = co;
        pcInner = ci;
    }
}

/** 冰蓝水滴宝石：贴层壁的菱形脊面水滴，微凸出壁。 */
function addTeardropGem(
    b: DecorGeometryBuilder, e: LayerEnv, a: number, y: number, pad: number, H: number,
): void {
    const { base, T, U, N } = tangentFrame(e, a, pad, y);
    const W = H * 0.34;
    const top = at(base, T, U, N, 0, H * 0.56);
    const bot = at(base, T, U, N, 0, -H * 0.46, 0.004);
    const left = at(base, T, U, N, -W, -H * 0.04, 0.002);
    const right = at(base, T, U, N, W, -H * 0.04, 0.002);
    const ridge = at(base, T, U, N, 0, -H * 0.04, 0.024);
    b.addTri(ridge, ICE_HI, top, ICE_HI, left, ICE);
    b.addTri(ridge, ICE_HI, top, ICE_HI, right, ICE);
    b.addTri(ridge, ICE, bot, ICE_DK, left, ICE);
    b.addTri(ridge, ICE, bot, ICE_DK, right, ICE);
}

/** 垂挂奶油珍珠串：金线浅弧 + 珍珠 + 弧底小星坠。 */
function addSwag(
    b: DecorGeometryBuilder, e: LayerEnv, a0: number, a1: number,
    yAnchor: number, sag: number, pad: number, pearls = 3,
): void {
    const seg = 6;
    const halfW = 0.0065;
    let pTop: Vec3 | null = null;
    let pBot: Vec3 | null = null;
    for (let i = 0; i <= seg; i++) {
        const u = i / seg;
        const a = lerp(a0, a1, u);
        const y = yAnchor - sag * Math.sin(Math.PI * u);
        const p = surfacePoint(e, a, pad, y);
        const top: Vec3 = { x: p.x, y: p.y + halfW, z: p.z };
        const bot: Vec3 = { x: p.x, y: p.y - halfW, z: p.z };
        if (pTop && pBot) b.addQuad(pTop, GOLD_HI, bot, GOLD, top, GOLD_HI, pBot, GOLD);
        pTop = top;
        pBot = bot;
    }
    for (let j = 0; j < pearls; j++) {
        const u = (j + 1) / (pearls + 1);
        const a = lerp(a0, a1, u);
        const y = yAnchor - sag * Math.sin(Math.PI * u);
        addPearl(b, surfacePoint(e, a, pad + 0.012, y - 0.008), 0.023);
    }
    addTinyStar(b, e, (a0 + a1) / 2, yAnchor - sag - 0.028, pad + 0.006, 0.03, -1);
}

export interface CrownStarOptions {
    x: number;
    y: number;
    z: number;
    r: number;
    depth?: number;
    yaw?: number;
    offsetX?: number;
}

/** 顶冠星芒：8 柄立体星（4 长 4 短）+ 冰蓝星心。 */
export function buildCrownStarGeometry(
    opts: CrownStarOptions,
): { geometry: THREE.BufferGeometry; triangles: number } | null {
    if (!(opts.r > 0)) return null;
    const R = opts.r;
    const depth = opts.depth ?? R * 0.20;
    const yaw = opts.yaw ?? Math.PI / 2;
    const offsetX = opts.offsetX ?? 0;
    const b = new DecorGeometryBuilder();
    const rim: Vec3[] = [];
    const rimCol: RGB[] = [];
    for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * TAU;
        let rr: number;
        let col: RGB;
        if (i % 2 === 0) {
            const long = i % 4 === 0;
            rr = long ? R : R * 0.60;
            col = long ? GOLD_HI : GOLD;
        } else {
            rr = R * 0.24;
            col = GOLD_DK;
        }
        rim.push({ x: Math.cos(ang) * rr, y: Math.sin(ang) * rr, z: 0 });
        rimCol.push(col);
    }
    const front: Vec3 = { x: 0, y: 0, z: depth * 0.5 };
    const back: Vec3 = { x: 0, y: 0, z: -depth * 0.5 };
    for (let i = 0; i < 16; i++) {
        const j = (i + 1) % 16;
        b.addTri(front, CREAM, rim[i], rimCol[i], rim[j], rimCol[j]);
        b.addTri(back, GOLD, rim[j], rimCol[i], rim[i], rimCol[j]);
    }
    const fz = depth * 0.5;
    const gTop: Vec3 = { x: 0, y: R * 0.30, z: fz + 0.004 };
    const gBot: Vec3 = { x: 0, y: -R * 0.30, z: fz + 0.004 };
    const gL: Vec3 = { x: -R * 0.16, y: 0, z: fz + 0.002 };
    const gR: Vec3 = { x: R * 0.16, y: 0, z: fz + 0.002 };
    const gC: Vec3 = { x: 0, y: 0, z: fz + R * 0.14 };
    b.addTri(gC, ICE_HI, gTop, ICE_HI, gL, ICE);
    b.addTri(gC, ICE_HI, gTop, ICE_HI, gR, ICE_HI);
    b.addTri(gC, ICE, gBot, ICE_DK, gL, ICE);
    b.addTri(gC, ICE, gBot, ICE_DK, gR, ICE);
    const geo = b.toGeometry();
    const m = new THREE.Matrix4().makeRotationY(yaw);
    m.setPosition(opts.x, opts.y, opts.z);
    m.multiply(new THREE.Matrix4().makeTranslation(offsetX, 0, 0));
    geo.applyMatrix4(m);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return { geometry: geo, triangles: b.triangles };
}

/** 蛋糕花丝主构造：金边 + 珍珠串 + 浅金新月 + 冰蓝水滴。 */
export function buildCakeFiligreeGeometry(
    opts: CakeFiligreeOptions,
): { geometry: THREE.BufferGeometry; triangles: number; counts: Record<string, number> } | null {
    const T = opts.tiers;
    if (!T || !T.baseRim || !T.tier1 || !T.tier2 || !T.tier3) return null;
    const t1Low = T.tier1Low ?? T.tier1;
    const t1Mid = T.tier1Mid ?? T.tier1;
    const t1Top = T.tier1Top ?? T.tier1;
    const t2Low = T.tier2Low ?? T.tier2;
    const t2Top = T.tier2Top ?? T.tier2;
    const t3Low = T.tier3Low ?? T.tier3;
    const b = new DecorGeometryBuilder();
    const counts: Record<string, number> = { bands: 0, swags: 0, crescents: 0, teardrops: 0 };

    addGoldBand(b, T.baseRim, -0.882, 0.026, 0.012);
    addGoldBand(b, t1Low, -0.660, 0.024, 0.014);
    addGoldBand(b, t1Top, -0.330, 0.024, 0.014);
    addGoldBand(b, t2Low, 0.040, 0.022, 0.014);
    addGoldBand(b, t2Top, 0.420, 0.022, 0.014);
    addGoldBand(b, T.tier3, 0.820, 0.024, 0.014);
    counts.bands = 6;

    const step = TAU / 8;
    for (let k = 0; k < 8; k++) {
        const c = (k + 0.5) * step;
        const half = step * 0.36;
        addSwag(b, t1Top, c - half, c + half, -0.345, 0.155, 0.030);
        addSwag(b, t2Top, c - half, c + half, 0.405, 0.120, 0.030);
        counts.swags += 2;
    }
    for (let k = 0; k < 8; k++) {
        const a0 = k * step;
        addCrescentGem(b, t1Mid, a0, -0.585, 0.022, 0.055);
        addTeardropGem(b, t1Mid, a0 + step * 0.5, -0.585, 0.024, 0.095);
        const a1 = (k + 0.5) * step;
        addCrescentGem(b, T.tier2, a1, 0.160, 0.022, 0.052);
        addTeardropGem(b, T.tier2, k * step, 0.160, 0.024, 0.090);
        counts.crescents += 2;
        counts.teardrops += 2;
    }
    for (let k = 0; k < 4; k++) {
        addCrescentGem(b, t3Low, k * (TAU / 4) + Math.PI / 4, 0.720, 0.022, 0.048);
        addTeardropGem(b, t3Low, k * (TAU / 4), 0.720, 0.024, 0.080);
        counts.crescents += 1;
        counts.teardrops += 1;
    }
    void opts.topY;
    void opts.baseY;
    return { geometry: b.toGeometry(), triangles: b.triangles, counts };
}
