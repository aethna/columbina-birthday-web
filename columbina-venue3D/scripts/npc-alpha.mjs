#!/usr/bin/env node
/**
 * scripts/npc-alpha.mjs —— NPC 贴图离线元数据（alpha 均值 + 角色配色）。
 *
 * 为什么离线算：NpcCrowd 加载材质后要判断「球面加算层」与「自带 alpha 的漫反射」。
 * 原来靠 `canvas.drawImage + getImageData` 在浏览器里逐张读回像素：
 *   · 高画质档（`tier==='high'`）使用原图，不走压缩 KTX 的 `npcMeanAlpha`，于是每只
 *     模型都要建 canvas、解码、读回一次，主线程卡顿；
 *   · 读回结果依赖浏览器色彩管理/缩放，同一张图在 2K/4K 下阈值漂移的风险高。
 * 这里在 Node 里直接解 PNG（zlib，无第三方依赖），把每张贴图的平均 alpha 与候选
 * 配色（发/肤/衣）写进 `src/components/npc/npcAlpha.json`，运行时只查表。
 *
 * 用法：
 *   node scripts/npc-alpha.mjs           # 只打印摘要
 *   node scripts/npc-alpha.mjs --write   # 写出 src/components/npc/npcAlpha.json
 *
 * 注意：
 *   · 名册（ROSTER_IDS）必须与 `src/components/npc/NpcCrowd.tsx` 的 `ROSTER` 同步；
 *     测试 `tests/npc-lod.test.mjs` 会核对。
 *   · 只处理 8-bit、非隔行、RGB(2)/RGBA(6) 的 PNG（漫反射/表情/球面图都是这两类）。
 *     索引色等其它格式（目前只有派蒙的 2-bit `toon.png`，不是漫反射主图）跳过并 warn，
 *     它们仍会走运行时回退。
 *   · JPEG 无 alpha 通道，离线直接记 alpha=255（避免运行时为无 alpha 的图建 canvas 回退）；
 *     派蒙主贴图是 JPEG，Node 无解码器，配色取调研实测值（见 PAIMON_JPEG_PALETTE 注释）。
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PUBLIC_MODELS = join(ROOT, 'public', 'models');
const OUT = join(ROOT, 'src', 'components', 'npc', 'npcAlpha.json');

/** 与 NpcCrowd.tsx `ROSTER` 同步（那维莱特已移除，共 14 人）。 */
export const ROSTER_IDS = [
    'furina', 'lauma', 'lyney', 'lynette', 'naifuer', 'lumine', 'sandrone',
    'ineffa', 'arlecchino', 'aino', 'flins', 'freminet', 'aether', 'paimon',
];

/**
 * 派蒙主贴图是 `Texture/*.jpg`（无 alpha），Node 离线脚本没有 JPEG 解码器。
 * 头发 / 衣服 / 鞋 的均值引自本轮调研实测：
 *   `_logs/asset/addlayer_scan.py` / `公用区/验收图/Astra网页游戏对比实测.html`
 *   头发 meanRGB=(216,218,213)、衣服 meanRGB=(188,171,170)（均按 sRGB 0..255）。
 * 脸的 `脸.jpg` 没有实测读数 ⇒ 不硬编，留给 NpcLod 的回退肤色。
 */
const PAIMON_JPEG_PALETTE = {
    hair: [216 / 255, 218 / 255, 213 / 255],
    outfit: [188 / 255, 171 / 255, 170 / 255],
};

function paeth(a, b, c) {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * 解 8-bit PNG，返回 `{ width, height, pixels, channels }`：
 *   channels=4 时 pixels 是 RGBA 的 Uint8Array；channels=3 时是 RGB。
 * 只支持 colorType 2/6、bitDepth 8、interlace 0（见文件头）。
 */
export function decodePng(buf) {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) throw new Error('不是 PNG（签名不符）');
    let off = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
    const idat = [];
    while (off + 8 <= buf.length) {
        const len = buf.readUInt32BE(off);
        const type = buf.toString('ascii', off + 4, off + 8);
        const data = buf.subarray(off + 8, off + 8 + len);
        if (type === 'IHDR') {
            width = data.readUInt32BE(0); height = data.readUInt32BE(4);
            bitDepth = data[8]; colorType = data[9]; interlace = data[12];
        } else if (type === 'IDAT') idat.push(data);
        else if (type === 'IEND') break;
        off += 12 + len;
    }
    if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(`不支持的 PNG（bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}）`);
    }
    const channels = colorType === 6 ? 4 : 3;
    const stride = width * channels;
    const raw = inflateSync(Buffer.concat(idat));
    if (raw.length !== height * (stride + 1)) throw new Error('PNG 数据长度不符');
    const pixels = new Uint8Array(height * stride);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const rowIn = y * (stride + 1) + 1, rowOut = y * stride;
        for (let x = 0; x < stride; x++) {
            const v = raw[rowIn + x];
            const a = x >= channels ? pixels[rowOut + x - channels] : 0;
            const b = y > 0 ? pixels[rowOut - stride + x] : 0;
            const c = x >= channels && y > 0 ? pixels[rowOut - stride + x - channels] : 0;
            let out;
            switch (filter) {
                case 0: out = v; break;
                case 1: out = v + a; break;
                case 2: out = v + b; break;
                case 3: out = v + ((a + b) >> 1); break;
                case 4: out = v + paeth(a, b, c); break;
                default: throw new Error(`未知 PNG filter ${filter}`);
            }
            pixels[rowOut + x] = out & 0xff;
        }
    }
    return { width, height, pixels, channels };
}

/**
 * 一张 PNG 的统计：`alpha` 平均 alpha（0..255，一位小数）；`rgb` 按 alpha 加权的平均颜色
 * （0..255，透明黑边不把肤色拉黑）；`opaque` = alpha>=128 的像素数（选主贴图用）。
 */
export function pngStats(buf) {
    const { width, height, pixels, channels } = decodePng(buf);
    const n = width * height;
    let r = 0, g = 0, b = 0, a = 0, w = 0, opaque = 0;
    for (let i = 0; i < n; i++) {
        const p = i * channels;
        const A = channels === 4 ? pixels[p + 3] : 255;
        a += A;
        if (A > 0) { r += pixels[p] * A; g += pixels[p + 1] * A; b += pixels[p + 2] * A; w += A; }
        if (A >= 128) opaque++;
    }
    return {
        width, height, opaque,
        alpha: Math.round((a / n) * 10) / 10,
        rgb: w ? [r / w, g / w, b / w] : [0, 0, 0],
    };
}

const round3 = (v) => Math.round(v * 1000) / 1000;

/** 从文件名判定配色分区的优先级表（先匹配先用，避免把 `脸红` / `目` 当主肤色）。 */
const PALETTE_PATTERNS = {
    hair: [/髮|髪|发|头发|hair/i],
    skin: [/^(?:颜|顔|面|脸|表情|肌|skin|face)/i, /^肌/i],
    outfit: [/^(?:体|服|衣|裙|披风|头盔|衣服|costume|cloth|dress)/i],
};

/** 选一组平均 RGB（r,g,b 为 0..255）→ 归一到 sRGB 0..1（三位小数）。 */
function pickPalette(id, files) {
    const out = {};
    for (const kind of ['hair', 'skin', 'outfit']) {
        const picks = [];
        for (const re of PALETTE_PATTERNS[kind]) {
            for (const f of files) {
                if (!f.stats || !re.test(f.name) || /spa?_h?\.png$|表情|目|脸红|toon/i.test(f.name)) continue;
                picks.push(f);
            }
            if (picks.length) break;
        }
        if (!picks.length) continue;
        // 同一分区多张时取不透明像素最多的那张（主贴图；透明 overlay 的均值不作配色）。
        picks.sort((a, b) => (b.stats.opaque - a.stats.opaque) || ((b.stats.width * b.stats.height) - (a.stats.width * a.stats.height)));
        const { rgb, opaque } = picks[0].stats;
        if (opaque <= 0) continue;
        out[kind] = rgb.map((v) => round3(v / 255));
    }
    return out;
}

/** 扫描 public/models 下名册角色的 PNG/JPG，返回 `npcAlpha.json` 的对象。 */
export function buildAlphaMetadata(ids = ROSTER_IDS) {
    const alpha = {}, palettes = {};
    const warnings = [];
    for (const id of ids) {
        const modelDir = join(PUBLIC_MODELS, id);
        if (!existsSync(modelDir)) { warnings.push(`缺少模型目录 ${modelDir}`); continue; }
        const texDirs = readdirSync(modelDir).filter((d) => /^(?:tex|texture)$/i.test(d));
        const files = [];
        for (const dir of texDirs) {
            const full = join(modelDir, dir);
            for (const name of readdirSync(full)) {
                const file = join(full, name);
                if (/\.png$/i.test(name)) {
                    const buf = readFileSync(file);
                    let s;
                    try { s = pngStats(buf); } catch (e) {
                        warnings.push(`${id}/${dir}/${name}: ${e.message}，跳过（运行时回退）`);
                        continue;
                    }
                    const key = `/models/${id}/${dir}/${name}`;
                    alpha[key] = s.alpha;
                    files.push({ name, stats: s });
                } else if (/\.jpe?g$/i.test(name)) {
                    // JPEG 没有 alpha 通道，恒不透明；写进表里让运行时无需回退建 canvas。
                    alpha[`/models/${id}/${dir}/${name}`] = 255;
                    files.push({ name, stats: null });
                }
            }
        }
        const pal = pickPalette(id, files);
        if (id === 'paimon') {
            pal.hair = pal.hair ?? PAIMON_JPEG_PALETTE.hair.map(round3);
            pal.outfit = pal.outfit ?? PAIMON_JPEG_PALETTE.outfit.map(round3);
            if (!pal.skin) warnings.push('paimon: 主贴图为 JPEG，肤色无离线读数（运行时用回退肤色）');
        }
        for (const kind of ['hair', 'skin', 'outfit']) {
            if (pal[kind]) continue;
            if (id === 'paimon' && kind === 'skin') continue; // 已在上面报过 JPEG 说明
            warnings.push(`${id}: 未找到 ${kind} 配色候选文件（运行时用回退色）`);
        }
        palettes[id] = pal;
    }
    return { alpha, palettes, warnings };
}

// 允许作为模块导入（测试读 ROSTER_IDS / 校验），也允许直接 `node scripts/npc-alpha.mjs`。
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const { alpha, palettes, warnings } = buildAlphaMetadata();
    const nAlpha = Object.keys(alpha).length;
    const missing = ROSTER_IDS.filter((id) => !palettes[id]);
    console.log(`[npc-alpha] ${ROSTER_IDS.length} 名角色，${nAlpha} 条贴图 alpha（含 JPEG 恒 255），${missing.length} 个角色无配色表`);
    for (const w of warnings) console.log(`[npc-alpha] warn: ${w}`);
    if (process.argv.includes('--write')) {
        const sorted = Object.fromEntries(Object.entries(alpha).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
        const out = { alpha: sorted, palettes };
        writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');
        console.log(`[npc-alpha] 写入 ${OUT}`);
    }
}
