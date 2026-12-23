/**
 * candle-glow.test.mjs —— P2 温暖生日宴：香槟金烛光贴片 / 蛋糕金暖材质的定向测试。
 * 不启动浏览器、不跑全量测试；只验证本任务新增的 CandleGlow.ts 纯逻辑与 Banquet.tsx 接线。
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import {
    AdditiveBlending,
    BoxGeometry,
    Color,
    DataTexture,
    DoubleSide,
    Group,
    Mesh,
    MeshBasicMaterial,
    MeshStandardMaterial,
} from 'three';

const {
    CANDLE_GLOW_NAME,
    TABLE_POOL_RADIUS,
    FLAME_HALO_RADIUS,
    TABLE_POOL_LIFT,
    PLATE_POOL_LIFT,
    PLATE_GLOW_REACH,
    FLAME_HALO_STRENGTH,
    TABLE_POOL_STRENGTH,
    CANDLE_FLAME_BOOST,
    CAKE_CREAM_EMISSIVE_INTENSITY,
    CAKE_PINK_EMISSIVE_INTENSITY,
    planCandleGlow,
    createCandleGlow,
    disposeCandleGlow,
    findFlameLocalPoints,
    warmCandleFlameMaterials,
    applyCakeCandlelight,
} = await import('../src/components/venue/CandleGlow.ts');

const CANDLES = [
    { x: -1.12, y: 0.78, z: -0.81, flames: [{ x: -1.10, y: 1.02, z: -0.80 }, { x: -1.16, y: 1.00, z: -0.84 }] },
    { x: 1.02, y: 0.78, z: -0.93, flames: [{ x: 1.00, y: 1.03, z: -0.92 }] },
    { x: 1.02, y: 0.78, z: 0.93, flames: [{ x: 1.00, y: 1.01, z: 0.91 }] },
    { x: -1.12, y: 0.78, z: 0.81, flames: [{ x: -1.14, y: 1.02, z: 0.83 }] },
];
const TABLE_TOP = 0.78;

test('贴片规划：每支蜡烛一片桌面光池 + 每个真实火苗两片小柔光 + 近烛盘子暖池', () => {
    const plates = [
        { x: -1.55, y: TABLE_TOP + 0.045, z: -1.45 },  // 近烛盘（距最近烛 ≈0.78 m）
        { x: 0.2, y: TABLE_TOP + 0.045, z: 1.6 },      // 远盘（距最近烛 > PLATE_GLOW_REACH）
    ];
    const patches = planCandleGlow({ candles: CANDLES, plates, tabletopY: TABLE_TOP });
    const table = patches.filter((p) => p.kind === 'table');
    const halo = patches.filter((p) => p.kind === 'halo');
    const plate = patches.filter((p) => p.kind === 'plate');

    assert.equal(table.length, CANDLES.length);
    const flameCount = CANDLES.reduce((a, c) => a + c.flames.length, 0);
    assert.equal(flameCount, 5);
    assert.equal(halo.length, flameCount * 2, '每个真实火苗两片十字柔光');
    assert.equal(plate.length, 1, '只有近烛盘生成暖池，远盘跳过');

    for (const p of table) {
        assert.equal(p.plane, 'xz');
        assert.equal(p.y, TABLE_TOP + TABLE_POOL_LIFT);
        assert.ok(p.w <= TABLE_POOL_RADIUS * 2 + 1e-9, '桌面光池不能扩成大光斑');
        assert.ok(p.color[0] > p.color[1] && p.color[1] > p.color[2], '香槟金色对应 r>g>b');
    }
    for (const p of halo) {
        assert.ok(p.w <= FLAME_HALO_RADIUS * 2 + 1e-9, '火苗柔光保持微小');
        assert.ok(p.h <= FLAME_HALO_RADIUS * 2 + 1e-9);
        assert.ok(p.strength <= FLAME_HALO_STRENGTH + 1e-9);
        assert.equal(p.plane === 'xy' || p.plane === 'zy', true, '竖直十字面而非球/方块');
    }
    assert.equal(plate[0].y, plates[0].y + PLATE_POOL_LIFT);
    assert.ok(plate[0].strength > 0 && plate[0].strength < TABLE_POOL_STRENGTH, '盘面暖池弱于桌面主池');
    assert.ok(plate[0].plane === 'xz');

    // 近烛盘更暖：把盘子贴近蜡烛，强度必须上升
    const near = planCandleGlow({
        candles: CANDLES,
        plates: [{ x: CANDLES[0].x + 0.3, y: TABLE_TOP + 0.045, z: CANDLES[0].z }],
        tabletopY: TABLE_TOP,
    }).filter((p) => p.kind === 'plate')[0];
    assert.ok(near.strength > plate[0].strength);
    // 远盘不生成
    const far = planCandleGlow({
        candles: CANDLES,
        plates: [{ x: 50, y: TABLE_TOP, z: 50 }],
        tabletopY: TABLE_TOP,
    }).filter((p) => p.kind === 'plate');
    assert.equal(far.length, 0);
    assert.ok(PLATE_GLOW_REACH > 0.5 && PLATE_GLOW_REACH < 2);

    // 无蜡烛 → 无贴片
    assert.deepEqual(planCandleGlow({ candles: [], plates, tabletopY: TABLE_TOP }), []);
});

test('单批加色贴片：1 个 Mesh、加色混合、深度遮挡但不写深度、径向 alpha 贴图、无投影', () => {
    const patches = planCandleGlow({ candles: CANDLES, tabletopY: TABLE_TOP });
    const mesh = createCandleGlow(patches);
    assert.ok(mesh && mesh.isMesh);
    assert.equal(mesh.name, CANDLE_GLOW_NAME);
    assert.equal(mesh.castShadow, false);
    assert.equal(mesh.receiveShadow, false);
    const mat = mesh.material;
    assert.ok(mat instanceof MeshBasicMaterial);
    assert.equal(mat.transparent, true);
    assert.equal(mat.blending, AdditiveBlending);
    assert.equal(mat.depthWrite, false);
    assert.equal(mat.depthTest, true, '保留真实几何遮挡');
    assert.equal(mat.side, DoubleSide);
    assert.equal(mat.vertexColors, true);
    assert.equal(mat.toneMapped, false);
    assert.ok(mat.map instanceof DataTexture, '径向羽化 alpha 贴图，非方块');
    const pos = mesh.geometry.getAttribute('position');
    const col = mesh.geometry.getAttribute('color');
    assert.equal(pos.count, patches.length * 4);
    assert.equal(col.count, patches.length * 4);
    assert.equal(mesh.geometry.getIndex().count, patches.length * 6);
    // 顶点色保持克制，不能把桌/盘加爆白（峰值 < 1）
    for (let i = 0; i < col.count; i++) {
        assert.ok(col.getX(i) <= 1 && col.getY(i) <= 1 && col.getZ(i) <= 1);
    }
    assert.equal(createCandleGlow([]), null, '无贴片不占 draw call');

    // 释放：几何/材质/贴图各自 dispose，且只移除自己
    const root = new Group();
    const other = new Group();
    other.name = 'keep_me';
    root.add(other, mesh);
    let geoDisposed = 0, matDisposed = 0, texDisposed = 0;
    mesh.geometry.addEventListener('dispose', () => { geoDisposed++; });
    mat.addEventListener('dispose', () => { matDisposed++; });
    mat.map.addEventListener('dispose', () => { texDisposed++; });
    assert.equal(disposeCandleGlow(root), 1);
    assert.equal(root.children.length, 1);
    assert.equal(root.children[0], other, '不得误删其它家具');
    assert.equal(geoDisposed, 1);
    assert.equal(matDisposed, 1);
    assert.equal(texDisposed, 1);
});

test('真实火苗定位 + 只提亮 flame 材质（蜡体不动、重复调用幂等）', () => {
    const wax = new MeshStandardMaterial({ color: new Color(0.9, 0.85, 0.75) });
    wax.name = 'brass_candleholders_candles';
    const flame = new MeshStandardMaterial({ color: new Color(0.8, 0.7, 0.5) });
    flame.name = 'brass_candleholders_flame';
    flame.emissive.setRGB(1, 1, 1);
    flame.emissiveIntensity = 0.3;
    const geo = new BoxGeometry(1, 1, 1);
    const mesh = new Mesh(geo, [wax, flame]);
    const root = new Group();
    const holder = new Group();
    holder.position.set(0.25, 0, 0);
    holder.add(mesh);
    root.add(holder);
    root.updateMatrixWorld(true);

    const pts = findFlameLocalPoints(root);
    assert.equal(pts.length, 1, '只取 flame 材质对应分组的包围盒中心');
    // BoxGeometry 的 group 1 是 -x 面，中心在 (-0.5,0,0) + holder 0.25
    assert.ok(Math.abs(pts[0].x + 0.25) < 1e-6);
    assert.ok(Math.abs(pts[0].y) < 1e-6 && Math.abs(pts[0].z) < 1e-6);

    const n = warmCandleFlameMaterials(root, 0.816);
    assert.equal(n, 1);
    assert.ok(Math.abs(flame.emissiveIntensity - 0.816 * CANDLE_FLAME_BOOST) < 1e-6);
    assert.ok(flame.emissive.r > flame.emissive.g && flame.emissive.g > flame.emissive.b, '火苗中心偏香槟金暖白');
    assert.equal(wax.emissiveIntensity, 1, '蜡体/黄铜不被动');
    assert.deepEqual(wax.emissive.toArray(), [0, 0, 0]);
    warmCandleFlameMaterials(root, 0.816);
    assert.ok(Math.abs(flame.emissiveIntensity - 0.816 * CANDLE_FLAME_BOOST) < 1e-6, '重复调用幂等');
    assert.equal(warmCandleFlameMaterials(root, 0), 0, '?bemis=0 时不越权提亮');
    geo.dispose();
    wax.dispose();
    flame.dispose();
});

test('蛋糕金暖材质：奶油/粉层提升受控、冷色装饰不动、显式自发光不覆盖、幂等', () => {
    const mk = (name, r, g, b) => {
        const m = new MeshStandardMaterial({ color: new Color(r, g, b), roughness: 1, metalness: 0 });
        m.name = name;
        m.emissive.setRGB(0, 0, 0);
        m.emissiveIntensity = 0;
        return m;
    };
    const cream = mk('mat21', 1, 1, 1);
    const pink = mk('mat6', 0.94, 0.5, 0.65);
    const red = mk('mat7', 0.87, 0.12, 0.29);
    const blueGrey = mk('mat15', 0.63, 0.7, 0.72);
    const teal = mk('mat16', 0.19, 0.28, 0.34);
    const purple = mk('mat1', 0.34, 0.02, 0.44);
    const explicit = mk('mat_explicit', 1, 1, 1);
    explicit.emissive.setRGB(0.2, 0.2, 0.2);
    explicit.emissiveIntensity = 0.26;
    const mats = [cream, pink, red, blueGrey, teal, purple, explicit];
    const root = new Group();
    for (const m of mats) root.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), m));

    assert.equal(applyCakeCandlelight(root, false), 0);
    const n = applyCakeCandlelight(root, true);
    assert.equal(n, 4, '仅白奶油 + 3 个粉/红层命中');
    // 奶油：暖奶油且不爆白
    assert.ok(cream.color.r >= cream.color.g && cream.color.g > cream.color.b);
    assert.ok(cream.color.r <= 1 && cream.color.g <= 1 && cream.color.b <= 1);
    assert.ok(cream.emissive.r > cream.emissive.g && cream.emissive.g > cream.emissive.b);
    assert.ok(cream.emissiveIntensity <= 0.08 && cream.emissiveIntensity >= CAKE_CREAM_EMISSIVE_INTENSITY - 1e-9);
    assert.ok(cream.emissive.r * cream.emissiveIntensity < 0.1, '金色自发光远低于过曝阈值');
    // 粉层：保粉（r 主导）且有暖意
    for (const m of [pink, red]) {
        assert.ok(m.color.r > m.color.b, '粉色暗纹保留粉调');
        assert.ok(m.emissiveIntensity <= CAKE_PINK_EMISSIVE_INTENSITY + 1e-9);
        assert.ok(m.emissive.r > m.emissive.b, '粉层反射金光而非冷白');
    }
    // 冷色装饰不碰
    assert.deepEqual(blueGrey.color.toArray(), [0.63, 0.7, 0.72]);
    assert.deepEqual(teal.color.toArray(), [0.19, 0.28, 0.34]);
    assert.deepEqual(purple.color.toArray(), [0.34, 0.02, 0.44]);
    assert.equal(blueGrey.emissiveIntensity, 0);
    // 显式自发光（?bemis_cake=0.26）既不覆盖，也不重复乘色
    assert.equal(explicit.emissiveIntensity, 0.26);
    assert.deepEqual(explicit.emissive.toArray(), [0.2, 0.2, 0.2]);
    const creamSnap = cream.color.toArray();
    assert.equal(applyCakeCandlelight(root, true), 0, '同一批材质再次调用不得重复叠暖');
    assert.deepEqual(cream.color.toArray(), creamSnap);

    for (const o of root.children) o.geometry.dispose();
    for (const m of mats) m.dispose();
    root.clear();
});

test('Banquet.tsx 接线：默认 WARM.material 分支启用且只加 1 个合批网格，无点光/新灯', () => {
    const src = readFileSync(new URL('../src/components/venue/Banquet.tsx', import.meta.url), 'utf8');
    assert.match(src, /WARM\.material && glowCandles\.length/);
    assert.match(src, /planCandleGlow\(/);
    assert.match(src, /createCandleGlow\(/);
    assert.match(src, /warmCandleFlameMaterials\(/);
    assert.match(src, /applyCakeCandlelight\(cakeTpl, true\)/);
    assert.match(src, /if \(cancelled\) \{\s*disposeCandleGlow\(g\);/);
    assert.doesNotMatch(src, /useEffect\(\(\) => \{\s*if \(!group\) return;\s*return \(\) => \{ disposeCandleGlow/,
        'StrictMode 双挂载下不得在 effect cleanup 里 dispose 在用烛光网格');
    assert.equal((src.match(/root\.add\(glow\)/g) ?? []).length, 1, '烛光只增加 1 个 Mesh');
    assert.doesNotMatch(src, /createCakeWarmLight\(/);
    assert.doesNotMatch(src, /<pointLight/);
    assert.doesNotMatch(src, /new THREE\.PointLight/);
});
