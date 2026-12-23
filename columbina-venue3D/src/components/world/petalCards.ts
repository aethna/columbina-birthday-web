/**
 * 月夜花园 v3 手绘花叶图集（garden-v3.png）的簇片几何。
 *
 * 正方形 2x2 图集，横向分界在从上往下 45.5%：
 *   左上青绿伞冠 | 右上蓝色伞冠
 *   左下青绿垂枝白铃 | 右下橙红喇叭花
 * 底行花根在图集底部向上约 9% 处（上起约 91%）；底行簇片从根线下方一点起裁，
 * 让实例底边就是花根，花丛才能贴着地面落稳。
 * 每张簇片自带一点弧度，配合 alphaTest + 双面渲染和实例颜色，
 * 由 gardenGeometry 按多层交错摆放，形成有体积的大花冠。
 */
import * as THREE from 'three/webgpu';

/** rose=左上青绿伞冠，silver=右上蓝色伞冠，wisteria=左下垂枝白铃，ground=右下橙红喇叭花。 */
export type PetalKind = 'rose' | 'silver' | 'wisteria' | 'ground';

export const GARDEN_ATLAS_URL = '/art/garden-v3.png';

/** 横向分界：从上往下 45.5%（贴图 v 轴向上，所以上排是 v ∈ [0.545, 1]）。 */
const ROW_SPLIT = 0.455;
/** 底行花根：图集从上往下约 91%，即从底部向上约 9%（实测 8.4%）；留一点透明边，底缘不起直边。 */
const ROOT_V = 0.08;

const QUAD: Record<PetalKind, { u: 0 | 0.5; top: boolean }> = {
    rose: { u: 0, top: true },
    silver: { u: 0.5, top: true },
    wisteria: { u: 0, top: false },
    ground: { u: 0.5, top: false },
};

/** 返回一张 [0,1]² 的弧形簇片，UV 已裁到图集对应象限。 */
export function makePetalCardGeometry(kind: PetalKind): THREE.BufferGeometry {
    const q = QUAD[kind];
    const cols = 3, rows = 3;
    const padU = 0.004, padV = 0.004;
    const u0 = q.u + padU, u1 = q.u + 0.5 - padU;
    const vMid = 1 - ROW_SPLIT, vTop = 1;
    const v0 = (q.top ? vMid : ROOT_V) + padV;
    const v1 = (q.top ? vTop : vMid) - padV;
    const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
    for (let j = 0; j <= rows; j++) {
        const fy = j / rows;
        for (let i = 0; i <= cols; i++) {
            const fx = i / cols;
            const cx = fx * 2 - 1, cy = fy * 2 - 1;
            // 横向圆拱 + 顶部略后仰，让簇片有一点体积，而不是一张死平片。
            const z = 0.16 * (1 - cx * cx) * (0.72 + 0.28 * fy) - 0.05 * cy * cy + 0.06 * cx * cy;
            positions.push(fx - 0.5, fy - 0.5, z);
            uvs.push(u0 + (u1 - u0) * fx, v0 + (v1 - v0) * fy);
        }
    }
    for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
            const a = j * (cols + 1) + i, b = a + 1, c = a + cols + 1, d = c + 1;
            indices.push(a, b, c, b, d, c);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(indices);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
}

/** 不透明排序、只靠 alphaTest 裁边；贴图保持 sRGB 自然发亮。 */
export function makePetalMaterial(texture: THREE.Texture): THREE.MeshBasicMaterial {
    return new THREE.MeshBasicMaterial({
        map: texture,
        alphaTest: 0.38,
        transparent: false,
        depthWrite: true,
        side: THREE.DoubleSide,
    });
}
