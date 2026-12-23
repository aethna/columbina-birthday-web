// 月坑花岛干地：原创 512²/50m 手绘冷调月壤烘焙（纯 Node，无外部图片/依赖）。
// 用法：node scripts/bake-moonmoss.mjs
// 输出：public/art/moonmoss.png（RGB sRGB，512×512，<500000 字节）
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const N = 512;
const SIZE_M = 50;
const PX_M = SIZE_M / N;              // 0.09765625 m/px，约 0.1 m/texel
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'art', 'moonmoss.png');
const RIM = [29, 38, 54];             // 原地板 50m 方图均色（sRGB），外圈回收以免影响水域
const TARGET = [38, 51, 71];          // 干地 r<21m 均色
const BASE_TARGET = [37.20, 50.05, 70.03]; // 留给稀疏笔触/碎石的亮度余量
const MIN = [18, 24, 44];             // 暗部地板
const MAX = [112, 138, 164];          // 亮点软上限，避免出现白点/水面高光

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, x) => {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;

function hash2(ix, iy, seed) {
    let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

function noise(x, y, seed) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
    const c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
    const top = a + (b - a) * ux;
    const bot = c + (d - c) * ux;
    return top + (bot - top) * uy;
}

function fbm(x, y, seed, oct = 4) {
    let sum = 0, amp = 0.5, norm = 0;
    for (let i = 0; i < oct; i++) {
        sum += amp * noise(x, y, seed + i * 131);
        norm += amp;
        x = x * 2.03 + 11.7;
        y = y * 2.03 - 7.3;
        amp *= 0.5;
    }
    return sum / norm;
}

// 缓慢旋转的风蚀主方向（像素坐标，中心为 0）
function flowAngle(x, y) {
    return -0.55 + (fbm(x * 0.0045 + 7.3, y * 0.0045 + 2.1, 37, 2) - 0.5) * 1.45;
}

function groundRamp(t) {
    if (t < 0.30) {
        const f = t / 0.30;
        return [lerp(20, 29, f), lerp(28, 40, f), lerp(47, 59, f)];
    }
    if (t < 0.52) {
        const f = (t - 0.30) / 0.22;
        return [lerp(29, 38, f), lerp(40, 51, f), lerp(59, 71, f)];
    }
    if (t < 0.76) {
        const f = (t - 0.52) / 0.24;
        return [lerp(38, 47, f), lerp(51, 62, f), lerp(71, 81, f)];
    }
    const f = (t - 0.76) / 0.24;
    return [lerp(47, 57, f), lerp(62, 73, f), lerp(81, 89, f)];
}

function mulberry32(a) {
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const rgb = new Float32Array(N * N * 3);
const dustMask = new Float32Array(N * N);
const mossMask = new Float32Array(N * N);
const innerPixels = [];
const rimPixels = [];

// ── 1) 连续底纹：不规则风蚀月壤、青灰岩粉、蓝灰小苔丛、顺势细颗粒 ──────────────
for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
        const dx = x + 0.5 - N / 2;
        const dy = y + 0.5 - N / 2;
        const rM = Math.hypot(dx, dy) * PX_M;
        const p = (y * N + x) * 3;
        if (rM < 21) innerPixels.push(p);
        else if (rM > 24.5) rimPixels.push(p);

        // 低频域扭曲，打散网格感与规则波纹
        const wx = (fbm(dx * 0.009 + 3.1, dy * 0.009 - 1.7, 11, 3) - 0.5) * 34;
        const wy = (fbm(dx * 0.009 - 6.4, dy * 0.009 + 4.2, 23, 3) - 0.5) * 34;
        const qx = dx + wx, qy = dy + wy;
        const ang = flowAngle(qx, qy);
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const u = qx * ca + qy * sa;       // 顺势方向
        const v = -qx * sa + qy * ca;      // 横切方向（拉长色块，避免同心环）

        const broad = fbm(qx * 0.0075 + 1.2, qy * 0.0075 - 3.4, 307, 3);
        const patchA = fbm(u * 0.011 + 4.2, v * 0.023 - 1.7, 101, 4);
        const patchB = fbm(u * 0.030 - 8.3, v * 0.052 + 5.5, 211, 3);
        let tone = 0.5 + (patchA - 0.5) * 1.35 + (patchB - 0.5) * 0.50 + (broad - 0.5) * 0.55;
        let [r, g, b] = groundRamp(clamp01(tone));

        // 风蚀冲刷暗斑：大色块里的低对比深靛蓝层次
        const scour = smooth(0.55, 0.74, fbm(u * 0.017 + 13.4, v * 0.032 - 6.1, 601, 4));
        r += (26 - r) * scour * 0.42;
        g += (36 - g) * scour * 0.42;
        b += (54 - b) * scour * 0.42;

        // 青灰色岩粉：成片而非均匀噪点
        const dustN = fbm(u * 0.033 + 11.7, v * 0.060 - 4.3, 503, 4);
        const dust = smooth(0.48, 0.64, dustN * 0.70 + patchB * 0.30);
        const flourN = fbm(u * 0.075 + 4.9, v * 0.160 - 2.2, 613, 3);
        const flour = smooth(0.55, 0.72, flourN) * dust;
        const dT = clamp01(0.35 + (dustN - 0.5) * 1.1 + (flourN - 0.5) * 0.5);
        let dr = lerp(55, 65, dT), dg = lerp(71, 82, dT), db = lerp(85, 95, dT);
        r += (dr - r) * dust * 0.55;
        g += (dg - g) * dust * 0.55;
        b += (db - b) * dust * 0.55;
        r += (74 - r) * flour * 0.32;
        g += (88 - g) * flour * 0.32;
        b += (99 - b) * flour * 0.32;

        // 冷鼠尾草蓝小苔丛：低阈值软边小团簇，花海中心略微多一点
        const centerBoost = (1 - smooth(3, 13, rM)) * 0.018;
        const mossZone = fbm(qx * 0.020 - 8.1, qy * 0.020 + 3.4, 709, 3);
        const mossN = fbm(u * 0.070 + 21.3, v * 0.092 - 9.7, 701, 4) * 0.74
            + fbm(u * 0.170 + 2.7, v * 0.200 + 4.1, 809, 3) * 0.26;
        const mossThr = 0.575 - centerBoost + (0.5 - mossZone) * 0.05;
        const moss = smooth(mossThr, mossThr + 0.105, mossN);
        const mossTone = fbm(qx * 0.090 + 1.1, qy * 0.090 - 2.2, 811, 2);
        const mossFleck = smooth(0.70, 0.82, fbm(u * 0.330 + 4.0, v * 0.360 - 1.0, 821, 2));
        let mr = lerp(39, 55, mossTone), mg = lerp(65, 84, mossTone), mb = lerp(72, 88, mossTone);
        mr += (68 - mr) * mossFleck * 0.42;
        mg += (95 - mg) * mossFleck * 0.42;
        mb += (94 - mb) * mossFleck * 0.42;
        r += (mr - r) * moss * 0.80;
        g += (mg - g) * moss * 0.80;
        b += (mb - b) * moss * 0.80;

        // 顺势低对比颜料肌理（连贯拉长，非逐像素白噪）
        const brush = (fbm(u * 0.110 + 5.1, v * 0.360 - 3.2, 1009, 2) - 0.5) * 2;
        const grain = (fbm(u * 0.270 + 9.2, v * 0.720 - 6.6, 1013, 2) - 0.5) * 2;
        r += brush * 3.2 + grain * 1.3 + (broad - 0.5) * 2.8;
        g += brush * 3.7 + grain * 1.5 + (broad - 0.5) * 3.2;
        b += brush * 4.5 + grain * 1.8 + (broad - 0.5) * 3.8;

        // 中心与花海：隐约的紫丁香冷雾和青蓝带（用扭曲半径避免几何同心环）
        const cw = 1 - smooth(4, 13, rM);
        const cm = fbm(qx * 0.020 + 31.7, qy * 0.020 - 15.2, 907, 2) - 0.5;
        r += cw * (0.6 + cm * 2.4);
        g += cw * (1.0 + cm * 2.8);
        b += cw * (2.6 + cm * 3.8);
        const rw = rM + (fbm(dx * 0.028 + 41.3, dy * 0.028 - 12.7, 919, 2) - 0.5) * 7;
        const belt = smooth(8.5, 11.5, rw) * (1 - smooth(16.5, 20.5, rw));
        const bm = fbm(qx * 0.030 - 7.7, qy * 0.030 + 9.4, 929, 2) - 0.5;
        r += belt * (0.2 + bm * 1.4);
        g += belt * (0.6 + bm * 1.8);
        b += belt * (1.2 + bm * 2.4);

        rgb[p] = r; rgb[p + 1] = g; rgb[p + 2] = b;
        dustMask[y * N + x] = Math.max(dust * 0.7, flour);
        mossMask[y * N + x] = moss;
    }
}

// ── 2) 底纹均值校准（保留暗部地板，用 MIN 起的线性缩放对齐干地均色） ───────────
{
    const k = [1, 1, 1];
    const base = new Float32Array(rgb.length);
    for (let i = 0; i < rgb.length; i += 3) {
        base[i] = Math.min(MAX[0], Math.max(MIN[0], rgb[i]));
        base[i + 1] = Math.min(MAX[1], Math.max(MIN[1], rgb[i + 1]));
        base[i + 2] = Math.min(MAX[2], Math.max(MIN[2], rgb[i + 2]));
    }
    for (let iter = 0; iter < 5; iter++) {
        const sum = [0, 0, 0];
        for (const p of innerPixels) {
            for (let c = 0; c < 3; c++) {
                sum[c] += Math.min(MAX[c], MIN[c] + (base[p + c] - MIN[c]) * k[c]);
            }
        }
        for (let c = 0; c < 3; c++) {
            const mean = sum[c] / innerPixels.length;
            k[c] *= (BASE_TARGET[c] - MIN[c]) / Math.max(1e-6, mean - MIN[c]);
        }
    }
    for (let i = 0; i < rgb.length; i += 3) {
        for (let c = 0; c < 3; c++) {
            rgb[i + c] = Math.min(MAX[c], MIN[c] + (base[i + c] - MIN[c]) * k[c]);
        }
    }
}

// ── 3) 稀疏叠加：短碎顺势笔触、银蓝碎石、少量紫丁香反光 ──────────────────────
function stampCapsule(x0, y0, x1, y1, halfW, alpha, col) {
    const pad = halfW + 0.6;
    const xa = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
    const xb = Math.min(N - 1, Math.ceil(Math.max(x0, x1) + pad));
    const ya = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
    const yb = Math.min(N - 1, Math.ceil(Math.max(y0, y1) + pad));
    const vx = x1 - x0, vy = y1 - y0;
    const l2 = vx * vx + vy * vy || 1e-6;
    for (let y = ya; y <= yb; y++) {
        for (let x = xa; x <= xb; x++) {
            const px = x + 0.5, py = y + 0.5;
            let t = ((px - x0) * vx + (py - y0) * vy) / l2;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const d = Math.hypot(px - (x0 + t * vx), py - (y0 + t * vy));
            const a = clamp01((halfW + 0.55 - d) / 0.55) * alpha;
            if (a <= 0.002) continue;
            const i = (y * N + x) * 3;
            rgb[i] += (col[0] - rgb[i]) * a;
            rgb[i + 1] += (col[1] - rgb[i + 1]) * a;
            rgb[i + 2] += (col[2] - rgb[i + 2]) * a;
        }
    }
}

function stampDot(x, y, rad, alpha, col, soft = false) {
    const pad = rad + 0.5;
    const xa = Math.max(0, Math.floor(x - pad));
    const xb = Math.min(N - 1, Math.ceil(x + pad));
    const ya = Math.max(0, Math.floor(y - pad));
    const yb = Math.min(N - 1, Math.ceil(y + pad));
    for (let yy = ya; yy <= yb; yy++) {
        for (let xx = xa; xx <= xb; xx++) {
            const d = Math.hypot(xx + 0.5 - x, yy + 0.5 - y);
            const a = (soft
                ? Math.pow(clamp01(1 - d / rad), 1.6)
                : clamp01((rad + 0.4 - d) / 0.4)) * alpha;
            if (a <= 0.002) continue;
            const i = (yy * N + xx) * 3;
            rgb[i] += (col[0] - rgb[i]) * a;
            rgb[i + 1] += (col[1] - rgb[i + 1]) * a;
            rgb[i + 2] += (col[2] - rgb[i + 2]) * a;
        }
    }
}

const rng = mulberry32(0x51a7e0d);

// 少量细短、破碎、顺势的矢状笔触（含极少青紫高光碎笔）
for (let i = 0; i < 190; i++) {
    const rr = Math.sqrt(rng()) * 212;
    const aa = rng() * Math.PI * 2;
    const cx = N / 2 + Math.cos(aa) * rr;
    const cy = N / 2 + Math.sin(aa) * rr;
    const flow = flowAngle(cx - N / 2, cy - N / 2);
    const dir = flow + (rng() - 0.5) * 0.55;
    const ux = Math.cos(dir), uy = Math.sin(dir);
    const nx = -uy, ny = ux;
    const len = 7 + rng() * 16;
    const pick = rng();
    let col, alpha;
    if (pick < 0.52) {
        col = [58 + rng() * 10, 76 + rng() * 11, 94 + rng() * 13];
        alpha = 0.32 + rng() * 0.28;
    } else if (pick < 0.78) {
        col = [23 + rng() * 7, 32 + rng() * 7, 51 + rng() * 9];
        alpha = 0.30 + rng() * 0.25;
    } else if (pick < 0.91) {
        col = [48 + rng() * 12, 78 + rng() * 12, 84 + rng() * 12];
        alpha = 0.38 + rng() * 0.25;
    } else {
        col = [86 + rng() * 8, 110 + rng() * 8, 131 + rng() * 8];
        alpha = 0.70 + rng() * 0.25;
    }
    const halfW = 0.42 + rng() * 0.38;
    const frags = 2 + Math.floor(rng() * 3);
    const gap = 1.6 + rng() * 2.6;
    const fl = Math.max(1.2, (len - gap * (frags - 1)) / frags);
    let s = -len / 2;
    for (let f = 0; f < frags; f++) {
        const segLen = fl * (0.70 + rng() * 0.60);
        const a0 = s, a1 = Math.min(len / 2, s + segLen);
        if (a1 - a0 > 0.7) {
            const j = (rng() - 0.5) * 1.2;
            stampCapsule(
                cx + ux * a0 + nx * j, cy + uy * a0 + ny * j,
                cx + ux * a1 + nx * j, cy + uy * a1 + ny * j,
                halfW, alpha, col,
            );
        }
        s = a1 + gap;
    }
}

// 银蓝碎石与暗砾：按岩粉/苔丛聚集取样，避免均匀撒点
for (let i = 0; i < 3200; i++) {
    const rr = Math.sqrt(rng()) * 212;
    const aa = rng() * Math.PI * 2;
    const px = N / 2 + Math.cos(aa) * rr;
    const py = N / 2 + Math.sin(aa) * rr;
    const ix = Math.min(N - 1, Math.max(0, Math.floor(px)));
    const iy = Math.min(N - 1, Math.max(0, Math.floor(py)));
    const dm = dustMask[iy * N + ix], mm = mossMask[iy * N + ix];
    if (rng() > 0.10 + dm * 0.72 + mm * 0.42) continue;
    const rad = 0.52 + Math.pow(rng(), 2.4) * 1.55;
    const pick = rng();
    let col, alpha;
    if (pick < 0.68) {
        col = [70 + rng() * 22, 90 + rng() * 24, 112 + rng() * 24];
        alpha = 0.28 + rng() * 0.37;
    } else if (pick < 0.88) {
        col = [20 + rng() * 7, 28 + rng() * 8, 46 + rng() * 9];
        alpha = 0.35 + rng() * 0.25;
    } else {
        col = [84 + rng() * 10, 106 + rng() * 12, 128 + rng() * 14];
        alpha = 0.55 + rng() * 0.32;
    }
    stampDot(px, py, rad, alpha, col);
}

// 少量紫丁香反光：柔和、哑光、分散在中心与花海带
for (let i = 0; i < 28; i++) {
    const rr = Math.sqrt(rng()) * 200;
    const aa = rng() * Math.PI * 2;
    const px = N / 2 + Math.cos(aa) * rr;
    const py = N / 2 + Math.sin(aa) * rr;
    const rad = 1.8 + rng() * 3.2;
    const col = [78 + rng() * 12, 82 + rng() * 14, 118 + rng() * 16];
    stampDot(px, py, rad, 0.10 + rng() * 0.18, col, true);
}

// ── 4) 外圈 >22m 平滑淡回原地板均色（水域共用），24.5m 外保持稳定 ─────────────
for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
        const rM = Math.hypot(x + 0.5 - N / 2, y + 0.5 - N / 2) * PX_M;
        if (rM <= 22) continue;
        const t = smooth(22, 24.5, rM);
        const i = (y * N + x) * 3;
        for (let c = 0; c < 3; c++) {
            rgb[i + c] = lerp(rgb[i + c], RIM[c], t);
        }
    }
}

// 最终字节量化（钳在暗部地板与软上限内）
const pixels = new Uint8Array(N * N * 3);
for (let i = 0; i < rgb.length; i += 3) {
    pixels[i] = Math.min(MAX[0], Math.max(MIN[0], Math.round(rgb[i])));
    pixels[i + 1] = Math.min(MAX[1], Math.max(MIN[1], Math.round(rgb[i + 1])));
    pixels[i + 2] = Math.min(MAX[2], Math.max(MIN[2], Math.round(rgb[i + 2])));
}

// ── 5) PNG 编码（RGB8、无 alpha、zlib level 9） ─────────────────────────────
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
}
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length, 0);
    const tag = Buffer.from(type, 'ascii');
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
    return Buffer.concat([head, tag, data, sum]);
}

const stride = 1 + N * 3;
const raw = Buffer.alloc(stride * N);
for (let y = 0; y < N; y++) {
    raw[y * stride] = 0; // filter None
    Buffer.from(pixels.buffer, pixels.byteOffset + y * N * 3, N * 3).copy(raw, y * stride + 1);
}
const idat = deflateSync(raw, { level: 9, memLevel: 9 });
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0);
ihdr.writeUInt32BE(N, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 2;  // color type RGB
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('sRGB', Buffer.from([0])),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, png);

// ── 6) 自检：PNG 回读、尺寸/字节、均色、暗部地板、亮点密度、连续性与可重复输入 ──
const decoded = inflateSync(idat);
const stats = (list) => {
    const mean = [0, 0, 0];
    let minR = 255, minG = 255, minB = 255;
    for (const p of list) {
        mean[0] += pixels[p]; mean[1] += pixels[p + 1]; mean[2] += pixels[p + 2];
        minR = Math.min(minR, pixels[p]);
        minG = Math.min(minG, pixels[p + 1]);
        minB = Math.min(minB, pixels[p + 2]);
    }
    const n = Math.max(1, list.length);
    return {
        count: list.length,
        mean: mean.map((v) => Number((v / n).toFixed(3))),
        min: [minR, minG, minB],
    };
};
const allP = [];
for (let i = 0; i < pixels.length; i += 3) allP.push(i);
const all = stats(allP);
const dry = stats(innerPixels);
const rim = stats(rimPixels);

let highlights = 0, brightMax = [0, 0, 0];
let stepSum = 0, stepCount = 0, stepJumps = 0;
for (const p of innerPixels) {
    const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
    if (r >= 78 && g >= 100 && b >= 126) highlights++;
    if (r + g + b > brightMax[0] + brightMax[1] + brightMax[2]) brightMax = [r, g, b];
    const x = (p / 3) % N, y = Math.floor(p / 3 / N);
    if (x + 1 < N) {
        const q = p + 3;
        const d = Math.abs(r - pixels[q]) + Math.abs(g - pixels[q + 1]) + Math.abs(b - pixels[q + 2]);
        stepSum += d; stepCount++;
        if (d > 36) stepJumps++;
    }
}

const checks = [
    ['PNG signature', png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
    ['IHDR 512x512 RGB8', png.readUInt32BE(16) === N && png.readUInt32BE(20) === N && png[24] === 8 && png[25] === 2],
    ['PNG bytes < 500000', png.length < 500000],
    ['IDAT round-trip matches pixels', decoded.length === raw.length && raw.equals(decoded)],
    ['inner r<21m mean ≈ 38/51/71', dry.mean.every((v, i) => Math.abs(v - TARGET[i]) <= 1.2)],
    ['rim r>24.5m mean ≈ 29/38/54', rim.mean.every((v, i) => Math.abs(v - RIM[i]) <= 0.6)],
    ['dark floor ≥ 18/24/44', all.min[0] >= 18 && all.min[1] >= 24 && all.min[2] >= 44],
    ['sparse cyan-lilac highlights reach ~80/105/131', highlights >= 12 && highlights < dry.count * 0.01 && brightMax[0] >= 76 && brightMax[1] >= 100 && brightMax[2] >= 126],
    ['continuous low-contrast base (not uniform noise)', stepSum / Math.max(1, stepCount) < 14 && stepJumps / Math.max(1, stepCount) < 0.06],
];
const failed = checks.filter(([, ok]) => !ok);
const report = {
    out: OUT,
    bytes: png.length,
    dimensions: `${N}x${N} RGB8`,
    metersPerTexel: Number(PX_M.toFixed(5)),
    innerDry: dry,
    rim24_5: rim,
    all,
    highlightsInner: highlights,
    brightestInner: brightMax,
    neighborMeanAbsRGB: Number((stepSum / Math.max(1, stepCount)).toFixed(2)),
    neighborJumpFrac: Number((stepJumps / Math.max(1, stepCount)).toFixed(4)),
};
console.log(JSON.stringify(report, null, 2));
if (failed.length) {
    for (const [name] of failed) console.error('FAIL:', name);
    process.exit(1);
}
console.log('moonmoss bake OK');
