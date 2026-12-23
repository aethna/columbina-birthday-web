/**
 * CandleGlow.ts —— 生日宴「香槟金烛光」的纯函数规划 + 单批加色贴片。
 *
 * 目标（P2 温暖生日宴）：
 *   · 烛光附近桌面 / 盘子有局部香槟金暖池，与月夜冷光形成冷暖分离；
 *   · 蛋糕奶油层得到克制的金暖高光，粉色层保留粉调与暗部层次，不爆白；
 *   · 蜡烛火苗中心更亮，配微小柔光（十字加色贴片，深度遮挡）；
 *   · 全部贴片合并为 **1 个 Mesh（1 draw call）**，不建 PointLight、不改阴影/
 *     后处理/画质档；默认走 URL `?bwarm` 的 material 分支（关掉时零痕迹）。
 *
 * 约束：
 *   · 贴片几何/材质由本模块创建并挂在传入 root 下，单独释放（不碰 GLB 缓存
 *     与其它道具的共享几何/材质）。
 *   · 所有坐标来自真实蜡烛火焰几何与真实盘子摆位（由 Banquet.tsx 传入），
 *     不虚构额外光源物件。
 */
import * as THREE from 'three';

/** 本模块唯一动态网格的名字（清理时按名字识别）。 */
export const CANDLE_GLOW_NAME = 'banquet_candle_glow';

/** 香槟金主色（线性 RGB，写入顶点色；配合加色混合与节点衰减）。
 *  ★ 修：旧值 (1,0.76,0.46) 经加色 + sRGB 输出后发白发灰；收绿/蓝改为蜂蜜琥珀，
 *    叠加到紫灰木面后仍读得出明确的金橙暖调而不是奶白。 */
export const CHAMPAGNE_GOLD: readonly [number, number, number] = [1.0, 0.66, 0.30];
/** 桌面光池：深一点的蜂蜜琥珀（顶点色），避免与底色相加后洗白。 */
export const TABLE_POOL_COLOR: readonly [number, number, number] = [1.0, 0.52, 0.14];
/** 盘子暖池略浅于桌面主池，保留木盘雕花明暗。 */
export const PLATE_POOL_COLOR: readonly [number, number, number] = [1.0, 0.56, 0.18];
/** 火苗柔光顶点色：接近暖白（真正的白色核心由贴图中心 RGB 提供）。 */
export const FLAME_HALO_COLOR: readonly [number, number, number] = [1.0, 0.94, 0.80];

/** 桌面光池半径（米）。从 0.82 略扩散到 1.00，让四支蜡烛的暖池覆盖桌沿与桌心环。 */
export const TABLE_POOL_RADIUS = 1.00;
/** 盘子光池半径（米）。 */
export const PLATE_POOL_RADIUS = 0.28;
/** 盘子受烛光影响的最远距离（米），超过就不加贴片（保持既定测试的远近分界）。 */
export const PLATE_GLOW_REACH = 1.18;
/** 单个火苗柔光半径（米）—— 小光晕，不是大光球。 */
export const FLAME_HALO_RADIUS = 0.085;
/** 桌面贴片离桌面的抬升（米），避免 z-fighting。 */
export const TABLE_POOL_LIFT = 0.006;
/** 盘子贴片离盘面的抬升（米）。 */
export const PLATE_POOL_LIFT = 0.005;

/** 光池强度适度增强（旧 0.32 在实机里偏弱、整桌仍大面积灰紫）。 */
export const TABLE_POOL_STRENGTH = 0.46;
export const PLATE_POOL_STRENGTH = 0.34;
/** 焰晕：白芯更亮但不扩半径（保持 FLAME_HALO_RADIUS=0.085，小火苗不变大）。 */
export const FLAME_HALO_STRENGTH = 1.0;
/** 盘子贴片低于该强度就不生成，避免无意义的透明片。 */
export const PLATE_MIN_STRENGTH = 0.012;

/** 烛光微动（`?bflicker=0` 关闭）：基准增益约 +10%，焰晕 ±8%、光池 ±5%。
 *  只在微动启用时由 `createCandleFlicker` 写回顶点色；关闭时顶点色保持原静态值。 */
export const CANDLE_FLICKER_GAIN = 1.10;
export const CANDLE_FLICKER_HALO_AMP = 0.08;
export const CANDLE_FLICKER_POOL_AMP = 0.05;
/** 更新上限 30 Hz（24~30 Hz 区间），低于该间隔的帧不重写颜色缓冲。 */
export const CANDLE_FLICKER_HZ = 30;
/** 四支蜡烛的相位差（弧度），让四组轻微错开而不是整齐呼吸。 */
export const CANDLE_FLICKER_PHASE_STEP = 1.37;

/** 蜡烛火苗材质的金暖偏色 + 自发光增益（只作用于名字含 flame 的材质）。 */
export const CANDLE_FLAME_EMISSIVE: readonly [number, number, number] = [1.0, 0.86, 0.64];
export const CANDLE_FLAME_BOOST = 3.2;

/** 奶油/粉层烛光金暖参数（只作用于材料颜色可判定的奶油/粉层）。 */
/** 奶油层金暖高光轻微加强（粉层参数保持不动，暗纹不被洗白）。 */
export const CAKE_CREAM_TINT: readonly [number, number, number] = [1.0, 0.92, 0.80];
export const CAKE_CREAM_EMISSIVE: readonly [number, number, number] = [1.0, 0.69, 0.34];
export const CAKE_CREAM_EMISSIVE_INTENSITY = 0.078;
export const CAKE_PINK_TINT: readonly [number, number, number] = [1.0, 0.94, 0.86];
export const CAKE_PINK_EMISSIVE_INTENSITY = 0.05;

export type CandleGlowPlane = 'xz' | 'xy' | 'zy';
export type CandleGlowKind = 'table' | 'plate' | 'halo';

export interface CandleFlamePoint {
    x: number;
    y: number;
    z: number;
}

export interface CandleGlowCandle {
    /** 蜡烛道具落点（世界/root 局部同坐标系，root 在原点时一致）。 */
    x: number;
    y: number;
    z: number;
    /** 真实火苗几何中心（由 findFlameLocalPoints + 实例变换算出）。 */
    flames?: CandleFlamePoint[];
}

export interface CandleGlowPlate {
    x: number;
    y: number;
    z: number;
}

export interface CandleGlowInput {
    candles: CandleGlowCandle[];
    plates?: CandleGlowPlate[];
    /** 桌面高度（世界 y）。 */
    tabletopY: number;
}

export interface CandleGlowPatch {
    kind: CandleGlowKind;
    x: number;
    y: number;
    z: number;
    /** 贴片宽（米，延展方向见 plane）。 */
    w: number;
    /** 贴片高/深（米）。 */
    h: number;
    plane: CandleGlowPlane;
    color: [number, number, number];
    /** 0..1 强度，创建几何时乘进顶点色。 */
    strength: number;
    /** 所属/最近烛台在 `input.candles` 中的下标（桌面/焰晕直接归属，盘子取最近烛台）。 */
    candleIndex?: number;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 从真实蜡烛布局规划加色贴片：
 *   · 每支蜡烛 1 片桌面光池（xz 平面，贴桌面）；
 *   · 每个真实火苗 2 片十字柔光（xy + zy 竖直面，中心=火苗中心）；
 *   · 每个盘子按「离最近蜡烛的距离」生成 1 片盘面暖池（xz 平面，贴盘面），
 *     超过 PLATE_GLOW_REACH 或强度过小则跳过。
 * 纯函数，不创建 GPU 资源。
 */
export function planCandleGlow(input: CandleGlowInput): CandleGlowPatch[] {
    const out: CandleGlowPatch[] = [];
    const candles = input.candles ?? [];
    const plates = input.plates ?? [];
    if (!candles.length) return out;

    for (let ci = 0; ci < candles.length; ci++) {
        const c = candles[ci];
        out.push({
            kind: 'table',
            x: c.x,
            y: input.tabletopY + TABLE_POOL_LIFT,
            z: c.z,
            w: TABLE_POOL_RADIUS * 2,
            h: TABLE_POOL_RADIUS * 2,
            plane: 'xz',
            color: [TABLE_POOL_COLOR[0], TABLE_POOL_COLOR[1], TABLE_POOL_COLOR[2]],
            strength: TABLE_POOL_STRENGTH,
            candleIndex: ci,
        });
        const flames = c.flames ?? [];
        for (let i = 0; i < flames.length; i++) {
            const f = flames[i];
            /* 多枚火苗用确定性的微小强度差，避免一片死平；不引入随机数。 */
            const k = FLAME_HALO_STRENGTH * (0.92 + 0.08 * (((i * 7) % 5) / 4));
            const col: [number, number, number] = [
                FLAME_HALO_COLOR[0], FLAME_HALO_COLOR[1], FLAME_HALO_COLOR[2],
            ];
            out.push({
                kind: 'halo', x: f.x, y: f.y, z: f.z,
                w: FLAME_HALO_RADIUS * 2, h: FLAME_HALO_RADIUS * 2,
                plane: 'xy', color: [col[0], col[1], col[2]], strength: k,
                candleIndex: ci,
            });
            out.push({
                kind: 'halo', x: f.x, y: f.y, z: f.z,
                w: FLAME_HALO_RADIUS * 2, h: FLAME_HALO_RADIUS * 2,
                plane: 'zy', color: [col[0], col[1], col[2]], strength: k,
                candleIndex: ci,
            });
        }
    }

    for (const p of plates) {
        let best = Infinity;
        let bestCandle: CandleGlowCandle | null = null;
        let bestIndex = -1;
        for (let ci = 0; ci < candles.length; ci++) {
            const c = candles[ci];
            const d = Math.hypot(p.x - c.x, p.z - c.z);
            if (d < best) { best = d; bestCandle = c; bestIndex = ci; }
        }
        if (!bestCandle || bestIndex < 0 || best >= PLATE_GLOW_REACH) continue;
        const falloff = Math.pow(clamp01(1 - best / PLATE_GLOW_REACH), 1.6);
        const s = PLATE_POOL_STRENGTH * falloff;
        if (s < PLATE_MIN_STRENGTH) continue;
        out.push({
            kind: 'plate',
            x: p.x,
            y: p.y + PLATE_POOL_LIFT,
            z: p.z,
            w: PLATE_POOL_RADIUS * 2,
            h: PLATE_POOL_RADIUS * 2,
            plane: 'xz',
            color: [PLATE_POOL_COLOR[0], PLATE_POOL_COLOR[1], PLATE_POOL_COLOR[2]],
            strength: s,
            candleIndex: bestIndex,
        });
    }
    return out;
}

/**
 * 径向羽化 alpha 贴图：中心 1 → 边缘 0，无方角。
 * RGB 也带渐变：中心暖白（给火苗白芯）→ 外圈蜂蜜琥珀（给所有贴片加金橙边），
 * 再由顶点色决定桌面/盘面/焰晕各自的琥珀深度。
 */
function makeGlowTexture(): THREE.DataTexture {
    const n = 64;
    const data = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const dx = ((x + 0.5) / n) * 2 - 1;
            const dy = ((y + 0.5) / n) * 2 - 1;
            const r = Math.min(1, Math.hypot(dx, dy));
            const a = Math.pow(1 - r, 2.25);
            /* k=0 中心暖白 → k=1 外圈蜂蜜琥珀；白芯只保留在很小的中心，
             * 外圈迅速转琥珀，避免整片焰晕看起来发白偏灰。 */
            const k = Math.min(1, r * 3.0);
            const rr = 1.0;
            const gg = 0.97 - 0.29 * k;
            const bb = 0.88 - 0.52 * k;
            const i = (y * n + x) * 4;
            data[i] = Math.round(255 * rr);
            data[i + 1] = Math.round(255 * gg);
            data[i + 2] = Math.round(255 * bb);
            data[i + 3] = Math.round(255 * a);
        }
    }
    const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

/**
 * 把计划好的贴片合并成 **1 个 Mesh**（1 draw call）。
 * 材质：MeshBasicMaterial + 径向 alpha 贴图 + 顶点色 + AdditiveBlending；
 * 透明、不写深度但 **depthTest=true**（被蛋糕/餐具/烛台真实遮挡）、
 * 不投影、不接收阴影、不参与色调映射（避免被 ACES 洗淡）。
 * 返回 null 表示无贴片（不占 draw call）。
 */
export function createCandleGlow(patches: CandleGlowPatch[]): THREE.Mesh | null {
    const list = patches.filter((p) => p.strength > 0 && p.w > 0 && p.h > 0);
    if (!list.length) return null;
    const n = list.length;
    const pos = new Float32Array(n * 4 * 3);
    const uv = new Float32Array(n * 4 * 2);
    const col = new Float32Array(n * 4 * 3);
    const idx = new Uint32Array(n * 6);
    /* 微动所需的逐顶点元数据：一次预计算，更新时不再遍历场景或分配对象。 */
    const candleOfVertex = new Uint16Array(n * 4);
    const ampOfVertex = new Float32Array(n * 4);
    let maxCandle = -1;
    const quadUv = [0, 0, 1, 0, 1, 1, 0, 1];

    for (let q = 0; q < n; q++) {
        const p = list[q];
        const rawCandle = p.candleIndex;
        const ci = typeof rawCandle === 'number' && Number.isFinite(rawCandle)
            ? Math.max(0, Math.floor(rawCandle))
            : 0;
        if (ci > maxCandle) maxCandle = ci;
        const amp = p.kind === 'halo' ? CANDLE_FLICKER_HALO_AMP : CANDLE_FLICKER_POOL_AMP;
        const hw = p.w / 2;
        const hh = p.h / 2;
        const v0 = q * 4;
        /* 四个角点：与 plane 对应的局部轴。 */
        let ax: number, ay: number, az: number;
        const corners: [number, number, number][] = [];
        for (let k = 0; k < 4; k++) {
            const sx = k === 1 || k === 2 ? 1 : -1;
            const sy = k >= 2 ? 1 : -1;
            if (p.plane === 'xz') {
                ax = p.x + sx * hw; ay = p.y; az = p.z + sy * hh;
            } else if (p.plane === 'xy') {
                ax = p.x + sx * hw; ay = p.y + sy * hh; az = p.z;
            } else {
                ax = p.x; ay = p.y + sy * hh; az = p.z + sx * hw;
            }
            corners.push([ax, ay, az]);
        }
        for (let k = 0; k < 4; k++) {
            const pi = (v0 + k) * 3;
            pos[pi] = corners[k][0];
            pos[pi + 1] = corners[k][1];
            pos[pi + 2] = corners[k][2];
            const ui = (v0 + k) * 2;
            uv[ui] = quadUv[k * 2];
            uv[ui + 1] = quadUv[k * 2 + 1];
            col[pi] = p.color[0] * p.strength;
            col[pi + 1] = p.color[1] * p.strength;
            col[pi + 2] = p.color[2] * p.strength;
            candleOfVertex[v0 + k] = ci;
            ampOfVertex[v0 + k] = amp;
        }
        const ii = q * 6;
        idx[ii] = v0; idx[ii + 1] = v0 + 1; idx[ii + 2] = v0 + 2;
        idx[ii + 3] = v0; idx[ii + 4] = v0 + 2; idx[ii + 5] = v0 + 3;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();

    const mat = new THREE.MeshBasicMaterial({
        map: makeGlowTexture(),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        vertexColors: true,
        side: THREE.DoubleSide,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = CANDLE_GLOW_NAME;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    mesh.userData.candleFlickerData = {
        baseColor: new Float32Array(col),
        candleOfVertex,
        ampOfVertex,
        candleCount: Math.max(1, maxCandle + 1),
    } satisfies CandleFlickerData;
    return mesh;
}

interface CandleFlickerData {
    /** 创建时的顶点色（颜色 × 强度），作为微动的静态基准。 */
    baseColor: Float32Array;
    candleOfVertex: Uint16Array;
    ampOfVertex: Float32Array;
    candleCount: number;
}

export interface CandleFlickerOptions {
    /** 暖池/暖焰基准增益；缺省 `CANDLE_FLICKER_GAIN`（约 +10%）。 */
    gain?: number;
    /** `?tfreeze` 的值；非 null 时时间固定，不再随帧变化。 */
    freezeTime?: number | null;
    /** 更新频率上限（Hz）；缺省 30，<=0 表示不限制。 */
    hz?: number;
}

export interface CandleFlickerSession {
    readonly gain: number;
    readonly freezeTime: number | null;
    readonly candleCount: number;
    /** 每支蜡烛最近一次算出的归一化波形 [-1,1]（复用的数组，零逐帧分配）。 */
    readonly waves: Float32Array;
    /** 传入当前时间；真正写入顶点色时返回 true（受频率/定格/重复时间约束）。 */
    update(time: number): boolean;
}

/**
 * 确定性烛光波形：3 个不同频率的慢正弦叠加，系数和为 1 ⇒ 范围 [-1,1]。
 * 每支蜡烛只算一次；同一烛台的焰晕/桌面/盘面共享同一个标量，四支蜡烛用相位差错开。
 * 纯函数，无随机数，不分配对象。
 */
export function candleFlickerWave(time: number, candleIndex: number): number {
    const p = candleIndex * CANDLE_FLICKER_PHASE_STEP;
    return 0.55 * Math.sin(time * 2.1 + p)
        + 0.30 * Math.sin(time * 3.7 + p * 1.31)
        + 0.15 * Math.sin(time * 0.9 + p * 0.73);
}

/**
 * 给已创建的 `banquet_candle_glow` 网格挂上微动会话：
 *   · 只写原 `color` BufferAttribute，不改几何/材质/绘制次数；
 *   · 每帧只计算 `candleCount` 个标量，再按预计算索引写顶点色，零新对象；
 *   · 缺省 30 Hz 限频；`freezeTime` 非 null 时只写一次后保持；
 *   · 没有烛光网格/颜色属性时返回 null，调用方不产生额外开销。
 */
export function createCandleFlicker(
    mesh: THREE.Mesh,
    options: CandleFlickerOptions = {},
): CandleFlickerSession | null {
    const data = mesh.userData.candleFlickerData as CandleFlickerData | undefined;
    const colorAttr = mesh.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!data || !colorAttr) return null;
    const colorArray = colorAttr.array as Float32Array;
    const base = data.baseColor;
    const candleOfVertex = data.candleOfVertex;
    const ampOfVertex = data.ampOfVertex;
    const vertexCount = colorAttr.count;
    if (!vertexCount || base.length < vertexCount * 3) return null;

    const candleCount = data.candleCount;
    const waves = new Float32Array(candleCount);
    const gain = options.gain ?? CANDLE_FLICKER_GAIN;
    const freezeTime = options.freezeTime ?? null;
    const hz = options.hz ?? CANDLE_FLICKER_HZ;
    const minInterval = hz > 0 ? 1 / hz : 0;
    let lastTime = NaN;
    let lastWrite = -Infinity;

    return {
        gain,
        freezeTime,
        candleCount,
        waves,
        update(time: number): boolean {
            const t = freezeTime !== null ? freezeTime : time;
            if (!Number.isFinite(t)) return false;
            if (t === lastTime) return false;
            if (minInterval > 0 && t >= lastWrite && t - lastWrite < minInterval - 1e-9) return false;
            for (let c = 0; c < candleCount; c++) waves[c] = candleFlickerWave(t, c);
            for (let v = 0; v < vertexCount; v++) {
                const m = gain * (1 + ampOfVertex[v] * waves[candleOfVertex[v]]);
                const i = v * 3;
                colorArray[i] = base[i] * m;
                colorArray[i + 1] = base[i + 1] * m;
                colorArray[i + 2] = base[i + 2] * m;
            }
            colorAttr.needsUpdate = true;
            lastTime = t;
            lastWrite = t;
            return true;
        },
    };
}

/** 释放本模块创建的烛光网格（几何/材质/贴图），不动父节点其它内容。 */
export function disposeCandleGlow(root: THREE.Object3D): number {
    const found: THREE.Mesh[] = [];
    root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && m.name === CANDLE_GLOW_NAME) found.push(m);
    });
    for (const m of found) {
        m.parent?.remove(m);
        m.geometry.dispose();
        const mat = m.material as THREE.MeshBasicMaterial;
        if (mat && !Array.isArray(mat)) {
            mat.map?.dispose();
            mat.dispose();
        }
    }
    return found.length;
}

/**
 * 从已加载的蜡烛 GLB 模板读「真实火苗」局部中心：
 * 只扫材质名含 `/flame/i` 的几何分组，按分组包围盒中心取点（单位=模板局部系，
 * 随后由调用方按实例 scale / 绕 Y 旋转 / 落点变换到世界）。
 */
export function findFlameLocalPoints(root: THREE.Object3D): CandleFlamePoint[] {
    root.updateMatrixWorld(true);
    const rootInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const rel = new THREE.Matrix4();
    const v = new THREE.Vector3();
    const out: CandleFlamePoint[] = [];
    root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const attr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
        if (!attr) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const flameMatIdx: number[] = [];
        for (let i = 0; i < mats.length; i++) {
            const name = mats[i]?.name ?? '';
            if (/flame/i.test(name)) flameMatIdx.push(i);
        }
        if (!flameMatIdx.length) return;
        rel.multiplyMatrices(rootInv, mesh.matrixWorld);
        const index = mesh.geometry.getIndex();
        const groups = mesh.geometry.groups.length
            ? mesh.geometry.groups.filter((g) => flameMatIdx.includes(g.materialIndex ?? 0))
            : [{ start: 0, count: index ? index.count : attr.count, materialIndex: flameMatIdx[0] }];
        for (const g of groups) {
            let minX = Infinity, minY = Infinity, minZ = Infinity;
            let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
            let any = false;
            const end = Math.min(g.start + g.count, index ? index.count : attr.count);
            for (let i = g.start; i < end; i++) {
                const vi = index ? index.getX(i) : i;
                v.fromBufferAttribute(attr, vi).applyMatrix4(rel);
                if (v.x < minX) minX = v.x;
                if (v.x > maxX) maxX = v.x;
                if (v.y < minY) minY = v.y;
                if (v.y > maxY) maxY = v.y;
                if (v.z < minZ) minZ = v.z;
                if (v.z > maxZ) maxZ = v.z;
                any = true;
            }
            if (any) out.push({ x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 });
        }
    });
    return out;
}

/**
 * 只给蜡烛模板里名字含 `flame` 的材质提亮并调成暖白：
 * 现有 `prepMaterials` 用同一强度处理蜡体与火苗（0.816），火苗不够亮；
 * 这里把火苗中心提到 base × 3.2、色温偏香槟金。绝对值写入 ⇒ 重复调用幂等，
 * 不碰蜡体/黄铜材质，也不新增贴图或材质。
 */
export function warmCandleFlameMaterials(root: THREE.Object3D, baseIntensity: number): number {
    if (!(baseIntensity > 0)) return 0;
    let n = 0;
    root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
            const s = m as THREE.MeshStandardMaterial;
            if (!s || !/flame/i.test(s.name ?? '')) continue;
            if (!s.emissive) continue;
            s.emissive.setRGB(CANDLE_FLAME_EMISSIVE[0], CANDLE_FLAME_EMISSIVE[1], CANDLE_FLAME_EMISSIVE[2]);
            s.emissiveIntensity = baseIntensity * CANDLE_FLAME_BOOST;
            s.needsUpdate = true;
            n++;
        }
    });
    return n;
}

/** 已加过烛光金暖的蛋糕材质（防止缓存模板重建时重复乘色/叠加）。 */
const cakeWarmed = new WeakSet<THREE.Material>();

/**
 * 给蛋糕的「奶油白 / 粉层」材质加一层克制的香槟金暖：
 *   · 奶油层（r,g,b ≥ 0.8）：底色 × (1, 0.93, 0.82) → 暖奶油；自发光改金色 (1, 0.72, 0.40)，
 *     强度封顶 0.07（不会把白奶油推成 1,1,1 的爆白）；
 *   · 粉层（r 主导且 ≥ 0.6）：底色 × (1, 0.94, 0.86) → 保留粉色与暗纹；自发光封顶 0.05；
 *   · 月亮灰/蓝灰/紫等装饰材质一律不碰（保住冷暖对比）；
 *   · 若材质已有更高的显式自发光（?bemis_cake / ?cakecool 调过），不覆盖；
 *   · 幂等：同一材质对象只处理一次，且不改粗糙度/金属度/贴图。
 */
export function applyCakeCandlelight(root: THREE.Object3D, enabled = true): number {
    if (!enabled) return 0;
    let n = 0;
    root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
            const s = mat as THREE.MeshStandardMaterial;
            if (!s || !(s as unknown as { isMaterial?: boolean }).isMaterial) continue;
            if (!s.color || !s.emissive) continue;
            if (cakeWarmed.has(mat)) continue;
            const r = s.color.r, g = s.color.g, b = s.color.b;
            const cream = Math.min(r, g, b) >= 0.8;
            const pink = r >= 0.6 && r >= g * 1.15 && r >= b * 1.05;
            if (!cream && !pink) continue;
            if (cream) {
                s.color.setRGB(
                    clamp01(r * CAKE_CREAM_TINT[0]),
                    clamp01(g * CAKE_CREAM_TINT[1]),
                    clamp01(b * CAKE_CREAM_TINT[2]),
                );
                const hasHigh = typeof s.emissiveIntensity === 'number'
                    && s.emissiveIntensity > CAKE_CREAM_EMISSIVE_INTENSITY;
                if (!hasHigh) {
                    s.emissive.setRGB(CAKE_CREAM_EMISSIVE[0], CAKE_CREAM_EMISSIVE[1], CAKE_CREAM_EMISSIVE[2]);
                    s.emissiveIntensity = CAKE_CREAM_EMISSIVE_INTENSITY;
                }
            } else {
                s.color.setRGB(
                    clamp01(r * CAKE_PINK_TINT[0]),
                    clamp01(g * CAKE_PINK_TINT[1]),
                    clamp01(b * CAKE_PINK_TINT[2]),
                );
                const hasHigh = typeof s.emissiveIntensity === 'number'
                    && s.emissiveIntensity > CAKE_PINK_EMISSIVE_INTENSITY;
                if (!hasHigh) {
                    s.emissive.setRGB(
                        clamp01(r * 1.0),
                        clamp01(g * 0.68),
                        clamp01(b * 0.36),
                    );
                    s.emissiveIntensity = CAKE_PINK_EMISSIVE_INTENSITY;
                }
            }
            cakeWarmed.add(mat);
            s.needsUpdate = true;
            n++;
        }
    });
    return n;
}
