/**
 * 会场树环的青蓝伞冠：garden-v3.png 透明图集，两个 InstancedMesh 合批。
 * 冠片只加在原树上方，原树干/树叶不动；图集缺失时调用方保留原树。
 * 冠宽/冠顶都收在树高附近，避免向铁路方向多长出一截。
 */
import * as THREE from 'three/webgpu';
import { hash01 } from '../../core/venueRing';

export const RING_CANOPY_ATLAS = '/art/garden-v3.png';

export interface RingTree {
    /** 树根世界坐标（会场 group 局部坐标，与世界坐标一致） */
    x: number;
    z: number;
    /** 树高（米） */
    h: number;
    /** 原树包围盒顶（米） */
    top: number;
    /** 原树包围盒最大水平跨度（米） */
    width: number;
    asset: string;
}

/** TextureLoader 默认 flipY=true：图集上排（伞冠）是 v=0.55~0.99。 */
const UV = {
    cyan: [0.007, 0.493],
    blue: [0.507, 0.993],
} as const;
const V0 = 0.55;
const V1 = 0.99;
/** 宽冠片的高宽比：横向宽松、饱满。 */
const CARD_H = 0.58;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

interface CanopyCard {
    x: number;
    y: number;
    z: number;
    w: number;
    h: number;
    yaw: number;
    roll: number;
    bow: number;
    cup: number;
    tone: readonly [number, number, number];
}

/**
 * 每个合批实例本身是一簇立体冠：
 * 主冠朝内、背冠向后包、左右副冠各以约 ±68~73° 侧撑，顶部再压一片偏置小冠。
 * 侧副冠的宽度主要落在径向，侧看才有体积；中心略向场内收，避免朝铁路一侧多长。
 */
const CARDS: readonly CanopyCard[] = [
    { x: 0.00, y: 0.000, z: 0.015, w: 1.00, h: 1.00, yaw: 0.00, roll: 0.00, bow: 0.100, cup: 0.030, tone: [1.00, 1.00, 1.00] },
    { x: 0.015, y: 0.035, z: -0.105, w: 0.86, h: 0.78, yaw: Math.PI, roll: 0.06, bow: 0.075, cup: 0.025, tone: [0.86, 0.90, 0.94] },
    { x: 0.20, y: -0.015, z: 0.090, w: 0.60, h: 0.82, yaw: 1.28, roll: -0.09, bow: 0.110, cup: 0.030, tone: [0.93, 0.95, 0.98] },
    { x: -0.20, y: 0.025, z: 0.070, w: 0.58, h: 0.76, yaw: -1.18, roll: 0.10, bow: 0.100, cup: 0.030, tone: [0.88, 0.92, 0.96] },
    { x: -0.07, y: 0.150, z: 0.045, w: 0.58, h: 0.60, yaw: 0.58, roll: -0.10, bow: 0.065, cup: 0.020, tone: [1.03, 1.02, 0.99] },
];

/** 冷灰蓝暗底 → 中性中段 → 银青上缘点光；只作用在顶点色，不改贴图和合批。 */
const SHADE_STOPS: readonly (readonly [number, number, number])[] = [
    [0.56, 0.64, 0.74],
    [0.68, 0.75, 0.83],
    [0.84, 0.88, 0.92],
    [0.97, 0.98, 0.97],
    [1.11, 1.08, 0.99],
];

/** 蓝冠单独走一套银蓝梯度：下缘偏靛蓝但保住亮度，顶缘加强月光，避免发黑。 */
const BLUE_SHADE_STOPS: readonly (readonly [number, number, number])[] = [
    [0.58, 0.66, 0.90],
    [0.68, 0.74, 0.88],
    [0.84, 0.88, 0.93],
    [1.00, 1.03, 1.05],
    [1.10, 1.15, 1.24],
];

function shadeAt(
    fy: number,
    stops: readonly (readonly [number, number, number])[] = SHADE_STOPS,
): readonly [number, number, number] {
    const t = fy * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.max(0, Math.floor(t)));
    const f = t - i;
    const a = stops[i], b = stops[i + 1];
    return [
        a[0] + (b[0] - a[0]) * f,
        a[1] + (b[1] - a[1]) * f,
        a[2] + (b[2] - a[2]) * f,
    ];
}

/**
 * 青冠下垂白铃：garden-v3.png 左下小簇（x≈1~47%，y≈48~89%）。
 * 顶端（v1）是枝根，埋进侧下部冠片；底端（v0）是垂下来的白铃叶梢。
 */
const HANG_UV = { u0: 0.015, u1: 0.475, v0: 0.115, v1: 0.515 } as const;
/** 两片错开的垂枝只挂在青冠的右前侧下部，不绕圈挂满。 */
const HANG_CARDS: readonly {
    x: number; y: number; z: number;
    w: number; len: number;
    yaw: number; roll: number;
    lean: number; curl: number;
    bow: number; cup: number;
}[] = [
    { x: 0.315, y: -0.270, z: 0.150, w: 0.250, len: 0.285, yaw: 0.38, roll: 0.16, lean: 0.060, curl: 0.040, bow: 0.075, cup: 0.020 },
    { x: 0.235, y: -0.240, z: 0.190, w: 0.200, len: 0.250, yaw: -0.72, roll: -0.12, lean: 0.035, curl: -0.045, bow: 0.060, cup: 0.018 },
];
/** 埋入端水绿阴影 → 下垂梢略暖的叶缘/铃尖高光，峰值留给图集本身的米白铃。 */
function hangShadeAt(t: number): readonly [number, number, number] {
    const a: readonly [number, number, number] = [0.66, 0.82, 0.80];
    const b: readonly [number, number, number] = [1.04, 0.98, 0.86];
    const c: readonly [number, number, number] = [1.26, 1.14, 0.98];
    if (t < 0.55) {
        const f = t / 0.55;
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
    }
    const f = (t - 0.55) / 0.45;
    return [b[0] + (c[0] - b[0]) * f, b[1] + (c[1] - b[1]) * f, b[2] + (c[2] - b[2]) * f];
}

export async function loadRingCanopyTexture(): Promise<THREE.Texture> {
    const tex = await new THREE.TextureLoader().loadAsync(RING_CANOPY_ATLAS);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return tex;
}

function crownGeometry(u0: number, u1: number, blue: boolean): THREE.BufferGeometry {
    const positions: number[] = [], uvs: number[] = [], colors: number[] = [], indices: number[] = [];
    const stops = blue ? BLUE_SHADE_STOPS : SHADE_STOPS;
    for (let ci = 0; ci < CARDS.length; ci++) {
        const card = CARDS[ci];
        // 青冠把次要背片降为 4x3 网格（省 36 三角），刚好换给两片 3x3 垂枝。
        const lowBack = !blue && ci === 1;
        const cols = lowBack ? 4 : 6, rows = lowBack ? 3 : 5;
        const base = positions.length / 3;
        const sy = Math.sin(card.yaw), cyaw = Math.cos(card.yaw);
        const sr = Math.sin(card.roll), cr = Math.cos(card.roll);
        for (let j = 0; j <= rows; j++) {
            const fy = j / rows, cy = fy * 2 - 1;
            const shade = shadeAt(fy, stops);
            for (let i = 0; i <= cols; i++) {
                const fx = i / cols, cx = fx * 2 - 1;
                // 横向拱弧 + 上下微卷；翘起的上缘只由弧面托起，不做单片尖角。
                const lx = cx * card.w * 0.5;
                const ly = cy * card.h * 0.5;
                const lz = card.bow * (1 - cx * cx) - card.cup * cy * cy;
                // 先绕自身中心滚转，再绕 Y 偏航；最后叠加整片偏心位移。
                const rx = lx * cr - ly * sr;
                const ry = lx * sr + ly * cr;
                const wx = rx * cyaw + lz * sy;
                const wz = -rx * sy + lz * cyaw;
                positions.push(wx + card.x, ry + card.y, wz + card.z);
                uvs.push(u0 + (u1 - u0) * fx, V0 + (V1 - V0) * fy);
                const edge = 1 - 0.05 * cx * cx;
                colors.push(
                    shade[0] * card.tone[0] * edge,
                    shade[1] * card.tone[1] * edge,
                    shade[2] * card.tone[2] * edge,
                );
            }
        }
        for (let j = 0; j < rows; j++) {
            for (let i = 0; i < cols; i++) {
                const a = base + j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
                indices.push(a, b, c, b, d, c);
            }
        }
    }
    if (!blue) {
        const hc = 3, hr = 3;
        for (const card of HANG_CARDS) {
            const base = positions.length / 3;
            const sy = Math.sin(card.yaw), cyaw = Math.cos(card.yaw);
            const sr = Math.sin(card.roll), cr = Math.cos(card.roll);
            for (let j = 0; j <= hr; j++) {
                const fy = j / hr;
                const t = 1 - fy; // 0=顶端枝根，1=下垂梢
                const shade = hangShadeAt(t);
                for (let i = 0; i <= hc; i++) {
                    const fx = i / hc, cx = fx * 2 - 1;
                    // 上宽下收、侧倾并带二次弯曲，梢端向外/向侧卷，避免直条带。
                    const lx = cx * card.w * 0.5 * (1 - 0.16 * t)
                        + card.lean * t + card.curl * t * t;
                    const ly = -card.len * t;
                    const lz = card.bow * t * (0.35 + 0.65 * t)
                        + card.cup * cx * cx * t;
                    const rx = lx * cr - ly * sr;
                    const ry = lx * sr + ly * cr;
                    const wx = rx * cyaw + lz * sy;
                    const wz = -rx * sy + lz * cyaw;
                    positions.push(card.x + wx, card.y + ry, card.z + wz);
                    uvs.push(
                        HANG_UV.u0 + (HANG_UV.u1 - HANG_UV.u0) * fx,
                        HANG_UV.v0 + (HANG_UV.v1 - HANG_UV.v0) * fy,
                    );
                    // 叶缘略提亮，只给梢部一点暖边，整体亮度仍压在冠色附近。
                    const edge = 1 + 0.06 * cx * cx * (0.35 + 0.65 * t);
                    colors.push(
                        shade[0] * edge,
                        shade[1] * edge * (1 - 0.015 * cx * cx),
                        shade[2] * edge * (1 - 0.03 * cx * cx),
                    );
                }
            }
            for (let j = 0; j < hr; j++) {
                for (let i = 0; i < hc; i++) {
                    const a = base + j * (hc + 1) + i, b = a + 1, c = a + hc + 1, d = c + 1;
                    indices.push(a, b, c, b, d, c);
                }
            }
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
}

/** 为 26 棵真树建立 2 个 InstancedMesh（tree_a 蓝 / tree_b 青），只返回新增的冠层 group。 */
export function buildRingCanopies(trees: RingTree[], texture: THREE.Texture): THREE.Group | null {
    if (!trees.length) return null;
    const material = new THREE.MeshBasicMaterial({
        map: texture,
        alphaTest: 0.35,
        transparent: false,
        depthWrite: true,
        side: THREE.DoubleSide,
        vertexColors: true,
    });
    // 线性乘子压到柔和深青蓝；不加自发光，避免月夜里变成发光蓝球。
    material.color.setRGB(0.62, 0.74, 0.88);

    const group = new THREE.Group();
    group.name = 'venue-ring-canopies';
    const addBatch = (blue: boolean) => {
        const list = trees.filter((t) => (blue ? t.asset === 'tree_a' : t.asset === 'tree_b'));
        if (!list.length) return;
        let total = 0;
        for (const t of list) total += 2 + (hash01(t.x, t.z, 31) > 0.40 ? 1 : 0);
        const mesh = new THREE.InstancedMesh(
            crownGeometry(blue ? UV.blue[0] : UV.cyan[0], blue ? UV.blue[1] : UV.cyan[1], blue),
            material,
            total,
        );
        mesh.name = blue ? 'ring-canopy-blue' : 'ring-canopy-cyan';
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        group.add(mesh);

        const p = new THREE.Vector3(), scale = new THREE.Vector3();
        const q = new THREE.Quaternion(), r = new THREE.Quaternion();
        const m = new THREE.Matrix4(), c = new THREE.Color();
        let n = 0;
        for (const t of list) {
            const layers = 2 + (hash01(t.x, t.z, 31) > 0.40 ? 1 : 0);
            const baseW = THREE.MathUtils.clamp(
                Math.max(t.width * 1.08, t.h * 0.98), t.h * 0.95, t.h * 1.14,
            );
            // 三层的树更饱满，两层的树收成小冠，避免整圈一样大。
            const fullness = layers === 3
                ? 0.98 + hash01(t.x, t.z, 44) * 0.12
                : 0.84 + hash01(t.x, t.z, 44) * 0.10;
            const w = THREE.MathUtils.clamp(
                baseW * fullness, t.h * 0.84, t.h * 1.16,
            );
            const top = t.top + (0.020 + hash01(t.x, t.z, 43) * 0.015) * t.h;
            const len = Math.hypot(t.x, t.z) || 1;
            const ux = t.x / len, uz = t.z / len;
            const treeTone = 0.86 + hash01(t.x, t.z, 42) * 0.14;
            for (let k = 0; k < layers; k++) {
                let sFac: number, dy: number, out: number;
                let yawJ: number, rollJ: number, tone: number;
                if (k === 0) {
                    // 外背层偏高偏后，撑出冠深。
                    sFac = 0.90 + hash01(t.x, t.z, 51) * 0.07;
                    dy = 0.015 + hash01(t.x, t.z, 52) * 0.025;
                    out = 0.06 + hash01(t.x, t.z, 53) * 0.06;
                    yawJ = -0.24 + (hash01(t.x, t.z, 54) - 0.5) * 0.24;
                    rollJ = -0.04 + (hash01(t.x, t.z, 55) - 0.5) * 0.10;
                    tone = 0.90;
                } else if (k === 1) {
                    // 主层最大，冠心略偏，顶缘高度随树浮动。
                    sFac = 0.98 + hash01(t.x, t.z, 56) * 0.10;
                    dy = -0.010 + hash01(t.x, t.z, 57) * 0.030;
                    out = -0.02 + hash01(t.x, t.z, 58) * 0.07;
                    yawJ = (hash01(t.x, t.z, 59) - 0.5) * 0.22;
                    rollJ = (hash01(t.x, t.z, 60) - 0.5) * 0.09;
                    tone = 1.00;
                } else {
                    // 前层只补一小片偏低的内冠，不把正面堆满。
                    sFac = 0.66 + hash01(t.x, t.z, 61) * 0.12;
                    dy = -0.145 + hash01(t.x, t.z, 62) * 0.055;
                    out = -0.17 + hash01(t.x, t.z, 63) * 0.05;
                    yawJ = 0.18 + (hash01(t.x, t.z, 64) - 0.5) * 0.30;
                    rollJ = 0.03 + (hash01(t.x, t.z, 65) - 0.5) * 0.14;
                    tone = 0.96;
                }
                const lw = w * sFac, lh = lw * CARD_H;
                // 冠心沿枝向做偏心，并让左右/前后各处留出疏密差。
                const radialJ = (hash01(t.x, t.z, 70 + k) - 0.5) * 0.10 * w;
                const sideJ = (hash01(t.x, t.z, 74 + k) - 0.5) * 0.20 * w;
                const radial = out * w + radialJ;
                p.set(
                    t.x + ux * radial - uz * sideJ,
                    top + dy * t.h - lh * 0.5,
                    t.z + uz * radial + ux * sideJ,
                );
                scale.set(lw, lh, lw);
                // 只绕 Y 偏航 + 本地小滚转，不俯仰：冠片顶边始终朝上，亮部不翻倒。
                const yaw = Math.atan2(-t.x, -t.z) + yawJ
                    + (hash01(t.x, t.z, 80 + k) - 0.5) * 0.10;
                q.setFromAxisAngle(Y_AXIS, yaw);
                r.setFromAxisAngle(Z_AXIS, rollJ + (hash01(t.x, t.z, 84 + k) - 0.5) * 0.07);
                q.multiply(r);
                m.compose(p, q, scale);
                mesh.setMatrixAt(n, m);
                const shade = treeTone * tone;
                // 青批略偏青、蓝批保持冷蓝；每棵再小幅漂移，接缝不分成死板两色。
                const tint = (blue ? 0 : 0.035)
                    + (hash01(t.x, t.z, 88 + k) - 0.5) * 0.07;
                c.setRGB(
                    shade * (1 - 0.65 * tint),
                    shade * (1 + 0.18 * tint),
                    shade * (1 + 0.35 * tint),
                );
                mesh.setColorAt(n, c);
                n++;
            }
        }
        mesh.count = n;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
    };
    try {
        addBatch(true);
        addBatch(false);
    } catch (e) {
        for (const child of group.children) {
            const mesh = child as THREE.InstancedMesh;
            mesh.geometry.dispose();
            mesh.dispose();
        }
        material.dispose();
        throw e;
    }
    if (!group.children.length) {
        material.dispose();
        return null;
    }
    return group;
}
