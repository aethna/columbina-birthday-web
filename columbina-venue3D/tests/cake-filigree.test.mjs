import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    buildCakeFiligreeGeometry,
    buildCrownStarGeometry,
    createDecorMaterial,
    DecorGeometryBuilder,
    cakeCrownLayout,
    cakePlacement,
    cakePlacedY,
    moonBandLayout,
    CAKE_LIFT_Y,
    CAKE_MIN_Y,
    CAKE_MODEL_H,
    CAKE_MODEL_TOP_Y,
    CAKE_TOP_FACE_Y,
    MOON_BAND_PAD,
} from '../src/components/venue/cakeFiligree.ts';
import {
    buildTabletopInlayGeometry,
    TABLETOP_INLAY_LIFT,
} from '../src/components/venue/tableTrim.ts';

/* 实测自 Wedding_Cake_3tier_CCBY3.glb 的各层包络（与 Banquet.measureCakeTiers 同口径）。 */
function defaultTiers() {
    return {
        baseRim: { cx: 0.055, cz: -0.005, rx: 0.706, rz: 0.725 },
        tier1: { cx: 0.054, cz: 0.001, rx: 0.633, rz: 0.632 },
        tier1Low: { cx: 0.05, cz: -0.001, rx: 0.6, rz: 0.601 },
        tier1Mid: { cx: 0.052, cz: 0.013, rx: 0.619, rz: 0.62 },
        tier1Top: { cx: 0.058, cz: 0.0, rx: 0.632, rz: 0.634 },
        tier2: { cx: 0.039, cz: 0.008, rx: 0.459, rz: 0.457 },
        tier2Low: { cx: 0.038, cz: 0.011, rx: 0.458, rz: 0.459 },
        tier2Top: { cx: 0.034, cz: 0.011, rx: 0.471, rz: 0.458 },
        tier3: { cx: 0.022, cz: 0.019, rx: 0.313, rz: 0.31 },
        tier3Low: { cx: 0.029, cz: 0.018, rx: 0.311, rz: 0.31 },
    };
}

test('共享装饰材质：顶点色、非透明、默认零自发光', () => {
    const m = createDecorMaterial();
    assert.equal(m.vertexColors, true);
    assert.equal(m.transparent, false);
    assert.equal(m.emissive.getHex(), 0);
    assert.equal(m.emissiveIntensity, 0);
});

test('蛋糕花丝贴实测包络：金边 6 道 + 珍珠串 16 + 新月 20 + 水滴 20，无越界', () => {
    const f = buildCakeFiligreeGeometry({ tiers: defaultTiers(), topY: 1.011, baseY: -0.955 });
    assert.ok(f, '应生成花丝几何');
    assert.equal(f.counts.bands, 6);
    assert.equal(f.counts.swags, 16);
    assert.equal(f.counts.crescents, 20);
    assert.equal(f.counts.teardrops, 20);
    assert.ok(f.triangles > 1200 && f.triangles < 1600, `花丝三角预算 ${f.triangles}`);
    const p = f.geometry.getAttribute('position');
    const c = f.geometry.getAttribute('color');
    assert.ok(p && c && f.geometry.index);
    let hasGold = false, hasIce = false, hasCream = false;
    for (let i = 0; i < p.count; i++) {
        assert.ok(Number.isFinite(p.getX(i)) && Number.isFinite(p.getY(i)) && Number.isFinite(p.getZ(i)));
        const y = p.getY(i);
        assert.ok(y > -0.93 && y < 0.90, `花丝 y=${y} 超出蛋糕层高`);
        const r = c.getX(i), g = c.getY(i), b = c.getZ(i);
        for (const v of [r, g, b]) assert.ok(v >= 0 && v <= 1);
        if (r > 0.8 && g > 0.68 && b < 0.75) hasGold = true;
        if (b > r * 1.08 && b > 0.6) hasIce = true;
        if (r > 0.9 && g > 0.88 && b > 0.78) hasCream = true;
    }
    assert.ok(hasGold && hasIce && hasCream, '浅金/冰蓝/奶油三种色都应出现');
});

test('顶冠星芒立在蛋糕顶面之上、朝向主位，36 tris', () => {
    const s = buildCrownStarGeometry({ x: 0.03, y: 1.24, z: 0.02, r: 0.11, yaw: Math.PI / 2, offsetX: 0.025 });
    assert.ok(s);
    assert.equal(s.triangles, 36);
    const p = s.geometry.getAttribute('position');
    let minY = Infinity, maxR = 0;
    for (let i = 0; i < p.count; i++) {
        minY = Math.min(minY, p.getY(i));
        maxR = Math.max(maxR, Math.hypot(p.getX(i) - 0.03, p.getZ(i) - 0.02));
    }
    assert.ok(minY > 1.10, `星芒应在顶面 1.011 之上，实得 minY=${minY}`);
    assert.ok(maxR < 0.16, `星芒半径应小于 0.16，实得 ${maxR}`);
    assert.equal(buildCrownStarGeometry({ x: 0, y: 0, z: 0, r: 0 }), null);
});

test('桌面镶嵌：单几何 12 瓣 + 星轨 + 金蓝边框，全部落在蛋糕座外/餐具内', () => {
    const innerR = 0.636, outerR = Math.min(2.4 * 0.56, 0.98 * (4.8 / 3.4) - 0.085);
    const r = buildTabletopInlayGeometry({ tableR: 2.4, innerR, outerR });
    assert.ok(r);
    assert.ok(r.triangles > 700 && r.triangles < 1000, `镶嵌三角 ${r.triangles}`);
    const p = r.geometry.getAttribute('position');
    const c = r.geometry.getAttribute('color');
    assert.ok(p && c && r.geometry.index);
    for (let i = 0; i < p.count; i++) {
        const rad = Math.hypot(p.getX(i), p.getZ(i));
        assert.ok(rad >= innerR - 1e-6 && rad <= outerR + 1e-6, `rad=${rad} 越界`);
        assert.ok(p.getY(i) >= TABLETOP_INLAY_LIFT - 1e-9 && p.getY(i) <= TABLETOP_INLAY_LIFT + 0.005);
    }
    const candleInnerEdge = 0.98 * (4.8 / 3.4) - 0.07;
    assert.ok(outerR < candleInnerEdge, '外缘不压烛台/食品');
    assert.equal(buildTabletopInlayGeometry({ tableR: 2.4, innerR: 1.1, outerR: 1.0 }), null);
    assert.equal(buildTabletopInlayGeometry({ tableR: 2.4, innerR: 0.6, outerR: 2.39 }), null);
});

test('新增可见三角净增 < 3000；花丝/星芒可并入同一合并几何', () => {
    const f = buildCakeFiligreeGeometry({ tiers: defaultTiers(), topY: 1.011, baseY: -0.955 });
    const s = buildCrownStarGeometry({ x: 0.03, y: 1.24, z: 0.02, r: 0.11 });
    const inlay = buildTabletopInlayGeometry({ tableR: 2.4, innerR: 0.636, outerR: 1.2985 });
    const total = f.triangles + s.triangles + inlay.triangles;
    assert.ok(total < 3000, `新增三角合计 ${total} 应 < 3000`);
    const b = new DecorGeometryBuilder();
    b.appendGeometry(f.geometry);
    b.appendGeometry(s.geometry);
    assert.equal(b.triangles, f.triangles + s.triangles);
    assert.equal(b.toGeometry().getAttribute('position').count, f.geometry.getAttribute('position').count
        + s.geometry.getAttribute('position').count);
});

test('Banquet 接线回归：bmoon 门控照旧、月相合并为单 Mesh、镶嵌 1 批无灯无透明', () => {
    const src = readFileSync(new URL('../src/components/venue/Banquet.tsx', import.meta.url), 'utf8');
    assert.ok(src.includes('if (MOON_ON) {'));
    assert.ok(src.includes('buildMoonDecor(s, envTop, envAll, sb, envAt, tiers, decorMat)'));
    assert.ok(src.includes('b.appendGeometry(f.geometry)'));
    assert.ok(src.includes('b.appendGeometry(star.geometry)'));
    assert.ok(src.includes('new THREE.Mesh(b.toGeometry(), sharedMat ?? createDecorMaterial())'));
    assert.ok(src.includes('buildTabletopInlayGeometry({ tableR: TABLE_R, innerR, outerR })'));
    assert.ok(src.includes("im.name = 'banquet_table_inlay'"));
    assert.ok(src.includes('TABLETOP_INLAY_LIFT'));
    assert.ok(src.includes('const moon = buildMoonDecor') && src.includes('g.add(moon.mesh)'));
});

/* ★ V15：V14 实拍月牙陷在第二层立柱里、花丝埋进模型、底层黑环——根因是蛋糕本体 clone
 *   先 scale(s) 再 position.y = 0.955*s 上桌，而同级 moon.mesh 只 scale 没 lift，
 *   整体比本体低 0.955*s。下面三条用真实 GLB 实测包络（defaultTiers / 顶面 0.955）
 *   验证落位后的相对关系。 */

test('真实落位：本体与装饰共用同一 scale+lift（底面到桌面、顶到 CAKE_H，只抬一次）', () => {
    const H = 1.55;
    const p = cakePlacement(H);
    assert.ok(Math.abs(p.scale - H / CAKE_MODEL_H) < 1e-12);
    assert.ok(Math.abs(p.liftY - CAKE_LIFT_Y * p.scale) < 1e-12);
    /* 模型底面 -0.955 → 桌面 0；整模最高点 1.012 → H。多了/少了 lift 都会错开。 */
    assert.ok(Math.abs(cakePlacedY(CAKE_MIN_Y, p)) < 1e-12, '底面应落在桌面 0');
    assert.ok(Math.abs(cakePlacedY(CAKE_MODEL_TOP_Y, p) - H) < 1e-12, '顶饰尖应到 CAKE_H');
    /* 装饰几何仍是模型局部系（未预先抬升）：顶面 y 必须等于实测 0.955，而不是 1.91。 */
    assert.ok(CAKE_TOP_FACE_Y > 0.9 && CAKE_TOP_FACE_Y < CAKE_MODEL_TOP_Y);
    assert.ok(CAKE_TOP_FACE_Y + CAKE_LIFT_Y > 1.8, '若几何里已抬升，这里会接近 1.91');
});

test('真实落位后：月面帽坐顶层顶面、月牙与冠星都在顶面之上（不重复缩放/抬升）', () => {
    /* 与 Banquet buildMoonDecor 同参数：y=0.60 带实测顶层轮廓 0.340×0.328 / 中心 (0.029,0.018)。 */
    const envTop = { cx: 0.029, cz: 0.018, rx: 0.340, rz: 0.328 };
    const L = cakeCrownLayout(envTop.rx, envTop.rz);
    assert.ok(Math.abs(L.capY - (CAKE_TOP_FACE_Y - 0.002)) < 1e-9);
    assert.ok(L.capY < CAKE_TOP_FACE_Y, '月面帽底圈应压在顶层顶面上，不悬空');
    /* 月牙最低点（crownY - CR）高于帽顶（capY + capR）。 */
    assert.ok(L.crownY - L.crescentR > L.capY + L.capR,
        `月牙最低点 ${(L.crownY - L.crescentR).toFixed(3)} 应高于帽顶 ${(L.capY + L.capR).toFixed(3)}`);
    const star = buildCrownStarGeometry({
        x: envTop.cx, y: L.starY, z: envTop.cz, r: L.starR,
        depth: L.starDepth, yaw: Math.PI / 2, offsetX: L.starOffsetX,
    });
    assert.ok(star, '应生成冠星');
    const p = cakePlacement(1.55);
    star.geometry.computeBoundingBox();
    const minLocalY = star.geometry.boundingBox.min.y;
    const topPlacedY = cakePlacedY(CAKE_TOP_FACE_Y, p);
    const starMinPlacedY = cakePlacedY(minLocalY, p);
    /* 模型局部系里就是模型局部系的坐标（未预抬）：minY ≈ 1.38，不是 2.34。 */
    assert.ok(minLocalY > CAKE_TOP_FACE_Y && minLocalY < 1.6,
        `冠星局部 minY=${minLocalY} 应在顶面 0.955 之上且未预先抬升`);
    /* 落位后：本体同样 +lift ⇒ 冠星仍明显高于顶面。 */
    assert.ok(starMinPlacedY > topPlacedY + 0.2,
        `落位后冠星 minY=${starMinPlacedY.toFixed(3)} 应高于顶面 ${topPlacedY.toFixed(3)} 至少 0.2 m`);
    /* 证明只差一次缩放：落位高差 == 局部高差 * s（没有多加一次 0.955*s）。 */
    assert.ok(Math.abs((starMinPlacedY - topPlacedY) - (minLocalY - CAKE_TOP_FACE_Y) * p.scale) < 1e-9);
    assert.ok(Math.abs(starMinPlacedY - (minLocalY * p.scale + CAKE_LIFT_Y * p.scale)) < 1e-9);
});

test('月相腰带贴中层外壁：y 在中层墙面内，半径≥各方位椭圆+净空（不再悬空黑环）', () => {
    const tiers = defaultTiers();
    const band = moonBandLayout(tiers, null);
    const e = tiers.tier2Top;
    /* 第二层（中层）实测 y ∈ [-0.10, 0.45]（0.50~0.55 是层间台阶/立柱）。 */
    assert.ok(band.y > -0.10 && band.y < 0.45, `腰带 y=${band.y} 应落在中层墙面内`);
    assert.equal(band.cx, e.cx);
    assert.equal(band.cz, e.cz);
    assert.equal(band.pad, MOON_BAND_PAD);
    const maxR = Math.max(e.rx, e.rz);
    assert.ok(band.radius >= maxR * 1.024 + MOON_BAND_PAD - 1e-12, '环半径至少为中层最大半轴×1.024+净空');
    assert.ok(band.radius <= maxR * 1.024 + MOON_BAND_PAD + 1e-9, '环半径不能回退到旧版 ×1.24 的悬空大圈');
    /* 任一徽章方位角（x=sin a, z=cos a）都不得穿进中层截面。 */
    for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const rSurf = 1 / Math.hypot(Math.sin(a) / e.rx, Math.cos(a) / e.rz);
        assert.ok(band.radius >= rSurf * 1.024 + MOON_BAND_PAD - 1e-9,
            `方位 ${k} 徽章心 ${band.radius} 应≥壁面 ${rSurf}×1.024+净空`);
    }
});

test('Banquet V15 接线：本体与 moon.mesh 同用 CAKE_LIFT_Y，月相腰带走 moonBandLayout', () => {
    const src = readFileSync(new URL('../src/components/venue/Banquet.tsx', import.meta.url), 'utf8');
    assert.ok(src.includes('const placed = cakePlacement(CAKE_H)'));
    assert.ok(src.includes('c.scale.setScalar(placed.scale)'));
    assert.ok(src.includes('c.position.y = placed.liftY'));
    assert.ok(src.includes('merged.scale.setScalar(s)'));
    assert.ok(src.includes('merged.position.y = CAKE_LIFT_Y * s'));
    assert.ok(src.includes('cakeCrownLayout(envTop.rx, envTop.rz)'));
    assert.ok(src.includes('moonBandLayout(tiers, envMid)'));
    assert.ok(!/merged\.position\.y\s*=\s*(?:2|1\.91|1\.967)\s*\*/.test(src), '不得重复抬升');
});
