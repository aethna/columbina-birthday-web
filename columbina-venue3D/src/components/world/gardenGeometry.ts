/**
 * MoonGarden 的程序化枝干布局 + 手绘花叶图集簇片。
 *
 * 树干/灯星仍按「实际开场相机」反推 NDC 位置，框住两侧上角；
 * 花叶/花簇改为 garden-v3.png 的 UV 裁切弧片，多层交错摆放出体积和大轮廓。
 * 所有簇片本地 +Y 始终对齐世界上方向（图集上沿朝上），花冠亮顶与喇叭花口不翻转；
 * 地面花丛只保留橙红喇叭花与少量深青叶片，根线按各自地面高度落地。
 * 所有簇片再过一遍中央留空，避免遮住星球、列车和角色。
 * 不写碰撞体、不改地形、不加灯源；只产物一个可整体释放的 Group。
 */
import * as THREE from 'three/webgpu';
import { worldHeightCPU } from '../../core/worldRegions';
import { SPAWN_XZ } from '../../core/game/layout';
import { registerDecorColliders, type DecorCollider } from '../../core/world/decorCollision';
import { openingView } from '../camera/openingView';
import { makePetalCardGeometry, makePetalMaterial, type PetalKind } from './petalCards';
import { makeCorollaGeometry } from './corolla';

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
/** 画面上方偏左的银青月光；只用于树皮的法线笔触染色，不新增光源。 */
const MOON_DIR = new THREE.Vector3(-0.45, 0.7, 0.55).normalize();
/** 与 V10 林区一致的原手绘树皮；仅换采样，不改文件。 */
export const GARDEN_BARK_URL = '/venue/tex/Area_Yq_Tree_XSJ_Dahua_01_Bark_Diffuse.png';
/** 512×1024 树皮按 0.55m × 1.10m 铺贴，保持像素长宽比，纵向木纹不被压扁。 */
const BARK_TILE_WIDTH = 0.55;
const BARK_TILE_HEIGHT = 1.10;
/** 开场自然树干的根部碰撞：根部圆管半径 0.255 ×（1 + flare 0.44）≈ 0.367。 */
export const GARDEN_TRUNK_RADIUS = 0.36;
/** 只挡角色身体高度的一段主干，树冠与花叶不挡人。 */
export const GARDEN_TRUNK_HEIGHT = 2.4;
/** 受光面往暖香槟灰抬、背光保留月蓝冷灰；只加在原有顶点色上，不新增光源。 */
const LIT_WARM: RGB = [0.34, 0.26, 0.15];
const EDGE_WARM: RGB = [0.52, 0.41, 0.24];
const frac = (v: number) => v - Math.floor(v);

type RGB = readonly [number, number, number];
type Instance = {
    p: THREE.Vector3;
    q: THREE.Quaternion;
    s: THREE.Vector3;
    c: THREE.Color;
};

type Frame = {
    cam: THREE.Vector3;
    fx: number;
    fz: number;
    rx: number;
    rz: number;
    tanV: number;
    tanH: number;
    tanPitch: number;
    portrait: boolean;
};

function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** 实例颜色乘在 sRGB 手绘贴图上：亮度和冷暖轻微随机，shade<1 时只压暗做背层。 */
function tintColor(r: () => number, shade = 1): THREE.Color {
    const l = (0.84 + r() * 0.32) * shade;
    const warm = (r() - 0.5) * 0.10;
    return new THREE.Color().setRGB(l * (1 + warm), l, l * (1 - warm));
}

function makeFrame(aspect: number, fov: number): Frame {
    const view = openingView(aspect);
    const sx = SPAWN_XZ[0], sz = SPAWN_XZ[1];
    const ground = worldHeightCPU(sx, sz);
    const cam = new THREE.Vector3(sx + view.x, ground + view.y, sz + view.z);
    const dx = view.leadX - view.x, dz = view.leadZ - view.z;
    const horizontal = Math.hypot(dx, dz) || 1;
    const fx = dx / horizontal, fz = dz / horizontal;
    const tanPitch = (1 + view.lookY - view.y) / horizontal;
    const tanV = Math.tan(THREE.MathUtils.degToRad(Math.max(10, Math.min(100, fov)) * 0.5));
    return {
        cam, fx, fz, rx: fz, rz: -fx,
        tanV, tanH: tanV * aspect,
        tanPitch,
        portrait: aspect < 1,
    };
}

function screenPoint(f: Frame, t: number, nx: number, ny: number): THREE.Vector3 {
    const k = ny * f.tanV;
    const dy = t * (k + f.tanPitch) / (1 - k * f.tanPitch);
    return new THREE.Vector3(
        f.cam.x + t * f.fx + nx * f.tanH * t * f.rx,
        f.cam.y + dy,
        f.cam.z + t * f.fz + nx * f.tanH * t * f.rz,
    );
}

function project(f: Frame, p: THREE.Vector3): { x: number; y: number; depth: number } | null {
    const dx = p.x - f.cam.x, dz = p.z - f.cam.z;
    const depth = dx * f.fx + dz * f.fz;
    if (depth < 0.25) return null;
    const s = (p.y - f.cam.y) / depth;
    return {
        x: (dx * f.rx + dz * f.rz) / (depth * f.tanH),
        y: (s - f.tanPitch) / (f.tanV * (1 + s * f.tanPitch)),
        depth,
    };
}

/** 开场天空窗：上 3/4 保留中间 52%，其余区域保留中间 40%——角色、星球、列车都在这里。 */
function inSkyWindow(ndc: { x: number; y: number }): boolean {
    return Math.abs(ndc.x) < (ndc.y > 0.26 ? 0.52 : 0.40);
}

function visibleAtFrame(f: Frame, p: THREE.Vector3, minDepth: number): boolean {
    const ndc = project(f, p);
    return !!ndc && ndc.depth >= minDepth && !inSkyWindow(ndc);
}

function scatterPoint(center: THREE.Vector3, radius: number, r: () => number): THREE.Vector3 {
    const u = r() * TAU, v = r() * 2 - 1;
    const s = Math.sqrt(Math.max(0, 1 - v * v));
    const rr = radius * (0.28 + 0.78 * Math.sqrt(r()));
    return new THREE.Vector3(
        center.x + Math.cos(u) * s * rr,
        center.y + v * rr * 0.55,
        center.z + Math.sin(u) * s * rr,
    );
}

function faceQuaternion(axis: THREE.Vector3, normal: THREE.Vector3): THREE.Quaternion {
    return new THREE.Quaternion().setFromUnitVectors(axis, normal.normalize());
}

/**
 * 花冠/花枝簇片：相机水平右向量 × 世界向上 Y × 水平面向相机方向组成正交基，
 * 本地 +Y 永远是世界上方向（图集上沿朝上），+Z 水平朝向镜头；只叠小角度偏转。
 * 不再用 setFromUnitVectors(Z, toCam)：相机朝向一变，那种最小旋转会让卡片随机翻滚，
 * 导致树冠倒置/侧转、喇叭花倒长。
 */
function uprightCardQuaternion(
    zx: number, zz: number, r: () => number, pitch: number, yawAmp: number, rollAmp: number,
): THREE.Quaternion {
    const len = Math.hypot(zx, zz) || 1;
    const z = new THREE.Vector3(zx / len, 0, zz / len);
    const x = new THREE.Vector3().crossVectors(UP, z).normalize();
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, UP, z));
    // pitch>0：簇片顶部略向镜头前倾（喇叭花口仍朝天，只是更朝向镜头），俯仰/偏航/滚转都收在小角度。
    q.multiply(new THREE.Quaternion().setFromAxisAngle(X_AXIS, pitch + (r() - 0.5) * 0.12));
    q.multiply(new THREE.Quaternion().setFromAxisAngle(UP, (r() - 0.5) * yawAmp));
    q.multiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, (r() - 0.5) * rollAmp));
    return q;
}

/** 树冠簇片：默认面向开场相机；侧撑可绕 Y 转开一点，侧面才看得到叶面，依然竖直朝上不倒转。 */
function cardQuaternion(f: Frame, p: THREE.Vector3, r: () => number, yawBase = 0): THREE.Quaternion {
    const dx = f.cam.x - p.x, dz = f.cam.z - p.z;
    if (!yawBase) return uprightCardQuaternion(dx, dz, r, 0.04, 0.60, 0.26);
    const c = Math.cos(yawBase), s = Math.sin(yawBase);
    return uprightCardQuaternion(dx * c - dz * s, dx * s + dz * c, r, 0.04, 0.60, 0.26);
}

type BarkStyle = {
    /** 沿树干长度方向的纵向手绘深浅笔触强度。 */
    streaks?: number;
    /** 根部压暗强度与沿长度的作用范围。 */
    rootShade?: number;
    rootSpan?: number;
    /** 分叉起始一小段、朝月光一侧的薄亮边强度与范围。 */
    forkRim?: number;
    forkSpan?: number;
    /** 截面径向起伏，弱化圆管轮廓。 */
    lump?: number;
    /** 根部外扩量，打破直筒轮廓。 */
    flare?: number;
};

/** 细枝/树干合批：一根 TubeGeometry 的顶点量级，但按顶点写入月光边缘色。 */
class TubeBatch {
    private positions: number[] = [];
    private colors: number[] = [];
    private uvs: number[] = [];
    private indices: number[] = [];

    add(
        points: THREE.Vector3[], r0: number, r1: number, c0: RGB, c1: RGB, rim: number, steps: number, sides: number,
        style: BarkStyle = {},
    ) {
        if (points.length < 2) return;
        const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
        const p = new THREE.Vector3();
        const tangent = new THREE.Vector3();
        const n = new THREE.Vector3();
        const b = new THREE.Vector3();
        const radial = new THREE.Vector3();
        const base = this.positions.length / 3;
        const streaks = style.streaks ?? 0;
        const rootShade = style.rootShade ?? 0;
        const rootSpan = Math.max(0.02, style.rootSpan ?? 0.30);
        const forkRim = style.forkRim ?? 0;
        const forkSpan = Math.max(0.02, style.forkSpan ?? 0.26);
        const lump = style.lump ?? 0;
        const flare = style.flare ?? 0;
        const cols = sides + 1;
        // 环形 U 在周长上重复整数次；收口列与起始列同位置同色，靠 RepeatWrapping 闭合而不跨缝拉丝。
        const avgR = (r0 + r1) * 0.5;
        const uRepeat = Math.max(1, Math.round((TAU * avgR) / BARK_TILE_WIDTH));
        const uOffset = frac(points[0].x * 0.731 + points[0].z * 0.517 + points[0].y * 0.193 + r0 * 2.17);
        const vOffset = frac(points[0].y * 0.37 + points[0].x * 0.11 + points[0].z * 0.23 + r1 * 3.1);
        const prevT = new THREE.Vector3();
        const prevP = new THREE.Vector3();
        const axis = new THREE.Vector3();
        const q = new THREE.Quaternion();
        let arc = 0;
        for (let i = 0; i <= steps; i++) {
            const u = i / steps;
            curve.getPointAt(u, p);
            if (i > 0) arc += p.distanceTo(prevP);
            prevP.copy(p);
            curve.getTangentAt(u, tangent).normalize();
            if (i === 0) {
                const ref = Math.abs(tangent.y) > 0.9 ? X_AXIS : UP;
                n.crossVectors(tangent, ref).normalize();
                b.crossVectors(tangent, n).normalize();
            } else {
                // 截面标架沿切线做最小旋转传递，避免 |ty| 跨阈值时法线突跳、圆管被拧成方管。
                axis.crossVectors(prevT, tangent);
                const sinA = axis.length();
                if (sinA > 1e-6) {
                    axis.divideScalar(sinA);
                    q.setFromAxisAngle(axis, Math.atan2(sinA, prevT.dot(tangent)));
                    n.applyQuaternion(q);
                    b.applyQuaternion(q);
                }
                n.addScaledVector(tangent, -n.dot(tangent)).normalize();
                b.crossVectors(tangent, n).normalize();
            }
            prevT.copy(tangent);
            const radius = r0 + (r1 - r0) * u;
            const mix = u * u * (3 - 2 * u);
            // 根部暗色：根线以上一小段向暗紫收，越靠地面越深。
            const rootK = rootShade > 0 && u < rootSpan ? 1 - u / rootSpan : 0;
            const rootSq = rootK * rootK * rootShade;
            const flareK = flare > 0 && u < rootSpan ? flare * rootK * rootK : 0;
            // 分叉薄亮边：只在分叉起始的一小段、朝月光一侧收窄成细边，避免整根变亮。
            const forkK = forkRim > 0 && u < forkSpan ? 1 - u / forkSpan : 0;
            const v = vOffset + arc / BARK_TILE_HEIGHT;
            for (let j = 0; j <= sides; j++) {
                const a = (j / sides) * TAU;
                radial.copy(n).multiplyScalar(Math.cos(a)).addScaledVector(b, Math.sin(a));
                // 手绘纵向笔触：同一条母线沿长度缓慢起伏、相邻母线深浅错开，另叠少量细纹。
                const brush = Math.sin(a * 5 + u * 7) * 0.40 + Math.sin(a * 2 - u * 11 + 1.7) * 0.35
                    + Math.sin(a * 3 + u * 17 + 2.9) * 0.25;
                const grain = Math.sin(u * 23 + j * 2.1) * 0.25;
                const tone = 1 + streaks * (brush + grain);
                const rr = radius * (1 + flareK + lump * (Math.sin(a * 2 + u * 4) * 0.45
                    + Math.sin(a * 3 - u * 6 + 1.1) * 0.35 + Math.sin(a * 5 + u * 9 + 2.3) * 0.20));
                this.positions.push(
                    p.x + radial.x * rr,
                    p.y + radial.y * rr,
                    p.z + radial.z * rr,
                );
                this.uvs.push(uOffset + (j / sides) * uRepeat, v);
                const moon = Math.max(0, radial.dot(MOON_DIR));
                const edge = forkK * moon * moon * moon * forkRim;
                const warm = moon * rim;
                const cr = (c0[0] + (c1[0] - c0[0]) * mix) * tone;
                const cg = (c0[1] + (c1[1] - c0[1]) * mix) * tone;
                const cb = (c0[2] + (c1[2] - c0[2]) * mix) * tone;
                // 亮笔触与朝月受光面偏暖，暗沟/背光保留冷蓝灰；只加在已有顶点色上。
                const lift = Math.max(0, tone - 1), dip = Math.max(0, 1 - tone);
                this.colors.push(
                    Math.max(0, cr * (1 - rootSq * 0.78) + lift * 0.10 - dip * 0.02 + warm * LIT_WARM[0] + edge * EDGE_WARM[0]),
                    Math.max(0, cg * (1 - rootSq * 0.82) + lift * 0.07 - dip * 0.03 + warm * LIT_WARM[1] + edge * EDGE_WARM[1]),
                    Math.max(0, cb * (1 - rootSq * 0.64) + lift * 0.04 - dip * 0.04 + warm * LIT_WARM[2] + edge * EDGE_WARM[2]),
                );
            }
        }
        for (let i = 0; i < steps; i++) {
            for (let j = 0; j < sides; j++) {
                const a = base + i * cols + j;
                const b0 = a + 1;
                const c = base + (i + 1) * cols + j;
                const d = c + 1;
                this.indices.push(a, b0, c, b0, d, c);
            }
        }
    }

    build(): THREE.BufferGeometry {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
        g.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
        g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uvs, 2));
        g.setIndex(this.indices);
        g.computeVertexNormals();
        g.computeBoundingSphere();
        return g;
    }
}

/** 手绘树皮：sRGB、环绕重复、各向异性 4；只加工一次，加载失败不产生纹理。 */
export function prepareGardenBarkTexture(bark: THREE.Texture): THREE.Texture {
    bark.colorSpace = THREE.SRGBColorSpace;
    bark.wrapS = bark.wrapT = THREE.RepeatWrapping;
    bark.anisotropy = 4;
    bark.needsUpdate = true;
    return bark;
}

type GardenBarkLoader = {
    load(
        url: string,
        onLoad: (texture: THREE.Texture) => void,
        onProgress?: undefined,
        onError?: (err: unknown) => void,
    ): unknown;
};

type GardenBarkCache = {
    texture: THREE.Texture | null;
    loading: Promise<THREE.Texture | null> | null;
    refs: number;
    failed: boolean;
    releaseTimer: number | null;
};

const barkCache: GardenBarkCache = { texture: null, loading: null, refs: 0, failed: false, releaseTimer: null };

/**
 * 花园手绘树皮只下载一次：StrictMode「清理→再挂载」/画幅/阶段重建复用同一张；
 * 加载失败返回 null（本次挂载不反复请求），由顶点色回退，不阻塞图集与花园出场。
 */
export function retainGardenBarkTexture(loader?: GardenBarkLoader): Promise<THREE.Texture | null> {
    if (barkCache.releaseTimer !== null) {
        clearTimeout(barkCache.releaseTimer);
        barkCache.releaseTimer = null;
    }
    barkCache.refs++;
    if (barkCache.texture) return Promise.resolve(barkCache.texture);
    if (barkCache.failed) return Promise.resolve(null);
    if (!barkCache.loading) {
        barkCache.loading = new Promise<THREE.Texture | null>((resolve) => {
            let settled = false;
            const finish = (tex: THREE.Texture | null) => {
                if (settled) return;
                settled = true;
                barkCache.loading = null;
                if (!tex) {
                    barkCache.failed = barkCache.refs > 0;
                    console.warn('[moon-garden] 树皮纹理加载失败，保留顶点色：', GARDEN_BARK_URL);
                    resolve(null);
                    return;
                }
                if (barkCache.refs <= 0) {
                    tex.dispose();
                    resolve(null);
                    return;
                }
                try {
                    prepareGardenBarkTexture(tex);
                    tex.userData.gardenSharedBark = true;
                    barkCache.texture = tex;
                    resolve(tex);
                } catch (err) {
                    barkCache.failed = barkCache.refs > 0;
                    console.warn('[moon-garden] 树皮纹理处理失败，保留顶点色：', err);
                    tex.dispose();
                    resolve(null);
                }
            };
            try {
                const source = (loader ?? new THREE.TextureLoader()) as GardenBarkLoader;
                source.load(GARDEN_BARK_URL, (tex) => finish(tex), undefined, () => finish(null));
            } catch {
                finish(null);
            }
        });
    }
    return barkCache.loading;
}

/** 与 retainGardenBarkTexture 成对调用；引用归零后等一个宏任务释放，避开 StrictMode 清理/重挂同 tick。 */
export function releaseGardenBarkTexture(): void {
    if (barkCache.refs > 0) barkCache.refs--;
    if (barkCache.refs > 0) return;
    if (barkCache.releaseTimer !== null) clearTimeout(barkCache.releaseTimer);
    barkCache.releaseTimer = setTimeout(() => {
        barkCache.releaseTimer = null;
        if (barkCache.refs > 0) return;
        barkCache.texture?.dispose();
        barkCache.texture = null;
        barkCache.failed = false;
    }, 0);
}

/** 异步树皮到达后只替换树皮材质贴图；顶点色与 UV 已在几何上，不重建花园、不增加 draw。 */
export function applyGardenBark(group: THREE.Group, bark: THREE.Texture | null | undefined): boolean {
    const mesh = group.getObjectByName('garden-bark') as THREE.Mesh | undefined;
    const material = mesh?.material as THREE.MeshStandardMaterial | undefined;
    if (!mesh || !material?.isMeshStandardMaterial || !bark) return false;
    if (material.map === bark) return true;
    material.map = bark;
    material.needsUpdate = true;
    material.userData.bark = bark;
    return true;
}

const STAR_LIGHT_DIR = new THREE.Vector3(-0.42, 0.58, 0.70).normalize();
const STAR_CHAMPAGNE: RGB = [1.0, 0.88, 0.64];

/** 八芒星灯：保留原 8 角轮廓（外 1 / 内 0.26），厚度方向做中心凸起与小切面，香槟金顶点色分出明暗。 */
function makeStarGeometry(): THREE.BufferGeometry {
    const outer = 1, inner = 0.26, hubZ = 0.19, ridgeZ = 0.11, ridgeR = 0.58;
    const positions: number[] = [], colors: number[] = [];
    const tips: THREE.Vector3[] = [], valleys: THREE.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
        const ang = Math.PI / 2 + (i * Math.PI) / 4;
        tips.push(new THREE.Vector3(Math.cos(ang) * outer, Math.sin(ang) * outer, 0));
        const mid = ang + Math.PI / 8;
        valleys.push(new THREE.Vector3(Math.cos(mid) * inner, Math.sin(mid) * inner, 0));
    }
    const ab = new THREE.Vector3(), ac = new THREE.Vector3(), normal = new THREE.Vector3();
    let triIndex = 0;
    const pushTri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => {
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        normal.crossVectors(ab, ac).normalize();
        const lit = Math.abs(normal.dot(STAR_LIGHT_DIR));
        const facet = ((((triIndex * 13 + 7) % 11) / 10) - 0.5) * 0.16;
        const shade = Math.min(1.12, Math.max(0.46, 0.56 + 0.48 * lit + facet));
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        for (let i = 0; i < 3; i++) {
            colors.push(shade * STAR_CHAMPAGNE[0], shade * STAR_CHAMPAGNE[1], shade * STAR_CHAMPAGNE[2]);
        }
        triIndex++;
    };
    for (const side of [1, -1] as const) {
        const hub = new THREE.Vector3(0, 0, side * hubZ);
        const ridges = Array.from({ length: 8 }, (_, k) => {
            const ang = Math.PI / 2 + (k * Math.PI) / 4;
            return new THREE.Vector3(Math.cos(ang) * ridgeR, Math.sin(ang) * ridgeR, side * ridgeZ);
        });
        for (let k = 0; k < 8; k++) {
            const tip = tips[k], ridge = ridges[k];
            const prev = valleys[(k + 7) % 8], next = valleys[k];
            const faces: Array<[THREE.Vector3, THREE.Vector3, THREE.Vector3]> = [
                [tip, prev, ridge], [tip, ridge, next], [ridge, prev, hub], [ridge, hub, next],
            ];
            for (const [x, y, z] of faces) {
                if (side > 0) pushTri(x, y, z); else pushTri(x, z, y);
            }
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
}

function makeHaloTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
        const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
        grad.addColorStop(0, 'rgba(255,244,214,1)');
        grad.addColorStop(0.12, 'rgba(255,218,150,0.95)');
        grad.addColorStop(0.35, 'rgba(255,170,85,0.32)');
        grad.addColorStop(1, 'rgba(255,150,60,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 64, 64);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
}

function addInstances(
    group: THREE.Group, name: string, geo: THREE.BufferGeometry, mat: THREE.Material, items: Instance[],
) {
    if (!items.length) {
        geo.dispose();
        mat.dispose();
        return;
    }
    const mesh = new THREE.InstancedMesh(geo, mat, items.length);
    const m = new THREE.Matrix4();
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        m.compose(it.p, it.q, it.s);
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, it.c);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false;
    mesh.name = name;
    group.add(mesh);
}

/** 近景橙红喇叭花：顶点色 × 实例 tint 的双面基础材质，无贴图，不增加采样与批次。 */
function makeCorollaMaterial(): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: false,
        depthWrite: true,
    });
}

function addPoints(
    group: THREE.Group, name: string, texture: THREE.Texture, size: number, opacity: number, items: Instance[],
) {
    if (!items.length) return;
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(items.length * 3);
    const col = new Float32Array(items.length * 3);
    for (let i = 0; i < items.length; i++) {
        pos[i * 3] = items[i].p.x;
        pos[i * 3 + 1] = items[i].p.y;
        pos[i * 3 + 2] = items[i].p.z;
        col[i * 3] = items[i].c.r;
        col[i * 3 + 1] = items[i].c.g;
        col[i * 3 + 2] = items[i].c.b;
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = new THREE.PointsMaterial({
        map: texture,
        size,
        sizeAttenuation: true,
        vertexColors: true,
        transparent: true,
        opacity,
        depthWrite: false,
        alphaTest: 0.01,
        blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.name = name;
    group.add(points);
}

type TargetSpec = { t: number; nx: number; ny: number; drop: number; size: number };

export type GardenBuildOptions = {
    /** 已按 sRGB 载入的 garden-v3.png 图集。 */
    texture: THREE.Texture;
    /** 可选：已按 prepareGardenBarkTexture 加工的手绘树皮；缺省/失败时保留顶点色。 */
    bark?: THREE.Texture | null;
    /** 宴会/合影阶段隐藏主位正前方（约 x=-2）的树和花丛，避免挡人就座人物及金拱。 */
    hideForeground?: boolean;
    /** 是否生成人工挂灯/吊绳/光晕。缺省 false：开场只保留自然树花与任务物。 */
    showLanterns?: boolean;
};

export function buildMoonGarden(aspect: number, fov: number, opts: GardenBuildOptions): THREE.Group {
    const frame = makeFrame(aspect, fov);
    const rnd = mulberry32(0x5eedc0de);
    const group = new THREE.Group();
    group.name = 'moon-garden';

    const bark = new TubeBatch();
    const cards: Record<PetalKind, Instance[]> = { rose: [], silver: [], wisteria: [], ground: [] };
    const stars: Instance[] = [];
    const cords: Instance[] = [];
    const halos: Instance[] = [];
    const motes: Instance[] = [];
    const clusters: Array<{ c: THREE.Vector3; r: number }> = [];
    const treeColliders: DecorCollider[] = [];

    const towardsCam = (p: THREE.Vector3, d: number) => p.clone().addScaledVector(
        new THREE.Vector3().subVectors(frame.cam, p).normalize(), d);

    /** 一层簇片：沿镜头方向前后错开，sizeK 决定轮廓大小。 */
    const addCardLayer = (
        center: THREE.Vector3, radius: number, kind: PetalKind, count: number, sizeK: number, spread: number,
        shade = 1, yawBase = 0,
    ) => {
        const list = cards[kind];
        for (let i = 0; i < count; i++) {
            const p = scatterPoint(center, radius * spread, rnd);
            if (!visibleAtFrame(frame, p, 1.0)) continue;
            const w = radius * sizeK * (0.85 + rnd() * 0.42);
            list.push({
                p,
                q: cardQuaternion(frame, p, rnd, yawBase),
                s: new THREE.Vector3(w, w * (0.92 + rnd() * 0.2), w),
                c: tintColor(rnd, shade),
            });
        }
    };

    /** 一个树冠花簇 = 蓝色伞冠背层 + 主层 + 小片前层；中央窗口仍由 visibleAtFrame 守住。 */
    const addCluster = (center: THREE.Vector3, radius: number, kind: 'rose' | 'wisteria', support = false) => {
        clusters.push({ c: center.clone(), r: radius });
        const tw = radius / 0.55;
        if (support) {
            // 侧撑与主体同图集色，背层只用实例色加深；部分簇片绕 Y 转开，侧看有叶面而不是切开的薄片。
            const turn = (rnd() < 0.5 ? -1 : 1) * (0.60 + rnd() * 0.25);
            addCardLayer(towardsCam(center, -radius * 0.18), radius * 0.90, kind,
                Math.max(3, Math.round(6 * tw)), 1.18, 0.78, 0.72, turn);
            addCardLayer(towardsCam(center, 0), radius, kind,
                Math.max(4, Math.round(9 * tw)), 1.05, 0.72, 0.88, 0);
            addCardLayer(towardsCam(center, radius * 0.16), radius * 0.70, kind,
                Math.max(2, Math.round(4 * tw)), 0.80, 0.50, 1.0, -turn * 0.6);
            return;
        }
        addCardLayer(towardsCam(center, -radius * 0.34), radius, 'silver', Math.round(11 * tw), 1.35, 0.95);
        addCardLayer(towardsCam(center, 0), radius, kind, Math.round(12 * tw), 1.15, 0.80);
        addCardLayer(towardsCam(center, radius * 0.26), radius * 0.78, kind, Math.round(7 * tw), 0.82, 0.55);
    };

    const addTree = (
        rootXZ: [number, number], targets: THREE.Vector3[], sideSign: number, kind: 'rose' | 'wisteria',
    ) => {
        const ground = worldHeightCPU(rootXZ[0], rootXZ[1]);
        const root = new THREE.Vector3(rootXZ[0], ground - 0.08, rootXZ[1]);
        // 碰撞按本画幅实际算出的树根位置登记；树被 hideForeground 跳过时不会登记。
        treeColliders.push({
            x: rootXZ[0], z: rootXZ[1], r: GARDEN_TRUNK_RADIUS,
            y: ground - 0.08, h: GARDEN_TRUNK_HEIGHT,
        });
        const [inner, outer, low, top] = targets;
        const crown = new THREE.Vector3().add(inner).add(outer).add(low).add(top).multiplyScalar(0.25);
        const dir = new THREE.Vector3(crown.x - root.x, 0, crown.z - root.z);
        const len = dir.length() || 1;
        dir.divideScalar(len);
        const side = new THREE.Vector3(-dir.z, 0, dir.x);
        const at = (t: number, off: number, y: number) => new THREE.Vector3(
            root.x + dir.x * len * t + side.x * off * sideSign,
            y,
            root.z + dir.z * len * t + side.z * off * sideSign,
        );
        // 宽直浅灰蓝树干：保留根位与树顶 target，旧 S 摆幅压到 15%，中下段只留轻微自然偏心。
        const swayK = 0.15;
        const trunkPts = [
            root,
            at(0.10, 0.30 * swayK, ground + 0.55),
            at(0.32, -0.24 * swayK, ground + (crown.y - ground) * 0.30),
            at(0.56, 0.16 * swayK, ground + (crown.y - ground) * 0.58),
            at(0.80, -0.10 * swayK, ground + (crown.y - ground) * 0.82),
            at(0.98, 0.12 * swayK, top.y),
        ];
        // 月蓝冷灰底、根部略扩压暗不发黑，受光面与纵向笔触带暖，乘手绘树皮后仍保持灰度层次。
        bark.add(trunkPts, 0.255, 0.10, [0.210, 0.240, 0.360], [0.400, 0.450, 0.620], 0.52, 18, 14, {
            streaks: 0.44, rootShade: 0.32, rootSpan: 0.22, lump: 0.12, flare: 0.44,
        });
        const trunkCurve = new THREE.CatmullRomCurve3(trunkPts, false, 'centripetal');
        const camFlat = new THREE.Vector3(frame.cam.x - crown.x, 0, frame.cam.z - crown.z);
        if (camFlat.lengthSq() < 1e-8) camFlat.set(0, 0, 1); else camFlat.normalize();
        const starts = [0.86, 0.72, 0.58, 0.95];
        const radii = [0.075, 0.08, 0.07, 0.065];
        targets.forEach((target, i) => {
            const start = trunkCurve.getPointAt(starts[i]);
            const to = target.clone().sub(start);
            const sway = (i % 2 === 0 ? -0.3 : 0.26) * sideSign;
            const m1 = start.clone().addScaledVector(to, 0.33).addScaledVector(side, sway).addScaledVector(UP, 0.22);
            const m2 = start.clone().addScaledVector(to, 0.70).addScaledVector(side, -sway * 0.8).addScaledVector(UP, 0.12);
            const branch = new THREE.CatmullRomCurve3([start, m1, m2, target], false, 'centripetal');
            bark.add([start, m1, m2, target], radii[i], 0.022, [0.16, 0.18, 0.28], [0.36, 0.40, 0.54], 0.48, 10, 7, {
                streaks: 0.30, forkRim: 0.56, forkSpan: 0.28, lump: 0.08,
            });
            const t1 = start.clone().lerp(target, 0.62);
            const e1 = t1.clone().addScaledVector(side, 0.32 * sideSign * (i % 2 ? 1 : -1))
                .addScaledVector(UP, i === 2 ? -0.1 : 0.22).addScaledVector(to.clone().normalize(), 0.25);
            bark.add([t1, t1.clone().lerp(e1, 0.5).addScaledVector(side, 0.12 * sideSign).addScaledVector(UP, 0.1), e1],
                0.026, 0.006, [0.16, 0.17, 0.26], [0.38, 0.41, 0.53], 0.32, 5, 5, {
                    streaks: 0.20, forkRim: 0.44, forkSpan: 0.30,
                });
            const t2 = start.clone().lerp(target, 0.78);
            const e2 = t2.clone().addScaledVector(side, -0.26 * sideSign).addScaledVector(UP, 0.12);
            bark.add([t2, t2.clone().lerp(e2, 0.55).addScaledVector(UP, 0.06), e2],
                0.022, 0.005, [0.16, 0.17, 0.26], [0.38, 0.41, 0.53], 0.32, 4, 5, {
                    streaks: 0.20, forkRim: 0.44, forkSpan: 0.30,
                });
            const flip = i % 2 === 0 ? -1 : 1;
            const cTip = branch.getPointAt(1);
            const cMid = branch.getPointAt(0.68);
            const cLow = branch.getPointAt(0.42);
            // 主体三团仍在原枝位，开场构图不动；中央窗口仍由 visibleAtFrame 守住。
            addCluster(cTip, 0.72, kind);
            addCluster(cMid, 0.52, kind);
            addCluster(cLow, 0.36, kind);
            // 侧撑：同图集色、小半径，放到主叶团背向开场相机的一侧并略偏，正面被主体遮住，侧看有进深。
            const behind = 0.42 + (i % 2) * 0.10;
            const supportMid = cMid.clone()
                .addScaledVector(camFlat, -behind)
                .addScaledVector(side, 0.30 * flip * sideSign)
                .addScaledVector(UP, i === 2 ? -0.12 : 0.12);
            const supportLow = cLow.clone()
                .addScaledVector(camFlat, -(behind + 0.08))
                .addScaledVector(side, -0.26 * flip * sideSign)
                .addScaledVector(UP, i === 2 ? 0.10 : -0.04);
            const perches = [
                { from: cMid, to: supportMid, r: 0.024 },
                { from: cLow, to: supportLow, r: 0.022 },
            ];
            for (const perch of perches) {
                bark.add([perch.from, perch.from.clone().lerp(perch.to, 0.5).addScaledVector(UP, 0.10), perch.to],
                    perch.r, 0.007, [0.16, 0.17, 0.26], [0.37, 0.40, 0.51], 0.48, 5, 5, {
                        streaks: 0.22, forkRim: 0.40, forkSpan: 0.26,
                    });
            }
            addCluster(supportMid, 0.30, kind, true);
            addCluster(supportLow, 0.24, kind, true);
        });
    };

    const safeRoot = (p: THREE.Vector3, sideSign: number): [number, number] => {
        let x = p.x;
        const z = p.z;
        const dz = z - (-6.61);
        if (Math.hypot(x, dz) < 4.35) {
            const need = Math.sqrt(Math.max(0, 4.35 * 4.35 - dz * dz));
            x = sideSign * need;
        }
        return [x, z];
    };

    const leftSpecs: TargetSpec[] = frame.portrait ? [
        { t: 4.6, nx: -0.62, ny: 0.80, drop: 0.25, size: 0.064 },
        { t: 4.9, nx: -0.94, ny: 0.74, drop: 0.24, size: 0.060 },
        { t: 4.9, nx: -0.90, ny: 0.46, drop: 0.19, size: 0.056 },
        { t: 4.4, nx: -0.78, ny: 0.94, drop: 0.24, size: 0.060 },
        { t: 5.3, nx: -0.68, ny: 0.58, drop: 0.18, size: 0.044 },
    ] : [
        { t: 6.2, nx: -0.60, ny: 0.84, drop: 0.25, size: 0.078 },
        { t: 6.6, nx: -0.94, ny: 0.76, drop: 0.25, size: 0.072 },
        { t: 6.5, nx: -0.90, ny: 0.48, drop: 0.20, size: 0.066 },
        { t: 6.0, nx: -0.78, ny: 0.96, drop: 0.26, size: 0.070 },
        { t: 7.3, nx: -0.70, ny: 0.60, drop: 0.20, size: 0.050 },
    ];
    const rightSpecs: TargetSpec[] = frame.portrait ? [
        { t: 4.8, nx: 0.62, ny: 0.80, drop: 0.25, size: 0.060 },
        { t: 5.0, nx: 0.95, ny: 0.74, drop: 0.24, size: 0.056 },
        { t: 4.9, nx: 0.90, ny: 0.46, drop: 0.19, size: 0.052 },
        { t: 4.6, nx: 0.80, ny: 0.94, drop: 0.24, size: 0.058 },
        { t: 5.4, nx: 0.70, ny: 0.58, drop: 0.18, size: 0.042 },
    ] : [
        { t: 6.6, nx: 0.62, ny: 0.82, drop: 0.25, size: 0.074 },
        { t: 6.8, nx: 0.96, ny: 0.74, drop: 0.25, size: 0.068 },
        { t: 6.6, nx: 0.90, ny: 0.47, drop: 0.20, size: 0.064 },
        { t: 6.2, nx: 0.80, ny: 0.95, drop: 0.26, size: 0.066 },
        { t: 7.6, nx: 0.72, ny: 0.60, drop: 0.20, size: 0.048 },
    ];

    const leftTargets = leftSpecs.slice(0, 4).map((s) => screenPoint(frame, s.t, s.nx, s.ny));
    const rightTargets = rightSpecs.slice(0, 4).map((s) => screenPoint(frame, s.t, s.nx, s.ny));
    const leftRoot = safeRoot(screenPoint(frame, frame.portrait ? 2.2 : 5.4, -0.98, -0.3), -1);
    const rightRoot = safeRoot(screenPoint(frame, frame.portrait ? 3.0 : 8.2, 0.98, -0.3), 1);

    /* 真实画面左右和计算相反：nx>0 落在真实左边。真实左树用青绿伞冠，真实右树用蓝冠+垂枝白铃。 */
    const hideForeground = opts.hideForeground === true;
    /* 主位正前方约 x=-2 的树和花丛（两侧近景树+灌木）在宴会/合影阶段整体不生成，桌边已有专属布景。 */
    if (!hideForeground) {
        addTree(leftRoot, leftTargets, -1, 'wisteria');
        addTree(rightRoot, rightTargets, 1, 'rose');
    }

    /* 近景花丛：只占左右下角，但每角分成 3~5 丛错落的主花——画角内外与前后距离都拉开，
       高花抬到 0.6~0.84m 高过草面，矮花与深青叶填缝；中央留空由 visibleAtFrame 守住。 */
    const addShrub = (sideSign: number, baseNdcX: number, t: number) => {
        const p = screenPoint(frame, t, baseNdcX, -0.7);
        const ground = worldHeightCPU(p.x, p.z);
        const lateral = new THREE.Vector3(frame.rx, 0, frame.rz).multiplyScalar(sideSign);
        const forward = new THREE.Vector3(frame.fx, 0, frame.fz);
        // 竖屏按水平视场收小簇片、铺开距离与深度间隔，避免窄画幅里放大出框或侵入中央留空。
        const k = Math.min(1, frame.tanH / frame.tanV);
        const sizeK = frame.portrait ? k : 1;
        // lateral 正方向朝画外；先整体向画内挪一点，再在两侧铺开花序。
        const anchor = new THREE.Vector3(p.x, ground, p.z).addScaledVector(lateral, -0.18 * k);
        // 同一丛所有簇片共用一个水平面向相机的方向（互相平行），按前后深度错开避免穿插。
        const zx = frame.cam.x - anchor.x, zz = frame.cam.z - anchor.z;
        // 本丛独立随机流：增删花叶不改变灯笼/光尘既有的随机序列。
        const sr = mulberry32(sideSign < 0 ? 0x0f10c3 : 0x0f10c4);

        // 深青叶片：几片分列主花前后、大小与朝向错开，做橙红喇叭花的背衬；不铺蓝色伞冠（避免地面发光蓝球）。
        const leaves = frame.portrait
            ? [{ out: 0.00, d: 0.00, w: 0.42 }, { out: 0.08, d: 0.26, w: 0.36 }, { out: 0.15, d: 0.10, w: 0.46 }]
            : [{ out: -0.02, d: 0.00, w: 0.48 }, { out: 0.06, d: 0.28, w: 0.38 },
                { out: 0.12, d: 0.05, w: 0.42 }, { out: 0.18, d: 0.48, w: 0.34 }];
        for (const leaf of leaves) {
            const lp = screenPoint(frame, t + leaf.d * k, baseNdcX + sideSign * leaf.out, -0.7);
            const w = leaf.w * sizeK;
            const pos = new THREE.Vector3(lp.x, 0, lp.z);
            const hw = w * 0.5;
            const gy = Math.max(
                worldHeightCPU(pos.x - lateral.x * hw, pos.z - lateral.z * hw),
                worldHeightCPU(pos.x, pos.z),
                worldHeightCPU(pos.x + lateral.x * hw, pos.z + lateral.z * hw),
            );
            pos.y = gy + w * 0.5 - 0.035;
            if (!visibleAtFrame(frame, pos, 1.0)) continue;
            const shade = 0.82 + sr() * 0.28;
            cards.rose.push({
                p: pos,
                q: uprightCardQuaternion(zx, zz, sr, 0.02 + sr() * 0.06, 0.62, 0.30),
                s: new THREE.Vector3(w, w * (0.94 + sr() * 0.10), w),
                c: new THREE.Color().setRGB(0.38 * shade, 0.60 * shade, 0.68 * shade),
            });
        }

        // 橙红喇叭花：三维花株根在局部 y=-0.5，按自身宽度取地面高度并略沉 2.5cm，根线落地不悬空。
        const addBloom = (cx: number, cz: number, h: number, pitch: number, yaw: number, roll: number) => {
            const f = 0.94 + sr() * 0.12;
            const w = h / (0.93 * f);
            const pos = new THREE.Vector3(cx, 0, cz);
            const hw = w * 0.5;
            const gy = Math.max(
                worldHeightCPU(cx, cz),
                worldHeightCPU(cx - lateral.x * hw, cz - lateral.z * hw),
                worldHeightCPU(cx + lateral.x * hw, cz + lateral.z * hw),
            );
            pos.y = gy + h * 0.5 - 0.025;
            if (!visibleAtFrame(frame, pos, 1.0)) return;
            cards.ground.push({
                p: pos,
                q: uprightCardQuaternion(zx, zz, sr, pitch, yaw, roll),
                s: new THREE.Vector3(w, h, w),
                c: tintColor(sr),
            });
        };

        // 主花丛：横屏 5 丛、竖屏 3 丛，每丛 1~2 朵高花（桌面 0.60~0.84m，高过约 0.43m 的草面）加最多 1 朵矮花填缝。
        // 丛距、前后与高低都不等距，避免在画角排成一排等大花口。
        const clumps = frame.portrait
            ? [
                { out: -0.025, d: 0.04, h: 0.80, wide: 1 },
                { out: 0.035, d: 0.34, h: 0.66, wide: 2 },
                { out: 0.11, d: 0.12, h: 0.74, wide: 1 },
            ]
            : [
                { out: -0.025, d: 0.04, h: 0.82, wide: 2 },
                { out: 0.02, d: 0.44, h: 0.64, wide: 1 },
                { out: 0.065, d: 0.12, h: 0.74, wide: 2 },
                { out: 0.145, d: 0.30, h: 0.84, wide: 1 },
                { out: 0.20, d: 0.02, h: 0.66, wide: 1 },
            ];
        for (const clump of clumps) {
            const cp = screenPoint(frame, t + clump.d * k, baseNdcX + sideSign * clump.out, -0.7);
            for (let j = 0; j < clump.wide; j++) {
                const lat = ((j - (clump.wide - 1) / 2) * (0.20 + sr() * 0.10) + (sr() - 0.5) * 0.06) * sizeK;
                const dd = (sr() - 0.5) * 0.28 * k;
                // 主花高度夹在 0.60~0.84m（竖屏随 sizeK 缩放），整体高过草面。
                const hh = Math.max(0.60, Math.min(0.84,
                    clump.h * (j === 0 ? 1 : 0.88 + sr() * 0.14) * (0.94 + sr() * 0.12))) * sizeK;
                addBloom(cp.x + lateral.x * lat + forward.x * dd, cp.z + lateral.z * lat + forward.z * dd,
                    hh, sr() * 0.035, 1.15, 0.14);
            }
            // 矮花：每丛最多一朵（高度 0.32~0.50m）；多余名额仍消耗同样的随机数但不 push，
            // 随机序列与主花/背景位置不变，只减少最终 push，让青叶显露。
            const fillers = 1 + Math.floor(sr() * 2);
            for (let j = 0; j < fillers; j++) {
                const lat = ((sr() < 0.5 ? -1 : 1) * (0.24 + sr() * 0.18) + (sr() - 0.5) * 0.12) * sizeK;
                const dd = (0.10 + sr() * 0.36) * k;
                const hh = (0.32 + sr() * 0.18) * sizeK;
                const pitch = sr() * 0.035;
                if (j > 0) continue;
                addBloom(cp.x + lateral.x * lat + forward.x * dd, cp.z + lateral.z * lat + forward.z * dd,
                    hh, pitch, 1.15, 0.16);
            }
        }
    };
    if (!hideForeground) {
        addShrub(-1, frame.portrait ? -0.84 : -0.66, frame.portrait ? 3.1 : 4.2);
        addShrub(1, frame.portrait ? 0.84 : 0.66, frame.portrait ? 3.1 : 4.4);
    }

    const addLanterns = (specs: TargetSpec[]) => {
        for (const s of specs) {
            const top = screenPoint(frame, s.t, s.nx, s.ny);
            const star = screenPoint(frame, s.t, s.nx, s.ny - s.drop);
            const toCam = frame.cam.clone().sub(star).normalize();
            const q = faceQuaternion(Z_AXIS, toCam);
            q.multiply(new THREE.Quaternion().setFromAxisAngle(Z_AXIS, (rnd() - 0.5) * 0.5));
            const scale = new THREE.Vector3(s.size, s.size, s.size);
            const gold = new THREE.Color('#ffe2ae').multiplyScalar(0.92 + rnd() * 0.16);
            stars.push({ p: star, q, s: scale, c: gold });
            stars.push({
                p: star, q: q.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI / 2)),
                s: scale.clone().multiplyScalar(0.9), c: gold,
            });
            halos.push({ p: star.clone(), q: new THREE.Quaternion(), s: new THREE.Vector3(1, 1, 1), c: new THREE.Color().setRGB(1.8, 1.24, 0.62) });

            const cordBottom = star.clone().add(new THREE.Vector3(0, s.size * 0.85, 0));
            const dir = cordBottom.clone().sub(top);
            const length = dir.length();
            const cordPos = top.clone().addScaledVector(dir, 0.5);
            const qCord = faceQuaternion(UP, dir.normalize());
            cords.push({
                p: cordPos, q: qCord,
                s: new THREE.Vector3(0.0052, length, 0.0052),
                c: new THREE.Color(1, 1, 1),
            });
        }
    };
    // 人工挂灯/吊绳/光晕属于宴会装饰：开场与委托阶段不生成（缺省关闭）。
    if (opts.showLanterns === true && !hideForeground) {
        addLanterns(leftSpecs);
        addLanterns(rightSpecs);
    }

    for (const c of clusters) {
        for (let i = 0; i < 4; i++) {
            const p = scatterPoint(c.c, c.r * 1.15, rnd);
            if (!visibleAtFrame(frame, p, 1.2)) continue;
            const tint = rnd();
            const color = tint < 0.5
                ? new THREE.Color().setRGB(1.5, 1.08, 0.6)
                : tint < 0.78
                    ? new THREE.Color().setRGB(1.35, 0.72, 0.82)
                    : new THREE.Color().setRGB(0.72, 0.82, 1.35);
            motes.push({ p, q: new THREE.Quaternion(), s: new THREE.Vector3(1, 1, 1), c: color.multiplyScalar(0.75 + rnd() * 0.4) });
        }
    }

    const barkMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: opts.bark ?? null,
        roughness: 0.92,
        metalness: 0,
        emissive: 0x141322,
        emissiveIntensity: 0.30,
    });
    barkMat.name = opts.bark ? '月夜花园树皮（手绘贴图 + 顶点色）' : '月夜花园树皮（顶点色回退）';
    if (opts.bark) barkMat.userData.bark = opts.bark;
    const barkMesh = new THREE.Mesh(bark.build(), barkMat);
    barkMesh.name = 'garden-bark';
    group.add(barkMesh);

    // 手绘贴图簇片：sRGB 原色自然发亮，alphaTest 裁边（不透明混排），实例颜色做轻微随机。
    for (const kind of ['rose', 'silver', 'wisteria'] as const) {
        addInstances(group, `garden-cards-${kind}`, makePetalCardGeometry(kind), makePetalMaterial(opts.texture), cards[kind]);
    }
    // 近景地面花丛改用原创低面三维喇叭花（同一批次名/实例矩阵/实例色/裁剪与释放流程）。
    addInstances(group, 'garden-cards-ground', makeCorollaGeometry(), makeCorollaMaterial(), cards.ground);

    // 切面明暗已烘进顶点色：基础材质不被统一自发光压平，香槟金受光/背光面稳定可读且开销更低。
    const starMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        vertexColors: true,
        side: THREE.DoubleSide,
    });
    addInstances(group, 'garden-star-lanterns', makeStarGeometry(), starMat, stars);

    const cordMat = new THREE.MeshStandardMaterial({
        color: 0xe7c07f,
        roughness: 0.35,
        metalness: 0.8,
        emissive: 0x6b4418,
        emissiveIntensity: 0.5,
    });
    addInstances(group, 'garden-lantern-cords', new THREE.CylinderGeometry(1, 1, 1, 5, 1, true), cordMat, cords);

    const haloTexture = makeHaloTexture();
    addPoints(group, 'garden-lantern-halos', haloTexture, 0.34, 0.82, halos);
    addPoints(group, 'garden-dust', haloTexture, 0.06, 0.9, motes);

    group.userData.garden = {
        cards: cards.rose.length + cards.silver.length + cards.wisteria.length + cards.ground.length,
        stars: halos.length,
        clusters: clusters.length,
        frame,
        colliders: treeColliders,
    };
    if (treeColliders.length) {
        group.userData.releaseDecorColliders = registerDecorColliders(group, treeColliders);
    }
    return group;
}

/** 立即注销这组花园的树干碰撞（组件清理时先调；dispose 里也会幂等再调）。 */
export function releaseGardenColliders(group: THREE.Group): void {
    const release = group.userData.releaseDecorColliders as (() => void) | undefined;
    if (release) release();
    delete group.userData.releaseDecorColliders;
}

/** 只释放本组件自建的几何/材质/贴图；InstancedMesh 的实例缓冲也一并释放。 */
export function disposeMoonGarden(group: THREE.Group) {
    releaseGardenColliders(group);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
        if (mesh.geometry) geometries.add(mesh.geometry);
        const material = mesh.material;
        if (!material) return;
        for (const mat of Array.isArray(material) ? material : [material]) {
            materials.add(mat);
            for (const value of Object.values(mat)) {
                const tex = value as THREE.Texture | null;
                if (tex?.isTexture && !tex.userData?.gardenSharedBark) textures.add(tex);
            }
        }
    });
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    for (const geometry of geometries) geometry.dispose();
    group.clear();
}
