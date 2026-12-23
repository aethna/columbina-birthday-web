/**
 * 角色月夜色调（路线A-webgpu）— 独立的角色材质色调节点。
 *
 * 只做两件事，均仅在「夜晚且非真空」生效（`nightW = (1-uSkyBlend)*(1-uVacuumNight)`）：
 *  1. 给已在 `moonRim.ts` 里包裹的「髮 / 体 / 袖 / 裙 / 披肩 / 披风」6 件主材质
 *     在其 colorNode 叠加一层柔和两段式光影（乘性为主 + 极弱加性提亮）：
 *     暗面淡月蓝、月光面银白、宴会侧微杏色反光；黑发/发梢保留靛蓝反射不过黑。
 *     不改动 `moonRim` 原有的轮廓边缘与 alpha。
 *  2. `installCharacterShade()` 独立包装原模型确认的脸/皮肤材质（颜/颜2/肌/肌2）：
 *     只用柔和过渡的乘性暖玫瑰阴影 / 微暖受光半色调（暗面再柔和叠乘一层）；不加性、不加菲涅尔、不发光，
 *     不会进 `__moonRim`，也不改 opacityNode / alphaTest / 贴图。
 *
 * 纪律：
 *  - 不新增绘制、纹理、几何、光照或 varying；只替换 colorNode 并保留原节点为基底。
 *  - 所有表达式在安装时构建一次；每帧零 JS 分配/查找。
 *  - `?mshade=0` 独立回退本文件全部新增效果（不影响 `?mrim=0` 的原有语义）。
 *  - 具体数值为线性空间（原 MMD colorNode 已 EOTF）。
 */
import * as THREE from 'three/webgpu';
import {
    cameraViewMatrix, clamp, dot, float, mix, normalView, normalize, smoothstep, uniform, vec3, vec4,
} from 'three/tsl';
import { uSkyBlend, uVacuumNight } from '../../core/shaders/uniforms';

export type SkinToneKind = 'face' | 'skin';

/** 头发/衣物的两段式光影参数（线性空间；均乘 nightW）。 */
export const CHARACTER_SHADE_GAIN = {
    hair: { shadow: 0.50, light: 0.20, lift: 0.07, warm: 0.50, warmAdd: 0.010 },
    cloth: { shadow: 0.59, light: 0.26, lift: 0.02, warm: 0.58, warmAdd: 0.024 },
    /** 脸的奶油暖白受光 / 偏暖玫瑰(淡粉紫)阴影：纯乘性（无加性/无边缘），暗面再叠乘偏玫瑰的
     *  深阴影色；常量各通道仍 >= 0.87，最深压到约 0.64~0.78（仍明亮、不黑脸/不发灰）。 */
    face: { lit: [0.995, 0.95, 0.91] as const, shadow: [0.92, 0.87, 0.91] as const },
    skin: { lit: [0.99, 0.945, 0.905] as const, shadow: [0.92, 0.87, 0.91] as const },
} as const;

/** 线性空间的颜色常量：暗面淡月蓝 / 月光面近银白 / 宴会杏色 / 靛蓝暗部提亮色。 */
export const CHARACTER_SHADE_TINT = {
    shadow: [0.56, 0.69, 0.92] as const,
    silver: [0.95, 0.975, 1.0] as const,
    apricot: [1.0, 0.72, 0.50] as const,
    liftShadow: [0.30, 0.36, 0.90] as const,
    liftLight: [0.86, 0.90, 1.0] as const,
} as const;

/** `?mshade=0` 回退（默认开启）；仅认查询串里的显式 0。 */
export function isCharacterShadeEnabled(search: string | undefined | null): boolean {
    return !/[?&]mshade=0(?:&|$)/.test(search ?? '');
}

export function readCharacterShadeEnabled(): boolean {
    return typeof location === 'undefined' ? true : isCharacterShadeEnabled(location.search);
}

/**
 * 原模型确认的脸/皮肤材质：仅精确匹配 颜/颜2/肌/肌2（兼容繁体/日文旧字形），
 * 且必须与 moonRim 相同的 MMD 不透明正常混合条件（保留 alphaTest，不改透明）。
 * 眼、眉、嘴、齿、睫毛、发饰、头饰、带、眼罩、鞋与加算/半透明/描边壳/plain 全部跳过。
 */
const FACE_NAME = /^(?:颜|顏|顔)\d*$/;
const SKIN_NAME = /^(?:肌|肌肤|肌膚)\d*$/;

export function classifySkinShadeMaterial(m: any): SkinToneKind | null {
    const ud = m?.userData;
    if (!ud) return null;
    if (ud.mmdTslOutlineMaterial) return null; // 描边壳
    const meta = ud.mmdMaterial;
    if (!meta) return null; // plain / plaintex / 非 MMD 材质
    if (!ud.mmdTslMaterialUniforms || !ud.mmdTslMaterialUniforms.lightDirection) return null;
    if (meta.sphereMode === 'add') return null; // 加算层
    if (meta.transparencyMode === 'alphaBlend') return null;
    if (m.transparent === true) return null;
    if (m.blending !== undefined && m.blending !== THREE.NormalBlending) return null;
    if (typeof m.opacity === 'number' && m.opacity < 1) return null;
    if (!m.colorNode) return null;
    const name = String(meta.name ?? '');
    if (FACE_NAME.test(name)) return 'face';
    if (SKIN_NAME.test(name)) return 'skin';
    return null;
}

/**
 * 发/衣的柔和两段式色调增量（返回要加到基础 color 上的 rgb 偏移量）。
 *  - `moonDirView` / `warmDirView` 为视图空间单位方向（复用 moonRim 已有节点）；
 *  - `night` 为 1 仅在夜晚且非真空，白天/真空时增量恒为 0；
 *  - 乘性为主保留贴图细节，极弱加性只提暗部（黑发不过黑）。
 */
export function buildSurfaceShadeDelta(
    rgb: any,
    kind: 'hair' | 'cloth',
    moonDirView: any,
    night: any,
    warm: any,
    warmDirView: any,
): any {
    const g = kind === 'hair' ? CHARACTER_SHADE_GAIN.hair : CHARACTER_SHADE_GAIN.cloth;
    const n = normalize(normalView);
    const ndl = dot(n, moonDirView);
    const lum = clamp(dot(rgb, vec3(0.26, 0.58, 0.16)), 0, 1);
    // 深色发束/发梢（或深色布面）系数：用于保护暗部不被压成纯黑。
    const dark = float(1).sub(clamp(lum.mul(2.4), 0, 1));
    // 月光方向 + 视图空间左上柔主光：正面月光时衣褶/发束仍有可读的受光面与阴影面；
    // 0 = 暗面（淡月蓝），1 = 月光面（银白），过渡柔和无硬切边。
    const key = dot(n, normalize(vec3(-0.42, 0.50, 0.76)));
    const wrap = clamp(ndl.mul(0.5).add(0.5), 0, 1);
    const up = clamp(n.y.mul(0.5).add(0.5), 0, 1);
    const lightSignal = ndl.mul(0.24).add(key.mul(0.56)).add(wrap.mul(0.12)).add(up.mul(0.08));
    const lit = smoothstep(0.18, 0.74, lightSignal);
    // 柔和二段：对 1-lit 再收一点阈值，暗面/flat 正面更像日系色块，但仍保留宽过渡。
    const shadowW = smoothstep(0.05, 0.72, float(1).sub(lit));

    const shadowMul = mix(vec3(1, 1, 1), vec3(...CHARACTER_SHADE_TINT.shadow), shadowW.mul(g.shadow));
    const lightMul = mix(vec3(1, 1, 1), vec3(...CHARACTER_SHADE_TINT.silver), lit.mul(g.light));
    const warmSide = clamp(dot(n, warmDirView), 0, 1).mul(warm);
    const warmMul = mix(vec3(1, 1, 1), vec3(...CHARACTER_SHADE_TINT.apricot), warmSide.mul(g.warm));
    // 深色发束不吃满暗部压暗（保留靛蓝基底，发梢不压黑）；白色衣料不受影响。
    const shadowMulUse = kind === 'hair'
        ? mix(vec3(1, 1, 1), shadowMul, float(1).sub(dark.mul(0.6)))
        : shadowMul;
    const mul = shadowMulUse.mul(lightMul).mul(warmMul);

    // 暗面提一点靛蓝/月蓝、亮面提一点银白；均随 night 归零。
    const liftTint = mix(vec3(...CHARACTER_SHADE_TINT.liftShadow), vec3(...CHARACTER_SHADE_TINT.liftLight), lit);
    // 深发束/发梢的靛蓝提亮略增强（仍受 g.lift 上限约束）。
    const liftBoost = kind === 'hair' ? float(1).add(dark.mul(0.6)) : float(1);
    const lift = liftTint.mul(g.lift).mul(shadowW.mul(0.85).add(lit.mul(0.25))).mul(liftBoost);
    const warmAdd = vec3(...CHARACTER_SHADE_TINT.apricot).mul(warmSide).mul(g.warmAdd);

    return rgb.mul(mul.sub(1)).add(lift).add(warmAdd).mul(night);
}

/** 脸/皮肤：柔和的暖玫瑰阴影 / 微暖受光半色调，纯乘性、无菲涅尔、无加性。 */
export function buildSkinToneNode(base: any, kind: SkinToneKind, moonDirView: any, night: any): any {
    const original = vec4(base);
    const g = kind === 'face' ? CHARACTER_SHADE_GAIN.face : CHARACTER_SHADE_GAIN.skin;
    const n = normalize(normalView);
    const ndl = dot(n, moonDirView);
    // 柔主光 = 真实月光 + 视图空间左上柔光（略抬竖向分量）：按法线把朝下/侧向的下巴、颈侧
    // 自然带入阴影；正面/左上仍是奶油暖白受光面，过渡带 0.5 宽且覆盖正面，不留鼻翼孤斑。
    const key = dot(n, normalize(vec3(-0.36, 0.62, 0.70)));
    const keyWrap = clamp(key.mul(0.5).add(0.5), 0, 1);
    const moonWrap = clamp(ndl.mul(0.5).add(0.5), 0, 1);
    const lightSignal = moonWrap.mul(0.20).add(keyWrap.mul(0.80));
    const softLit = smoothstep(0.45, 0.95, lightSignal);
    const shadeTone = mix(vec3(...g.shadow), vec3(...g.lit), softLit);
    // 暗面再柔和叠乘偏玫瑰/淡粉紫的深阴影色（不是中性灰），亮面保持 g.lit 不受影响。
    const deepTint = vec3(...g.shadow).mul(vec3(0.85, 0.735, 0.82));
    const deep = mix(deepTint, vec3(1, 1, 1), softLit);
    const tone = shadeTone.mul(deep);
    const factor = mix(vec3(1, 1, 1), tone, night);
    // 保留原 alpha 与贴图；opacityNode / alphaTest 完全不碰。
    return vec4(original.rgb.mul(factor), original.a);
}

export type CharacterShadeHandle = {
    materials: any[];
};

/**
 * 只包装脸/皮肤材质（颜/颜2/肌/肌2）。同一份材质只会被包一次（userData.__characterShade），
 * 原 colorNode 保存在 userData.__characterShade.base。返回 null 表示没有可包裹材质或被关闭。
 */
export function installCharacterShade(
    root: any,
    enabled: boolean = readCharacterShadeEnabled(),
): CharacterShadeHandle | null {
    if (!enabled || !root) return null;
    const materials: any[] = [];
    const visit = (o: any) => {
        if (!o?.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
            const kind = classifySkinShadeMaterial(m);
            const ud = m?.userData;
            if (!kind || !ud || ud.__characterShade) continue;
            const lightDirection = ud.mmdTslMaterialUniforms.lightDirection;
            const moonDirView = normalize(cameraViewMatrix.transformDirection(uniform(lightDirection)));
            const night = float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight)).clamp(0, 1);
            const base = m.colorNode;
            m.colorNode = buildSkinToneNode(base, kind, moonDirView, night);
            ud.__characterShade = { kind, base };
            materials.push(m);
        }
    };
    if (typeof root.traverse === 'function') root.traverse(visit);
    else visit(root);
    return materials.length ? { materials } : null;
}
