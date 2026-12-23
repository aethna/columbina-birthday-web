/**
 * 月夜花园开场近景的原创低面橙红喇叭花（仅替换 garden cards.ground 的纸板卡片）。
 *
 * 单株本地坐标：根在 y=-0.5，最高约 y=0.47，x/z 在 ±0.5 内；摆放仍走原 InstancedMesh 矩阵。
 * 结构：3 边渐曲青茎 + 3 枚长披针弯叶 + 向天微偏 +z 的五瓣浅波圆盘花冠（窄喉亮杏黄→珊瑚橙红渐变、
 * 内层金色棱脉、浅暖粉卷边、更深的花喉、5 根明黄花蕊）+ 5 枚青绿尖萼 + 侧边 1 朵未开小苞（花梗 + 苞 + 苞萼）。
 * 颜色以 sRGB 十六进制定义，经 THREE.Color 转到线性工作空间写入顶点色；双面 MeshBasicMaterial
 * 直接乘实例 tint。无贴图、无额外采样、无每帧逻辑，也不在运行时做逐面自检。
 * 三角预算（≤285）：茎 5×3×2=30 + 叶 3×5×4=60 + 花冠 3×20×2=120 + 花喉盖 20 + 花蕊 5×3=15
 *   + 花萼 5 + 花梗 2×3×2=12 + 小苞 5×2+5=15 + 苞萼 5 = 282。
 */
import * as THREE from 'three/webgpu';

type RGB = readonly [number, number, number];
const TAU = Math.PI * 2;

function lin(hex: number): RGB {
    const c = new THREE.Color(hex);
    return [c.r, c.g, c.b];
}
function mix(a: RGB, b: RGB, t: number): RGB {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function mul(a: RGB, k: number): RGB {
    return [a[0] * k, a[1] * k, a[2] * k];
}

/** 全部为 sRGB 手绘色：花冠为珊瑚橙红瓣面 + 内层亮暖杏黄喉光 + 浅暖粉卷边；叶片孔雀青带银绿中脉，避免纯白与霓虹。 */
const C = {
    throat: lin(0x7a1f2b),
    coral: lin(0xd94a48),
    orange: lin(0xed624c),
    peach: lin(0xf7a568),
    gold: lin(0xffcb80),
    veinGold: lin(0xffd994),
    veinDeep: lin(0x9a2c3c),
    lipRose: lin(0xf6a894),
    cap: lin(0x43101f),
    stemRoot: lin(0x1b5c58),
    stemTop: lin(0x3f9c84),
    stemLit: lin(0x9fd0b4),
    leafDark: lin(0x16606e),
    leafTeal: lin(0x25838c),
    leafLit: lin(0x3fa79c),
    leafMid: lin(0x9cc7a8),
    leafTip: lin(0x7fbd98),
    sepal: lin(0x246f72),
    sepalLit: lin(0x6fb7a0),
    stamenBase: lin(0xffe27a),
    stamenTip: lin(0xffc247),
    budBase: lin(0xa53344),
    budMid: lin(0xe5674f),
    budTip: lin(0xf6ab78),
} as const;

class FlowerBuilder {
    readonly pos: number[] = [];
    readonly col: number[] = [];
    readonly idx: number[] = [];
    vert(x: number, y: number, z: number, c: RGB): number {
        const i = this.pos.length / 3;
        this.pos.push(x, y, z);
        this.col.push(c[0], c[1], c[2]);
        return i;
    }
    tri(a: number, b: number, c: number) {
        this.idx.push(a, b, c);
    }
    quad(a: number, b: number, c: number, d: number) {
        this.tri(a, b, c);
        this.tri(a, c, d);
    }
}

/** 茎的 S 曲线：根 (0.05,-0.5,-0.02) → 花喉 T (0, 0.152, 0.06)（花喉与茎顶一起抬高约 0.09）。 */
const STEM_P: readonly (readonly [number, number, number])[] = [
    [0.05, -0.5, -0.02],
    [0.13, -0.33, -0.05],
    [-0.08, 0.0, 0.02],
    [0.0, 0.152, 0.06],
];

function bezier(p: readonly (readonly [number, number, number])[], t: number): THREE.Vector3 {
    const m = 1 - t;
    const a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
    return new THREE.Vector3(
        a * p[0][0] + b * p[1][0] + c * p[2][0] + d * p[3][0],
        a * p[0][1] + b * p[1][1] + c * p[2][1] + d * p[3][1],
        a * p[0][2] + b * p[1][2] + c * p[2][2] + d * p[3][2],
    );
}
function stemPoint(u: number): THREE.Vector3 {
    return bezier(STEM_P, u);
}

/** 沿点列生成开口管（杆径收分），颜色按 (沿程 t, 环向角 phi) 写入。 */
function addTube(
    mb: FlowerBuilder, pts: THREE.Vector3[], radii: number[], sides: number, phase: number,
    color: (t: number, phi: number) => RGB, levelStart = false,
) {
    const rings: number[][] = [];
    const zAxis = new THREE.Vector3(0, 0, 1);
    const xAxis = new THREE.Vector3(1, 0, 0);
    for (let s = 0; s < pts.length; s++) {
        const tan = new THREE.Vector3()
            .subVectors(pts[Math.min(s + 1, pts.length - 1)], pts[Math.max(s - 1, 0)])
            .normalize();
        // 茎底环保持水平，环下沿正好落在根线 y=-0.5，不越出原卡片下界。
        if (levelStart && s === 0) tan.set(0, 1, 0);
        const side = new THREE.Vector3().crossVectors(tan, zAxis);
        if (side.lengthSq() < 1e-6) side.crossVectors(tan, xAxis);
        side.normalize();
        const bin = new THREE.Vector3().crossVectors(tan, side).normalize();
        const ring: number[] = [];
        for (let k = 0; k < sides; k++) {
            const phi = (k / sides) * TAU + phase;
            const r = radii[s];
            const p = pts[s].clone().addScaledVector(side, Math.cos(phi) * r).addScaledVector(bin, Math.sin(phi) * r);
            ring.push(mb.vert(p.x, p.y, p.z, color(s / (pts.length - 1), phi)));
        }
        rings.push(ring);
    }
    for (let s = 0; s < rings.length - 1; s++) {
        for (let k = 0; k < sides; k++) {
            mb.quad(rings[s][k], rings[s][(k + 1) % sides], rings[s + 1][(k + 1) % sides], rings[s + 1][k]);
        }
    }
}

function addStem(mb: FlowerBuilder) {
    const N = 5;
    const pts: THREE.Vector3[] = [];
    const radii: number[] = [];
    for (let i = 0; i <= N; i++) {
        const u = i / N;
        pts.push(stemPoint(u));
        radii.push(0.034 - 0.008 * u);
    }
    // 3 边管：比四边更省面，在草面近景里仍保持圆茎的手绘高光面。
    addTube(mb, pts, radii, 3, 0.5, (t, phi) => {
        let c = mix(C.stemRoot, C.stemTop, t);
        c = mix(c, C.stemLit, 0.16 * t);
        const hi = Math.max(0, Math.sin(phi + 0.9));
        c = mix(c, C.stemLit, 0.40 * hi * hi * (0.35 + 0.65 * t));
        return mul(c, 0.92 + 0.10 * t);
    }, true);
}

/** 长披针弯叶：中脉上拱、叶缘略垂形成 V 形折面，中脉银绿、叶面孔雀青，受光侧与叶尖提亮。 */
function addLeaf(
    mb: FlowerBuilder, base: THREE.Vector3, dx: number, dz: number, len: number, width: number,
    rise: number, droop: number, fold: number, lit: number, shade: number,
) {
    const l = Math.hypot(dx, dz) || 1;
    const ux = dx / l, uz = dz / l;
    const sx = -uz, sz = ux;
    const N = 5;
    const half = width * 0.5;
    let prev: [number, number, number] | null = null;
    for (let i = 0; i <= N; i++) {
        const t = i / N;
        // 两端留 12% 半宽，披针形但不收成零面积三角。
        const w = half * (0.12 + 0.88 * Math.sin(Math.PI * Math.pow(t, 0.8)) * (1 - 0.75 * t ** 4));
        const cx = base.x + ux * len * t;
        const cz = base.z + uz * len * t;
        const cy = base.y + rise * Math.sin(Math.PI * t) - droop * t * t;
        const edgeY = cy - w * 0.10;
        const spineY = cy + w * fold;
        const glow = 0.55 + 0.45 * Math.sin(Math.PI * Math.min(1, t * 1.1));
        const tipMix = Math.max(0, (t - 0.62) / 0.38) * 0.7;
        const edgeA = mul(mix(C.leafDark, C.leafTeal, 0.30 + 0.35 * t), shade * (0.86 + 0.14 * t));
        const edgeB = mul(mix(C.leafTeal, C.leafLit, 0.25 + 0.45 * t), shade * (0.92 + 0.16 * t));
        let cLeft = mix(edgeA, C.leafTip, tipMix);
        let cRight = mix(edgeB, C.leafTip, tipMix * 0.5);
        if (lit > 0) cLeft = mul(cLeft, 1.10);
        else cRight = mul(cRight, 1.10);
        const cSpine = mul(mix(C.leafMid, C.leafLit, 0.25 * t), shade * (0.80 + 0.28 * glow));
        const vL = mb.vert(cx - sx * w, edgeY, cz - sz * w, cLeft);
        const vC = mb.vert(cx, spineY, cz, cSpine);
        const vR = mb.vert(cx + sx * w, edgeY, cz + sz * w, cRight);
        if (prev) {
            mb.quad(prev[0], prev[1], vC, vL);
            mb.quad(prev[1], prev[2], vR, vC);
        }
        prev = [vL, vC, vR];
    }
}

function corollaGradient(t: number): RGB {
    if (t < 0.34) return mix(C.throat, C.gold, t / 0.34);
    if (t < 0.62) return mix(C.gold, C.peach, (t - 0.34) / 0.28);
    if (t < 0.86) return mix(C.peach, C.orange, (t - 0.62) / 0.24);
    return mix(C.orange, C.coral, Math.min(1, (t - 0.86) / 0.14));
}

/**
 * 五瓣浅裂微卷喇叭花冠：20 列（5 瓣 × 4 列，棱线列 cos5θ=1、裂隙列 -1）× 4 环 + 深色花喉盖。
 * 环序：窄喉 → 内过渡 → 花口（裂隙半径≈0.12、瓣尖≈0.225，浅波起伏）→ 微微上卷外沿≈0.205。
 * 裂隙列仅小幅回收（AXC≈0.012）、顶缘近乎压平，五瓣成浅波圆盘而非尖角海星；整圈封闭无开口缝。
 */
function addCorolla(mb: FlowerBuilder, T: THREE.Vector3, a: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3) {
    const COLS = 20;
    const AX = [0.0, 0.070, 0.232, 0.238];
    const AXC = [0, 0, 0.012, 0.012];
    const RAD = [0.020, 0.060, 0.200, 0.205];
    const LOBE = [0, 0, 0.12, 0.10];
    const WOB = [0, 0, 0.010, 0.012];
    const PH5 = [0, 0, 0, 0.14];
    const PH2 = [0, 0, 0.6, 0.9];
    const CT = [0.0, 0.42, 0.92, 0.84];
    const rings: number[][] = [];
    for (let r = 0; r < 4; r++) {
        const row: number[] = [];
        for (let k = 0; k < COLS; k++) {
            const th = (k / COLS) * TAU;
            const cc = Math.cos(5 * th);
            const cs = Math.cos(th), sn = Math.sin(th);
            const rad = RAD[r] * (1 + LOBE[r] * Math.cos(5 * th + PH5[r]) + WOB[r] * Math.cos(2 * th + PH2[r]));
            const axial = AX[r] + AXC[r] * cc;
            const dx = u.x * cs + v.x * sn, dy = u.y * cs + v.y * sn, dz = u.z * cs + v.z * sn;
            let c: RGB;
            if (r === 3) c = mix(C.lipRose, C.peach, 0.35);
            else if (r === 2) c = corollaGradient(CT[2]);
            else if (r === 1) c = corollaGradient(CT[1]);
            else c = C.throat;
            // 细脉：内层棱线偏金提亮、外层棱线改浅暖粉；裂隙偏深珊瑚压暗；卷边外沿整体更浅暖粉。
            if (cc > 0) {
                const ridge = r < 2 ? C.veinGold : C.lipRose;
                c = mix(c, ridge, Math.min(1, 0.60 * cc * (0.20 + 0.80 * CT[r])));
                c = mul(c, 1 + 0.08 * cc);
            } else if (cc < 0) {
                c = mix(c, C.veinDeep, -cc * (0.35 + 0.35 * CT[r]));
                c = mul(c, 1 - 0.12 * -cc);
            }
            // 左上月光侧静态提亮（顶点色高光，不加灯）。
            const moon = Math.max(0, -0.45 * dx + 0.7 * dy + 0.55 * dz);
            c = mul(c, 1 + 0.09 * moon * (0.35 + 0.65 * CT[r]));
            row.push(mb.vert(
                T.x + a.x * axial + dx * rad, T.y + a.y * axial + dy * rad, T.z + a.z * axial + dz * rad, c,
            ));
        }
        rings.push(row);
    }
    for (let r = 0; r < 3; r++) {
        for (let k = 0; k < COLS; k++) {
            mb.quad(rings[r][k], rings[r][(k + 1) % COLS], rings[r + 1][(k + 1) % COLS], rings[r + 1][k]);
        }
    }
    // 花喉盖：比原版再深 2cm，正对镜头时喉部有纵深；金蕊从喉部上方伸出。
    const cap = T.clone().addScaledVector(a, -0.05);
    const vc = mb.vert(cap.x, cap.y, cap.z, C.cap);
    for (let k = 0; k < COLS; k++) mb.tri(vc, rings[0][k], rings[0][(k + 1) % COLS]);
}

/** 5 根明黄小花蕊：3 面小锥从花喉伸出，尖端到花口裂隙高度，深喉之上清晰可见。 */
function addStamens(mb: FlowerBuilder, T: THREE.Vector3, a: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3) {
    for (let k = 0; k < 5; k++) {
        const th = (k / 5) * TAU + 0.35;
        const tipAx = 0.215 - (k % 2) * 0.02;
        const dS = new THREE.Vector3().addScaledVector(u, Math.cos(th)).addScaledVector(v, Math.sin(th));
        const dT = new THREE.Vector3().addScaledVector(u, Math.cos(th + 0.35)).addScaledVector(v, Math.sin(th + 0.35));
        const p0 = T.clone().addScaledVector(a, 0.03).addScaledVector(dS, 0.010);
        const tip = T.clone().addScaledVector(a, tipAx).addScaledVector(dT, 0.048);
        const ax = new THREE.Vector3().subVectors(tip, p0).normalize();
        const s1 = new THREE.Vector3().crossVectors(ax, a);
        if (s1.lengthSq() < 1e-6) s1.crossVectors(ax, u);
        s1.normalize();
        const s2 = new THREE.Vector3().crossVectors(ax, s1).normalize();
        const r = 0.010;
        const vA = mb.vert(p0.x + s1.x * r, p0.y + s1.y * r, p0.z + s1.z * r, C.stamenBase);
        const vB = mb.vert(
            p0.x + (s1.x * -0.5 + s2.x * 0.866) * r, p0.y + (s1.y * -0.5 + s2.y * 0.866) * r,
            p0.z + (s1.z * -0.5 + s2.z * 0.866) * r, C.stamenBase,
        );
        const vC = mb.vert(
            p0.x + (s1.x * -0.5 - s2.x * 0.866) * r, p0.y + (s1.y * -0.5 - s2.y * 0.866) * r,
            p0.z + (s1.z * -0.5 - s2.z * 0.866) * r, C.stamenBase,
        );
        const vTip = mb.vert(tip.x, tip.y, tip.z, C.stamenTip);
        mb.tri(vA, vB, vTip);
        mb.tri(vB, vC, vTip);
        mb.tri(vC, vA, vTip);
    }
}

/** 花冠背后的 5 枚青绿尖萼（单三角/枚），包住茎顶与花冠接缝。 */
function addSepals(mb: FlowerBuilder, T: THREE.Vector3, a: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3) {
    const at = (th: number, ax: number, rad: number) =>
        T.clone().addScaledVector(a, ax)
            .addScaledVector(u, Math.cos(th) * rad).addScaledVector(v, Math.sin(th) * rad);
    for (let k = 0; k < 5; k++) {
        const th = (k / 5) * TAU + 0.3;
        const p0 = at(th - 0.32, 0.004, 0.030);
        const p1 = at(th + 0.32, 0.004, 0.030);
        const p2 = at(th, -0.075, 0.125);
        const v0 = mb.vert(p0.x, p0.y, p0.z, C.sepal);
        const v1 = mb.vert(p1.x, p1.y, p1.z, C.sepal);
        const v2 = mb.vert(p2.x, p2.y, p2.z, C.sepalLit);
        mb.tri(v0, v1, v2);
    }
}

/** 侧边未开小苞：细花梗 + 5 瓣合拢水滴形苞 + 5 枚青绿苞萼。 */
function addBud(mb: FlowerBuilder) {
    const base = stemPoint(0.62);
    const p1 = new THREE.Vector3(-0.09, -0.10, 0.03);
    const p2 = new THREE.Vector3(-0.21, -0.06, 0.065);
    const p3 = new THREE.Vector3(-0.30, 0.0, 0.09);
    const pts: THREE.Vector3[] = [];
    const radii: number[] = [];
    for (let i = 0; i <= 2; i++) {
        const t = i / 2, m = 1 - t;
        const a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
        pts.push(new THREE.Vector3(
            a * base.x + b * p1.x + c * p2.x + d * p3.x,
            a * base.y + b * p1.y + c * p2.y + d * p3.y,
            a * base.z + b * p1.z + c * p2.z + d * p3.z,
        ));
        radii.push(0.016 - 0.005 * t);
    }
    addTube(mb, pts, radii, 3, 0.5, (t, phi) => {
        const c0 = mix(C.stemRoot, C.stemTop, 0.35 + 0.45 * t);
        return mul(mix(c0, C.stemLit, 0.30 * Math.max(0, Math.sin(phi + 0.6))), 0.95);
    });

    const budBase = p3;
    const ba = new THREE.Vector3(-0.28, 0.88, 0.38).normalize();
    const bu = new THREE.Vector3().crossVectors(ba, new THREE.Vector3(0, 0, 1));
    if (bu.lengthSq() < 1e-6) bu.set(1, 0, 0);
    bu.normalize();
    const bv = new THREE.Vector3().crossVectors(ba, bu).normalize();
    const COLS = 5;
    const ringAt = (s: number, rad: number, baseC: RGB) => {
        const row: number[] = [];
        for (let k = 0; k < COLS; k++) {
            const th = (k / COLS) * TAU;
            const cc = Math.cos(5 * th + 0.3);
            const rr = rad * (1 + 0.10 * cc);
            const col = mul(mix(baseC, C.veinGold, 0.16 * Math.max(0, cc)), 1 + 0.09 * cc);
            const p = budBase.clone().addScaledVector(ba, s)
                .addScaledVector(bu, Math.cos(th) * rr).addScaledVector(bv, Math.sin(th) * rr);
            row.push(mb.vert(p.x, p.y, p.z, col));
        }
        return row;
    };
    const r0 = ringAt(0.0, 0.038, C.budBase);
    const r1 = ringAt(0.065, 0.055, C.budMid);
    const tipP = budBase.clone().addScaledVector(ba, 0.17);
    const tip = mb.vert(tipP.x, tipP.y, tipP.z, C.budTip);
    for (let k = 0; k < COLS; k++) {
        mb.quad(r0[k], r0[(k + 1) % COLS], r1[(k + 1) % COLS], r1[k]);
        mb.tri(r1[k], r1[(k + 1) % COLS], tip);
    }
    // 5 枚青绿苞萼（单三角）抱在苞底，兼遮苞底开口。
    for (let k = 0; k < 5; k++) {
        const th = (k / 5) * TAU + 0.3;
        const at = (ang: number, ax: number, rad: number) => {
            const d = new THREE.Vector3().addScaledVector(bu, Math.cos(ang)).addScaledVector(bv, Math.sin(ang));
            const p = budBase.clone().addScaledVector(ba, ax).addScaledVector(d, rad);
            return new THREE.Vector3(p.x, p.y, p.z);
        };
        const a0 = at(th - 0.34, 0.0, 0.030);
        const a1 = at(th + 0.34, 0.0, 0.030);
        const a2 = at(th, 0.075, 0.060);
        const v0 = mb.vert(a0.x, a0.y, a0.z, C.sepal);
        const v1 = mb.vert(a1.x, a1.y, a1.z, C.sepal);
        const v2 = mb.vert(a2.x, a2.y, a2.z, C.sepalLit);
        mb.tri(v0, v1, v2);
    }
}

/** 构建单株喇叭花几何：position + color（线性空间）+ index，可复用于任意 InstancedMesh。 */
export function makeCorollaGeometry(): THREE.BufferGeometry {
    const mb = new FlowerBuilder();
    addStem(mb);
    // 3 枚长披针弯叶：左后大叶、右前主叶、左前低叶，方向与高低错开，两侧让出茎的可读轮廓。
    addLeaf(mb, stemPoint(0.40), -0.86, -0.50, 0.42, 0.165, 0.20, 0.14, 0.50, -1, 1.00);
    addLeaf(mb, stemPoint(0.56), 0.80, 0.60, 0.38, 0.150, 0.17, 0.10, 0.55, 1, 1.06);
    addLeaf(mb, stemPoint(0.30), -0.82, 0.57, 0.34, 0.135, 0.14, 0.07, 0.50, -1, 0.94);

    const T = new THREE.Vector3(0.0, 0.152, 0.06);
    const a = new THREE.Vector3(0.03, 0.94, 0.34).normalize();
    const u = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), a).normalize();
    const v = new THREE.Vector3().crossVectors(a, u).normalize();
    addCorolla(mb, T, a, u, v);
    addStamens(mb, T, a, u, v);
    addSepals(mb, T, a, u, v);
    addBud(mb);

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(mb.pos), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(mb.col), 3));
    g.setIndex(mb.idx);
    g.computeBoundingSphere();
    return g;
}
