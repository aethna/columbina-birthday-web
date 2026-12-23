/**
 * tableTrim.ts —— 宴会桌沿节庆工艺层：香槟金双道细边、靛蓝→青色浅弧分段短桌旗、
 * 绣花、金流苏与小菱星扣。单 Mesh 合批（顶点色 + 几何纹样），无贴图/灯光；贴实际桌沿，
 * 顶缘略低于桌面，布面垂挂约 6~11 cm，含流苏不超过约 16 cm，不挡膝部/蛋糕/主位。
 */
import * as THREE from 'three/webgpu';

type RGB = readonly [number, number, number];
type Pt = { x: number; y: number; z: number };
export interface TableTrimOptions {
    tableR: number; // 实际桌面半径（米）；未给 edgeR 时即全周桌沿半径
    tableH: number; // 桌高（相对宴会组地面，米）
    edgeR?: (angle: number) => number; // 非圆桌：本地方位角（0 朝 +Z）→ 实际桌沿半径
}

const TAU = Math.PI * 2;
const p = (x: number, y: number, z: number): Pt => ({ x, y, z });
const rgb = (hex: string): RGB => {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const mix = (a: RGB, b: RGB, t: number): RGB =>
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (c: RGB, k: number): RGB => [c[0] * k, c[1] * k, c[2] * k];
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

const INDIGO_TOP = rgb('#18204d'), INDIGO_MID = rgb('#25366f'), TEAL_DEEP = rgb('#23677b');
const DEEP = rgb('#111735'), TEAL_HI = rgb('#88c7d0'), SILVER = rgb('#c7dad4');
const GOLD = rgb('#d7aa5d'), GOLD_HI = rgb('#f6dca0'), GOLD_DARK = rgb('#8e642b');
const WARM = rgb('#fff0cf');

export function buildTableTrim(opts: TableTrimOptions): THREE.Mesh | null {
    const edgeR = opts.edgeR ?? (() => opts.tableR);
    const T = opts.tableH;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];

    const addV = (q: Pt, c: RGB): number => {
        const i = pos.length / 3;
        pos.push(q.x, q.y, q.z); col.push(c[0], c[1], c[2]); return i;
    };
    const tri = (a: Pt, b: Pt, c: Pt, ca: RGB, cb: RGB = ca, cc: RGB = cb): void => {
        const i = addV(a, ca); addV(b, cb); addV(c, cc); idx.push(i, i + 1, i + 2);
    };
    /** 沿折线扫细圆管；水平环取径向外侧为第一法向，顶点色带上亮下暗。 */
    const tube = (pts: Pt[], radius: number, color: RGB, sides = 5, closed = false): void => {
        const n = pts.length, base = pos.length / 3;
        if (n < 2) return;
        for (let i = 0; i < n; i++) {
            const prev = pts[closed ? (i + n - 1) % n : Math.max(0, i - 1)];
            const next = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
            let tx = next.x - prev.x, ty = next.y - prev.y, tz = next.z - prev.z;
            const tl = Math.hypot(tx, ty, tz) || 1;
            tx /= tl; ty /= tl; tz /= tl;
            let ux = -tz, uz = tx;
            const ul = Math.hypot(ux, uz);
            if (ul < 0.01) { ux = 1; uz = 0; } else { ux /= ul; uz /= ul; }
            const vx = ty * uz, vy = tz * ux - tx * uz, vz = -ty * ux;
            for (let j = 0; j < sides; j++) {
                const f = (j / sides) * TAU, cf = Math.cos(f), sf = Math.sin(f);
                addV(p(
                    pts[i].x + (ux * cf + vx * sf) * radius,
                    pts[i].y + vy * sf * radius,
                    pts[i].z + (uz * cf + vz * sf) * radius,
                ), mul(color, 0.80 + 0.30 * (0.5 - 0.5 * sf)));
            }
        }
        for (let i = 0; i < (closed ? n : n - 1); i++) {
            const a = base + i * sides, b = base + ((i + 1) % n) * sides;
            for (let j = 0; j < sides; j++) {
                const k = (j + 1) % sides;
                idx.push(a + j, a + k, b + k, a + j, b + k, b + j);
            }
        }
    };
    /** 小菱星：外凸尖点向切面轮廓放射成切面，用于绣花、星扣与流苏结。 */
    const star = (
        c: Pt, tn: Pt, rd: Pt, tips: number, ro: number, ri: number,
        depth: number, ca: RGB, cb: RGB, tip: RGB,
    ): void => {
        const n = tips * 2, rim: Pt[] = [], rc: RGB[] = [];
        for (let k = 0; k < n; k++) {
            const a = Math.PI / 2 + (k * Math.PI) / tips, r = k % 2 === 0 ? ro : ri;
            rim.push(p(c.x + tn.x * Math.cos(a) * r + rd.x * 0.0008, c.y + Math.sin(a) * r,
                c.z + tn.z * Math.cos(a) * r + rd.z * 0.0008));
            rc.push(k % 2 === 0 ? ca : cb);
        }
        const ap = p(c.x + rd.x * depth, c.y, c.z + rd.z * depth);
        for (let k = 0; k < n; k++) tri(ap, rim[k], rim[(k + 1) % n], tip, rc[k], rc[(k + 1) % n]);
    };

    /* 双道香槟金细边：绕真实桌沿一周，位于桌面下沿、原珠串装饰以内，避免与原桌边闪面。 */
    const rail = (off: number, y: number): Pt[] => {
        const out: Pt[] = [];
        for (let i = 0; i < 96; i++) {
            const a = (i / 96) * TAU, r = edgeR(a) + off;
            out.push(p(Math.sin(a) * r, y, Math.cos(a) * r));
        }
        return out;
    };
    tube(rail(0.0215, T - 0.009), 0.0052, GOLD_HI, 6, true);
    tube(rail(0.0265, T - 0.029), 0.0036, GOLD, 5, true);

    const N = 32, cols = 8, rows = 4;
    for (let s = 0; s < N; s++) {
        const gap = (TAU / N) * 0.012;
        const a0 = (s / N) * TAU + gap, a1 = ((s + 1) / N) * TAU - gap, ac = (a0 + a1) / 2;
        const drop = 0.044 + (s % 2) * 0.007;
        const depth = (u: number) => 0.056 + drop * Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.72);
        const surf = (u: number, v: number): Pt => {
            const a = lerp(a0, a1, u);
            const r = edgeR(a) + 0.014 + 0.006 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
            return p(Math.sin(a) * r, T - 0.006 - v * depth(u), Math.cos(a) * r);
        };

        /* 靛蓝→青色桌旗面片：下缘随浅弧分段下垂，面片外鼓一点形成布感。 */
        const base = pos.length / 3;
        for (let iv = 0; iv <= rows; iv++) for (let iu = 0; iu <= cols; iu++) {
            const u = iu / cols, v = iv / rows;
            let c = v < 0.52 ? mix(INDIGO_TOP, INDIGO_MID, v / 0.52)
                : mix(INDIGO_MID, TEAL_DEEP, (v - 0.52) / 0.48);
            c = mix(c, DEEP, Math.pow(Math.abs(u - 0.5) * 2, 2.4) * 0.40);
            addV(surf(u, v), mul(c, 0.93 + 0.10 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v)));
        }
        for (let iv = 0; iv < rows; iv++) for (let iu = 0; iu < cols; iu++) {
            const a = base + iv * (cols + 1) + iu, b = a + cols + 1;
            idx.push(a, b, a + 1, a + 1, b, b + 1);
        }

        const tn = p(Math.cos(ac), 0, -Math.sin(ac));
        const rd = p(Math.sin(ac), 0, Math.cos(ac));
        /* 绣花：中央小八芒菱星 + 两侧银青菱花，微凸于布面。 */
        star(surf(0.5, 0.56), tn, rd, 8, 0.020, 0.0075, 0.0026, TEAL_HI, SILVER, WARM);
        for (const u of [0.30, 0.70]) {
            const a = lerp(a0, a1, u);
            star(surf(u, 0.58), p(Math.cos(a), 0, -Math.sin(a)), p(Math.sin(a), 0, Math.cos(a)),
                4, 0.009, 0.0032, 0.0016, TEAL_HI, SILVER, GOLD_HI);
        }

        /* 每段下缘香槟金细滚边，跟随浅弧。 */
        const hem: Pt[] = [];
        for (let k = 0; k <= 10; k++) {
            const u = k / 10, a = lerp(a0, a1, u), r = edgeR(a) + 0.017;
            hem.push(p(Math.sin(a) * r, T - 0.006 - depth(u) + 0.002, Math.cos(a) * r));
        }
        tube(hem, 0.0025, GOLD, 4);

        /* 顶部小菱星扣：跨在双道金边上，最高点略低于桌面。 */
        star(p(Math.sin(ac) * (edgeR(ac) + 0.023), T - 0.025, Math.cos(ac) * (edgeR(ac) + 0.023)),
            tn, rd, 4, 0.024, 0.0085, 0.014, GOLD, GOLD_DARK, WARM);

        /* 底弧中心金流苏：小菱结 + 五缕微散流苏，在桌沿外侧、坐姿膝部上方。 */
        const bot = surf(0.5, 1);
        star(p(bot.x + rd.x * 0.006, bot.y - 0.006, bot.z + rd.z * 0.006),
            tn, rd, 4, 0.0085, 0.003, 0.004, GOLD_HI, GOLD, WARM);
        const len = 0.036 + (s % 2) * 0.006;
        for (let j = -2; j <= 2; j++) {
            const fan = j * 0.0022;
            const top = p(bot.x + rd.x * 0.008 + tn.x * fan, bot.y - 0.012, bot.z + rd.z * 0.008 + tn.z * fan);
            const end = p(
                bot.x + rd.x * 0.010 + tn.x * fan * 1.9,
                bot.y - 0.008 - len * (0.88 + 0.06 * ((j + 2) / 4)),
                bot.z + rd.z * 0.010 + tn.z * fan * 1.9,
            );
            tube([top, end], 0.0017, (j & 1) ? GOLD : GOLD_HI, 3);
        }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx); geo.computeVertexNormals(); geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide,
        roughness: 0.52, metalness: 0.16, emissive: new THREE.Color('#2b1f2a'), emissiveIntensity: 0.26 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'feast_table_trim';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
}

/** 桌面镶嵌抬高量（米）：贴桌面 +2.5 mm，避开与桌面共面闪烁；无透明、无灯。 */
export const TABLETOP_INLAY_LIFT = 0.0025;
export interface TabletopInlayOptions {
    tableR: number;
    /** 蛋糕座/底托外缘净空半径 */
    innerR: number;
    /** 餐具/烛台内缘净空半径 */
    outerR: number;
}
export interface TabletopInlayResult {
    geometry: THREE.BufferGeometry;
    triangles: number;
}

/**
 * 蛋糕座周围的桌面镶嵌（几何局部系：原点=桌心、y=0 桌面、单位米）：
 * 细星轨环、12 瓣金蓝放射花瓣、星芒/星点、金蓝窄边餐垫感。单几何单 draw，无透明无灯。
 */
export function buildTabletopInlayGeometry(
    opts: TabletopInlayOptions,
): TabletopInlayResult | null {
    const { tableR, innerR, outerR } = opts;
    const W = outerR - innerR;
    if (!(tableR > 0) || !(innerR > 0) || !(outerR > innerR)
        || W < 0.18 || outerR > tableR - 0.05) return null;
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const LIFT = TABLETOP_INLAY_LIFT;
    const zAt = (f: number): number => innerR + W * f;
    const GOLD_A = rgb('#f6dca0'), GOLD_B = rgb('#c9964a'), GOLD_C = rgb('#8e642b');
    const ICE_A = rgb('#bfe6f2'), ICE_B = rgb('#6fb4cf'), ICE_C = rgb('#356a8e');
    const NAVY_A = rgb('#1b2650'), NAVY_B = rgb('#263768');
    const CREAM = rgb('#fff0cf');
    const addV = (x: number, y: number, zz: number, c: RGB): number => {
        const i = pos.length / 3;
        pos.push(x, y, zz); col.push(c[0], c[1], c[2]);
        return i;
    };
    const tri = (a: Pt, ca: RGB, b: Pt, cb: RGB, c: Pt, cc: RGB): void => {
        const i = addV(a.x, a.y, a.z, ca);
        addV(b.x, b.y, b.z, cb);
        addV(c.x, c.y, c.z, cc);
        idx.push(i, i + 1, i + 2);
    };
    const quad = (a: Pt, ca: RGB, b: Pt, cb: RGB, c: Pt, cc: RGB, d: Pt, cd: RGB): void => {
        const i = addV(a.x, a.y, a.z, ca);
        addV(b.x, b.y, b.z, cb);
        addV(c.x, c.y, c.z, cc);
        addV(d.x, d.y, d.z, cd);
        idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
    };
    const circ = (r: number, ang: number, y: number): Pt =>
        p(Math.cos(ang) * r, y, Math.sin(ang) * r);
    const ringBand = (
        r0: number, r1: number, seg: number, cIn: RGB, cOut: RGB, y = LIFT,
    ): void => {
        for (let i = 0; i < seg; i++) {
            const a0 = (i / seg) * TAU, a1 = ((i + 1) / seg) * TAU;
            quad(
                circ(r0, a0, y), cIn, circ(r0, a1, y), cIn,
                circ(r1, a1, y), cOut, circ(r1, a0, y), cOut,
            );
        }
    };
    /** 四尖小星（径向/切向四尖 + 微凸中心），4 tris。 */
    const flatStar = (
        r: number, ang: number, tip: number, cA: RGB, cB: RGB, y = LIFT,
    ): void => {
        const c = circ(r, ang, y + 0.003);
        const rOut = r + tip, rIn = r - tip * 0.7;
        const tanR = tip * 0.62;
        const t1 = p(Math.cos(ang) * rOut, y, Math.sin(ang) * rOut);
        const t2 = p(Math.cos(ang) * rIn, y, Math.sin(ang) * rIn);
        const t3 = p(Math.cos(ang) * r - Math.sin(ang) * tanR, y, Math.sin(ang) * r + Math.cos(ang) * tanR);
        const t4 = p(Math.cos(ang) * r + Math.sin(ang) * tanR, y, Math.sin(ang) * r - Math.cos(ang) * tanR);
        tri(c, cA, t1, cA, t3, cB);
        tri(c, cA, t1, cA, t4, cB);
        tri(c, cA, t2, cB, t3, cB);
        tri(c, cA, t2, cB, t4, cB);
    };
    /** 花瓣：6 边瓣 + 微凸中心脊，6 tris。 */
    const petal = (
        r0: number, r1: number, ang: number, halfW: number, cRidge: RGB, cSide: RGB, cTip: RGB,
    ): void => {
        const len = r1 - r0;
        const radial = (r: number, t: number): Pt => p(
            Math.cos(ang) * r - Math.sin(ang) * t, LIFT,
            Math.sin(ang) * r + Math.cos(ang) * t,
        );
        const rim: Pt[] = [
            radial(r0, 0), radial(r0 + len * 0.42, halfW), radial(r0 + len * 0.74, halfW * 0.68),
            radial(r1, 0), radial(r0 + len * 0.74, -halfW * 0.68), radial(r0 + len * 0.42, -halfW),
        ];
        const rc: RGB[] = [cTip, cSide, cSide, cTip, cSide, cSide];
        const c = radial(r0 + len * 0.52, 0);
        c.y = LIFT + 0.004;
        for (let i = 0; i < 6; i++) {
            const j = (i + 1) % 6;
            tri(c, cRidge, rim[i], rc[i], rim[j], rc[j]);
        }
    };

    /* ① 细星轨环：内轨 + 外轨 + 窄边双金线 + 冰蓝内线 */
    ringBand(zAt(0.05) - 0.0045, zAt(0.05) + 0.0045, 48, GOLD_C, GOLD_A);
    ringBand(zAt(0.72) - 0.005, zAt(0.72) + 0.005, 48, GOLD_B, GOLD_A);
    ringBand(zAt(0.79), zAt(0.798), 48, GOLD_A, GOLD_A);
    ringBand(zAt(0.845), zAt(0.861), 48, ICE_B, ICE_A);
    /* ② 金蓝窄边餐垫带（深靛蓝底 + 24 段金/冰蓝短划） */
    ringBand(zAt(0.80), zAt(0.995), 48, NAVY_A, NAVY_B);
    ringBand(zAt(0.992), zAt(1.0), 48, GOLD_B, GOLD_A);
    for (let k = 0; k < 24; k++) {
        const ac = (k / 24) * TAU, half = (TAU / 24) * 0.22;
        const cA = k % 2 ? ICE_A : GOLD_A, cB = k % 2 ? ICE_C : GOLD_C;
        const r0 = zAt(0.885), r1 = zAt(0.955);
        for (let s = 0; s < 2; s++) {
            const a0 = ac - half + (s / 2) * half * 2, a1 = ac - half + ((s + 1) / 2) * half * 2;
            quad(circ(r0, a0, LIFT), cA, circ(r0, a1, LIFT), cA,
                circ(r1, a1, LIFT), cB, circ(r1, a0, LIFT), cB);
        }
    }
    /* ③ 细星轨放射线（24 道） */
    for (let k = 0; k < 24; k++) {
        const a = ((k + 0.5) / 24) * TAU;
        const ca = Math.cos(a), sa = Math.sin(a), hw = 0.0028;
        const r0 = zAt(0.13), r1 = zAt(0.70);
        const t = (r: number, s: number): Pt => p(ca * r - sa * hw * s, LIFT + 0.0008, sa * r + ca * hw * s);
        quad(t(r0, -1), GOLD_C, t(r0, 1), GOLD_C, t(r1, 1), GOLD_A, t(r1, -1), GOLD_A);
    }
    /* ④ 花瓣形放射镶嵌（12 瓣，金/冰蓝交替）+ 瓣尖小星 */
    const halfW = W * 0.115;
    for (let k = 0; k < 12; k++) {
        const a = (k / 12) * TAU;
        const gold = k % 2 === 0;
        petal(zAt(0.22), zAt(0.62), a, halfW,
            gold ? GOLD_A : ICE_A, gold ? GOLD_B : ICE_B, gold ? CREAM : ICE_A);
        flatStar(zAt(0.665), a, W * 0.05,
            gold ? GOLD_A : ICE_A, gold ? GOLD_B : ICE_B);
    }
    /* ⑤ 四段短弧星轨 + 星点 */
    for (let k = 0; k < 4; k++) {
        const ac = Math.PI / 4 + k * (Math.PI / 2);
        const rArc = zAt(0.752), hw = 0.0022, span = 0.22;
        for (let s = 0; s < 4; s++) {
            const a1 = ac - span + (s / 4) * span * 2;
            const a2 = ac - span + ((s + 1) / 4) * span * 2;
            quad(
                circ(rArc - hw, a1, LIFT), GOLD_C, circ(rArc - hw, a2, LIFT), GOLD_C,
                circ(rArc + hw, a2, LIFT), GOLD_A, circ(rArc + hw, a1, LIFT), GOLD_A,
            );
        }
        flatStar(rArc, ac + span, W * 0.03, ICE_A, ICE_B);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return { geometry: geo, triangles: idx.length / 3 };
}
