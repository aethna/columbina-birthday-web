/**
 * 首站霜松林（内部 ID 沿用）的宝石蓝/青绿阔叶树：garden-v3.png 透明图集。
 * 树位、树高包络、疏林小径与碰撞 solids 由 scenery.ts 生成；碰撞不再是旧三节七边锥，
 * 而是 firCollision() 直接取可见 firTrunk 树干环（含板根喇叭口、弓曲偏移与冠内尖点，
 * 不含树冠外扩）。这里同时提供不对称板根、弓曲渐收的粗树干（高低错开的侧枝）与
 * 多向弧片伞冠，并给图集 LOD 与顶点色回退树共用同一副树干。
 * 图集右上蓝树 u=.51~.99 v=.56~.98（约 63%），左上青树 u=.01~.49 v=.56~.98
 * （约 37%）；树干/侧枝 UV 落在 u>=1.25 哨兵区，取手绘树皮纹理与顶点色。
 * 树皮加载失败时仍以图集圆冠 + 岩层细纹压出的明暗树干显示；node 环境保留
 * scenery.ts 的顶点色阔叶回退，不会退回旧树形。
 */
import { Color, DoubleSide, Group, MeshBasicNodeMaterial, RepeatWrapping, SRGBColorSpace, TextureLoader, Vector3, type Mesh, type Texture } from 'three/webgpu';
import { clamp, float, mix, positionLocal, step, texture, uv, vec3 } from 'three/tsl';
import { rockTile } from '../../core/shaders/worldHeight';
import { Facets } from './sceneryMesh';

export const FIR_ATLAS_URL = '/art/garden-v3.png';
export const FIR_BARK_URL = '/venue/tex/Area_Yq_Tree_XSJ_Dahua_01_Bark_Diffuse.png';
const TAU = 2 * Math.PI;
const BLUE = { u0: .51, u1: .99, v0: .56, v1: .98 } as const;
const CYAN = { u0: .01, u1: .49, v0: .56, v1: .98 } as const;

export interface FirTree {
    x: number;
    y: number;
    z: number;
    h: number;
    seed: number;
    side: -1 | 1;
}

/** 两种形态（回退顶点色 / 图集弧片）共用的树形比例，保证轮廓一致。 */
export interface FirShape {
    /** 树高（米，从 p.y 起算，等于原可见包络高）。 */
    height: number;
    /** 冠底距地高度；树高的 45~56% 以下露树干。 */
    crownBase: number;
    crownH: number;
    /** 冠半径；直径约树高 .64~.82，略留林间空隙。 */
    radius: number;
    /** 树干半径；直径约树高 8.4~11.2%。 */
    trunkR: number;
    lean: number;
    umbrella: number;
    teal: boolean;
}

const frac = (n: number) => n - Math.floor(n);
const rnd = (t: FirTree, k: number) => frac(Math.sin((t.seed * 91.7 + k * 37.1 + t.side * 5.3) * 43758.5453));

export function firShape(t: FirTree): FirShape {
    const height = t.h * 1.04 - .48;
    const s = t.seed;
    const umbrella = rnd(t, 7);
    const crownBase = height * (.45 + .11 * s);
    const radius = height * (.32 + .075 * rnd(t, 5)) * (umbrella > .58 ? 1.03 : 1);
    const shade = frac(s * 3.713 + t.x * .0173 + t.z * .0117 + (t.side > 0 ? .219 : 0));
    return {
        height,
        crownBase,
        crownH: height - crownBase,
        radius,
        trunkR: height * (.042 + .014 * s),
        lean: t.side * height * .035,
        umbrella,
        teal: shade < .37,
    };
}

/** 手绘图集是 SRGB 竖幅树皮；环形 UV 需要重复采样，故 S/T 都设 Repeat。 */
export function prepareBarkTexture(bark: Texture) {
    bark.colorSpace = SRGBColorSpace;
    bark.wrapS = bark.wrapT = RepeatWrapping;
    bark.anisotropy = 4;
    bark.needsUpdate = true;
    return bark;
}

/** 正常材料只在树干 UV 哨兵区换手绘树皮；树皮阻塞时退回共享 rockTile，冠叶不变。 */
export function firMaterial(atlas: Texture, bark?: Texture) {
    const coord = uv();
    const leaf = texture(atlas, coord);
    // 树干 UV 落在 u>=1.25 哨兵区：alpha 不参与裁切，颜色退回树皮乘顶点色。
    const trunk = step(1.25, coord.x);
    // 岩纹继续调制冠叶，保持原图集树的明暗；树干哨兵区改取手绘树皮。
    const grain = texture(rockTile, positionLocal.xz.mul(.42)).r.sub(.575).mul(.85).add(1);
    const barkSurface = bark
        ? clamp(texture(bark, coord).rgb.sub(.56).mul(1.36).add(.58), vec3(.10), vec3(.92))
        : vec3(grain).mul(vec3(.60, .68, .72));
    const material = new MeshBasicNodeMaterial({ vertexColors: true, side: DoubleSide, alphaTest: .35 });
    material.name = bark ? '蓝青阔叶伞冠（garden-v3 图集 + 手绘树皮）' : '蓝青阔叶伞冠（garden-v3 图集，树皮回退）';
    material.colorNode = mix(leaf.rgb.mul(grain), barkSurface, trunk);
    material.opacityNode = mix(leaf.a, float(1), trunk);
    material.userData.atlas = atlas;
    material.userData.bark = bark ?? null;
    return material;
}

const LIGHT = new Vector3(-.56, .34, .47).normalize();
const BARK_SHADOW = new Color(0x3f4856);
const BARK_MID = new Color(0x7e7873);
const BARK_WARM = new Color(0xa89580);
const BARK_COOL = new Color(0x3b516b);
const smooth01 = (v: number) => {
    const k = Math.max(0, Math.min(1, v));
    return k * k * (3 - 2 * k);
};

/** 树皮顶点色：冷灰褐暗面、偏暖亮边，根/冠下压暗，梢部加冷蓝树荫，不用逐面交替调色。 */
function barkTone(nx: number, ny: number, nz: number, vertical: number, warm = 0, cool = 0) {
    const len = Math.hypot(nx, ny, nz) || 1;
    const lit = (nx * LIGHT.x + ny * LIGHT.y + nz * LIGHT.z) / len;
    const t = Math.pow(Math.max(0, Math.min(1, lit * .5 + .5)), 1.32);
    const tone = BARK_SHADOW.clone().lerp(BARK_MID, Math.min(1, t * 1.12));
    const rim = Math.max(0, (t - .62) / .38);
    tone.lerp(BARK_WARM, Math.min(1, rim * rim * .48 + warm));
    tone.lerp(BARK_COOL, Math.min(1, cool));
    return tone.multiplyScalar(vertical * (.60 + .58 * t));
}

function verticalTone(f: number) {
    const root = .70 + .30 * smooth01(f / .22);
    const crown = 1 - .24 * smooth01((f - .72) / .28);
    return root * crown;
}

const bezier = (a: Vector3, b: Vector3, c: Vector3, t: number) => {
    const u = 1 - t;
    return a.clone().multiplyScalar(u * u).addScaledVector(b, 2 * u * t).addScaledVector(c, t * t);
};

const bezierTangent = (a: Vector3, b: Vector3, c: Vector3, t: number) =>
    b.clone().sub(a).multiplyScalar(2 * (1 - t)).addScaledVector(c.clone().sub(b), 2 * t);

export interface FirTrunkRing {
    f: number;
    y: number;
    center: Vector3;
    radius: number;
}

export interface FirBranchSpec {
    startF: number;
    start: Vector3;
    control: Vector3;
    tip: Vector3;
    baseRadius: number;
    tipRadius: number;
    localRadius: number;
    azimuth: number;
}

export interface FirTrunkSpec {
    sides: number;
    bottomY: number;
    groundY: number;
    topY: number;
    baseAng: number;
    bendAngle: number;
    rings: FirTrunkRing[];
    branches: FirBranchSpec[];
}

/**
 * 单棵树的弯曲骨架：6~7 边、5~7 环（末环收成冠内尖点），腰部横移 0.78~1.30
 * 倍干半径；每树 1~2 根错位侧枝，向下部可见的外伸上扬侧枝。两套渲染共用。
 */
export function firTrunk(t: FirTree, s: FirShape): FirTrunkSpec {
    const r0 = s.trunkR;
    const sides = 6 + (rnd(t, 65) > .70 ? 1 : 0);
    const ringPick = rnd(t, 66);
    const count = 5 + (ringPick > .86 ? 1 : 0) + (ringPick > .96 ? 1 : 0);
    const bottomY = t.y - .52 - .20 * rnd(t, 63);
    const groundY = t.y + .10 + .18 * rnd(t, 64);
    const topY = t.y + s.crownBase + s.crownH * .52;
    const crownX = t.x + s.lean * .62, crownZ = t.z;
    const ys = [bottomY, groundY];
    for (let j = 2; j <= count - 2; j++) {
        let u = (j - 1) / (count - 2);
        u += (rnd(t, 80 + j) - .5) * (.5 / (count - 2));
        ys.push(groundY + (topY - groundY) * Math.max(.10, Math.min(.90, u)));
    }
    ys.push(topY);

    const bendAngle = rnd(t, 68) * TAU;
    const bendAngle2 = bendAngle + 1.6 + rnd(t, 69) * 1.1;
    const b1x = Math.cos(bendAngle), b1z = Math.sin(bendAngle);
    const b2x = Math.cos(bendAngle2), b2z = Math.sin(bendAngle2);
    const raw = ys.map(y => {
        const f = (y - bottomY) / (topY - bottomY);
        const w1 = Math.sin(Math.PI * f), w2 = Math.sin(2 * Math.PI * f);
        return [w1 * b1x + .28 * w2 * b2x, w1 * b1z + .28 * w2 * b2z];
    });
    const maxRaw = Math.max(...raw.map(([x, z]) => Math.hypot(x, z)), 1e-6);
    const target = r0 * (.78 + .52 * rnd(t, 67));
    const bendScale = target / maxRaw;
    const bodyScale = 1.25 + .16 * rnd(t, 70);
    const topScale = .46 + .07 * rnd(t, 71);
    const centerAt = (f: number, y: number) => {
        const w1 = Math.sin(Math.PI * f), w2 = Math.sin(2 * Math.PI * f);
        return new Vector3(
            t.x + (crownX - t.x) * f + (w1 * b1x + .28 * w2 * b2x) * bendScale,
            y,
            t.z + (crownZ - t.z) * f + (w1 * b1z + .28 * w2 * b2z) * bendScale,
        );
    };
    const mainScale = (f: number) => topScale + (bodyScale - topScale) * Math.pow(Math.max(0, 1 - f), 1.22);
    const rings: FirTrunkRing[] = ys.map((y, i) => {
        const f = (y - bottomY) / (topY - bottomY);
        const apex = i === ys.length - 1;
        return { f, y, center: centerAt(f, y), radius: apex ? 0 : r0 * mainScale(f) };
    });
    const baseAng = t.seed * TAU * 1.7 + (t.side > 0 ? .4 : 0) + (rnd(t, 72) - .5) * .5;
    const branchCount = rnd(t, 89) < .74 ? 2 : 1;
    const branches: FirBranchSpec[] = [];
    for (let b = 0; b < branchCount; b++) {
        const startF = b === 0 ? .32 + .14 * rnd(t, 90) : .60 + .16 * rnd(t, 91);
        const startY = bottomY + (topY - bottomY) * startF;
        const start = centerAt(startF, startY);
        const az = baseAng + .85 + b * 2.35 + (rnd(t, 100 + b) - .5) * .9;
        const tipAz = az + (rnd(t, 110 + b) - .5) * .55;
        const tipR = s.radius * (.46 + .22 * rnd(t, 120 + b));
        const tip = new Vector3(
            crownX + Math.cos(tipAz) * tipR,
            t.y + s.crownBase + s.crownH * (.36 + .26 * rnd(t, 130 + b)),
            crownZ + Math.sin(tipAz) * tipR,
        );
        const reach = s.radius * (.30 + .18 * rnd(t, 140 + b));
        const control = new Vector3(
            start.x + Math.cos(az) * reach,
            start.y + Math.max(.28, (tip.y - start.y) * (.35 + .18 * rnd(t, 150 + b))),
            start.z + Math.sin(az) * reach,
        );
        const localR = r0 * mainScale(startF);
        const baseRadius = localR * (.62 + .10 * rnd(t, 160 + b));
        const tipRatio = .30 + .08 * rnd(t, 161 + b);
        branches.push({
            startF, start, control, tip, baseRadius, tipRadius: Math.max(.018, baseRadius * tipRatio),
            localRadius: localR, azimuth: az,
        });
    }
    return { sides, bottomY, groundY, topY, baseAng, bendAngle, rings, branches };
}

/** 不对称板根：三处宽窄不同的隆起，主体留在地下，地面附近只留外扩喇叭口。 */
function rootLobes(t: FirTree) {
    const a0 = t.seed * TAU * 1.3 + rnd(t, 73) * TAU;
    const a1 = a0 + 1.65 + rnd(t, 74) * 1.3;
    const a2 = a1 + 1.45 + rnd(t, 75) * 1.2;
    const w0 = .32 + .16 * rnd(t, 76);
    const w1 = .22 + .12 * rnd(t, 77);
    const w2 = .12 + .10 * rnd(t, 78);
    return (a: number) => w0 * Math.max(0, Math.cos(a - a0)) ** 2.6
        + w1 * Math.max(0, Math.cos(a - a1)) ** 2.6
        + w2 * Math.max(0, Math.cos(a - a2)) ** 2.6;
}

interface TrunkVertex {
    p: Vector3;
    c: Color;
    v: number;
}

/**
 * 可见树干壳体（板根、喇叭口、弓曲、扭转之后的最终环顶点），渲染与碰撞共用。
 * 碰撞直接取这些环并收尖到冠内顶点，因此不会随树冠外扩，也不会漏掉根部外扩和弓曲偏移。
 */
function trunkShell(t: FirTree, s: FirShape) {
    const spec = firTrunk(t, s);
    const { rings, sides, baseAng } = spec;
    const twist = (rnd(t, 79) - .5) * .22;
    const lobe = rootLobes(t);
    const angles: number[][] = [];
    const rows: Vector3[][] = rings.slice(0, -1).map((ring, j) => {
        const f = ring.f;
        const rowAngles: number[] = [];
        angles[j] = rowAngles;
        return Array.from({ length: sides }, (_, k) => {
            const a = baseAng + twist * (f - .5) + k * TAU / sides;
            rowAngles[k] = a;
            const lobeAmt = j === 0 ? lobe(a) : j === 1 ? lobe(a) * .18 : 0;
            const flare = j === 0 ? 1 + lobeAmt * 1.15 : j === 1 ? 1 + lobeAmt * .30 : 1;
            const wob = 1 + .055 * Math.sin(3 * a + t.seed * 17 + f * 4.5)
                + .03 * Math.sin(2 * a + t.seed * 9 - f * 3);
            const rad = ring.radius * flare * wob;
            // 板根主体埋入地下；地面环只保留较大的喇叭口外扩。
            const y = ring.y - (j === 0 ? lobeAmt * .42 : j === 1 ? lobeAmt * .08 : 0);
            return new Vector3(ring.center.x + Math.cos(a) * rad, y, ring.center.z + Math.sin(a) * rad);
        });
    });
    const apex = rings[rings.length - 1].center.clone();
    return { spec, twist, lobe, angles, rows, apex };
}

/**
 * 首站霜松的树身碰撞截面：直接取可见树干环（含板根/喇叭口/弓曲），顶端收进冠内顶环。
 * 不含树冠轮廓；同一副环顶点保证跨地图副本与渲染一致。
 */
export function firCollision(t: FirTree, s = firShape(t)): Vector3[][] {
    const { rows, apex } = trunkShell(t, s);
    return [...rows.map(row => row.map(p => p.clone())), [apex]];
}

/**
 * 首站树共用的可见树干与侧枝：6~7 边 5~7 环（顶环收成冠内尖点）、弓曲粗干、
 * 喇叭口板根和 1~2 根错位侧枝。UV 全部落在 u>=1.25 哨兵区并恒定绕一周，
 * 按树错开；末梢缩入冠内并封口，避免断枝黑头。
 */
export function addTrunk(grove: Facets, t: FirTree, s: FirShape) {
    const { spec, lobe, angles, rows: positions, apex } = trunkShell(t, s);
    const { rings, sides, baseAng } = spec;
    const uBase = 1.25 + frac(t.seed * 7.13 + t.side * .137) * .30;
    const vBase = .17 + frac(t.seed * 3.71 + (t.side > 0 ? .23 : 0)) * 1.25;
    const vSpan = 1.45 + .35 * rnd(t, 82);
    const rows: TrunkVertex[][] = positions.map((ring, j) => {
        const f = rings[j].f;
        return ring.map((p, k) => {
            const a = angles[j][k];
            const lobeAmt = j === 0 ? lobe(a) : j === 1 ? lobe(a) * .18 : 0;
            const vertical = verticalTone(f) * (j === 0 ? 1 - .12 * Math.min(1, lobeAmt * 2) : 1);
            const cool = smooth01((f - .72) / .28) * .38;
            return {
                p,
                c: barkTone(Math.cos(a), .10, Math.sin(a), vertical, 0, cool),
                v: vBase + f * vSpan,
            };
        });
    });
    // 每个侧面的 u 独立从 k/sides 到 (k+1)/sides；闭合边终点恰为起点 +1，不跨回 0。
    const pushQuad = (a: TrunkVertex, b: TrunkVertex, c: TrunkVertex, d: TrunkVertex, u0: number, u1: number) => {
        grove.quad(a.p, b.p, c.p, d.p, a.c, b.c, c.c, d.c);
        grove.coords.push(u0, a.v, u0, b.v, u1, c.v, u1, d.v);
    };
    for (let j = 0; j < rows.length - 1; j++) for (let k = 0; k < sides; k++) {
        const n = (k + 1) % sides;
        pushQuad(rows[j][k], rows[j + 1][k], rows[j + 1][n], rows[j][n], uBase + k / sides, uBase + (k + 1) / sides);
    }
    // 顶环合拢到冠心尖点：用扇形收细至干半径 8% 以内，不露粗切面。
    const topRow = rows[rows.length - 1];
    const apexColor = barkTone(0, 1, 0, verticalTone(1) * .88, 0, .42);
    const apexPoint = apex.clone();
    for (let k = 0; k < sides; k++) {
        const n = (k + 1) % sides;
        const u0 = uBase + k / sides, u1 = uBase + (k + 1) / sides;
        grove.tri(apexPoint, topRow[k].p, topRow[n].p, apexColor, topRow[k].c, topRow[n].c);
        grove.coords.push((u0 + u1) * .5, vBase + vSpan, u0, topRow[k].v, u1, topRow[n].v);
    }

    for (const [bi, branch] of spec.branches.entries()) {
        const bSides = 3;
        const bU = 1.25 + frac(t.seed * 5.17 + bi * .37 + (t.side > 0 ? .21 : 0)) * .42;
        const bV = .22 + frac(t.seed * 4.3 + bi * .29) * .9;
        const bVSpan = .55 + .22 * rnd(t, 180 + bi);
        const bAng = baseAng + bi * .71 + 1.1;
        // 稳定水平参考轴 + 逐环正交化：tangent 接近竖直时截面也不翻面。
        const refAxis = new Vector3(-Math.sin(branch.azimuth), 0, Math.cos(branch.azimuth));
        const steps = [0, 1 / 2, 1];
        const tapers = [1, .62, branch.tipRadius / branch.baseRadius];
        const verticals = [.86, 1.0, .88];
        const cools = [.10, .20, .32];
        const branchRows: TrunkVertex[][] = steps.map((step, ri) => {
            const center = bezier(branch.start, branch.control, branch.tip, step);
            const tangent = bezierTangent(branch.start, branch.control, branch.tip, step).normalize();
            const uAxis = refAxis.clone().addScaledVector(tangent, -refAxis.dot(tangent));
            if (uAxis.lengthSq() < 1e-5) uAxis.set(1, 0, 0).addScaledVector(tangent, -tangent.x);
            uAxis.normalize();
            const vAxis = uAxis.clone().cross(tangent).normalize();
            const rad = branch.baseRadius * tapers[ri];
            const vertical = verticals[ri] * (.93 + .10 * rnd(t, 190 + bi));
            return Array.from({ length: bSides }, (_, k) => {
                const a = bAng + k * TAU / bSides;
                const cos = Math.cos(a), sin = Math.sin(a);
                const ox = uAxis.x * cos + vAxis.x * sin;
                const oy = uAxis.y * cos + vAxis.y * sin;
                const oz = uAxis.z * cos + vAxis.z * sin;
                return {
                    p: center.clone().addScaledVector(uAxis, cos * rad).addScaledVector(vAxis, sin * rad),
                    c: barkTone(ox, oy, oz, vertical, 0, cools[ri]),
                    v: bV + step * bVSpan,
                };
            });
        });
        for (let r = 0; r < branchRows.length - 1; r++) for (let k = 0; k < bSides; k++) {
            const n = (k + 1) % bSides;
            pushQuad(branchRows[r][k], branchRows[r + 1][k], branchRows[r + 1][n], branchRows[r][n],
                bU + k / bSides, bU + (k + 1) / bSides);
        }
        const tipRow = branchRows[branchRows.length - 1];
        // 三边末梢整面封口；藏在冠内且带同枝顶点色，不会形成黑色断口。
        grove.tri(tipRow[0].p, tipRow[1].p, tipRow[2].p, tipRow[0].c, tipRow[1].c, tipRow[2].c);
        const tipU = bU + .5, tipV = bV + bVSpan;
        grove.coords.push(
            tipU + Math.cos(0) * .012, tipV + Math.sin(0) * .008,
            tipU + Math.cos(TAU / 3) * .012, tipV + Math.sin(TAU / 3) * .008,
            tipU + Math.cos(2 * TAU / 3) * .012, tipV + Math.sin(2 * TAU / 3) * .008,
        );
    }
}

const LO_BLUE = [.72, .78, .94] as const;
const HI_BLUE = [1.04, 1.08, 1.16] as const;
const LO_TEAL = [.70, .84, .88] as const;
const HI_TEAL = [1.04, 1.10, 1.02] as const;

/** 一片竖直弧冠：横向中部沿法线略鼓，上下收成整棵树的图集剪影。 */
function addArcCard(
    grove: Facets, s: FirShape, treeTone: number,
    yaw: number, cx0: number, cz0: number, cy0: number,
    W: number, Hh: number, bow: number, cols: number, rows: number, tone: number,
) {
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const region = s.teal ? CYAN : BLUE;
    const low = s.teal ? LO_TEAL : LO_BLUE, high = s.teal ? HI_TEAL : HI_BLUE;
    const u0 = region.u0, du = region.u1 - u0, v0 = region.v0, dv = region.v1 - v0;
    const grid: Vector3[][] = [], tint: Color[][] = [];
    for (let j = 0; j <= rows; j++) {
        const fy = j / rows, cy = fy * 2 - 1;
        const rowP: Vector3[] = [], rowC: Color[] = [];
        for (let i = 0; i <= cols; i++) {
            const fx = i / cols, cx = fx * 2 - 1;
            const lx = cx * W * .5, lz = bow * (1 - cx * cx);
            rowP.push(new Vector3(cx0 + lx * cs - lz * sn, cy0 + cy * Hh * .5 + s.crownH * .015 * (1 - cx * cx), cz0 + lx * sn + lz * cs));
            const k = tone * treeTone * (1 - .05 * cx * cx);
            rowC.push(new Color().setRGB(
                (low[0] + (high[0] - low[0]) * fy) * k,
                (low[1] + (high[1] - low[1]) * fy) * k,
                (low[2] + (high[2] - low[2]) * fy) * k,
            ));
        }
        grid.push(rowP); tint.push(rowC);
    }
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        grove.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i],
            tint[j][i], tint[j][i + 1], tint[j + 1][i + 1], tint[j + 1][i]);
        const fx0 = i / cols, fx1 = (i + 1) / cols, fy0 = j / rows, fy1 = (j + 1) / rows;
        grove.coords.push(
            u0 + du * fx0, v0 + dv * fy0, u0 + du * fx1, v0 + dv * fy0,
            u0 + du * fx1, v0 + dv * fy1, u0 + du * fx0, v0 + dv * fy1,
        );
    }
}

/** 顶部宽弧伞面：略鼓的水平弧片，补足俯视体积，不叠尖顶。 */
function addTopCard(
    grove: Facets, s: FirShape, treeTone: number,
    cx0: number, cz0: number, cy0: number,
    WX: number, WZ: number, cols: number, rows: number, tone: number,
) {
    const region = s.teal ? CYAN : BLUE;
    const low = s.teal ? LO_TEAL : LO_BLUE, high = s.teal ? HI_TEAL : HI_BLUE;
    const u0 = region.u0, du = region.u1 - u0, v0 = region.v0, dv = region.v1 - v0;
    const grid: Vector3[][] = [], tint: Color[][] = [];
    for (let j = 0; j <= rows; j++) {
        const fy = j / rows, cz = fy * 2 - 1;
        const rowP: Vector3[] = [], rowC: Color[] = [];
        for (let i = 0; i <= cols; i++) {
            const fx = i / cols, cx = fx * 2 - 1;
            const lx = cx * WX * .5, lz = cz * WZ * .5;
            const rr = cx * cx + cz * cz;
            rowP.push(new Vector3(cx0 + lx, cy0 + s.crownH * .12 * (1 - .80 * rr), cz0 + lz));
            const k = tone * treeTone * (1 - .05 * rr);
            rowC.push(new Color().setRGB(
                (low[0] + (high[0] - low[0]) * .7) * k,
                (low[1] + (high[1] - low[1]) * .7) * k,
                (low[2] + (high[2] - low[2]) * .7) * k,
            ));
        }
        grid.push(rowP); tint.push(rowC);
    }
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        grove.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i],
            tint[j][i], tint[j][i + 1], tint[j + 1][i + 1], tint[j + 1][i]);
        const fx0 = i / cols, fx1 = (i + 1) / cols, fy0 = j / rows, fy1 = (j + 1) / rows;
        grove.coords.push(
            u0 + du * fx0, v0 + dv * fy0, u0 + du * fx1, v0 + dv * fy0,
            u0 + du * fx1, v0 + dv * fy1, u0 + du * fx0, v0 + dv * fy1,
        );
    }
}

/**
 * 一棵树：共享弯曲树干与 1~2 根侧枝 + 图集冠卡（主冠 3×2x2、副冠 2x1、
 * 顶冠 1x1）以及接冠处 2 片 1x1 交错暗叶簇，遮住主干入冠位置。
 */
export function addTree(grove: Facets, t: FirTree) {
    const s = firShape(t);
    addTrunk(grove, t, s);
    const treeTone = .94 + .10 * rnd(t, 41);
    const yaw0 = t.seed * TAU * 1.7 + (t.side > 0 ? .55 : 0);
    const D = s.radius * 2;
    const baseY = t.y + s.crownBase + s.crownH * .5;
    const cards = [
        { yaw: 0, off: .05, w: 1.0, h: .98, dy: .01, tone: 1.0 },
        { yaw: Math.PI / 3, off: -.06, w: .93, h: .92, dy: .04, tone: .95 },
        { yaw: 2 * Math.PI / 3, off: .02, w: .9, h: .88, dy: -.03, tone: .91 },
    ];
    for (const [ci, c] of cards.entries()) {
        const yaw = yaw0 + c.yaw + (rnd(t, 50 + ci) - .5) * .16;
        const nx = -Math.sin(yaw), nz = Math.cos(yaw);
        const W = D * c.w;
        addArcCard(grove, s, treeTone, yaw,
            t.x + nx * c.off * D, t.z + nz * c.off * D, baseY + s.crownH * c.dy,
            W, s.crownH * c.h, W * .12, 2, 2, c.tone);
    }
    {
        const yaw = yaw0 + 1.52 + (rnd(t, 57) - .5) * .2;
        const nx = -Math.sin(yaw), nz = Math.cos(yaw);
        const tx = Math.cos(yaw0), tz = Math.sin(yaw0);
        const flip = rnd(t, 58) > .5 ? 1 : -1;
        const W = D * .52;
        addArcCard(grove, s, treeTone, yaw,
            t.x + tx * flip * D * .32 - nx * D * .08, t.z + tz * flip * D * .32 - nz * D * .08,
            t.y + s.crownBase + s.crownH * .42,
            W, s.crownH * .60, W * .14, 2, 1, .88);
    }
    addTopCard(grove, s, treeTone,
        t.x + s.lean * .7, t.z, t.y + s.crownBase + s.crownH * .49,
        D * .56, D * .50, 1, 1, .96);
    // 接冠处两片交叉暗叶簇：同冠色、略偏下，遮住主干入冠的粗环/尖顶过渡。
    const jx = t.x + s.lean * .55, jz = t.z, jy = t.y + s.crownBase + s.crownH * .20;
    const jW = D * .45;
    for (const [i, yawOff, off, jTone] of [[0, .55, .055, .80], [1, 1.38, -.05, .84]] as const) {
        const yaw = yaw0 + yawOff + (rnd(t, 60 + i) - .5) * .35;
        const nx = -Math.sin(yaw), nz = Math.cos(yaw);
        addArcCard(grove, s, treeTone, yaw,
            jx + nx * off * D, jz + nz * off * D, jy + (i ? -.02 : .02) * s.crownH,
            jW, s.crownH * .45, jW * .14, 1, 1, jTone);
    }
}

const FALLBACK_BLUE = {
    deep: new Color(0x36459a), mid: new Color(0x3474dc), rim: new Color(0x58a8ff), tip: new Color(0x9ad4ff),
};
const FALLBACK_TEAL = {
    deep: new Color(0x2c4d82), mid: new Color(0x229aa6), rim: new Color(0x55dcc4), tip: new Color(0x9af0dc),
};

/**
 * 顶点色阔叶回退树（图集未加载或加载失败时）：与图集树共用同一副弓曲树干/侧枝，
 * 圆冠仍为两圈六边环 + 顶心，保留下缘封底、蓝青顶点色明暗和共享 rockTile 纵纹 UV。
 */
export function addFirFallback(grove: Facets, t: FirTree, s = firShape(t)) {
    const p = new Vector3(t.x, t.y, t.z), seed = t.seed;
    const { height: H, crownBase, crownH, radius: R, lean, umbrella: wide, teal } = s;
    const { deep, mid, rim, tip } = teal ? FALLBACK_TEAL : FALLBACK_BLUE;
    const tone = .94 + .10 * seed;
    const uvAt = (v: Vector3) => grove.coords.push(
        (v.x - p.x + (v.y - p.y) * .37) * .42 + seed * 3.1,
        (v.z - p.z - (v.y - p.y) * .23) * .42 + seed * 1.7,
    );
    const tri = (u: Vector3, v: Vector3, w: Vector3, cu: Color, cv: Color, cw: Color) => {
        grove.tri(u, v, w, cu, cv, cw); uvAt(u); uvAt(v); uvAt(w);
    };
    addTrunk(grove, t, s);
    // Fallback crown: two hexagonal rings, flat closed bottom + apex top. Keeps
    // the blue/teal round mass, full crown height and no open underside.
    const ringAt = (fy: number, rad: number, wob: number, from: Color, to: Color, mixBy: number) => {
        const pts: Vector3[] = [], cols: Color[] = [];
        for (let k = 0; k < 6; k++) {
            const ang = seed * TAU * 2.3 + (wide > .58 ? .18 : 0) + k * TAU / 6;
            const w = 1 + wob * Math.sin(ang * 3 + seed * 17 + fy * 9) + .03 * Math.sin(ang * 5 + seed * 7);
            const yy = p.y + crownBase + crownH * fy + .015 * crownH * Math.sin(ang * 2 + seed * 11);
            const shift = lean * (crownBase + crownH * fy) / H;
            pts.push(new Vector3(p.x + Math.cos(ang) * rad * w + shift, yy, p.z + Math.sin(ang) * rad * w));
            cols.push(from.clone().lerp(to, Math.max(0, Math.min(1, mixBy + .09 * Math.sin(ang * 2 + seed * 5 + k)))).multiplyScalar(tone));
        }
        return { pts, cols };
    };
    const lower = ringAt(.06, R * .58, .07, deep, mid, .40);
    const upper = ringAt(.68, R, .08, mid, rim, .55);
    for (let k = 0; k < 6; k++) {
        const j = (k + 1) % 6;
        tri(lower.pts[k], upper.pts[k], upper.pts[j], lower.cols[k], upper.cols[k], upper.cols[j]);
        tri(lower.pts[k], upper.pts[j], lower.pts[j], lower.cols[k], upper.cols[j], lower.cols[j]);
    }
    const topCenter = new Vector3(p.x + lean, p.y + crownBase + crownH, p.z);
    const topColor = tip.clone().multiplyScalar(tone);
    for (let k = 0; k < 6; k++) {
        const j = (k + 1) % 6;
        tri(upper.pts[k], upper.pts[j], topCenter, upper.cols[k], upper.cols[j], topColor);
    }
    for (let k = 1; k < 5; k++) {
        tri(lower.pts[0], lower.pts[k + 1], lower.pts[k], lower.cols[0], lower.cols[k + 1], lower.cols[k]);
    }
}

/**
 * 浏览器内异步加载 garden-v3 图集与手绘树皮并替换西/东两批。
 * 两者都结束再落地：树皮失败仍用图集圆冠 + rockTile 压暗树干；图集失败或 node
 * 环境保留 scenery.ts 的顶点色阔叶回退（回退树干同样由 addTrunk 生成）。
 */
export function loadFirNeedles(hill: Group, trees: FirTree[]) {
    if (typeof document === 'undefined' || !trees.length) return;
    const loader = new TextureLoader();
    let atlas: Texture | undefined, bark: Texture | undefined;
    let atlasDone = false, barkDone = false, built = false;
    const finish = () => {
        if (built || !atlasDone || !barkDone || !atlas) return;
        built = true;
        const material = firMaterial(atlas, bark);
        for (const side of [-1, 1] as const) {
            const grove = new Facets();
            for (const t of trees) if (t.side === side) addTree(grove, t);
            const name = side < 0 ? '霜林西坡' : '霜林东坡';
            const mesh = hill.getObjectByName(name) as Mesh | undefined;
            if (!mesh?.isMesh) continue;
            mesh.geometry = grove.mesh(name, material).geometry;
            mesh.material = material;
        }
    };
    loader.load(FIR_ATLAS_URL, loaded => {
        atlas = loaded;
        atlas.colorSpace = SRGBColorSpace;
        atlas.anisotropy = 4;
        atlasDone = true;
        finish();
    }, undefined, () => { atlasDone = true; finish(); });
    loader.load(FIR_BARK_URL, loaded => {
        barkDone = true;
        bark = prepareBarkTexture(loaded);
        finish();
    }, undefined, () => { barkDone = true; finish(); });
}
