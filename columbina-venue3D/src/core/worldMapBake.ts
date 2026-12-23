/**
 * M 键大地图 —— 世界纹理烘焙器。
 *
 * ## 为什么用 CPU 逐 texel 烘、而不是 GPU 离屏渲染
 * `路线A-webgpu/_logs/森林规划调研.md` 第 6 节建议「GPU 离屏烘 768² 再读回」。
 * 实际做的时候发现 WebGPU 下 `readRenderTargetPixels` 是**异步**的，
 * 而且烘一次就要一张 768² 的 RT，为了「按 M 才看一眼」的 UI 不值当。
 *
 * ⚠️ 这里**只调用 CPU 那套函数**（`worldHeightCPU` / `forestWeight` / `onPath` …），
 *    不碰 GPU。所以它天然和游戏里的地形、植被、路网一致 —— 这正是「地图种子确定了
 *    整个地图哪里有什么」那句话的字面实现：**地图不是画出来的，是把种子函数画出来**。
 *
 * ## 分辨率
 * 世界图 384 × 272（2 m/格），会场近景另烘 640²（0.25 m/格）。
 * 贴图与标记共用西北角原点；两档都用正方形像素，避免拉长海岸和铁路。
 */

import { WORLD_SIZE, WORLD_DEPTH, WORLD_NORTH, tdiff, tdiffZ, wrapZ } from './worldWrap';
import { worldHeightCPU, isPondZone, POND_DEPTH_MAX, regionWeights, REGION_BY_ID } from './worldRegions';
import { pondDepthAt, POND_CX, POND_CZ, POND_R_OUT, WATER_ON } from './world/waterState';
import { forestDensity, collectMapSlabs, CHUNK } from './forest';
import { coastAt, COASTS, SEA_Y, seaBed } from './world/coasts';
import { southWeight, southTone } from './world/south';
import { rangeAt } from './world/ranges';
import { RAIL_ON } from './world/railway';
import { courts, SHORE_RADIUS } from './world/moonSites';

export const MAP_M_PER_PX = 2;
export const MAP_WIDTH = WORLD_SIZE / MAP_M_PER_PX;
export const MAP_HEIGHT = WORLD_DEPTH / MAP_M_PER_PX;
const MAP_WEST = -WORLD_SIZE / 2;

/**
 * 「会场视角」的烘焙分辨率（2026-11-02 第五十六轮）。
 * 覆盖半宽 `VENUE_HALF_M = 80` m ⇒ 每 texel **0.25 m**，是整图的 8 倍。
 * 640² 实测约 0.5 s（一次性），只在第一次切到会场视角时烘。
 */
export const VENUE_MAP_RES = 640;

/** 世界图不是以会场为中心的：Z 基本域 [-384,160)，不能用相对会场的最短差。 */
export function toMapPx(v: number, axis: 'x' | 'z'): number {
    const meters = axis === 'x' ? tdiff(v, 0) - MAP_WEST : wrapZ(v) - WORLD_NORTH;
    return meters / MAP_M_PER_PX;
}

/** 会场近景按各轴最近副本求相对距离，保留越界百分比交给 UI 裁切。 */
export function mapPercent(v: number, axis: 'x' | 'z', venueHalf?: number): number {
    if (venueHalf === undefined) return 100 * toMapPx(v, axis) / (axis === 'x' ? MAP_WIDTH : MAP_HEIGHT);
    const d = axis === 'x' ? tdiff(v, 0) : tdiffZ(v, 0);
    return 100 * (d + venueHalf) / (2 * venueHalf);
}

/* ── 调色板（与游戏里的地面色同族，见 `core/shaders/worldHeight.ts`） ──
 * ⚠️ 对比度要**故意给足**：地图是俯视缩略图，不是照片。
 *    第一版照搬了游戏里的地面色（稀疏 #93372c / 密林 #6e363c），
 *    两者只差 8% 亮度，实机截图整张图是一片看不出结构的红 —— 林窗、密林全糊了。
 *    现在稀疏用亮得多的 #b06848、密林用 #54282e，林分结构一眼可辨。 */
const C_FOREST_OPEN: [number, number, number] = [218, 103, 69];  // 疏林 / 林窗
const C_FOREST_DEEP: [number, number, number] = [119, 45, 42];    // 密林
const C_GRASS_LOW: [number, number, number] = [75, 108, 52];     // 林下与谷地
const C_GRASS_HIGH: [number, number, number] = [177, 196, 82];   // 草坡亮部
const C_VENUE: [number, number, number] = [191, 103, 65];         // 会场草坪（比森林亮，才认得出这是一块『场地』）
const C_VENUE_PLAZA: [number, number, number] = [238, 208, 162]; // 会场中心的石台
const C_MOON: [number, number, number] = [196, 196, 206];        // 月壤（亮，才看得出环形山）
const C_MOON_DARK: [number, number, number] = [96, 96, 112];     // 环形山内
const C_PATH: [number, number, number] = [241, 206, 148];        // 土黄小路

// 两张地图共用实测水深和调色板。湿区不再叠路网/林点，避免穿湖的假陆路。
function paintWaterPixel(data: Uint8ClampedArray, o: number, x: number, z: number): boolean {
    const coast = coastAt(x,z,SHORE_RADIUS);
    if (coast) {
        const h = seaBed(coast,x,z)-SEA_Y;
        const west = coast === COASTS[0];
        const t = Math.min(1,Math.max(0,-h/2));
        data[o]   = h >= 0 ? (west ? 247 : 200) : 88-67*t;
        data[o+1] = h >= 0 ? (west ? 180 : 232) : 217-(west ? 144 : 83)*t;
        data[o+2] = h >= 0 ? (west ? 225 : 200) : 223-(west ? 65 : 60)*t;
        data[o+3] = 255;
        return true;
    }
    if (!WATER_ON || !isPondZone(x, z)) return false;
    const depth = pondDepthAt(x, z);
    if (depth <= 0) return false;
    const t = Math.min(1, depth / Math.max(1, POND_DEPTH_MAX));
    data[o] = 98 - 71 * t;
    data[o + 1] = 207 - 122 * t;
    data[o + 2] = 219 - 63 * t;
    data[o + 3] = 255;
    return true;
}

/** 左上小地图：仅在水域附近首次显示时填一张透明叠层，不烘整图。 */
export function paintLakeOverlay(data: Uint8ClampedArray, side: number, cx=POND_CX, cz=POND_CZ, radius=POND_R_OUT): void {
    const step = 2 * radius / side;
    for (let j = 0; j < side; j++) {
        const z = cz - radius + (j + 0.5) * step;
        for (let i = 0; i < side; i++) {
            const x = cx - radius + (i + 0.5) * step;
            paintWaterPixel(data, (j * side + i) * 4, x, z);
        }
    }
}

function mix3(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
    const u = t < 0 ? 0 : t > 1 ? 1 : t;
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/**
 * 烘一张世界高度图（`MAP_WIDTH × MAP_HEIGHT` 个 `Float32Array` 值，米）。
 * 单独一步是因为着色要用**邻居**算坡度，高度必须先全部就位。
 */
export function bakeHeights(): Float32Array {
    return bakeHeightsAt(MAP_WIDTH, MAP_WEST, WORLD_NORTH, MAP_M_PER_PX, MAP_HEIGHT);
}

/**
 * 烘一块矩形区域的高度；x0/z0 是首个像素左上角的世界坐标，按像素中心采样。
 */
export function bakeHeightsAt(res: number, x0: number, z0: number, step: number, height = res): Float32Array {
    const out = new Float32Array(res * height);
    for (let j = 0; j < height; j++) {
        const z = z0 + (j + 0.5) * step;
        const row = j * res;
        for (let i = 0; i < res; i++) {
            out[row + i] = worldHeightCPU(x0 + (i + 0.5) * step, z);
        }
    }
    return out;
}

/**
 * 把高度 + 区域 + 植被 + 路网画进一张 `ImageData`。
 *
 * @param heights `bakeHeights()` 的结果
 * @param y0/y1   只画 `[y0, y1)` 这些行（分帧用）
 */
export function paintRows(heights: Float32Array, img: ImageData, y0: number, y1: number): void {
    paintRowsAt(MAP_WIDTH, heights, img, y0, y1, MAP_WEST, WORLD_NORTH, MAP_M_PER_PX);
}

/**
 * `paintRows()` 的通用版：`res` = 图宽（= 高度表每行长度），`x0/z0` = texel(0,0)
 * 左上角的世界坐标，`step` = 每 texel 多少米。
 *
 * ⚠️ 光照差分臂按 `MAP_M_PER_PX` 折算（`arm`）：整图 `arm=1`、会场 `arm=8`（均为 2 m），
 *    不会因为采样变细就变成一片噪点。
 */
export function paintRowsAt(
    res: number,
    heights: Float32Array,
    img: ImageData,
    y0: number,
    y1: number,
    x0: number,
    z0: number,
    step: number,
    art?: Uint8ClampedArray,
): void {
    const N = res;
    const d = img.data;
    const venue = REGION_BY_ID.venue;
    const slabs = new Uint8Array(N * (y1-y0));
    const radius = Math.floor(.52 / step);
    for (let cx = Math.floor((x0-radius*step)/CHUNK); cx < (x0+(N+radius)*step)/CHUNK; cx++) {
        for (let cz = Math.floor((z0+(y0-radius)*step)/CHUNK); cz < (z0+(y1+radius)*step)/CHUNK; cz++) {
            collectMapSlabs(cx, cz, p => {
                const u = Math.floor((p.x-x0)/step), v = Math.floor((p.z-z0)/step);
                for (let j=v-radius; j<=v+radius; j++) for (let i=u-radius; i<=u+radius; i++) {
                    if (i>=0 && i<N && j>=y0 && j<y1) slabs[(j-y0)*N+i]=1;
                }
            });
        }
    }
    const arm = Math.max(1, Math.round(MAP_M_PER_PX / step));
    const run = arm * step;

    for (let j = y0; j < y1; j++) {
        const z = z0 + (j + 0.5) * step;
        for (let i = 0; i < N; i++) {
            const x = x0 + (i + 0.5) * step;
            const k = j * N + i;
            const o = k * 4;

            if (paintWaterPixel(d, o, x, z)) {
                // 海床决定水陆分界。手绘水纹仅在同属水面的格子里叠加。
                if (art && d[o] < 110 && art[o+1] > art[o]+40 && art[o+2] > art[o]+40) {
                    for (let ch=0; ch<3; ch++) d[o+ch] = .36*d[o+ch]+.64*art[o+ch];
                }
                continue;
            }
            let inkOffset = o;
            if(RAIL_ON){
                const site=courts[x<0?0:1];
                const dx=x-site.x,dz=z-site.z,dist=dx*dx+dz*dz;
                // 手绘坛心在原稿 (12.7%,54.5%)、(86.3%,54.5%)。
                // 在坛区按实际坛心对齐，外围 36 米平滑衔接，避免裁切、重影。
                if (art && dist < (SHORE_RADIUS+36)**2) {
                    const t = Math.min(1,(SHORE_RADIUS+36-Math.sqrt(dist))/36);
                    const blend = t*t*(3-2*t);
                    const u = i + Math.round((WORLD_SIZE*(x < 0 ? .127 : .863)+MAP_WEST-site.x)*blend/step);
                    const v = j + Math.round((WORLD_DEPTH*.545+WORLD_NORTH-site.z)*blend/step);
                    inkOffset = (v*N+u)*4;
                }
                if(!art && dist<=SHORE_RADIUS**2){
                    const r=Math.sqrt(dist), ring=x<0?43:52;
                    const bronze=Math.abs(r-ring)<1.8 || Math.abs(r-20)<1.4 || r>59;
                    const value=r<9?59:Math.round(125+12*Math.cos(.25*r)+7*Math.cos(12*Math.atan2(dz,dx)));
                    d[o]=bronze?205:value; d[o+1]=bronze?162:value+18; d[o+2]=bronze?98:value+39;d[o+3]=255;
                    continue;
                }
            }

            /* ① 底：按区域上色 */
            const w = regionWeights(x, z);
            const fw = 1 - Math.max(w.venue, w.moon); // 「无主地带」的强度
            let c: [number, number, number];
            if (w.venue > w.moon) {
                // 会场中心是石台，外圈是草坪
                const dv = Math.hypot(tdiff(x, venue.cx), tdiffZ(z, venue.cz));
                c = mix3(C_VENUE_PLAZA, C_VENUE, Math.min(1, dv / 26));
            } else {
                c = mix3(C_MOON_DARK, C_MOON, Math.max(0, Math.min(1, (heights[k] + 6) / 12)));
            }
            // 两档地图都按像素中心采样真实林密度，不读写林下小物的 4 m 缓存。
            const dens = fw > 0 ? forestDensity(x, z, false) : 0.7;
            if (fw > 0) {
                // 无主地带：林分密度越高的地方越深（就像从空中看树冠层）
                const forestFloor = mix3(C_FOREST_OPEN, C_FOREST_DEEP, (dens - 0.7) / 0.3);
                c = mix3(c, forestFloor, fw);
                // 沿用世界地表的草原边界和斑块；坡度、林分暗部和石板路仍在其上叠加。
                const grass = southWeight(x, z) * fw;
                if (grass > 0) {
                    const tone = southTone(x, z) * 0.75 + heights[k] / 55;
                    c = mix3(c, mix3(C_GRASS_LOW, C_GRASS_HIGH, tone), grass);
                }
            }

            /* ② 光照：用左/上邻居差分当坡度，光从西北上方来 —— 山脊亮、沟里暗 */
            const hL = heights[j * N + (i >= arm ? i - arm : i)];
            const hU = heights[(j >= arm ? j - arm : j) * N + i];
            const dx = (heights[k] - hL) / run;
            const dz = (heights[k] - hU) / run;
            // 每 6 米一层等高色阶，只有实际陡坡使用岩面色。
            const slope = Math.hypot(dx,dz);
            const band = Math.floor(heights[k]/6);
            const edge = band !== Math.floor(hL/6) || band !== Math.floor(hU/6);
            const light = Math.round(Math.min(.28,Math.max(-.32,(dx+dz)*.32))*9)/9;
            const L = (1 + light + Math.min(.12,band*.018)) * (edge ? .79 : 1);
            if (slope > .55) c = mix3(c,[142,126,112],Math.min(.84,(slope-.55)*1.4));
            // 与游戏的岩层遮罩同源，西侧砂海与东侧冷灰岩分开上色。
            const rock = rangeAt(x,z,1)/255, sand = rangeAt(x,z,2)/255;
            if (rock > 0) c = mix3(c,[142,159,165],.91*rock);
            if (sand > 0) c = mix3(c,[200,154,151],.9*sand);
            const pathMix = slabs[k-y0*N] ? .67 : 0;

            /* ④ 森林覆盖：`forestWeight` 内（场地附近）不画树点，
                   真正的「林地」用密度场抖出来的一片深色来暗示；
                   这里简单地在密林处再压暗 12%，让林窗看得出来 */
            const dark = fw > 0.02 ? 1 - 0.12 * (dens - 0.7) / 0.3 : 1;

            let r = c[0] * L * dark, g = c[1] * L * dark, b = c[2] * L * dark;
            if (art) {
                const red=art[inkOffset], green=art[inkOffset+1], blue=art[inkOffset+2];
                // 陶红仅影响红草与林冠，随红色分量平滑衰减，保留明暗和细线。
                const warm = Math.max(0, Math.min(1,(red-Math.max(green,blue))/80));
                const muted = (red-green)*warm;
                const waterInk = green > red+35 && blue > red+35;
                const wrongBiome = (green > red+12 && southWeight(x,z)<.4)
                    || (warm>.55 && southWeight(x,z)>.6);
                const ink = waterInk || wrongBiome ? 0 : .89-.26*Math.max(rock,sand);
                r += ink*(red-muted*.19-r);
                g += ink*(green+muted*.30-g);
                b += ink*(blue+muted*.24-b);
            }
            if (pathMix > 0) {
                r = r + (C_PATH[0] - r) * pathMix;
                g = g + (C_PATH[1] - g) * pathMix;
                b = b + (C_PATH[2] - b) * pathMix;
            }
            d[o] = r < 0 ? 0 : r > 255 ? 255 : r;
            d[o + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
            d[o + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
            d[o + 3] = 255;
        }
    }
}

/**
 * 烘焙到 `canvas`。
 *
 * ⚠️ **必须同步一口气烘完**，不能像第一版那样切成小批用 `setTimeout(0)` 分帧：
 * 无头浏览器（以及被切到后台的标签页）会把 `setTimeout` 节流到 1 次/秒甚至 1 次/分钟，
 * 结果实机截图里 20 秒过去地图才长出 5%。分帧的「不卡」是假的 ——
 * 实测整张图（320²）= 高度 90 ms + 上色 40 ms，**一次性烘完根本感觉不到**。
 *
 * @returns 取消函数（组件卸载时调；同步实现下是空操作，保留签名免得调用方改）
 */
export function bakeWorldMapAsync(
    canvas: HTMLCanvasElement,
    onProgress: (p: number) => void,
    onDone: () => void,
    scale = 1,
    art?: HTMLImageElement,
): () => void {
    const width = canvas.width = MAP_WIDTH*scale;
    const height = canvas.height = MAP_HEIGHT*scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) { onDone(); return () => { }; }

    const t0 = performance.now();
    const step = MAP_M_PER_PX/scale;
    const heights = bakeHeightsAt(width,MAP_WEST,WORLD_NORTH,step,height);
    const t1 = performance.now();
    const img = ctx.createImageData(width, height);
    if (art) ctx.drawImage(art,0,0,width,height);
    const ink = art ? ctx.getImageData(0,0,width,height).data : undefined;
    paintRowsAt(width,heights,img,0,height,MAP_WEST,WORLD_NORTH,step,ink);
    ctx.putImageData(img, 0, 0);
    const t2 = performance.now();

    (window as any).__mapBakeMs = {
        res: width, width, height,
        heights: +(t1 - t0).toFixed(1), paint: +(t2 - t1).toFixed(1), total: +(t2 - t0).toFixed(1),
    };
    onProgress(1);
    onDone();
    return () => { };
}

/**
 * 烘一块**区域**（会场视角用）—— 同步、一次性，理由同上。
 *
 * @param canvas 目标 canvas（会被设成 `res × res`）
 * @param cx/cz  区域中心（世界 XZ）
 * @param halfM  区域半宽（米）
 * @param res    分辨率
 */
export function bakeMapRegion(
    canvas: HTMLCanvasElement,
    cx: number,
    cz: number,
    halfM: number,
    res: number = VENUE_MAP_RES,
): void {
    const step = (halfM * 2) / res;
    const x0 = cx - halfM;
    const z0 = cz - halfM;
    const t0 = performance.now();
    const heights = bakeHeightsAt(res, x0, z0, step);
    const t1 = performance.now();
    canvas.width = res;
    canvas.height = res;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(res, res);
    paintRowsAt(res, heights, img, 0, res, x0, z0, step);
    ctx.putImageData(img, 0, 0);
    const t2 = performance.now();
    (window as any).__mapBakeMs = {
        res, width: res, height: res,
        heights: +(t1 - t0).toFixed(1), paint: +(t2 - t1).toFixed(1), total: +(t2 - t0).toFixed(1),
    };
}
