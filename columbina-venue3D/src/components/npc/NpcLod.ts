/**
 * NpcLod —— NPC 远端真 LOD：屏幕投影高度 / 距离带滞回 → 全模 / 极简替身 / 远裁。
 *
 * 背景：NpcStream.updateNpcActivity 只把远处 NPC 的 CPU 蒙皮动作降到 8Hz / 2Hz，
 * 但每个 NPC 仍然是一整套全模（约 30~40 个材质 draw），85m 外 14 人合计仍约 508 draw。
 * 角色替身方案（调研）：
 *   · 全模 draw 太贵 → 远处不再渲染任何全模 draw；
 *   · 极远直接不画（但必须有滞回带回差，否则走动/转镜会闪烁）；
 *   · 中远距离用一个「单个 mesh、单 draw、约 500~700 三角」的合并替身表示人形：
 *     头发（后发/发帽）、肤色头颈手、衣服躯干/裙/腿，按角色主贴图平均色着色，
 *     保留人形、坐姿（`sit` 时臀腿前伸、脚向前），相邻站位不会互相遮成一片。
 *
 * 分档规则（默认阈值，单位 px 为 NPC 身高在当前相机视口里的像素高、m 为相机到 NPC 中心距）：
 *   full  →  proxy：距离 > 16m 且 像素高 < 64px
 *   proxy →  hidden：距离 > 45m 且 像素高 < 16px
 *   proxy →  full ：距离 <= 12m 或 像素高 >= 90px（带回差）
 *   hidden → proxy：距离 <= 33m 或 像素高 >= 26px
 *   hidden →  full：距离 <= 12m 或 像素高 >= 90px
 *   `focus`（当前任务/对话/导航目标）永远 full —— 互动、对话、近景拍照保持全质。
 *   阈值很保守：FOV 60、720p 时焦长 ≈623px，实际模型包围盒高 ≈2.1m（rawH×NPC_SCALE），
 *   64px 处约 20.5m（比 enterDist=16m 更晚）；1080p 焦长 ≈935px，64px 处约 30.7m，全模区自然更远。
 *   极远裁剪 16px 在 720p 约 82m / 1080p 约 123m。
 *   12~16m 与 64~90px 两条回差带把「刚变小」的画面钉在 full，不会边界抖动；
 *   远裁要到 45m+/16px 以下才生效（此时投影已不足 16px 高，没有可读细节）。
 *
 * 本文件不依赖浏览器/WebGPU 设备：模板与分档都是纯函数，可在 node --test 中直接跑。
 * 只被 NpcCrowd 在 `NPC_PERF` 默认开启、且 `?npclod=0` 未被禁用时接入。
 */
import * as THREE from 'three/webgpu';

export type NpcLodTier = 'full' | 'proxy' | 'hidden';

export interface NpcLodThresholds {
    /** 进入 proxy 的最大像素高（需同时超过 enterDist）。 */
    fullPx: number;
    /** 回到 full 的最小像素高（滞回上沿）。 */
    backPx: number;
    /** 进入 proxy 的最小距离 m。 */
    enterDist: number;
    /** 回到 full 的最大距离 m（滞回下沿）。 */
    backDist: number;
    /** 进入 hidden 的最大像素高（需同时超过 hideDist）。 */
    hidePx: number;
    /** 进入 hidden 的最小距离 m。 */
    hideDist: number;
    /** 离开 hidden 回 proxy 的最小像素高。 */
    backHidePx: number;
    /** 离开 hidden 回 proxy 的最大距离 m。 */
    backHideDist: number;
}

export const NPC_LOD_DEFAULTS: Readonly<NpcLodThresholds> = Object.freeze({
    fullPx: 64,
    backPx: 90,
    enterDist: 16,
    backDist: 12,
    hidePx: 16,
    hideDist: 45,
    backHidePx: 26,
    backHideDist: 33,
});

export interface NpcLodView {
    /** 当前相机下 NPC 身高对应的屏幕像素高（npcLodPx）。 */
    px: number;
    /** 相机到 NPC 中心的距离 m。 */
    dist: number;
    /** 当前互动/任务/对话焦点：永远 full。 */
    focus?: boolean;
}

/**
 * 带滞回的分档状态机（纯函数）。`previous === undefined` 视为初始 full。
 * 同尺度的回差带保证走过阈值边界不来回翻档：proxy 要回 full 必须明显更近/更大，
 * hidden 要回 proxy 必须明显更近/更大。`px` 不可得（如正交相机）时调用方传 full。
 */
export function resolveNpcLodTier(
    previous: NpcLodTier | undefined,
    view: NpcLodView,
    t: NpcLodThresholds = NPC_LOD_DEFAULTS,
): NpcLodTier {
    if (view.focus) return 'full';
    const px = Math.max(0, view.px);
    const dist = Math.max(0, view.dist);
    const toFull = dist <= t.backDist || px >= t.backPx;
    const far = dist > t.hideDist && px < t.hidePx;
    const small = dist > t.enterDist && px < t.fullPx;
    const welcome = dist <= t.backHideDist || px >= t.backHidePx;
    if (previous === 'hidden') return toFull ? 'full' : welcome ? 'proxy' : 'hidden';
    if (previous === 'proxy') return toFull ? 'full' : far ? 'hidden' : 'proxy';
    // previous === 'full' | undefined
    if (far) return 'hidden';
    if (toFull) return 'full';
    return small ? 'proxy' : 'full';
}

/** 透视投影矩阵的屏幕焦长（px）：`|P[1][1]| * screenHeight / 2`。 */
export function npcFocalPx(projection: { elements: ArrayLike<number> }, screenHeight: number): number {
    const h = Math.max(1, screenHeight);
    return Math.abs(projection.elements[5]) * h * 0.5;
}

/** NPC 身高在屏幕上的像素高：`height * focalPx / distance`（下限 0）。 */
export function npcLodPx(height: number, distance: number, focalPx: number): number {
    return Math.max(0, height) * Math.max(0, focalPx) / Math.max(0.01, distance);
}

/** 角色替身配色（sRGB 0..1，来源：scripts/npc-alpha.mjs 写出的 npcAlpha.json）。 */
export interface NpcPalette {
    hair: [number, number, number];
    skin: [number, number, number];
    outfit: [number, number, number];
}

/** 缺 palette（如离线脚本没覆盖到）时的保守回退。 */
export const NPC_LOD_FALLBACK_PALETTE: Readonly<NpcPalette> = Object.freeze({
    hair: [0.30, 0.26, 0.24] as [number, number, number],
    skin: [0.93, 0.80, 0.72] as [number, number, number],
    outfit: [0.42, 0.46, 0.55] as [number, number, number],
});

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;

function sanitizeColor(v: unknown, fallback: readonly number[]): [number, number, number] {
    if (!Array.isArray(v) || v.length !== 3) return [fallback[0], fallback[1], fallback[2]];
    const nums = v.slice(0, 3).map(Number);
    if (!nums.every(Number.isFinite)) return [fallback[0], fallback[1], fallback[2]];
    return [clamp01(nums[0]), clamp01(nums[1]), clamp01(nums[2])];
}

/** 合并/校验配色，缺项或非法值逐通道回退（不编造数据）。 */
export function resolveNpcPalette(
    raw: { hair?: unknown; skin?: unknown; outfit?: unknown } | undefined | null,
): NpcPalette {
    return {
        hair: sanitizeColor(raw?.hair, NPC_LOD_FALLBACK_PALETTE.hair),
        skin: sanitizeColor(raw?.skin, NPC_LOD_FALLBACK_PALETTE.skin),
        outfit: sanitizeColor(raw?.outfit, NPC_LOD_FALLBACK_PALETTE.outfit),
    };
}

/* ─────────────────────── 替身模板（局部空间，单位 m） ─────────────────────── */

type Region = 'hair' | 'skin' | 'outfit';
type V3 = [number, number, number];

export interface NpcProxyTemplateVertex { x: number; y: number; z: number; region: Region; shade: number; }

const vAdd = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vSub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vMul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const vCross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vDot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function vNorm(a: V3): V3 {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
}

/** 固定方向光（局部空间，前上方略偏右）；只用于让替身有明暗体积，不是场景灯。 */
const LIGHT: V3 = vNorm([0.22, 0.5, 0.84]);
const shadeOf = (n: V3, base: number) => base * (0.72 + 0.28 * Math.max(0, vDot(n, LIGHT) * 0.85 + 0.15));

function pushTri(out: NpcProxyTemplateVertex[], a: V3, b: V3, c: V3, region: Region, sa: number, sb: number, sc: number) {
    out.push({ x: a[0], y: a[1], z: a[2], region, shade: sa });
    out.push({ x: b[0], y: b[1], z: b[2], region, shade: sb });
    out.push({ x: c[0], y: c[1], z: c[2], region, shade: sc });
}

/** 圆锥台（四肢/躯干/裙）：从 a（半径 ra）到 b（半径 rb），绕轴 seg 段。 */
function pushTube(out: NpcProxyTemplateVertex[], a: V3, b: V3, ra: number, rb: number, seg: number, region: Region, base = 1) {
    const d = vNorm(vSub(b, a));
    const ref: V3 = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = vNorm(vCross(d, ref));
    const v = vCross(d, u);
    const ring = (center: V3, r: number, i: number) => {
        const th = (i / seg) * Math.PI * 2;
        const n = vAdd(vMul(u, Math.cos(th)), vMul(v, Math.sin(th)));
        return { p: vAdd(center, vMul(n, r)), s: shadeOf(n, base) };
    };
    for (let i = 0; i < seg; i++) {
        const a0 = ring(a, ra, i), a1 = ring(a, ra, i + 1);
        const b0 = ring(b, rb, i), b1 = ring(b, rb, i + 1);
        pushTri(out, a0.p, a1.p, b0.p, region, a0.s, a1.s, b0.s);
        pushTri(out, a1.p, b1.p, b0.p, region, a1.s, b1.s, b0.s);
    }
}

/** 椭球带（头/发帽）：lat ∈ [lat0°, lat1°]，bands 条纬带 × seg 段。 */
function pushEllipsoid(
    out: NpcProxyTemplateVertex[], c: V3, r: V3, lat0: number, lat1: number, bands: number, seg: number, region: Region, base = 1,
) {
    const point = (latDeg: number, i: number) => {
        const lat = latDeg * Math.PI / 180, th = (i / seg) * Math.PI * 2;
        const n = vNorm([Math.cos(lat) * Math.sin(th), Math.sin(lat), Math.cos(lat) * Math.cos(th)]);
        return { p: vAdd(c, [n[0] * r[0], n[1] * r[1], n[2] * r[2]]), s: shadeOf(n, base) };
    };
    for (let k = 0; k < bands; k++) {
        const la = lat0 + (lat1 - lat0) * (k / bands);
        const lb = lat0 + (lat1 - lat0) * ((k + 1) / bands);
        for (let i = 0; i < seg; i++) {
            const a0 = point(la, i), a1 = point(la, i + 1);
            const b0 = point(lb, i), b1 = point(lb, i + 1);
            pushTri(out, a0.p, a1.p, b1.p, region, a0.s, a1.s, b1.s);
            pushTri(out, a0.p, b1.p, b0.p, region, a0.s, b1.s, b0.s);
        }
    }
}

/**
 * 替身模板顶点（站立最高约 0.99m、坐姿约 0.86m，除以 1m 的站高后由 holder.height 缩放）。
 * 站姿：双腿并立、裙/躯干、颈、头、发帽、后发、双臂自然下垂、鞋。
 * 坐姿：臀部在 0.40m、大腿前伸、膝下垂直、脚向前；躯干直立、手臂放膝上。
 * 两者都包含 发/肤/衣 三区与明暗，保留人形轮廓，能一眼看出是谁的位置与朝向。
 */
export function buildNpcProxyTemplate(sit: boolean): NpcProxyTemplateVertex[] {
    const out: NpcProxyTemplateVertex[] = [];
    if (!sit) {
        for (const s of [-1, 1]) {
            pushTube(out, [s * 0.07, 0.045, 0.02], [s * 0.07, 0.06, 0.02], 0.055, 0.05, 4, 'outfit', 0.6); // shoes
            pushTube(out, [s * 0.072, 0.05, 0], [s * 0.075, 0.30, 0], 0.052, 0.05, 5, 'outfit', 0.9);  // calves
            pushTube(out, [s * 0.075, 0.30, 0], [s * 0.07, 0.50, 0], 0.05, 0.066, 5, 'outfit', 0.95);  // thighs
        }
        pushTube(out, [0, 0.42, 0], [0, 0.60, 0], 0.115, 0.14, 6, 'outfit', 1);   // skirt
        pushTube(out, [0, 0.58, 0], [0, 0.76, 0], 0.105, 0.122, 6, 'outfit', 1);  // torso
        pushTube(out, [0, 0.74, 0], [0, 0.815, 0], 0.032, 0.036, 5, 'skin', 0.96); // neck
        for (const s of [-1, 1]) {
            pushTube(out, [s * 0.12, 0.735, 0], [s * 0.17, 0.60, 0.01], 0.036, 0.032, 5, 'outfit', 0.95); // upper arm
            pushTube(out, [s * 0.17, 0.60, 0.01], [s * 0.155, 0.45, 0.035], 0.032, 0.026, 5, 'skin', 0.95); // forearm
        }
        pushEllipsoid(out, [0, 0.875, 0], [0.082, 0.098, 0.09], -82, 80, 3, 6, 'skin', 0.97);   // head
        pushEllipsoid(out, [0, 0.882, -0.008], [0.095, 0.108, 0.102], -8, 78, 3, 6, 'hair', 1);  // hair cap
        pushTube(out, [0, 0.86, -0.055], [0, 0.55, -0.10], 0.075, 0.035, 5, 'hair', 0.92);       // back hair
    } else {
        pushTube(out, [0, 0.37, 0], [0, 0.44, 0], 0.14, 0.125, 6, 'outfit', 1);   // skirt on seat
        pushTube(out, [0, 0.43, 0], [0, 0.62, 0], 0.115, 0.125, 6, 'outfit', 1);  // torso
        pushTube(out, [0, 0.60, 0], [0, 0.665, 0], 0.032, 0.036, 5, 'skin', 0.96); // neck
        for (const s of [-1, 1]) {
            pushTube(out, [s * 0.075, 0.405, 0.02], [s * 0.085, 0.40, 0.335], 0.07, 0.053, 5, 'outfit', 0.95); // thigh forward
            pushTube(out, [s * 0.085, 0.40, 0.335], [s * 0.085, 0.09, 0.32], 0.053, 0.036, 5, 'outfit', 0.9);  // shin
            pushTube(out, [s * 0.085, 0.045, 0.30], [s * 0.085, 0.035, 0.40], 0.038, 0.03, 4, 'outfit', 0.6);  // foot
            pushTube(out, [s * 0.125, 0.595, 0], [s * 0.168, 0.49, 0.08], 0.036, 0.032, 5, 'outfit', 0.95);    // upper arm
            pushTube(out, [s * 0.168, 0.49, 0.08], [s * 0.135, 0.415, 0.265], 0.032, 0.026, 5, 'skin', 0.95);  // forearm on lap
        }
        pushEllipsoid(out, [0, 0.745, 0], [0.082, 0.098, 0.09], -82, 80, 3, 6, 'skin', 0.97);
        pushEllipsoid(out, [0, 0.752, -0.008], [0.095, 0.108, 0.102], -8, 78, 3, 6, 'hair', 1);
        pushTube(out, [0, 0.73, -0.055], [0, 0.40, -0.115], 0.075, 0.035, 5, 'hair', 0.92);
    }
    return out;
}

/* ─────────────────────── 合并替身场（单 mesh / 单 draw） ─────────────────────── */

export interface NpcProxyMember {
    id: string;
    tier: NpcLodTier;
    x: number;
    y: number;
    z: number;
    yaw: number;
    height: number;
}

export interface NpcProxySlotInfo { id: string; start: number; count: number; }

export interface NpcProxyField {
    /** 替身网格：frustumCulled=false，只在 update 里改 position 缓冲。 */
    mesh: THREE.Mesh;
    /** 每个名册项占用的顶点区间（测试/探针可读）。 */
    slots: readonly NpcProxySlotInfo[];
    /** 模板顶点数（每个 NPC 占用的顶点数）。 */
    vertexCount: number;
    /** 按当前分档写入位置；proxy 写入模板，full/hidden 塌缩成零面积。返回本帧可见替身数。 */
    update(members: readonly NpcProxyMember[]): number;
    dispose(): void;
}

const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

function linearPaletteTriplet(p: NpcPalette): Record<Region, [number, number, number]> {
    const conv = (c: readonly number[]): [number, number, number] => [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])];
    return { hair: conv(p.hair), skin: conv(p.skin), outfit: conv(p.outfit) };
}

/**
 * 为一个名册建一个合并替身场：所有 NPC 共用 1 个 BufferGeometry、1 个 Mesh、1 个材质（1 draw）。
 * `roster` 只需 `{id}`；`palettes` 是 npcAlpha.json 的 palettes（id → sRGB 0..1）。
 * 不可见/全模档的 slot 在 update 里被塌缩到同一点（零面积三角形，不产生片元）。
 */
export function createNpcProxyField(
    roster: readonly { id: string }[],
    palettes: Record<string, { hair?: unknown; skin?: unknown; outfit?: unknown } | undefined> = {},
    options: { sit?: boolean } = {},
): NpcProxyField {
    const template = buildNpcProxyTemplate(options.sit === true);
    const vertexCount = template.length;
    const count = Math.max(1, roster.length);
    const positions = new Float32Array(vertexCount * count * 3);
    const colors = new Float32Array(vertexCount * count * 3);
    for (let i = 0; i < positions.length; i += 3) { positions[i] = 0; positions[i + 1] = -1000; positions[i + 2] = 0; }

    const slots: NpcProxySlotInfo[] = [];
    const index = new Map<string, number>();
    roster.forEach((r, s) => {
        slots.push({ id: r.id, start: s * vertexCount, count: vertexCount });
        index.set(r.id, s);
        const pal = linearPaletteTriplet(resolveNpcPalette(palettes[r.id]));
        for (let j = 0; j < vertexCount; j++) {
            const v = template[j];
            const c = pal[v.region];
            const o = (s * vertexCount + j) * 3;
            colors[o] = c[0] * v.shade; colors[o + 1] = c[1] * v.shade; colors[o + 2] = c[2] * v.shade;
        }
    });

    const geometry = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', posAttr);
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const material = new THREE.MeshBasicNodeMaterial();
    material.vertexColors = true;
    material.side = THREE.DoubleSide;
    material.fog = false;
    material.toneMapped = false;
    material.transparent = false;
    material.depthWrite = true;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'npc-lod-proxy';
    mesh.frustumCulled = false;
    mesh.renderOrder = 0;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    const state: { tier: NpcLodTier | undefined; x: number; y: number; z: number; yaw: number; height: number }[] =
        roster.map(() => ({ tier: undefined, x: 0, y: 0, z: 0, yaw: 0, height: 1 }));

    function update(members: readonly NpcProxyMember[]): number {
        let visible = 0, changed = false;
        for (const m of members) {
            const s = index.get(m.id);
            if (s === undefined) continue;
            const st = state[s];
            const h = m.height > 0.1 ? m.height : 1;
            if (st.tier === m.tier && st.x === m.x && st.y === m.y && st.z === m.z && st.yaw === m.yaw && st.height === h) {
                if (m.tier === 'proxy') visible++;
                continue;
            }
            st.tier = m.tier; st.x = m.x; st.y = m.y; st.z = m.z; st.yaw = m.yaw; st.height = h;
            changed = true;
            const base = s * vertexCount;
            if (m.tier === 'proxy') {
                visible++;
                const c = Math.cos(m.yaw), sn = Math.sin(m.yaw);
                for (let j = 0; j < vertexCount; j++) {
                    const v = template[j];
                    const lx = v.x * h, ly = v.y * h, lz = v.z * h;
                    const o = (base + j) * 3;
                    positions[o] = m.x + lx * c + lz * sn;
                    positions[o + 1] = m.y + ly;
                    positions[o + 2] = m.z - lx * sn + lz * c;
                }
            } else {
                // 全模/隐藏档塌缩到同一点：零面积三角形不产生片元，这一 slot 不占可见几何。
                for (let j = 0; j < vertexCount; j++) {
                    const o = (base + j) * 3;
                    positions[o] = m.x; positions[o + 1] = m.y; positions[o + 2] = m.z;
                }
            }
        }
        if (changed) posAttr.needsUpdate = true;
        return visible;
    }

    function dispose() {
        mesh.removeFromParent();
        geometry.dispose();
        material.dispose();
    }

    return { mesh, slots, vertexCount, update, dispose };
}
