/**
 * NpcAlpha —— 贴图均值 alpha 与角色主色的离线元数据查表（纯函数，无 JSON import）。
 *
 * 背景：NpcCrowd 的「加算层 / alphaTest」材质修正原先每张贴图都用 32×32 canvas
 * `drawImage + getImageData` 现场读回（3 次/角色 ×14 人 + 每次切换阶段重算）。
 * 离线脚本 `scripts/npc-alpha.mjs` 已经量过全部 `/models/<id>/...` 贴图（PNG 用 zlib
 * 直接解，JPEG 记 `opaque`），写进 `npcAlpha.json`。这里做纯路径归一 + 查表：
 *   · 原始 PNG 路径（TextureLoader 加载，URL 带域名/百分号编码/查询串都能归一）
 *   · KTX2 压缩路径（NpcTextureAssets 的 `texture.name = /npc-textures/*.ktx2`，
 *     经 `npcTextures.json` 反查回原始 PNG 路径）
 *   · 读不到时返回 undefined，由调用方回退到原 canvas 读法（不猜数值）。
 *
 * 表本身（`npcAlpha.json` 的 alpha / palettes、`npcTextures.json`）由 NpcCrowd 注入，
 * 便于 node --test 直接跑本文件而不依赖 JSON 模块导入属性。
 */

/** 角色替身主色（sRGB 0..1）；派蒙没有 `skin`（悬浮、无裸露皮肤）。 */
export type NpcAlphaPalette = { hair?: number[]; skin?: number[]; outfit?: number[] };

/** 把各种写法的贴图路径归一成 manifest / npcAlpha.json 的 key；认不出返回 null。 */
export function npcTexturePath(raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw) return null;
    let s = raw.trim();
    if (!s) return null;
    s = s.split('#')[0].split('?')[0];
    try { s = decodeURIComponent(s); } catch { /* 保留原样 */ }
    s = s.replace(/\\/g, '/');
    const models = s.indexOf('/models/');
    if (models >= 0) return s.slice(models);
    if (s.startsWith('models/')) return `/${s}`;
    const ktx = s.indexOf('/npc-textures/');
    if (ktx >= 0) return s.slice(ktx);
    return null;
}

type MaybeTexture = {
    name?: unknown;
    userData?: Record<string, unknown> | null;
    image?: unknown;
    source?: { data?: unknown } | null;
} | null | undefined;

/** 从 three Texture 的 name / userData / image / source 收集候选路径。 */
export function npcTexturePathKey(texture: MaybeTexture): string | null {
    if (!texture) return null;
    const ud = texture.userData ?? {};
    const img = texture.image as { currentSrc?: unknown; src?: unknown } | undefined;
    const data = texture.source?.data as { currentSrc?: unknown; src?: unknown } | undefined;
    for (const candidate of [
        texture.name, ud.mmdTexturePath, ud.mmdTslTexturePath, ud.npcTexturePath,
        img?.currentSrc, img?.src, data?.currentSrc, data?.src,
    ]) {
        const p = npcTexturePath(candidate);
        if (p) return p;
    }
    return null;
}

/**
 * 建一个离线查表器：输入 (alpha 表, KTX 反查表)，返回 texture → mean alpha | undefined。
 * 先看 `userData.npcMeanAlpha`（压缩块生成时直接写的 255），再用路径查表；
 * `/npc-textures/*.ktx2` 会先经 ktxToSrc 反查回 `/models/...` 原图路径。
 */
export function createNpcAlphaLookup(
    alpha: Readonly<Record<string, unknown>>,
    ktxToSrc: Readonly<Record<string, string>> = {},
): (texture: MaybeTexture) => number | undefined {
    return (texture) => {
        const marked = texture?.userData?.npcMeanAlpha;
        if (typeof marked === 'number' && Number.isFinite(marked)) return marked;
        const key = npcTexturePathKey(texture);
        if (!key) return undefined;
        const src = key.startsWith('/npc-textures/') ? ktxToSrc[key] : key;
        if (!src) return undefined;
        const v = alpha[src];
        return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    };
}

/** 由 `npcTextures.json`（原图路径 → ktx2 路径）构造 KTX2 → 原图路径的反查表。 */
export function createNpcKtxReverse(textures: Readonly<Record<string, string>>): Record<string, string> {
    return Object.fromEntries(Object.entries(textures).map(([src, ktx]) => [ktx, src]));
}
