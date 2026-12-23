// src/core/characterRenderLayer.ts
//
// 人物渲染层级（用户 任务7）：头发必须显示在背部衣物之上，衣物不能盖住头发。
// 背景：人物是单 mesh + 材质数组。three 的 RenderItem 排序字段 renderOrder 取的是
// object.renderOrder —— 同一个 mesh 的所有材质组共用同一个值，material.renderOrder
// 不参与排序；所以只能借 WebGPURenderer 的自定义排序回调（App.tsx）。
//   · 不透明队列按 charLayer 分段：0 常规（地形仍在层内最后）→ 1 背衣 → 2 头发；
//   · 2026-12-22 修复：不再给背衣关 depthWrite（那会让背衣的黑色轮廓外壳在衣物上
//     涂黑、并让衣物之间失去深度遮挡）。改为给头发材质加向相机的 polygonOffset
//     深度偏移并排在最后——头发略在衣物后面也能通过深度测试，仍会被身体/脸挡住。
//   · 头发不强制改 depthWrite —— 「髮+」这类加算层在材质后处理里已设 depthWrite=false，
//     强制改回 true 会把底下的真发盖成一片。

export const CHAR_LAYER = { NORMAL: 0, BACK_CLOTH: 1, HAIR: 2 } as const;

// 验收开关：?charlayer=0 退回「不排序、不改 depthWrite」的旧行为（A/B 对照用）。
const CHAR_LAYER_OFF = typeof location !== 'undefined' && /[?&]charlayer=0(&|$)/.test(location.search);

const HAIR_RE = /(髮|髪|發|头发|前发|后发|发饰|发绳|发带|发髻|刘海|^发(\+|\d+)?$)/;
const BACK_CLOTH_RE = /(披风|披肩|裙|外套|衣服|衣摆|后摆|背带|服饰|飘带|袖|领结|领带|袜|^衣(\+|\d+)?$)/;

export function classifyCharacterMaterial(name: string | null | undefined): number {
    if (CHAR_LAYER_OFF) return CHAR_LAYER.NORMAL;
    const n = name ?? '';
    if (HAIR_RE.test(n)) return CHAR_LAYER.HAIR;
    if (BACK_CLOTH_RE.test(n)) return CHAR_LAYER.BACK_CLOTH;
    return CHAR_LAYER.NORMAL;
}

type AnyMesh = {
    isMesh?: boolean;
    material?: any;
    traverse?: (cb: (o: AnyMesh) => void) => void;
};

/**
 * 给模型所有材质打上 charLayer（只打一次，加载后调用）。
 * 轮廓材质（mmdTslOutlineMaterial）不参与，保持原样。
 */
export function tagCharacterRenderLayers(root: AnyMesh | null | undefined): void {
    if (!root) return;
    let hair = 0, cloth = 0, normal = 0;
    const visit = (o: AnyMesh) => {
        if (!o?.isMesh || !o.material) return;
        const mats: any[] = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
            if (!m) continue;
            const ud = m.userData ?? (m.userData = {});
            if (ud.mmdTslOutlineMaterial) continue;
            const nm: string = ud.mmdMaterial?.name ?? m.name ?? '';
            ud.charLayer = classifyCharacterMaterial(nm);
            if (ud.charLayer === CHAR_LAYER.HAIR) hair++;
            else if (ud.charLayer === CHAR_LAYER.BACK_CLOTH) cloth++;
            else normal++;
        }
    };
    if (typeof root.traverse === 'function') root.traverse(visit);
    else visit(root);
    if (hair || cloth) console.log(`[render-layer] 材质分层：头发 ${hair} 份 / 背衣 ${cloth} 份 / 常规 ${normal} 份`);
}

// 头发深度偏移量（polygonOffset，向相机拉）。?hairbias=N 可调（0=关闭），默认 1。
function readHairBias(): number {
    if (typeof location === 'undefined') return 1;
    const m = /[?&]hairbias=(-?[\d.]+)/.exec(location.search);
    if (!m) return 1;
    const v = Number(m[1]);
    return Number.isFinite(v) ? v : 1;
}
const HAIR_BIAS = readHairBias();

/**
 * 每帧在 pipeline.prepareRender() 之后调用：给头发层加向相机的深度偏移。
 * 几何/深度写入不再被修改（修复轮廓涂黑与衣衣遮挡丢失）。
 */
export function applyCharacterRenderLayers(root: AnyMesh | null | undefined): void {
    if (!root) return;
    if (HAIR_BIAS <= 0) return;
    const visit = (o: AnyMesh) => {
        if (!o?.isMesh || !o.material) return;
        const mats: any[] = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
            if (!m) continue;
            if ((m.userData?.charLayer ?? CHAR_LAYER.NORMAL) !== CHAR_LAYER.HAIR) continue;
            m.polygonOffset = true;
            m.polygonOffsetFactor = -HAIR_BIAS;
            m.polygonOffsetUnits = -1;
        }
    };
    if (typeof root.traverse === 'function') root.traverse(visit);
    else visit(root);
}

export type SortableCharacterRenderItem = {
    object?: { name?: string } | null;
    material?: { userData?: { charLayer?: number } } | null;
};

/** App.tsx 的 opaqueSort 用：先按人物层级，再沿用「terrain 最后」的旧规则。 */
export function compareCharacterRenderOrder(a: SortableCharacterRenderItem, b: SortableCharacterRenderItem): number {
    const la = Number(a?.material?.userData?.charLayer) || CHAR_LAYER.NORMAL;
    const lb = Number(b?.material?.userData?.charLayer) || CHAR_LAYER.NORMAL;
    if (la !== lb) return la - lb;
    return Number(a?.object?.name === 'terrain') - Number(b?.object?.name === 'terrain');
}
