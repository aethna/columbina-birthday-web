/**
 * 草地色调的距离收平模型（与 grassMaterial 的 TSL 共用同一组常数）。
 *
 * 近处：逐簇/逐叶随机亮度 × 成片缓变（约 8–12 m 尺度，幅度 ±0.12）；
 * 15→30 m 逐渐收平，远处只留色块。乘性均值保持 1，不改整体亮度。
 * 纯数值镜像只用于测试与调参，运行时着色器不调用这里的函数。
 */
export const GRASS_TONE_NEAR = 15;
export const GRASS_TONE_FAR = 30;
export const GRASS_PATCH_AMPLITUDE = 0.15;
export const GRASS_PATCH_X = 0.52;
export const GRASS_PATCH_Z = 0.37;
export const GRASS_PATCH_Y = 0.43;
export const GRASS_PATCH_Z2 = 0.21;
export const GRASS_PATCH_CROSS = 1.3;
/** 远处法线收向 (0,1,0) 的强度：vDistFade=1 时仍留 1-此值 的叶片法线。 */
export const GRASS_FAR_NORMAL_FLATTEN = 0.9;
/** 远处颜色混向无差异色块的比例。 */
export const GRASS_FAR_COLOR_FLATTEN = 0.90;

/* ── P3 风格化草海（暖莓红酒红 / 大尺度明暗笔触 / 琥珀红尖 / 宽软草浪） ── */
/** 暖莓红酒红染色目标。只作用于非绿色区域（月坑绿草区 / 铁路南坡草甸保持原绿）。 */
export const GRASS_ROSE_BASE = '#8b2a38';
export const GRASS_ROSE_TIP = '#ec9c90';
export const GRASS_ROSE_BASE_MIX = 0.70;
export const GRASS_ROSE_TIP_MIX = 0.68;
/** 远处统一色块（莓红/区域绿中间调）的明度，避免暗色 tip 硬压出断层与枯草感。 */
export const GRASS_FAR_TINT_LEVEL = 0.64;

/** 夜色乘性增益：夜色里保住暖莓红与琥珀尖（只带一点月色冷调，不再洗成灰紫白）。 */
export const GRASS_NIGHT_ROOT_GAIN = [0.78, 0.72, 0.86] as const;
export const GRASS_NIGHT_TIP_GAIN = [0.90, 0.86, 0.93] as const;
/** 绿色区域夜里冷色增益减弱，保住绿相区分。 */
export const GRASS_NIGHT_GREEN_SCALE = 0.50;
/** 夜色暗叶下限（线性色）：暖玫瑰酒红与冷绿各一支，只抬暗部，不抬高亮尖。 */
export const GRASS_NIGHT_FILL = [0.060, 0.028, 0.064] as const;
export const GRASS_NIGHT_FILL_GREEN = [0.022, 0.038, 0.028] as const;
/** 填充按反照率亮度淡出：LO 以下全量、HI 以上不填（0..1 线性亮度）。 */
export const GRASS_NIGHT_FILL_LO = 0.06;
export const GRASS_NIGHT_FILL_HI = 0.35;
/** 暗叶填充上叠加已算出的风浪起伏幅度（乘性，均值 1）。 */
export const GRASS_NIGHT_WAVE = 0.30;
/** 夜色下缓解草根 AO 压暗的比例（只作用于草色，不动 roughness/env/接触阴影）。 */
export const GRASS_NIGHT_AO_RELIEF = 0.5;
/** 夜间补光：草根暖玫瑰、草尖暖琥珀（银青只在风浪波峰上点到为止）。 */
export const GRASS_NIGHT_GLOW_ROOT = [0.028, 0.014, 0.018] as const;
export const GRASS_NIGHT_GLOW_TIP = [0.034, 0.022, 0.018] as const;
/** 远处补光收窄比例：避免整条远处草地被均匀托亮成白带。 */
export const GRASS_NIGHT_FAR_GLOW = 0.6;

/** 近处少量精致点光：按已有逐叶/逐簇种子稳定抽样（仅草尖、仅近处、不随时间闪）。 */
export const GRASS_SPARK_THRESHOLD_LO = 0.972;
export const GRASS_SPARK_THRESHOLD_HI = 0.996;
export const GRASS_SPARK_STRENGTH = 0.10;
export const GRASS_SPARK_COLOR = [1.0, 0.86, 0.64] as const;

/** 低频风浪色块：世界坐标 travelling wave，约 50 m 尺度、相位约 3 m/s，缓慢成片。 */
export const GRASS_WIND_FREQ = 0.10;
export const GRASS_WIND_CROSS = 0.052;
export const GRASS_WIND_SPEED = 0.38;
export const GRASS_WIND_SWEEP = 0.10;
/** 远处风浪幅度收窄比例。 */
export const GRASS_WIND_FAR_SCALE = 0.6;
export const GRASS_WIND_WAVE_MAIN = 0.62;
export const GRASS_WIND_WAVE_CROSS = 0.38;

/** 远处法线/高光/补光收窄区间（以 vBlade.y=0..1 计，15→30 m）。 */
export const GRASS_FAR_SHEEN_START = 0.15;
export const GRASS_FAR_SHEEN_END = 0.85;

/** 0..1 的距离收平系数（与 TSL smoothstep(15,30,dist) 同口径）。 */
export function grassToneFade(dist: number) {
    const t = Math.min(1, Math.max(0, (dist - GRASS_TONE_NEAR) / (GRASS_TONE_FAR - GRASS_TONE_NEAR)));
    return t * t * (3 - 2 * t);
}

/** 成片明暗：与 grassMaterial 顶点里的 patch 同式，范围 [-1, 1]。 */
export function grassPatch(x: number, z: number) {
    return Math.sin(x * GRASS_PATCH_X + Math.sin(z * GRASS_PATCH_Z) * GRASS_PATCH_CROSS)
        * Math.sin(z * GRASS_PATCH_Y + x * GRASS_PATCH_Z2);
}

/** 与 grassMaterial.colorNode 同口径的乘性色调：近处带簇/叶/成片差异，远处收平到 1。 */
export function grassToneFactor(dist: number, clump: number, blade: number, x: number, z: number) {
    const f = grassToneFade(dist);
    const patch = 1 + (1 - f) * GRASS_PATCH_AMPLITUDE * grassPatch(x, z);
    return (clump + (1 - clump) * f) * (blade + (1 - blade) * f) * patch;
}

/**
 * 与 TSL 同式的低频风浪：世界坐标 + 时间 + 风向，不含相机；范围 [-1, 1]、均值 0。
 * 默认风向与 uniforms.ts 的 WIND_DEFAULT_DIR (1, -0.8) 一致。
 */
export function grassWindSweep(x: number, z: number, time: number, dirX = 1, dirZ = -0.8) {
    const len = Math.hypot(dirX, dirZ) || 1;
    const dx = dirX / len, dz = dirZ / len;
    const phase = (x * dx + z * dz) * GRASS_WIND_FREQ - time * GRASS_WIND_SPEED;
    const lateral = x * -dz + z * dx;
    return Math.sin(phase) * GRASS_WIND_WAVE_MAIN
        + Math.sin(lateral * GRASS_WIND_CROSS + phase * 0.5) * GRASS_WIND_WAVE_CROSS;
}

/** 与 TSL windFactor 同口径的乘性色块因子：far=0..1（vBlade.y），均值 1。 */
export function grassWindFactor(x: number, z: number, time: number, far = 0, dirX = 1, dirZ = -0.8) {
    return 1 + grassWindSweep(x, z, time, dirX, dirZ) * GRASS_WIND_SWEEP * (1 - far * GRASS_WIND_FAR_SCALE);
}

/* ── P3 画师光斑层（素材 1/4：酒红草原 · 银粉受光带 · 暖铜背光 · 金拱暖穗）──────────
   全部世界锚定、静态：不含相机/时间（不追镜头、不漂移、不闪烁）。
   乘性色块因子（顶点 vLand）与加性草穗辉光（片元 emissive）分开列，由 grassLight.ts 装配 TSL。 */
export const GRASS_LIGHT_KEY = {
    /** 开场 (0,-10) 朝 (-0.53,+0.84) 的前方中景光斑（世界 xz、米）。 */
    x: -8.2, z: -1.8, rx: 6.4, rz: 3.5, rot: 0.76,
    /** 受光带乘性提亮峰值；背光侧保留比例（0..1）。 */
    gain: 0.72, sideLo: 0.30,
    /** 暖银粉（线性近似）：提亮时 R>G>B 少量偏移，不染成纯橙。 */
    color: [1.0, 0.86, 0.80] as const,
} as const;

export const GRASS_LIGHT_SHADE = {
    /** 开场中景另一侧的树影软斑（与光斑形成「一侧偏亮」过渡）。 */
    x: -2.4, z: 2.4, rx: 5.2, rz: 3.4, rot: 0.5,
    /** 阴影最大压暗比例（0.32 ⇒ 最暗到 0.68×；近黑泥斑已由近场守卫再削）。 */
    strength: 0.32,
} as const;

export const GRASS_LIGHT_STROKE = {
    /** 错落折线斑影：两套斜向软条带 + 域扭曲 + 大尺度包络断成短段，避免规则条纹噪点。 */
    strength: 0.20,
    warpA: 1.1, warpB: 0.8,
    freqA: [0.26, 0.21] as const,
    freqB: [0.19, -0.29] as const,
    bandA: [0.62, 0.92] as const,
    bandB: [0.55, 0.88] as const,
} as const;

export const GRASS_LIGHT_BAND = {
    /** 宽片柔亮银粉受光带（约 13 m 间距、大包络断成疏密大块）。 */
    gain: 0.264,
    color: [0.96, 0.84, 0.86] as const,
} as const;

export const GRASS_LIGHT_COPPER = {
    /** 局部草尖暖铜色背光（按已有逐叶/逐簇种子稳定抽样，不随时间闪）。 */
    color: [1.0, 0.52, 0.24] as const,
    strength: 0.132,
    seedLo: 0.62, seedHi: 0.90,
} as const;

export const GRASS_LIGHT_FEAST = {
    /** 落地金瓮（feastGeometry.ts addUrn）相对桌心 BANQUET_XZ 的局部 xz：
     *  主拱脚 ×2 (±4.10, 3.65) + 侧拱外脚 ×2 (±6.4965, 0.2688)。 */
    urns: [
        [-4.10, 3.65], [4.10, 3.65],
        [-6.4965, 0.2688], [6.4965, 0.2688],
    ] as const,
    urnRadius: 2.8,
    /** 桌心软暖池（warped 椭圆，非正圆；仅宴会阶段由 uFeastWarm 门控）。 */
    washRadius: [5.2, 4.2] as const,
    washGain: 0.16,
    /** 乘性暖池峰值（顶点 vLand）与草穗加性暖光（片元）。 */
    urnGain: 0.55,
    color: [1.0, 0.72, 0.40] as const,
    glow: 0.10,
} as const;
