/**
 * 月坑中心的白色翼船 —— 材质收尾（WingShipApi 专用）。
 *
 * 船体的银瓷 / 青蓝宝石 / 香槟金边都画在同一张原色贴图里（GLB 自带 map，
 * 近档另有 metallicRoughness 贴图，但原实现统一用常数粗糙度/金属度）。
 * 这里不改几何、不改缩放/摆放、不新增 GLB/贴图/材质/绘制；只在新材质上挂一条
 * 原地编译的 emissiveNode：
 *   - 用原色贴图作遮罩（青蓝=宝石、暖金=金边、中性亮色=银瓷），避免染到船体其它部分；
 *   - 宝石：按局部坐标做冷蓝→青蓝的内部渐变与一枚克制的月牙高光；
 *   - 金边：柔和香槟金，翼区（|z| 大）稍强；
 *   - 银瓷：顶部/轮廓的冷蓝月光层次；
 *   - 细线：翼面两条细金线、船身一条细青线，均只在银瓷上、按屏幕导数抗锯齿。
 * 贴图只多采样一次（同一张 map 的引用），没有 uniform/time/新纹理，不逐帧遍历。
 *
 * 坐标是 GLB 自身局部坐标（x 船长 ±0.5、y 高度 ±0.07、z 展向 ±0.317）；
 * 近档与远档 LOD 的包围盒一致，因此同一套坐标常量对两档都适用。
 */
import type * as THREE from 'three/webgpu';
import {
    abs, clamp, dot, float, fwidth, length, max, min, mix, normalize, normalView,
    positionLocal, positionViewDirection, pow, saturate, smoothstep, texture,
    uv, vec2, vec3,
} from 'three/tsl';

export type ShipFinishOptions = {
    /** 船体统一粗糙度（沿用原 WingShipApi 的 API_ROUGH）。 */
    roughness?: number;
    /** 船体统一金属度（沿用原 WingShipApi 的 API_METAL）。 */
    metalness?: number;
    /** 整体发光倍率：远档 LOD 略抬一点，补足小屏可读性；默认 1。 */
    glow?: number;
};

/** 所有遮罩阈值/线条位置集中在这里；CPU 镜像 classifyShipBase 与 TSL 共用。 */
export const SHIP_FINISH = {
    // 原色遮罩（线性 RGB；实测 4K 贴图：青蓝 min(g,b)-r ≥ 0.12，金色 r-b 0.26~0.38，银瓷 r-b ≤ 0）
    gemLow: 0.06, gemHigh: 0.14,
    goldLow: 0.045, goldHigh: 0.18,
    goldGap: 0.05,
    porcelainLow: 0.05, porcelainHigh: 0.32,
    // 宝石内部渐变（顶棚局部包围盒：x 0.013..0.074、z -0.111..0.037）
    gemCenterX: 0.06, gemCenterZ: -0.012,
    gemHalfX: 0.085, gemHalfZ: 0.105,
    // 线条：|z| 靶位与半宽（模型局部单位；世界 1 单位≈26 m）
    hullLineZ: 0.046,
    wingLineInnerZ: 0.236,
    wingLineOuterZ: 0.282,
    lineHalf: 0.0011,
    // 强度（线性发光；刻意压低，避免满屏霓虹）
    gemGain: 0.34,
    crescentGain: 0.18,
    goldGain: 0.07,
    goldWingGain: 0.11,
    goldRimGain: 0.12,
    porcelainGain: 0.016,
    porcelainTopGain: 0.040,
    porcelainRimGain: 0.085,
    porcelainSweepGain: 0.018,
    wingLineGain: 0.11,
    hullLineGain: 0.075,
    fallbackEmissive: 0.05,
    // V14：有 map 收尾结果的暗部冷蓝下限（在乘 glow 前取 max）。旧版基础冷色
    // emission≈vec3(.03,.033,.041)；新 emissiveNode 不给下限会让宝石/翼缘缝隙
    // 与船底在月夜塌成纯黑锯齿。只抬低于下限的暗部，亮部/金边/宝石/线条不叠加。
    darkFloorR: 0.018,
    darkFloorG: 0.023,
    darkFloorB: 0.033,
} as const;

function smoothJs(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/**
 * 与 shader 同式的原色分区，供回归测试与诊断（输入线性 RGB）。
 * 返回 0..1 的宝石 / 香槟金 / 银瓷权重，三者互补，白色船体不会被误判成宝石或金。
 */
export function classifyShipBase(r: number, g: number, b: number) {
    const S = SHIP_FINISH;
    const cyanDelta = Math.min(g, b) - r;
    const gem = smoothJs(S.gemLow, S.gemHigh, cyanDelta);
    const gold = smoothJs(S.goldLow, S.goldHigh, r - b) * smoothJs(0, S.goldGap, r - g);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const porcelain = smoothJs(S.porcelainLow, S.porcelainHigh, luma) * (1 - gem) * (1 - gold);
    return { gem, gold, porcelain, luma, cyanDelta };
}

/**
 * 构建翼船专用的发光节点（只读原色 map 一次 + 局部坐标/视角项，无 uniform/time）。
 * 返回的节点直接挂到 MeshStandardNodeMaterial.emissiveNode；不替换 color/map/normal/AO。
 */
export function buildShipEmissive(map: THREE.Texture, glow = 1): any {
    const S = SHIP_FINISH;
    const baseSample = texture(map, uv());
    const base = baseSample.rgb;
    const r = base.r;
    const g = base.g;
    const b = base.b;

    // 原色遮罩：宝石 / 金边 / 银瓷互斥，其它深色区域保持原样。
    const gem = smoothstep(S.gemLow, S.gemHigh, min(g, b).sub(r));
    const gold = smoothstep(S.goldLow, S.goldHigh, r.sub(b))
        .mul(smoothstep(0, S.goldGap, r.sub(g)));
    const luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    const porcelain = smoothstep(S.porcelainLow, S.porcelainHigh, luma)
        .mul(float(1).sub(gem)).mul(float(1).sub(gold));

    const p = positionLocal;
    const zAbs = abs(p.z);
    const py = clamp(p.y.mul(1 / 0.07), -1, 1);
    const topness = saturate(py.mul(0.5).add(0.5));
    const n = normalize(normalView);
    const v = normalize(positionViewDirection);
    const grazing = clamp(float(1).sub(dot(n, v)), 0, 1);
    const rim = pow(grazing, 2.4);
    const wingK = smoothstep(0.17, 0.21, zAbs);

    // 宝石：中心/高处亮、边缘低处深，形成内部渐变；再叠一枚偏置月牙高光。
    const gemRel = vec2(
        p.x.sub(S.gemCenterX).div(S.gemHalfX),
        p.z.sub(S.gemCenterZ).div(S.gemHalfZ),
    );
    const gemR = length(gemRel);
    const gemCore = float(1).sub(smoothstep(0.25, 1.0, gemR));
    const heightGrad = saturate(p.y.mul(12).add(0.45));
    const gemT = clamp(gemCore.mul(0.65).add(heightGrad.mul(0.35)), 0, 1);
    const sapphire = mix(vec3(0.012, 0.07, 0.30), vec3(0.18, 0.64, 0.94), gemT);
    const disc = float(1).sub(smoothstep(0.50, 0.88, gemR));
    const cut = float(1).sub(smoothstep(0.50, 0.88, length(gemRel.sub(vec2(0.32, 0.12)))));
    const crescent = disc.mul(float(1).sub(cut));
    const gemGlow = sapphire
        .mul(gemCore.mul(0.55).add(0.45))
        .mul(gemCore.mul(0.35).add(0.65))
        .mul(S.gemGain)
        .add(vec3(0.50, 0.88, 1.0).mul(crescent).mul(S.crescentGain))
        .mul(gem);

    // 香槟金：金边与翼区更亮，轮廓处有一层柔和暖边，不把银瓷整体染黄。
    const goldGlow = vec3(1.0, 0.78, 0.50).mul(
        float(S.goldGain)
            .add(wingK.mul(S.goldWingGain))
            .add(rim.mul(S.goldRimGain))
            .add(topness.mul(0.03)),
    ).mul(gold);

    // 银瓷：顶部/轮廓的冷蓝背光，以及沿船首方向的极轻冷银扫光。
    const sweep = smoothstep(-0.42, 0.46, p.x);
    const porcelainGlow = vec3(0.46, 0.66, 1.0).mul(porcelain).mul(
        float(S.porcelainGain)
            .add(topness.mul(S.porcelainTopGain))
            .add(rim.mul(S.porcelainRimGain))
            .add(sweep.mul(S.porcelainSweepGain)),
    );

    // 细线：用屏幕导数控制抗锯齿，远处收成约 1px，不会糊成整片。
    const aa = max(fwidth(zAbs).mul(1.25), 0.0006);
    const hair = (center: number): any => float(1).sub(
        smoothstep(S.lineHalf, aa.add(S.lineHalf), abs(zAbs.sub(center))),
    );
    const wingLine = hair(S.wingLineInnerZ).add(hair(S.wingLineOuterZ))
        .clamp(0, 1).mul(wingK).mul(porcelain);
    const hullLine = hair(S.hullLineZ).mul(float(1).sub(wingK)).mul(porcelain);
    const wingLineGlow = vec3(1.0, 0.82, 0.55).mul(wingLine).mul(S.wingLineGain);
    const hullLineGlow = vec3(0.30, 0.78, 1.0).mul(hullLine).mul(S.hullLineGain);

    const finishGlow = porcelainGlow
        .add(gemGlow)
        .add(goldGlow)
        .add(wingLineGlow)
        .add(hullLineGlow);

    // V14：暗部柔和冷蓝下限（只对有 map 的这条收尾路径，且在乘 glow 前）。
    // max 只抬暗部、不叠加亮部；glow=0（?wemis=0）时乘 0 仍全关，不新增采样。
    return max(finishGlow, vec3(S.darkFloorR, S.darkFloorG, S.darkFloorB))
        .mul(float(glow));
}

/**
 * 给新建的 MeshStandardNodeMaterial 接上翼船收尾：
 * 保留调用方已经拷好的 map/normalMap/aoMap 与 color；只改 roughness/metalness/
 * emissiveNode，不新增/替换纹理、不触碰几何或绘制列表。
 * 若无 map，则退回原实现的极弱冷白自发光（保夜景不塌黑块）。
 */
export function finishShipMaterial(m: THREE.MeshStandardNodeMaterial, opts: ShipFinishOptions = {}): void {
    const S = SHIP_FINISH;
    m.roughness = opts.roughness ?? 0.34;
    m.metalness = opts.metalness ?? 0.45;
    m.emissive.setRGB(0.60, 0.66, 0.82);
    m.emissiveIntensity = 0.05; // emissiveNode 生效时不再参与；仅作无 map 回退的配置留档
    const map = m.map;
    if (map) {
        m.emissiveNode = buildShipEmissive(map, opts.glow ?? 1);
    } else {
        m.emissiveNode = vec3(0.60, 0.66, 0.82).mul(float(S.fallbackEmissive * (opts.glow ?? 1)));
    }
}
