/**
 * 主角月光边缘（路线A-webgpu，用户任务：改善主角与背景分离）。
 *
 * 只做一件事：在夜晚（非真空）给主角的「髮」与主衣物材质包一层克制的、随视角的
 * 银蓝/浅薰衣草菲涅尔边缘，并在生日宴近蛋糕时叠加一点朝向蛋糕侧的暖反光。
 *
 * 本轮美术重构（月夜全场景）：轮廓改为银青月光；「髮」加柔和宽缎带 + 窄亮芯双层高光，
 * 主衣料加很克制的冷银缎面；按真实 PMX 材质名把「髮饰」当金属珠宝、「头饰/头饰2/袖饰/
 * 披肩饰/披风饰/带/眼罩」当羽饰衣料，分别给细亮点/柔缎面与迎烛蜂蜜暖光。
 * 所有新增项只加 rgb、保留原 alpha，不改基础发色/瞳色（眼/脸/皮肤不在本文件里）。
 *
 * 纪律：
 *  - 不新增光源、绘制配置、纹理或几何；只替换 colorNode，原 node 作为基底保留。
 *  - 保留原 alpha：返回 vec4(原 rgb + 边缘, 原 a)，opacityNode / alphaTest / 贴图全不动。
 *  - 不新增 varying：只用 normalView / positionViewDirection / cameraViewMatrix
 *    （这些内建节点原 MMD 材质的 colorNode 已经在用）。
 *  - 只用实际 PMX 材质名（userData.mmdMaterial.name）判定；描边壳、加算层、半透明层、
 *    脸/眼/皮肤/鞋/饰件与 plain 诊断材质全部跳过。
 *  - `?mrim=0` 回退为原材质。
 *
 * 注意 uSkyBlend / uVacuumNight 的语义（见 core/shaders/uniforms.ts）：
 *  uSkyBlend 0=星空夜 / 1=白天；uVacuumNight 1=月球真空夜 / 0=正常环境。
 *  nightW = (1 - uSkyBlend) * (1 - uVacuumNight)：只有夜晚且非真空时为 1，
 *  与 Background 的夜色权重同一表达式。
 */
import * as THREE from 'three/webgpu';
import {
    cameraViewMatrix, clamp, dot, float, mix, normalView, normalize,
    positionViewDirection, pow, uniform, vec3, vec4,
} from 'three/tsl';
import { uSkyBlend, uVacuumNight } from '../../core/shaders/uniforms';
import {
    buildSurfaceShadeDelta, readCharacterShadeEnabled,
} from './characterShade';
import { FEAST_LIGHT } from './feastLight';

/** 增益：头发略强、主衣物更克制（避免把深色衣物洗亮）。 */
export const MOON_RIM_GAIN = { hair: 0.22, cloth: 0.13, warm: 0.075 } as const;
/** 暖反光的距离窗口（角色水平位置到蛋糕）：内圈满强度，外圈归零。 */
export const MOON_RIM_WARM_NEAR = 4.8;
export const MOON_RIM_WARM_FAR = 9.0;
/** 暖反光只出现在宴会阶段（蛋糕已刷新）。 */
const WARM_PHASES = new Set(['feast', 'done']);
/** 头发：精确匹配 PMX 主发材质名「髮」（兼容日文旧字形/简体/英文），排除「髮+」「髮饰」。 */
const HAIR_NAME = /^(?:髮|髪|發|头发)$/;
/** 主衣物：覆盖身体主衣、袖、裙、披肩、披风；排除 袖饰/披肩饰/披风饰/带/头饰/鞋。 */
const CLOTH_NAME = /^(?:体|袖|裙|披肩|披风)$/;
/** 羽饰衣料（真实 PMX 材质名）：头饰/头饰2/袖饰/披肩饰/披风饰/带/眼罩 —— 柔缎面宽光。 */
const FEATHER_NAME = /^(?:头饰|头饰2|袖饰|披肩饰|披风饰|带|眼罩)$/;
/** 金属/珠宝（真实 PMX 材质名）：髮饰 —— 更窄的冷银/香槟金细亮点。 */
const METAL_NAME = /^(?:髮饰|发饰)$/;

export type MoonRimKind = 'hair' | 'cloth' | 'feather' | 'metal';

export type MoonRimHandle = {
    materials: any[];
    uniforms: { warm: any; warmDir: any };
};

/** `?mrim=0` 回退（默认开启）；仅认查询串里的显式 0。 */
export function isMoonRimEnabled(search: string | undefined | null): boolean {
    return !/[?&]mrim=0(?:&|$)/.test(search ?? '');
}

export function readMoonRimEnabled(): boolean {
    return typeof location === 'undefined' ? true : isMoonRimEnabled(location.search);
}

/**
 * 判定一份材质是否属于「主角头发/主衣物真实身体面」。
 * 只接受带 userData.mmdMaterial 的 MMD 不透明正常混合材质；其余一律 null。
 */
export function classifyMoonRimMaterial(m: any): MoonRimKind | null {
    const ud = m?.userData;
    if (!ud) return null;
    if (ud.mmdTslOutlineMaterial) return null; // 已有描边壳
    const meta = ud.mmdMaterial;
    if (!meta) return null; // plain / plaintex / 非 MMD 材质
    if (!ud.mmdTslMaterialUniforms || !ud.mmdTslMaterialUniforms.lightDirection) return null;
    if (meta.sphereMode === 'add') return null; // 加算层（如「髮+」）
    if (meta.transparencyMode === 'alphaBlend') return null;
    if (m.transparent === true) return null;
    if (m.blending !== undefined && m.blending !== THREE.NormalBlending) return null;
    if (typeof m.opacity === 'number' && m.opacity < 1) return null;
    if (!m.colorNode) return null;
    const name = String(meta.name ?? '');
    if (HAIR_NAME.test(name)) return 'hair';
    if (CLOTH_NAME.test(name)) return 'cloth';
    return null;
}

/**
 * 羽饰衣料 / 金属珠宝的补充分类（与 classifyMoonRimMaterial 同样只认不透明正常混合的
 * 真实 MMD 材质，排除描边壳/加算层/半透明/plain）。基础分类函数语义保持不变。
 */
export function classifyMoonRimAccentMaterial(m: any): 'feather' | 'metal' | null {
    const ud = m?.userData;
    if (!ud) return null;
    if (ud.mmdTslOutlineMaterial) return null;
    const meta = ud.mmdMaterial;
    if (!meta) return null;
    if (!ud.mmdTslMaterialUniforms || !ud.mmdTslMaterialUniforms.lightDirection) return null;
    if (meta.sphereMode === 'add') return null;
    if (meta.transparencyMode === 'alphaBlend') return null;
    if (m.transparent === true) return null;
    if (m.blending !== undefined && m.blending !== THREE.NormalBlending) return null;
    if (typeof m.opacity === 'number' && m.opacity < 1) return null;
    if (!m.colorNode) return null;
    const name = String(meta.name ?? '');
    if (METAL_NAME.test(name)) return 'metal';
    if (FEATHER_NAME.test(name)) return 'feather';
    return null;
}

/** 与 shader 内 nightW 同式的 CPU 镜像，供测试/诊断。 */
export function moonRimNightWeight(skyBlend: number, vacuumNight: number): number {
    const d = Math.min(1, Math.max(0, 1 - skyBlend));
    const v = Math.min(1, Math.max(0, 1 - vacuumNight));
    return d * v;
}

function smoothstepJs(a: number, b: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
}

/** feast/done 且角色水平位置在蛋糕近旁时的暖反光强度（0..1）。 */
export function moonRimWarmStrength(phase: string | undefined, x: number, z: number, cakeX: number, cakeZ: number): number {
    if (!phase || !WARM_PHASES.has(phase)) return 0;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
    const d = Math.hypot(x - cakeX, z - cakeZ);
    if (!Number.isFinite(d)) return 0;
    // 内圈 1，外圈 0（平滑收敛，避免走到桌边亮度突跳）。
    return 1 - smoothstepJs(MOON_RIM_WARM_NEAR, MOON_RIM_WARM_FAR, d);
}

function buildMoonRimNode(
    base: any,
    kind: MoonRimKind,
    lightDirection: any,
    u: { warm: any; warmDir: any },
    shadeEnabled: boolean,
): any {
    const original = vec4(base);
    const n = normalize(normalView);
    const v = normalize(positionViewDirection);
    const grazing = clamp(float(1).sub(dot(n, v)), 0, 1);
    // 柔和二次元边缘：只在外侧薄薄一层，避免整片发白。
    const fresnel = pow(grazing, 2.6);
    const night = float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight)).clamp(0, 1);

    // 月光方向复用材质原有 lightDirection uniform（世界空间 → 视图空间）。
    // cameraViewMatrix 的内建节点已在原材质中使用，不新增 varying。
    const moonDirView = normalize(cameraViewMatrix.transformDirection(uniform(lightDirection)));
    const ndl = dot(n, moonDirView);
    // 受光侧更强；背光侧保留一点可读边缘（0.22），不熄灭也不拉满。
    const litSide = clamp(float(0.22).add(ndl.mul(0.78)), 0.22, 1);
    // 银青月光：冷青蓝 → 银白，比旧的蓝紫更「月光手绘」，仍只在薄薄的外侧边缘。
    const tint = mix(vec3(0.58, 0.82, 0.98), vec3(0.86, 0.94, 1.0), fresnel);
    const gain = kind === 'hair' ? MOON_RIM_GAIN.hair : MOON_RIM_GAIN.cloth;
    const moonRim = tint.mul(fresnel).mul(litSide).mul(gain).mul(night);

    const warmDirView = normalize(cameraViewMatrix.transformDirection(u.warmDir));
    const warmSide = clamp(dot(n, warmDirView), 0, 1);
    const warmRim = vec3(1.0, 0.74, 0.42)
        .mul(pow(warmSide, 1.6))
        .mul(fresnel.mul(0.6).add(0.4))
        .mul(MOON_RIM_GAIN.warm)
        .mul(u.warm)
        .mul(night);

    // 保留原 alpha 与贴图（base 已经含 EOTF 后的线性颜色）。
    const rimmed = vec4(original.rgb.add(moonRim).add(warmRim), original.a);
    if (!shadeEnabled) return rimmed;
    if (kind === 'hair' || kind === 'cloth') {
        // 柔和两段式月夜色调：叠在轮廓边缘之上，alpha 原样保留（?mshade=0 时完全不构建）。
        const shadeDelta = buildSurfaceShadeDelta(original.rgb, kind, moonDirView, night, u.warm, warmDirView);
        // 本轮新增：发丝缎带 / 衣料柔缎高光 + 迎烛蜂蜜暖补光与窄亮点。
        const sheen = buildMoonSheen(original.rgb, kind, n, v, moonDirView, warmDirView, litSide, night, u.warm);
        return rimmed.add(vec4(shadeDelta, 0)).add(vec4(sheen, 0));
    }
    // 羽饰衣料 / 金属珠宝：按真实材质名细分出缎面宽光与金属细亮点（不改基础色相）。
    const accent = buildAccentSheen(kind, n, v, moonDirView, warmDirView, night, u.warm);
    if (kind === 'feather') {
        // 白衣羽饰的淡蓝层次：与主衣同式两段，但强度 0.65，只乘 rgb、alpha 原样保留。
        const featherShade = buildSurfaceShadeDelta(original.rgb, 'cloth', moonDirView, night, u.warm, warmDirView).mul(0.65);
        return rimmed.add(vec4(accent, 0)).add(vec4(featherShade, 0));
    }
    return rimmed.add(vec4(accent, 0));
}

/**
 * 主角头发 / 主衣料的高光增量：
 *  - 头发：冷银「宽柔缎带 + 窄亮芯」两层高光，用贴图亮部调制丝束感并压住已亮的白发束；
 *  - 衣料：很克制的冷银缎面宽光，白裙不会被整体洗白；
 *  - 蜂蜜暖烛：迎向桌心/蛋糕的半面才有（平方衰减），背光面仍是冷月色，避免整体染黄。
 */
function buildMoonSheen(
    base: any,
    kind: 'hair' | 'cloth',
    n: any,
    v: any,
    moonDirView: any,
    warmDirView: any,
    litSide: any,
    night: any,
    warm: any,
): any {
    const halfMoon = normalize(v.add(moonDirView));
    const ndh = clamp(dot(n, halfMoon), 0, 1);
    const lum = clamp(dot(base, vec3(0.26, 0.58, 0.16)), 0, 1);
    const silver = vec3(0.82, 0.90, 1.0);
    const indigo = vec3(0.40, 0.48, 1.0);
    let cool: any;
    if (kind === 'hair') {
        // 贴图暗部也能吃到银光，亮部（白发束）自动收敛，避免过曝成一片白。
        const strand = clamp(lum.mul(3.4).add(0.25), 0.3, 1.0).mul(float(1).sub(lum.mul(0.38)));
        // 暗发束/发梢的宽柔光带偏靛蓝（不再灰黑），窄亮芯仍是冷银。
        const darkHair = float(1).sub(clamp(lum.mul(2.2), 0, 1));
        const wideTint = mix(silver, indigo, darkHair.mul(0.55));
        const wide = wideTint.mul(pow(ndh, 10).mul(0.14));
        const core = silver.mul(pow(ndh, 46).mul(0.24));
        cool = wide.add(core).mul(strand).mul(litSide.mul(0.55).add(0.45));
    } else {
        // 白衣亮部少叠银光（避免洗成一片平白），暗褶仍保留柔和冷银/淡蓝层次。
        const whiteGuard = float(1).sub(lum.mul(0.55));
        cool = vec3(0.80, 0.90, 1.0).mul(pow(ndh, 20)).mul(0.075).mul(litSide).mul(whiteGuard);
    }
    const gather = clamp(dot(n, warmDirView), 0, 1);
    const honey = vec3(...FEAST_LIGHT.honey);
    const warmFill = honey.mul(gather.mul(gather)).mul(kind === 'cloth' ? 0.085 : 0.075).mul(warm);
    const halfWarm = normalize(v.add(warmDirView));
    const glint = vec3(...FEAST_LIGHT.champagne)
        .mul(pow(clamp(dot(n, halfWarm), 0, 1), 34))
        .mul(kind === 'cloth' ? 0.22 : 0.16)
        .mul(warm);
    return cool.add(warmFill).add(glint).mul(night);
}

/**
 * 羽饰衣料 / 金属珠宝的高光增量：
 *  - 羽饰衣料：柔缎面宽光 + 细窄亮芯（克制）；
 *  - 金属珠宝（髮饰）：更窄的冷银细亮点与更锐的香槟金迎烛亮点；
 *  - 蜂蜜暖烛同样只落在迎向桌心的半面（dot > 0 平方衰减）。
 */
function buildAccentSheen(
    kind: 'feather' | 'metal',
    n: any,
    v: any,
    moonDirView: any,
    warmDirView: any,
    night: any,
    warm: any,
): any {
    const metal = kind === 'metal';
    const halfMoon = normalize(v.add(moonDirView));
    const ndhMoon = clamp(dot(n, halfMoon), 0, 1);
    // 羽饰用更淡的月蓝银（与主衣淡蓝阴影呼应），金属珠宝保持更亮的冷银。
    const silver = metal ? vec3(0.84, 0.92, 1.0) : vec3(0.70, 0.84, 1.0);
    const cool = silver.mul(
        pow(ndhMoon, metal ? 20 : 12).mul(metal ? 0.20 : 0.15)
            .add(pow(ndhMoon, metal ? 96 : 56).mul(metal ? 0.62 : 0.20)),
    );
    const gather = clamp(dot(n, warmDirView), 0, 1);
    const honey = vec3(...FEAST_LIGHT.honey);
    const warmFill = honey.mul(gather.mul(gather)).mul(metal ? 0.15 : 0.10).mul(warm);
    const halfWarm = normalize(v.add(warmDirView));
    const warmSharp = vec3(...FEAST_LIGHT.champagne)
        .mul(pow(clamp(dot(n, halfWarm), 0, 1), metal ? 72 : 40))
        .mul(metal ? 0.46 : 0.20)
        .mul(warm);
    return cool.add(warmFill).add(warmSharp).mul(night);
}

/**
 * 遍历模型网格，给合格材质包装 colorNode。返回是否包裹了任何材质。
 * 同一份材质只会被包一次（userData.__moonRim），原 colorNode 保存在 userData.__moonRim.base。
 */
export function installMoonRim(
    root: any,
    enabled: boolean = readMoonRimEnabled(),
    shadeEnabled: boolean = readCharacterShadeEnabled(),
): MoonRimHandle | null {
    if (!enabled || !root) return null;
    const warm = uniform(0.0);
    const warmDir = uniform(new THREE.Vector3(0, 0, 1));
    const uniforms = { warm, warmDir };
    const materials: any[] = [];
    const visit = (o: any) => {
        if (!o?.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
            // 新增的羽饰/金属细分同样受 ?mshade=0 回退（原有 6 件主材质的轮廓契约不变）。
            const kind = classifyMoonRimMaterial(m) ?? (shadeEnabled ? classifyMoonRimAccentMaterial(m) : null);
            if (!kind || (m.userData as any).__moonRim) continue;
            const lightDirection = (m.userData as any).mmdTslMaterialUniforms.lightDirection;
            const base = m.colorNode;
            m.colorNode = buildMoonRimNode(base, kind, lightDirection, uniforms, shadeEnabled);
            (m.userData as any).__moonRim = { kind, base, shadeEnabled };
            materials.push(m);
        }
    };
    if (typeof root.traverse === 'function') root.traverse(visit);
    else visit(root);
    return materials.length ? { materials, uniforms } : null;
}

/**
 * 每帧更新暖反光：仅 feast/done 且靠近蛋糕时 > 0，方向 = 角色 → 蛋糕（略上倾）。
 * 返回写入 uniform 的强度，便于帧诊断。
 */
export function updateMoonRimWarm(
    handle: MoonRimHandle | null | undefined,
    phase: string | undefined,
    x: number,
    z: number,
    cakeX: number,
    cakeZ: number,
): number {
    if (!handle) return 0;
    const s = moonRimWarmStrength(phase, x, z, cakeX, cakeZ);
    handle.uniforms.warm.value = s;
    if (s > 0) {
        const dx = cakeX - x;
        const dz = cakeZ - z;
        const len = Math.hypot(dx, dz);
        if (len > 1e-4) {
            handle.uniforms.warmDir.value.set(dx / len, 0.18, dz / len).normalize();
        }
    }
    return s;
}
