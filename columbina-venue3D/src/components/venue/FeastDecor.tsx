/**
 * FeastDecor.tsx —— 生日宴会场的「月夜花月亭」空间装饰（独立于 Banquet 的纯程序化层）。
 *
 * 视觉目标（用户 m00001 任务）：
 *   日系手绘月夜 · 深靛蓝空间 · 银青月光 · 玫瑰红/蓝紫花枝 · 温暖香槟金灯火。
 *   · 桌后 +Z 一座纤巧的香槟金月牙花架（三叠弧形肋 + 卷草 + 月牙顶饰）；
 *   · 两侧外缘副拱，高处拉出垂坠弧形灯串（主拱肩 → 侧拱顶 → 两侧树）；
 *   · 吊星晶灯：中央提臂吊灯（星 + 8 枚垂晶）+ 拱上/灯串上的挂星与水晶；
 *   · 玫瑰与银蓝花团沿拱与桌缘盛开，落地金瓮 4 只；
 *   · 桌下暗酒红/深靛低对比绣纹地毯 + 纤细香槟金镶边，外缘透明羽化、
 *     半径收进实际清草圈内（贴合真实地形）；隐藏/卸载时释放自建几何与纹理；
 *   · 桌外两侧四棵手绘风树，青蓝图集伞冠（异步载入）+ 树冠暖星；
 *   · 所有灯光只走「自发光材质 + 加色光晕贴片（单 Mesh 合批）」，**零点光、零投影**。
 *
 * 约束：
 *   · 只随宴会出现：`GameLayer` 与 `<Banquet visible={showFeast}/>` 并列挂 `visible={showFeast}`；
 *   · 真实尺寸全部来自 `Banquet.tsx` 导出（桌半径/桌高/桌心），不与桌椅/人物/蛋糕穿插；
 *   · 世界循环与 Banquet 完全相同：`nearestRegionCenter` 选最近副本（768×544 周期）；
 *   · 主位在桌心 −Z：所有灯架/落地物都在 +Z 与侧外缘，−Z 扇区留空；
 *   · 纯程序化几何，不新增/修改任何素材文件；白天也有自发光暖色。
 *
 * URL 开关：
 *   ?fdecor=0   整组不建（A/B 对照）
 *
 * 探针：`window.__feastDecor()`（件数、净空、是否已构建/可见）。
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { QNUM } from '../../core/utils/query';
import { nearestRegionCenter, worldHeightCPU } from '../../core/worldRegions';
import { CAKE_STAND_XZ } from '../../core/game/layout';
import { registerDecorColliders } from '../../core/world/decorCollision';
import { BANQUET_X, BANQUET_Z, BANQUET_YAW, TABLE_H, TABLE_R } from './Banquet';
import { buildFeastRibbonMesh } from './feastRibbons';
import { buildTableTrim } from './tableTrim';
import { buildRingCanopies, loadRingCanopyTexture, type RingTree } from './ringCanopy';
import { createBanquetWarm, type BanquetWarmSession } from './banquetWarm';
import {
    FEAST_COLORS,
    footprintTop,
    planFeastLayout,
    type BeadSpec,
    type BlueSpec,
    type CrescentSpec,
    type CrystalSpec,
    type FeastPlan,
    type HaloSpec,
    type LeafSpec,
    type RoseSpec,
    type StarSpec,
    type TreeSpec,
    type Vec3,
} from './feastGeometry';

const DECOR_ON = QNUM('fdecor', 1)! > 0;
const HIDE_R = 120;

let LAST_STATS: Record<string, unknown> = {};
let LAST_GROUP: THREE.Group | null = null;

/* 复用的临时对象（只在构建/每帧定位时用，不在循环里 new）。 */
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _quat2 = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _col = new THREE.Color();
const _vec = new THREE.Vector3();
const _euler = new THREE.Euler();
const _loopOff = { x: 0, z: 0 };
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const AXIS_X = new THREE.Vector3(1, 0, 0);

/* ══════════════════════════════════════════════════════════════════════════
 * 1. 几何小工具
 * ══════════════════════════════════════════════════════════════════════════ */

/** 合并一批几何（自动统一 indexed / non-indexed），释放输入。 */
function mergeAll(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    if (!list.length) return null;
    const flat: THREE.BufferGeometry[] = [];
    for (const g of list) flat.push(g.index ? g.toNonIndexed() : g);
    const merged = mergeGeometries(flat, false);
    const seen = new Set<THREE.BufferGeometry>();
    for (const g of [...list, ...flat]) {
        if (!seen.has(g)) {
            seen.add(g);
            g.dispose();
        }
    }
    if (merged) merged.computeBoundingSphere();
    return merged;
}

function tubeGeo(points: Vec3[], radius: number, radialSegments: number): THREE.TubeGeometry {
    const curve = new THREE.CatmullRomCurve3(
        points.map((p) => new THREE.Vector3(p.x, p.y, p.z)), false, 'centripetal',
    );
    const seg = Math.max(8, Math.min(64, points.length * 3));
    return new THREE.TubeGeometry(curve, seg, radius, radialSegments, false);
}

/** 月牙（外侧大圆 − 上偏小圆），2D 轮廓挤出成薄浮雕，花口朝 −Z / +Z 都可见。 */
function crescentGeo(c: CrescentSpec): THREE.BufferGeometry {
    const R = c.r;
    const Ri = c.innerR;
    const d = c.offset;
    const yTip = (R * R - Ri * Ri + d * d) / (2 * d);
    const xTip = Math.sqrt(Math.max(0, R * R - yTip * yTip));
    const thetaOuter = Math.atan2(yTip, xTip);
    const phi = Math.atan2(yTip - d, xTip);
    const N = 28;
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i <= N; i++) {
        const a = THREE.MathUtils.lerp(thetaOuter, (Math.PI - thetaOuter) - Math.PI * 2, i / N);
        pts.push(new THREE.Vector2(R * Math.cos(a), R * Math.sin(a)));
    }
    for (let i = 1; i <= N; i++) {
        const a = THREE.MathUtils.lerp(Math.PI - phi, phi, i / N);
        pts.push(new THREE.Vector2(Ri * Math.cos(a), d + Ri * Math.sin(a)));
    }
    const shape = new THREE.Shape(pts);
    const geo = new THREE.ExtrudeGeometry(shape, {
        depth: c.depth, bevelEnabled: true, bevelThickness: 0.028, bevelSize: 0.026,
        bevelSegments: 1, steps: 1, curveSegments: 1,
    });
    geo.translate(0, 0, -c.depth / 2);
    return geo;
}

function colorizeStar(geo: THREE.BufferGeometry, outer: number): void {
    const pos = geo.getAttribute('position');
    const warm = new THREE.Color(FEAST_COLORS.warmWhite);
    const gold = new THREE.Color(FEAST_COLORS.champagne);
    const tip = new THREE.Color('#cfe6ff');
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
        const r = Math.min(1, Math.hypot(pos.getX(i), pos.getY(i)) / outer);
        _col.copy(warm).lerp(gold, Math.min(1, r * 1.5)).lerp(tip, Math.max(0, (r - 0.5) / 0.5));
        arr[i * 3] = _col.r;
        arr[i * 3 + 1] = _col.g;
        arr[i * 3 + 2] = _col.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

function starProto(outer: number, inner: number, depth: number, phase: number): THREE.ExtrudeGeometry {
    const shape = new THREE.Shape();
    for (let i = 0; i < 8; i++) {
        const a = phase + Math.PI / 2 + (i * Math.PI) / 4;
        const r = i % 2 === 0 ? outer : inner;
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
    }
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, {
        depth, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.024,
        bevelSegments: 1, steps: 1, curveSegments: 1,
    });
    geo.translate(0, 0, -depth / 2);
    return geo;
}

/** 四角星 + 旋转 45° 的小四角星 = 8 芒星晶灯（顶点色：暖白芯 → 香槟金 → 银蓝尖）。 */
function makeStarGeometry(): THREE.BufferGeometry {
    const a = starProto(1, 0.34, 0.22, 0);
    const b = starProto(0.68, 0.22, 0.16, Math.PI / 4);
    colorizeStar(a, 1);
    colorizeStar(b, 0.68);
    const merged = mergeGeometries([a, b], false);
    a.dispose();
    b.dispose();
    let g = merged;
    if (!g) {
        g = starProto(1, 0.34, 0.22, 0);
        colorizeStar(g, 1);
    }
    g.computeBoundingSphere();
    return g;
}

/** 手绘风玫瑰：3 圈共 18 片花瓣 + 花芯，半径归一化到 ≈1；顶点色只带明暗渐变（色相由实例色给）。 */
function makeRoseGeometry(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const rings = [
        { n: 5, r0: 0.10, L: 0.58, W: 0.42, tilt: 0.36, z0: 0.30, dark: 0.55 },
        { n: 6, r0: 0.18, L: 0.98, W: 0.62, tilt: 0.66, z0: 0.16, dark: 0.72 },
        { n: 7, r0: 0.26, L: 1.24, W: 0.78, tilt: 1.00, z0: 0.00, dark: 0.90 },
    ];
    for (let ri = 0; ri < rings.length; ri++) {
        const c = rings[ri];
        const ct = Math.cos(c.tilt);
        const st = Math.sin(c.tilt);
        for (let p = 0; p < c.n; p++) {
            const a = ri * 0.33 + (p / c.n) * Math.PI * 2;
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            const base = pos.length / 3;
            for (let iv = 0; iv <= 3; iv++) {
                const v = iv / 3;
                const w = c.W * (0.28 + 0.72 * Math.sin(Math.PI * (0.12 + 0.78 * v)));
                for (let iu = 0; iu <= 2; iu++) {
                    const u = iu - 1;
                    const lx = v * c.L;
                    const ly = u * w * 0.5;
                    const lz = u * u * 0.12 * Math.sin(Math.PI * v) + 0.05 * Math.sin(Math.PI * v);
                    const bx = lx * ct - lz * st;
                    const bz = lx * st + lz * ct;
                    const px = bx + c.r0;
                    pos.push(px * ca - ly * sa, px * sa + ly * ca, bz + c.z0);
                    const g = c.dark + (1.04 - c.dark) * Math.pow(v, 0.8);
                    col.push(g, g, g);
                }
            }
            for (let iv = 0; iv < 3; iv++) {
                for (let iu = 0; iu < 2; iu++) {
                    const a0 = base + iv * 3 + iu;
                    const a1 = a0 + 1;
                    const b0 = a0 + 3;
                    const b1 = b0 + 1;
                    idx.push(a0, b0, a1, a1, b0, b1);
                }
            }
        }
    }
    const petals = new THREE.BufferGeometry();
    petals.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    petals.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    petals.setIndex(idx);
    petals.computeVertexNormals();
    const petalFlat = petals.toNonIndexed();
    petals.dispose();
    petalFlat.setAttribute('uv', new THREE.Float32BufferAttribute(
        new Float32Array((petalFlat.getAttribute('position') as THREE.BufferAttribute).count * 2), 2,
    ));
    const bud = new THREE.IcosahedronGeometry(0.28, 1);
    bud.translate(0, 0, 0.24);
    const bpos = bud.getAttribute('position');
    const bcol = new Float32Array(bpos.count * 3);
    for (let i = 0; i < bpos.count; i++) {
        const g = 0.62 + 0.25 * ((bpos.getY(i) / 0.28 + 1) * 0.5);
        bcol[i * 3] = g;
        bcol[i * 3 + 1] = g;
        bcol[i * 3 + 2] = g;
    }
    bud.setAttribute('color', new THREE.BufferAttribute(bcol, 3));
    const merged = mergeGeometries([petalFlat, bud], false);
    petalFlat.dispose();
    bud.dispose();
    let g = merged;
    if (!g) {
        g = new THREE.IcosahedronGeometry(1, 1);
        const n = (g.getAttribute('position') as THREE.BufferAttribute).count;
        g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(0.9), 3));
    }
    g.computeBoundingSphere();
    return g;
}

/** 手绘风叶片：沿 +X 长 1、最大宽 0.40、中脉微拱；明暗渐变（色相由实例色给）。 */
function makeLeafGeometry(): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    for (let iv = 0; iv <= 3; iv++) {
        const v = iv / 3;
        const w = 0.40 * Math.sin(Math.PI * (0.06 + 0.9 * v));
        for (let iu = 0; iu <= 2; iu++) {
            const u = iu - 1;
            pos.push(v, (u * w) / 2, 0.14 * Math.sin(Math.PI * v) - 0.06 * u * u);
            const g = 0.58 + 0.46 * v;
            col.push(g, g, g);
        }
    }
    for (let iv = 0; iv < 3; iv++) {
        for (let iu = 0; iu < 2; iu++) {
            const a0 = iv * 3 + iu;
            const a1 = a0 + 1;
            const b0 = a0 + 3;
            const b1 = b0 + 1;
            idx.push(a0, b0, a1, a1, b0, b1);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    return geo;
}

/** 光晕径向羽化贴图：白 RGB（色相交给顶点色），alpha 从中心 1 → 边缘 0。 */
function makeGlowTexture(): THREE.DataTexture {
    const n = 64;
    const data = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const dx = ((x + 0.5) / n) * 2 - 1;
            const dy = ((y + 0.5) / n) * 2 - 1;
            const r = Math.min(1, Math.hypot(dx, dy));
            const a = Math.pow(1 - r, 2.2);
            const i = (y * n + x) * 4;
            data[i] = 255;
            data[i + 1] = 255;
            data[i + 2] = 255;
            data[i + 3] = Math.round(255 * a);
        }
    }
    const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

/** 全部暖光晕合成 1 个加色 Mesh（十字/三向贴片；ground pool 只放一片水平）。 */
function buildHaloMesh(halos: HaloSpec[]): THREE.Mesh | null {
    const list = halos.filter((h) => h.radius > 0 && h.strength > 0);
    if (!list.length) return null;
    const quadCount = list.reduce((n, h) => n + (h.plane === 'xz' ? 1 : 3), 0);
    const pos = new Float32Array(quadCount * 12);
    const uv = new Float32Array(quadCount * 8);
    const col = new Float32Array(quadCount * 12);
    const idx = new Uint32Array(quadCount * 6);
    const quadUv = [0, 0, 1, 0, 1, 1, 0, 1];
    let q = 0;
    const pushQuad = (h: HaloSpec, kind: 0 | 1 | 2) => {
        const r = h.radius;
        const corners: [number, number, number][] = [];
        for (let k = 0; k < 4; k++) {
            const sx = k === 1 || k === 2 ? 1 : -1;
            const sy = k >= 2 ? 1 : -1;
            if (kind === 0) corners.push([h.x + sx * r, h.y + sy * r, h.z]);
            else if (kind === 1) corners.push([h.x, h.y + sy * r, h.z + sx * r]);
            else corners.push([h.x + sx * r, h.y, h.z + sy * r]);
        }
        const c = new THREE.Color(h.color);
        const v0 = q * 4;
        for (let k = 0; k < 4; k++) {
            const pi = (v0 + k) * 3;
            pos[pi] = corners[k][0];
            pos[pi + 1] = corners[k][1];
            pos[pi + 2] = corners[k][2];
            const ui = (v0 + k) * 2;
            uv[ui] = quadUv[k * 2];
            uv[ui + 1] = quadUv[k * 2 + 1];
            col[pi] = c.r * h.strength;
            col[pi + 1] = c.g * h.strength;
            col[pi + 2] = c.b * h.strength;
        }
        const ii = q * 6;
        idx[ii] = v0;
        idx[ii + 1] = v0 + 1;
        idx[ii + 2] = v0 + 2;
        idx[ii + 3] = v0;
        idx[ii + 4] = v0 + 2;
        idx[ii + 5] = v0 + 3;
        q++;
    };
    for (const h of list) {
        if (h.plane === 'xz') pushQuad(h, 2);
        else {
            pushQuad(h, 0);
            pushQuad(h, 1);
            pushQuad(h, 2);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeBoundingSphere();
    const mat = new THREE.MeshBasicMaterial({
        map: makeGlowTexture(),
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: true,
        vertexColors: true,
        side: THREE.DoubleSide,
        toneMapped: false,
        fog: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'feast_halos';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = 6;
    return mesh;
}

/**
 * 程序化低对比绣纹地毯贴图（1024²，本地绘制，不读任何外部素材）。
 * 暗酒红/深靛刺绣 + 纤细香槟金镶边，不再用高亮玫红/亮蓝大花瓣；
 * 外缘最后一段半径做透明羽化（alpha 1 → 0），避免草地穿出地毯边缘。
 */
function makeRugTexture(): THREE.CanvasTexture | null {
    if (typeof document === 'undefined') return null;
    const S = 1024;
    const C = S / 2;
    const cv = document.createElement('canvas');
    cv.width = S;
    cv.height = S;
    const x = cv.getContext('2d');
    if (!x) return null;
    x.clearRect(0, 0, S, S);
    x.save();
    x.beginPath();
    x.arc(C, C, S * 0.495, 0, Math.PI * 2);
    x.clip();
    let g = x.createRadialGradient(C, C, 0, C, C, C);
    g.addColorStop(0, '#231a33');
    g.addColorStop(0.28, '#1b193b');
    g.addColorStop(0.58, '#151735');
    g.addColorStop(0.84, '#10122a');
    g.addColorStop(1, '#090a1b');
    x.fillStyle = g;
    x.fillRect(0, 0, S, S);
    g = x.createRadialGradient(C, C, 0, C, C, C * 0.84);
    g.addColorStop(0, 'rgba(206,150,92,0.18)');
    g.addColorStop(0.36, 'rgba(180,116,80,0.09)');
    g.addColorStop(0.66, 'rgba(150,86,66,0.03)');
    g.addColorStop(1, 'rgba(120,70,60,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, S, S);

    const ring = (r: number, w: number, color: string) => {
        x.beginPath();
        x.arc(C, C, r, 0, Math.PI * 2);
        x.strokeStyle = color;
        x.lineWidth = w;
        x.stroke();
    };
    const petals = (
        n: number, r0: number, r1: number, phase: number,
        colors: string[], edge: string, edgeW: number, vein: string,
    ) => {
        for (let i = 0; i < n; i++) {
            const a = phase + (i / n) * Math.PI * 2;
            const h = r1 - r0;
            x.save();
            x.translate(C, C);
            x.rotate(a);
            x.beginPath();
            x.moveTo(0, -r0);
            x.bezierCurveTo(h * 0.62, -r0 - h * 0.16, h * 0.56, -r0 - h * 0.9, 0, -r1);
            x.bezierCurveTo(-h * 0.56, -r0 - h * 0.9, -h * 0.62, -r0 - h * 0.16, 0, -r0);
            x.closePath();
            x.fillStyle = colors[i % colors.length];
            x.fill();
            x.strokeStyle = edge;
            x.lineWidth = edgeW;
            x.stroke();
            x.beginPath();
            x.moveTo(0, -r0 - h * 0.1);
            x.lineTo(0, -r0 - h * 0.86);
            x.strokeStyle = vein;
            x.lineWidth = 1.2;
            x.stroke();
            x.restore();
        }
    };
    const star4 = (px: number, py: number, r: number, color: string) => {
        x.beginPath();
        for (let k = 0; k < 8; k++) {
            const a = (k * Math.PI) / 4 - Math.PI / 2;
            const rr = k % 2 === 0 ? r : r * 0.32;
            const sx = px + Math.cos(a) * rr;
            const sy = py + Math.sin(a) * rr;
            if (k === 0) x.moveTo(sx, sy);
            else x.lineTo(sx, sy);
        }
        x.closePath();
        x.fillStyle = color;
        x.fill();
    };

    // 暗酒红 / 深靛低对比绣纹：外圈 24 瓣 + 内圈 16 瓣，只用细金线勾边
    petals(
        24, C * 0.655, C * 0.895, 0,
        ['#3d1d2c', '#22284d', '#3a1a29', '#1f2549'],
        'rgba(176,142,92,0.36)', 1.6, 'rgba(176,142,92,0.16)',
    );
    petals(
        16, C * 0.41, C * 0.645, Math.PI / 16,
        ['#2c1b30', '#1c2142', '#311d33', '#1b2040'],
        'rgba(160,130,86,0.28)', 1.3, 'rgba(160,130,86,0.12)',
    );

    // 香槟金纤细镶边（对比压在暗底上，不做粗亮光环）
    ring(C * 0.925, 3.5, '#b99a63');
    ring(C * 0.905, 1.2, 'rgba(185,154,99,0.52)');
    ring(C * 0.665, 2.0, 'rgba(185,154,99,0.40)');
    ring(C * 0.64, 1.0, 'rgba(160,132,90,0.26)');
    ring(C * 0.43, 1.6, 'rgba(176,146,96,0.32)');
    ring(C * 0.27, 1.0, 'rgba(160,132,90,0.22)');

    for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const r = C * 0.915;
        x.beginPath();
        x.arc(C + Math.cos(a) * r, C + Math.sin(a) * r, 2.4, 0, Math.PI * 2);
        x.fillStyle = i % 3 === 0 ? 'rgba(200,170,115,0.62)' : 'rgba(120,88,74,0.60)';
        x.fill();
    }
    for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
        star4(C + Math.cos(a) * C * 0.79, C + Math.sin(a) * C * 0.79, 11, 'rgba(200,170,115,0.46)');
        star4(C + Math.cos(a + Math.PI / 8) * C * 0.57, C + Math.sin(a + Math.PI / 8) * C * 0.57, 8, 'rgba(150,126,96,0.34)');
    }
    star4(C, C, 32, 'rgba(200,170,115,0.38)');
    x.restore();

    // 外缘透明羽化：约 0.93C 以内保持不透明，到 0.99C 渐隐为 0
    x.globalCompositeOperation = 'destination-in';
    const fade = x.createRadialGradient(C, C, 0, C, C, C * 0.99);
    fade.addColorStop(0, 'rgba(0,0,0,1)');
    fade.addColorStop(0.94, 'rgba(0,0,0,1)');
    fade.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = fade;
    x.fillRect(0, 0, S, S);
    x.globalCompositeOperation = 'source-over';

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
}

/* ══════════════════════════════════════════════════════════════════════════
 * 2. 装配
 * ══════════════════════════════════════════════════════════════════════════ */

function buildGold(plan: FeastPlan): THREE.Mesh | null {
    const parts: THREE.BufferGeometry[] = [];
    for (const t of plan.tubes) {
        if (t.material === 'gold') parts.push(tubeGeo(t.points, t.radius, t.radialSegments));
    }
    const cres = crescentGeo(plan.crescent);
    cres.translate(plan.crescent.x, plan.crescent.y, plan.crescent.z);
    parts.push(cres);
    const profile = [
        [0.32, 0], [0.33, 0.05], [0.22, 0.09], [0.12, 0.17], [0.075, 0.55],
        [0.085, 0.72], [0.15, 0.84], [0.27, 0.92], [0.31, 0.97], [0.26, 1.0],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    for (const u of plan.urns) {
        const g = new THREE.LatheGeometry(profile, 12);
        _mat.makeScale(u.scale, u.scale, u.scale).setPosition(u.x, u.y, u.z);
        g.applyMatrix4(_mat);
        parts.push(g);
    }
    const merged = mergeAll(parts);
    if (!merged) return null;
    const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(FEAST_COLORS.gold),
        metalness: 0.35,
        roughness: 0.32,
        emissive: new THREE.Color('#7a4e1c'),
        emissiveIntensity: 0.9,
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'feast_gold';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
}

function buildBark(plan: FeastPlan): THREE.Mesh | null {
    const parts: THREE.BufferGeometry[] = [];
    for (const t of plan.tubes) {
        if (t.material === 'bark') parts.push(tubeGeo(t.points, t.radius, t.radialSegments));
    }
    const merged = mergeAll(parts);
    if (!merged) return null;
    const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(FEAST_COLORS.bark),
        metalness: 0.0,
        roughness: 0.88,
        emissive: new THREE.Color('#17102a'),
        emissiveIntensity: 0.5,
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = 'feast_bark';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
}

function makeInstanced(
    name: string,
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number,
): THREE.InstancedMesh {
    const im = new THREE.InstancedMesh(geo, mat, count);
    im.name = name;
    im.castShadow = false;
    im.receiveShadow = false;
    im.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    return im;
}

function buildStars(specs: StarSpec[]): THREE.InstancedMesh | null {
    if (!specs.length) return null;
    const geo = makeStarGeometry();
    const mat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        toneMapped: false,
        side: THREE.DoubleSide,
        fog: false,
    });
    const im = makeInstanced('feast_stars', geo, mat, specs.length);
    for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        _euler.set(0, s.yaw, 0, 'YXZ');
        _quat.setFromEuler(_euler);
        _pos.set(s.x, s.y, s.z);
        _scale.setScalar(s.size);
        _mat.compose(_pos, _quat, _scale);
        im.setMatrixAt(i, _mat);
        _col.set(s.color).multiplyScalar(1.3);
        im.setColorAt(i, _col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    return im;
}

function buildCrystals(specs: CrystalSpec[]): THREE.InstancedMesh | null {
    if (!specs.length) return null;
    const geo = new THREE.OctahedronGeometry(1, 0);
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        metalness: 0.25,
        roughness: 0.16,
        emissive: new THREE.Color('#4f6ea8'),
        emissiveIntensity: 0.75,
        flatShading: true,
    });
    const im = makeInstanced('feast_crystals', geo, mat, specs.length);
    for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        _euler.set(0, s.yaw, 0, 'YXZ');
        _quat.setFromEuler(_euler);
        _pos.set(s.x, s.y, s.z);
        _scale.set(s.size * 0.42, s.size, s.size * 0.42);
        _mat.compose(_pos, _quat, _scale);
        im.setMatrixAt(i, _mat);
        _col.set(s.color).multiplyScalar(1.2);
        im.setColorAt(i, _col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    return im;
}

function buildBeads(specs: BeadSpec[]): THREE.InstancedMesh | null {
    if (!specs.length) return null;
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        metalness: 0.70,
        roughness: 0.22,
        emissive: new THREE.Color('#5a3c18'),
        emissiveIntensity: 0.55,
    });
    const im = makeInstanced('feast_beads', geo, mat, specs.length);
    for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        _pos.set(s.x, s.y, s.z);
        _quat.identity();
        _scale.setScalar(s.size);
        _mat.compose(_pos, _quat, _scale);
        im.setMatrixAt(i, _mat);
        _col.set(s.color).multiplyScalar(1.2);
        im.setColorAt(i, _col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    return im;
}

function buildRoses(specs: RoseSpec[]): THREE.InstancedMesh | null {
    if (!specs.length) return null;
    const geo = makeRoseGeometry();
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.48,
        metalness: 0.02,
        emissive: new THREE.Color('#4a1626'),
        emissiveIntensity: 0.55,
        side: THREE.DoubleSide,
    });
    const im = makeInstanced('feast_roses', geo, mat, specs.length);
    for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        _vec.set(s.dir.x, s.dir.y, s.dir.z).normalize();
        _quat.setFromUnitVectors(AXIS_Z, _vec);
        _quat2.setFromAxisAngle(AXIS_Z, s.roll);
        _quat.multiply(_quat2);
        _pos.set(s.x, s.y, s.z);
        _scale.setScalar(s.size);
        _mat.compose(_pos, _quat, _scale);
        im.setMatrixAt(i, _mat);
        _col.set(s.color).multiplyScalar(1.15);
        im.setColorAt(i, _col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    return im;
}

function buildBlues(specs: BlueSpec[]): THREE.InstancedMesh | null {
    if (!specs.length) return null;
    const geo = new THREE.IcosahedronGeometry(1, 1);
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        metalness: 0.05,
        roughness: 0.45,
        emissive: new THREE.Color('#2a3f7a'),
        emissiveIntensity: 0.6,
        flatShading: true,
    });
    const im = makeInstanced('feast_blues', geo, mat, specs.length);
    for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        _pos.set(s.x, s.y, s.z);
        _quat.identity();
        _scale.setScalar(s.size);
        _mat.compose(_pos, _quat, _scale);
        im.setMatrixAt(i, _mat);
        _col.set(s.color).multiplyScalar(1.25);
        im.setColorAt(i, _col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    return im;
}

function buildLeaves(specs: LeafSpec[]): THREE.InstancedMesh | null {
    if (!specs.length) return null;
    const geo = makeLeafGeometry();
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.62,
        metalness: 0.06,
        emissive: new THREE.Color('#16263c'),
        emissiveIntensity: 0.55,
        side: THREE.DoubleSide,
    });
    const im = makeInstanced('feast_leaves', geo, mat, specs.length);
    for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        _vec.set(s.dir.x, s.dir.y, s.dir.z).normalize();
        _quat.setFromUnitVectors(AXIS_X, _vec);
        _quat2.setFromAxisAngle(AXIS_X, s.roll);
        _quat.multiply(_quat2);
        _pos.set(s.x, s.y, s.z);
        _scale.set(s.len, s.wid / 0.40, s.len);
        _mat.compose(_pos, _quat, _scale);
        im.setMatrixAt(i, _mat);
        _col.set(s.color).multiplyScalar(1.15);
        im.setColorAt(i, _col);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    return im;
}

/** 原球冠的占地只用来给图集伞冠定尺寸；冠片在 useEffect 中异步挂载。 */
function makeRingTrees(trees: TreeSpec[]): RingTree[] {
    return trees.map((tree) => {
        let top = tree.baseY + tree.height * 0.72;
        let span = 0;
        for (const b of tree.blobs) {
            top = Math.max(top, b.y + b.r * 0.9);
            span = Math.max(span, Math.hypot(b.x - tree.x, b.z - tree.z) + b.r);
        }
        return {
            x: tree.x, z: tree.z, h: Math.max(1, top - tree.baseY),
            top, width: span * 2,
            asset: tree.height > 4.5 ? 'tree_b' : 'tree_a',
        };
    });
}

/** 桌下地毯：贴合真实地形（逐顶点采样 worldHeightCPU），带暖色自发光贴图。 */
function buildRug(plan: FeastPlan): THREE.Mesh | null {
    const tex = makeRugTexture();
    if (!tex) return null;
    const R = plan.rugRadius;
    const geo = new THREE.PlaneGeometry(R * 2, R * 2, 44, 44);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const z = pos.getZ(i);
        pos.setY(i, worldHeightCPU(BANQUET_X + x, BANQUET_Z + z) - plan.floorY + 0.035);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        alphaTest: 0.45,
        roughness: 0.92,
        metalness: 0.02,
        emissive: new THREE.Color('#ffe2b8'),
        emissiveMap: tex,
        emissiveIntensity: 0.32,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'feast_rug';
    mesh.renderOrder = 1;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    return mesh;
}

export function buildFeastDecor(): THREE.Group {
    const floorY = footprintTop(
        BANQUET_X, BANQUET_Z, BANQUET_YAW, TABLE_R, TABLE_R, worldHeightCPU,
    );
    const plan = planFeastLayout({
        tableX: BANQUET_X,
        tableZ: BANQUET_Z,
        tableR: TABLE_R,
        tableH: TABLE_H,
        floorY,
        groundAt: worldHeightCPU,
        mainSeat: CAKE_STAND_XZ,
    });
    const group = new THREE.Group();
    group.name = 'feast_decor';
    group.position.set(BANQUET_X, floorY, BANQUET_Z);
    // 先隐藏：prepare 期只构建不显示，也不产生碰撞；真正显示由组件按 showFeast 打开。
    group.visible = false;
    group.userData.floorY = floorY;
    group.userData.planStats = plan.stats;
    group.userData.ringTrees = makeRingTrees(plan.trees);
    group.userData.colliders = plan.colliders;

    const add = (m: THREE.Object3D | null) => {
        if (m) group.add(m);
    };
    const ribbons = buildFeastRibbonMesh({
        tableX: BANQUET_X, tableZ: BANQUET_Z, floorY, groundAt: worldHeightCPU,
    });
    add(ribbons?.mesh ?? null);
    add(buildRug(plan));
    add(buildTableTrim({ tableR: TABLE_R, tableH: TABLE_H }));
    add(buildGold(plan));
    add(buildBark(plan));
    add(buildStars(plan.stars));
    add(buildCrystals(plan.crystals));
    add(buildBeads(plan.beads));
    add(buildRoses(plan.roses));
    add(buildBlues(plan.blues));
    add(buildLeaves(plan.leaves));
    add(buildHaloMesh(plan.halos));

    LAST_STATS = {
        ...plan.stats,
        floorY: +floorY.toFixed(3),
        rugRadius: plan.rugRadius,
        mainApexY: +plan.mainApexY.toFixed(2),
        chandelier: plan.chandelier,
        canopyTrees: plan.trees.length,
        ribbonPieces: ribbons?.pieces ?? 0,
        colliders: plan.colliders.length,
        meshes: group.children.length,
    };
    console.log(
        `[feast-decor] 金管 ${plan.stats.tubes}｜灯珠 ${plan.stats.bulbs}｜挂星 ${plan.stats.stars}`
        + `｜水晶 ${plan.stats.crystals}｜珠 ${plan.stats.beads}｜玫瑰 ${plan.stats.roses}`
        + `｜银蓝花 ${plan.stats.blues}｜叶 ${plan.stats.leaves}｜树 ${plan.stats.trees}`
        + `｜光晕 ${plan.stats.halos}｜落地物离椅外沿最小 ${plan.stats.minFootClear.toFixed(2)} m`
        + `（椅外沿 ${plan.stats.chairOuter.toFixed(2)} m）｜主位遮挡=${plan.stats.mainSeatBlocked}`,
    );
    // 独立于 Banquet 的碰撞注册：不依赖桌椅是否已挂载；随根组显隐/平移。
    // 放在全部几何构建成功之后，构建异常时不会留下已注册的隐藏碰撞。
    group.userData.releaseDecorColliders = registerDecorColliders(group, plan.colliders);
    return group;
}

/* 世界循环定位的最近副本偏移（模块级复用，避免每帧分配）。 */
function placeAtNearestCopy(group: THREE.Group, camera: THREE.Camera): number {
    const x = camera.position.x - BANQUET_X;
    const z = camera.position.z - BANQUET_Z;
    nearestRegionCenter(x, z, 0, 0, _loopOff);
    const floorY = group.userData.floorY as number;
    group.position.set(BANQUET_X + _loopOff.x, floorY, BANQUET_Z + _loopOff.z);
    return Math.hypot(x - _loopOff.x, z - _loopOff.z);
}

/**
 * 释放本组件自建的 GPU 资源：每个网格的几何/材质/贴图、InstancedMesh 实例缓冲。
 * 这里不会碰到任何共享素材（GLB 缓存、Banquet 的材质/贴图都不在本组里）。
 */
export function disposeFeastGroup(group: THREE.Group): void {
    const release = group.userData.releaseDecorColliders as (() => void) | undefined;
    release?.();
    delete group.userData.releaseDecorColliders;
    const disposed = new Set<THREE.Material>();
    group.traverse((o) => {
        const mesh = o as THREE.Mesh & { isInstancedMesh?: boolean; dispose?: () => void };
        if (!mesh.isMesh) return;
        if (mesh.isInstancedMesh && typeof mesh.dispose === 'function') mesh.dispose();
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) {
            if (!m || disposed.has(m)) continue;
            disposed.add(m);
            const mat = m as THREE.MeshStandardMaterial;
            const textures = new Set<THREE.Texture>();
            for (const key of [
                'map', 'emissiveMap', 'alphaMap', 'normalMap', 'roughnessMap',
                'metalnessMap', 'aoMap', 'bumpMap', 'displacementMap', 'specularMap',
            ] as const) {
                const t = (mat as unknown as Record<string, unknown>)[key] as THREE.Texture | null | undefined;
                if (t && typeof t.dispose === 'function') textures.add(t);
            }
            for (const t of textures) t.dispose();
            mat.dispose();
        }
    });
    group.removeFromParent();
    group.clear();
}

/* ══════════════════════════════════════════════════════════════════════════
 * 3. 组件
 * ══════════════════════════════════════════════════════════════════════════ */

/** 把一次性准备工作放进浏览器空闲时段；没有 requestIdleCallback 时降级到下一拍。 */
function scheduleIdle(fn: () => void, timeout: number): () => void {
    const w = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
        const id = w.requestIdleCallback(fn, { timeout });
        return () => w.cancelIdleCallback?.(id);
    }
    const id = window.setTimeout(fn, 0);
    return () => window.clearTimeout(id);
}

export function FeastDecor({ visible = true, prepare = false }: { visible?: boolean; prepare?: boolean }) {
    const groupRef = useRef<THREE.Group | null>(null);
    const scene = useThree((s) => s.scene);
    const [rev, setRev] = useState(0);
    const active = DECOR_ON && (visible || prepare);
    // 构建回调可能是延迟到空闲时段才跑的：以最新 prop 为准，避免 prepare 期建好后
    // 已经切到 feast 却把组设成隐藏，或反过来在隐藏期亮一帧。
    const visibleRef = useRef(visible);
    visibleRef.current = visible;
    const buildNowRef = useRef<(() => void) | null>(null);

    /* 几何 / 贴图只在首次激活时建一次：prepare 期（委托后段、未入宴）在空闲回调里建好
     * 并隐藏保存；切宴（visible=true）直接复用同一组，不再当场构建。离开两者才释放。 */
    useEffect(() => {
        if (!active) return;
        let cancelled = false;
        let cancelIdle: (() => void) | null = null;
        let canopyStarted = false;
        const build = () => {
            if (cancelled) return;
            let g = groupRef.current;
            if (!g) {
                try {
                    g = buildFeastDecor();
                } catch (e) {
                    console.error('[feast-decor] 构建失败', e);
                    return;
                }
                g.visible = visibleRef.current;
                groupRef.current = g;
                LAST_GROUP = g;
                setRev((n) => n + 1);
            }
            if (canopyStarted) return;
            canopyStarted = true;
            const built = g;
            const ringTrees = built.userData.ringTrees as RingTree[] | undefined;
            if (!ringTrees?.length) return;
            // 图集异步载入，不阻塞主布景；卸载后才到的纹理立即释放。
            loadRingCanopyTexture().then((tex) => {
                if (cancelled || groupRef.current !== built) {
                    tex.dispose();
                    return;
                }
                const canopy = buildRingCanopies(ringTrees, tex);
                if (!canopy) {
                    tex.dispose();
                    return;
                }
                built.add(canopy);
                LAST_STATS = { ...LAST_STATS, meshes: built.children.length };
                // 让预热 session 重新扫描，把新加的冠层也纳入预编译。
                setRev((n) => n + 1);
            }).catch(() => {
                if (!cancelled) console.warn('[feast-decor] 树冠图集加载失败，保留树干与灯串');
            });
        };
        // 委托后段（prepare）走空闲回调；一旦 visible 变 true，立即取消空闲并同步建好，
        // 不让宴会第一帧空等。
        buildNowRef.current = () => {
            if (cancelIdle) {
                cancelIdle();
                cancelIdle = null;
            }
            build();
        };
        // 直接可见时保持原同步构建；只有委托后段的隐藏准备才进空闲回调。
        if (visibleRef.current) build();
        else cancelIdle = scheduleIdle(build, 300);
        return () => {
            cancelled = true;
            cancelIdle?.();
            buildNowRef.current = null;
            // 隐藏且不在准备期 / 组件卸载：释放本组件自建的几何/材质/纹理
            const built = groupRef.current;
            if (!built) return;
            groupRef.current = null;
            if (LAST_GROUP === built) LAST_GROUP = null;
            disposeFeastGroup(built);
            setRev((n) => n + 1);
        };
        // visible 只决定首次构建时机：active 不变时（prepare -> visible）复用原组。
    }, [active]);

    // prepare 建组尚未触发时（还在空闲队列里）就切到 visible：立即构建并挂载。
    useEffect(() => {
        if (visible) buildNowRef.current?.();
    }, [visible]);

    /* 隐藏准备期的材质预热：复用 Banquet 的零图元预热接口（每帧至多 1 个 mesh 临时挂到
     * 主 scene、drawRange=0 走真实主渲染管线，下一帧完整还原）。不调用 compileAsync
     * （副场景 target 与主渲染不一致，Banquet 已实测失败），不碰相机、不整场重编。 */
    const warmRef = useRef<BanquetWarmSession | null>(null);
    useLayoutEffect(() => {
        const group = groupRef.current;
        if (!active || visible || !group || !scene) return;
        const session = createBanquetWarm({ root: group, scene, enabled: true });
        warmRef.current = session;
        group.userData.feastWarm = session.stats;
        const w = window as unknown as Record<string, unknown>;
        const probe = () => session.snapshot();
        w.__feastDecorWarm = probe;
        return () => {
            session.dispose();
            if (warmRef.current === session) warmRef.current = null;
            if (group.userData.feastWarm === session.stats) delete group.userData.feastWarm;
            if (w.__feastDecorWarm === probe) delete w.__feastDecorWarm;
        };
    }, [rev, active, visible, scene]);

    useFrame(({ camera, clock }) => {
        const g = groupRef.current;
        if (!g) return;
        const session = warmRef.current;
        // 只在隐藏准备期推进预热；可见时 session 已在 layout cleanup 里还原并释放。
        if (session && !visible) session.step(camera, clock.elapsedTime * 1000);
        const dist = placeAtNearestCopy(g, camera);
        g.visible = visible && dist * dist < HIDE_R * HIDE_R;
    });

    const group = groupRef.current;
    // 准备期不挂进场景（玩家未入宴绝不可见）；可见后复用同一个已建好的组。
    if (!DECOR_ON || !group || !visible) return null;
    return <primitive object={group} visible />;
}

if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).__feastDecor = () => ({
        on: DECOR_ON,
        built: !!LAST_GROUP,
        visible: LAST_GROUP ? LAST_GROUP.visible : false,
        ...LAST_STATS,
    });
}
