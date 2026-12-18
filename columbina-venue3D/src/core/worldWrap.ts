/**
 * 伪大世界（环形地图）—— 世界尺度常量 + **严格周期**的程序化噪声。
 *
 * ## 为什么要「周期」而不是「把坐标取模」
 * 用户 m01512：「如果玩家一直向上走到边界，走出去之后就会从地图下边界进来
 * （并非传送而是地图拼接），如此循环。」
 *
 * ⚠️ 直觉上会想「把坐标 `mod W` 一下不就行了」—— **不行**。
 * `mod` 只是给同一个点换了个名字：Perlin 噪声在 `x = W` 处与 `x = 0` 处的值毫无关系，
 * 于是 `x` 从 `W⁻` 跨到 `0⁺` 时会**跳变**，地上多出一道悬崖。
 * 想让「接缝两边严丝合缝」，噪声本身就必须**以 `W` 为周期**。
 *
 * ## 周期噪声怎么造（本项目选的法子）
 * 用**整数波数的平面波叠加**：
 *
 *     f(x,z) = Σᵢ Aᵢ · sin( 2π·(nxᵢ·x + nzᵢ·z) / W + φᵢ )       nxᵢ, nzᵢ ∈ ℤ
 *
 * `x → x + W` 时每一项的相位都前进 `2π·nxᵢ`，是 `2π` 的整数倍 ⇒ **每项各自周期为 `W`**，
 * 因而 X 方向的和以 `W` 为周期。Z 改短后不能缩放整片丘陵或把旧波场直接截断；
 * 只在南端过渡带内平滑混入下一幅北缘，保留原站台、山谷、岸线与会场的世界坐标。
 *
 * 为什么不用「把 Perlin 的格点索引取模」：GPU 侧的 `mx_fractal_noise_float` 是 three 内置
 * MaterialX 函数（`node_modules/three/src/nodes/materialx/lib/mx_noise.js:834`），
 * 它内部的哈希改不了；而且**它只有 float / vec2 / vec3 三个重载，没有 vec4**
 * （`mx_perlin_noise_float_0` / `_1`，`:610` / `:630`），所以「用 4D 噪声把二维环面嵌进
 * 圆周」这条经典路子也走不通。⇒ 只剩「自己写一份周期噪声」。
 *
 * 选正弦叠加而不是自写周期 Perlin 的理由：**代价极低、且 CPU/GPU 天然逐字一致**。
 * `sin`/`cos` 在 TSL 里就是 `sin` / `cos`（`three/tsl`），两边写同一个式子即可，
 * 不存在「两份哈希实现相差 1 ulp ⇒ 道具浮空」的风险（那是本项目的头号铁律，见 `AGENT.md`）。
 *
 * ## 波数怎么选
 * 波数 `n` 对应波长 `λ = W / n`，而原实现的 `fractalNoise3` 用的是**频率** `f`（`λ = 1/f`）。
 * 换算：`n = round(W · f)`。本文件里所有波数都按这个式子从原来的频率推出来，
 * 所以换掉之后地形丘陵的疏密尺度**基本没变**，只是变成了严格周期。
 */

/** 仅裁南端，绝不平移会场；X 正向向东、Z 正向向南，单位为米。 */
export const WORLD_SIZE = 768;
export const WORLD_DEPTH = 544;
export const WORLD_NORTH = -384;
export const WORLD_SOUTH = WORLD_NORTH + WORLD_DEPTH;

/** 地图基本域 [-384,160)，区别于相对任意中心的最短有向差。 */
export function wrapZ(z: number): number {
    return z - WORLD_DEPTH * Math.floor((z - WORLD_NORTH) / WORLD_DEPTH);
}

// 最南轨道和站台在 z<80。原波长保留至 z=96，最后 64m 把旧波场接到北缘。
export const WAVE_JOIN_Z = WORLD_SOUTH - 64;
// 非周期 MaterialX 微起伏在边界处将幅值与一阶导数一并收至零，避免四倍 FBM 采样。
export const BASE_EDGE_M = 16;

/** 把格子索引 `i` 折进 `[0, period)`（`period ≤ 0` 时原样返回）。 */
export function wrapIndex(i: number, period: number): number {
    if (!(period > 0)) return i;
    const m = i % period;
    return m < 0 ? m + period : m;
}

/**
 * **环面上的有向差**：`a - b` 折进 `[-WORLD_SIZE/2, +WORLD_SIZE/2)`。
 *
 * 这是「地图拼接」的数学形式：在环面上，`x = 768` 与 `x = 0` 是**同一个地方**。
 * 所有「到某个区域中心的距离」都必须走这个函数，否则区域（会场 / 月球）会在环面上
 * 被切成两半 —— 半边有、半边没有。
 *
 * ⚠️ 这里只算 X，Z 用 `tdiffZ`，不可将 Z 基本域的南北边界用作距离折返线。
 */
export function tdiff(a: number, b: number): number {
    const d = a - b;
    return d - WORLD_SIZE * Math.round(d / WORLD_SIZE);
}

export function tdiffZ(a: number, b: number): number {
    const d = a - b;
    return d - WORLD_DEPTH * Math.round(d / WORLD_DEPTH);
}

/** 一条平面波：`[nx, nz, 幅值, 相位]`。 */
export type Wave = readonly [number, number, number, number];

/**
 * 丘陵、密度和林路共用。南端混合两份波值，而不是混合坐标（后者会挤出密集折纹）。
 *
 * @param waves 平面波表（见 `WILD_WAVES_L` / `WILD_WAVES_M` 等）
 * @param gain  整体倍率（用来把叠加结果归一化回原来 `fractalNoise3` 的量级）
 */
export function periodicWaves(x: number, z: number, waves: readonly Wave[], gain = 1): number {
    const local = wrapZ(z);
    const a = waveSum(x, local, waves);
    if (local <= WAVE_JOIN_Z) return a * gain;
    const t = (local - WAVE_JOIN_Z) / (WORLD_SOUTH - WAVE_JOIN_Z);
    return (a + (waveSum(x, local - WORLD_DEPTH, waves) - a) * t * t * (3 - 2 * t)) * gain;
}

function waveSum(x: number, z: number, waves: readonly Wave[]): number {
    const k = (Math.PI * 2) / WORLD_SIZE;
    let s = 0;
    for (let i = 0; i < waves.length; i++) {
        const w = waves[i];
        s += w[2] * Math.sin(k * (w[0] * x + w[1] * z) + w[3]);
    }
    return s;
}

/*
 * ─────────────────────────────────────────────────────────────────────────────
 * 表 1：无主地带大尺度丘陵（原来是 `fractalNoise3(..., WILD_FREQ)`）
 *   `WILD_FREQ  = 0.0065` ⇒ 主波长 ≈ 154 m ⇒ 主波数 `n ≈ round(768 · 0.0065) = 5`
 *   `WILD_FREQ2 = 0.0210` ⇒ 主波长 ≈ 48 m  ⇒ 主波数 `n ≈ round(768 · 0.0210) = 16`
 *
 * 原实现（3 八度、diminish 0.5、Perlin）的均方根 ≈ 0.25；两层的 `WILD_AMP`/`WILD_AMP2`
 * 是 12 / 3，所以目标均方根分别是 ≈ 3.0 m 与 ≈ 0.75 m。
 * 正弦叠加的均方根 = `√(ΣAᵢ²/2)`，下面两组的取值就是照这个配的：
 *   大尺度 ΣA² = 9 + 6.25 + 4 + 2.25 = 21.5 ⇒ rms ≈ 3.28 m
 *   中尺度 ΣA² = 0.49 + 0.36 + 0.16  = 1.01 ⇒ rms ≈ 0.71 m
 *
 * 每条波的 `(nx, nz)` 取了不同的**方向**（不能全用同向，否则地形会长成规整的搓衣板）。
 * ─────────────────────────────────────────────────────────────────────────────
 */
export const WILD_WAVES_L: readonly Wave[] = [
    [5, 2, 3.00, 0.00],
    [-2, 5, 2.50, 1.73],
    [4, -4, 2.00, 3.11],
    [3, 5, 1.50, 4.62],
];

export const WILD_WAVES_M: readonly Wave[] = [
    [16, 7, 0.70, 0.91],
    [-9, 14, 0.60, 2.44],
    [12, -12, 0.40, 5.05],
];

/*
 * 表 2：林分密度场（原来是 `forestDensity` 里的两层 fbm）
 *   `0.0052` ⇒ n = round(768 · 0.0052) = 4   （λ ≈ 192 m，原注释写的是 ≈190 m ✅）
 *   `0.0195` ⇒ n = round(768 · 0.0195) = 15  （λ ≈ 51 m ✅）
 *
 * ⚠️ **幅值不能乱给**：`forestDensity` 后面接的是 `smoothstep01(-0.32, 0.32, n)`，
 * 而原来 `n = big·0.72 + mid·0.28` 里两个 fbm 的典型幅度都是 **±0.6**。
 * 下面两组的峰值和（0.34+0.24+0.14 = 0.72 / 0.28+0.20+0.13 = 0.61）就是照这个配的，
 * 否则 `smoothstep` 的输入区间对不上，密度场会整片压到 0 或整片顶到 1。
 *
 * 这两组只在 **CPU**（`forest.ts`）用，GPU 不参与，相位随便挑。
 */
export const DENS_WAVES_L: readonly Wave[] = [
    [4, 1, 0.34, 0.00],
    [-2, 4, 0.24, 2.10],
    [3, -3, 0.14, 4.30],
];

export const DENS_WAVES_M: readonly Wave[] = [
    [15, 6, 0.28, 1.20],
    [-8, 13, 0.20, 3.60],
    [11, -11, 0.13, 5.40],
];

/*
 * 表 3：石板路（等值线族）与蘑菇斑块。同样 CPU 专用。
 *   `pathNoise`     `fractalNoise3(x·0.0042, z·0.0042)` ⇒ n = 3（λ ≈ 183 m）
 *   `mushroomNoise` `fractalNoise3(x·0.0210, z·0.0210)` ⇒ n = 16（λ ≈ 48 m）
 *
 * 石板路靠 `abs(n - round(n)) < 带宽` 取**等值线**，所以这里最要紧的是**总幅度**
 * （原来 fbm 典型 ±0.6，`PATH_STEP = 0.22` ⇒ 场内约 5 条等值线 ⇒ 一张路网）。
 * ⚠️ 给太小（比如只给 ±0.25）整张图就只剩 1~2 条路；给太大则路密得像斑马线。
 * 高频那两条是补细节的 —— 全用低频会让小路变成几条呆板的大圆弧。
 */
export const PATH_WAVES: readonly Wave[] = [
    [3, 1, 0.30, 0.00],
    [-2, 3, 0.22, 2.20],
    [4, -2, 0.14, 4.10],
    [6, -3, 0.08, 1.05],
    [8, 5, 0.05, 3.30],
];

export const MUSH_WAVES: readonly Wave[] = [
    [16, 7, 0.30, 0.60],
    [-9, 14, 0.22, 2.75],
    [12, -12, 0.14, 4.90],
];
