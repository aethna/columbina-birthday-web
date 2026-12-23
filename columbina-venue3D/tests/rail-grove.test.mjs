import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import {
    BufferGeometry, DataTexture, Group, Mesh, MeshBasicMaterial, RGBAFormat, TextureLoader, Vector3,
} from 'three/webgpu';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };

const { firGrovePlan, firBlockingRadius } = await import('../src/components/rail/scenery.ts');
const { buildViaduct } = await import('../src/components/rail/viaduct.ts');
const { addFirFallback, addTree, loadFirNeedles } = await import('../src/components/rail/firNeedles.ts');
const { Facets } = await import('../src/components/rail/sceneryMesh.ts');
const { pushRailStructures } = await import('../src/components/rail/buildingCollision.ts');
const { worldHeightCPU } = await import('../src/core/worldRegions.ts');
const { nearestRail } = await import('../src/core/world/railway.ts');

const plan = firGrovePlan();
const rho = t => Math.hypot((t.x - t.side * 45) / 27.2, (t.z + 106) / 19.6);
const median = values => { const v = [...values].sort((a, b) => a - b); return v[v.length >> 1]; };
const key = t => `${t.x.toFixed(6)}|${t.z.toFixed(6)}`;
// 原始螺旋树位（与疏林前的生成公式一致），用于核对保留/移除都是原树而非移动过的树。
const originals = [];
for (const side of [-1, 1]) for (let i = 0; i < 88; i++) {
    const a = i * 2.39996, r = 2.9 * Math.sqrt(i);
    const x = side * (45 + Math.cos(a) * r), z = -106 + Math.sin(a) * r * .72;
    if (Math.hypot(x, z + 196) < 72 || nearestRail(x, z).gap < 15) continue;
    const seed = Math.sin(13.11 * i + side) * .5 + .5;
    originals.push({ x, y: worldHeightCPU(x, z), z, h: 4 + seed * 9.5, seed, side });
}
const origIndex = t => originals.findIndex(o => Math.abs(o.x - t.x) < 1e-9 && Math.abs(o.z - t.z) < 1e-9);
function distToTrail(x, z, points) {
    let best = Infinity;
    for (let i = 0; i < points.length - 1; i++) {
        const [ax, az] = points[i], [bx, bz] = points[i + 1];
        const ex = bx - ax, ez = bz - az, l2 = ex * ex + ez * ez;
        const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / l2)) : 0;
        best = Math.min(best, Math.hypot(x - ax - u * ex, z - az - u * ez));
    }
    return best;
}
const minTrailDistance = t => Math.min(...plan.trails.filter(p => p.side === t.side)
    .map(p => distToTrail(t.x, t.z, p.points)));

test('两坡局部疏林：原树位/种子保留，西坡 16 棵(18.2%)、东坡 24 棵(27.3%)，外围树环仍在', () => {
    assert.equal(originals.length, 176, '原树量 88+88');
    const keptWest = plan.trees.filter(t => t.side < 0), keptEast = plan.trees.filter(t => t.side > 0);
    const goneWest = plan.removed.filter(t => t.side < 0), goneEast = plan.removed.filter(t => t.side > 0);
    assert.equal(plan.trees.length + plan.removed.length, 176, '保留+移除必须覆盖全部原树');
    assert.equal(plan.trees.length, 136);
    assert.equal(goneWest.length, 16, '西坡移除树数');
    assert.equal(goneEast.length, 24, '东坡移除树数');
    assert.equal(keptWest.length, 72);
    assert.equal(keptEast.length, 64);
    const westRatio = goneWest.length / 88, eastRatio = goneEast.length / 88;
    assert.ok(westRatio >= .15 && westRatio <= .22, `西坡疏林比例 ${(westRatio * 100).toFixed(1)}%`);
    assert.ok(eastRatio >= .25 && eastRatio <= .33, `东坡疏林比例 ${(eastRatio * 100).toFixed(1)}%`);

    // 每棵保留/移除树都与原螺旋树位完全重合（位置、树高、种子、坡向），无新增或挪位。
    const seen = new Set();
    for (const t of [...plan.trees, ...plan.removed]) {
        const o = originals.find(q => key(q) === key(t));
        assert.ok(o, `树位被改动 ${t.x},${t.z}`);
        assert.equal(t.seed, o.seed, '种子被改动');
        assert.equal(t.h, o.h, '树高被改动');
        assert.equal(t.y, o.y, '树根高度被改动');
        assert.equal(t.side, o.side, '坡向被改动');
        assert.ok(!seen.has(key(t)), '树位重复');
        seen.add(key(t));
    }
    assert.equal(seen.size, 176);

    // “中间挤在一起的树”：移除树的到林心归一化半径中位数明显小于保留树。
    assert.ok(median(plan.removed.map(rho)) < median(plan.trees.map(rho)) - .15,
        `移除中位 ${median(plan.removed.map(rho)).toFixed(2)} / 保留中位 ${median(plan.trees.map(rho)).toFixed(2)}`);
    // 外围蓝绿轮廓：ρ>0.9 的外环树每坡至少保留 13 棵、最多移除 2 棵。
    for (const [side, kept, gone] of [[-1, keptWest, goneWest], [1, keptEast, goneEast]]) {
        assert.ok(kept.filter(t => rho(t) > .9).length >= 13, `坡 ${side} 外环保留不足`);
        assert.ok(gone.filter(t => rho(t) > .9).length <= 2, `坡 ${side} 外环被过度疏开`);
    }

    // 不是等距砍伐：移除索引间隔不等（含连续成组的相邻树），且形成沿小径的成带分布。
    for (const [side, gone] of [[-1, goneWest], [1, goneEast]]) {
        const idx = gone.map(origIndex).sort((a, b) => a - b);
        const gaps = idx.slice(1).map((v, k) => v - idx[k]);
        assert.ok(new Set(gaps).size >= 5, `坡 ${side} 移除呈等距分布 ${gaps}`);
        assert.ok(gaps.includes(1), `坡 ${side} 缺少成组相邻移除`);
        assert.ok(Math.max(...gaps) >= 8, `坡 ${side} 移除间隔过于均匀`);
    }

    // 移除严格落在小径走廊内（树身阻挡半径 + 该坡通行余量），保留树全部在走廊外。
    const clearFor = side => side < 0 ? .55 : .6;
    for (const t of plan.removed) {
        assert.ok(minTrailDistance(t) < firBlockingRadius(t) + clearFor(t.side) + 1e-9, `移除树不在小径走廊 ${t.x},${t.z}`);
    }
    for (const t of plan.trees) {
        assert.ok(minTrailDistance(t) >= firBlockingRadius(t) + clearFor(t.side) - 1e-9, `小径走廊内仍留树 ${t.x},${t.z}`);
    }
    // 小径成网：主径贯穿林心，所有支径起点都在林心（与主径中点重合）。
    for (const side of [-1, 1]) {
        const trails = plan.trails.filter(t => t.side === side);
        const spine = trails[0].points;
        assert.ok(trails.length >= 4, `坡 ${side} 支径不足`);
        const center = spine[Math.floor(spine.length / 2)];
        assert.ok(Math.hypot(center[0] - side * 45, center[1] + 106) < 1e-9, '主径未穿过林心');
        for (const ray of trails.slice(1)) {
            assert.ok(Math.hypot(ray.points[0][0] - center[0], ray.points[0][1] - center[1]) < 1e-9, '支径未与主径连通');
        }
    }
});

test('疏林小径连续可走：全线采样不触碰任何实体，移除处放行，保留树间净距仍可通行', () => {
    const line = buildViaduct();
    const solids = line.userData.solidColliders;
    const firs = solids.filter(s => s.kind === 'fir');
    assert.equal(firs.length, 136);
    // 保留树与碰撞一一对应，移除的树没有残留碰撞。
    for (const t of plan.trees) assert.ok(firs.some(s => s.x === t.x && s.z === t.z), `保留树缺碰撞 ${t.x},${t.z}`);
    for (const t of plan.removed) assert.ok(!firs.some(s => s.x === t.x && s.z === t.z), `移除树残留碰撞 ${t.x},${t.z}`);

    let samples = 0;
    for (const trail of plan.trails) {
        assert.ok(trail.points.length >= 64, '小径中心线过疏');
        for (let i = 0; i < trail.points.length - 1; i++) {
            const [x0, z0] = trail.points[i], [x1, z1] = trail.points[i + 1];
            const length = Math.hypot(x1 - x0, z1 - z0);
            assert.ok(length <= .6, `小径中心线断点 ${length}`);
            const n = Math.max(1, Math.ceil(length / .2));
            for (let k = 0; k < n; k++) {
                const x = x0 + (x1 - x0) * k / n, z = z0 + (z1 - z0) * k / n;
                const p = new Vector3(x, worldHeightCPU(x, z), z);
                assert.equal(pushRailStructures(p, { x: 0, z: 0 }, solids), false, `小径被挡 ${x.toFixed(2)},${z.toFixed(2)}`);
                samples++;
            }
        }
    }
    assert.ok(samples > 2000, `小径采样数 ${samples}`);

    // 被移除的树位本身应放行（不再有隐形树桩）。
    for (const t of plan.removed) {
        const p = new Vector3(t.x, worldHeightCPU(t.x, t.z), t.z);
        assert.equal(pushRailStructures(p, { x: 0, z: 0 }, firs), false, `移除处仍挡人 ${t.x},${t.z}`);
    }

    // 所有邻近的保留树对之间净距仍大于角色直径，树间不是死胡同。
    let minGap = Infinity;
    for (let i = 0; i < plan.trees.length; i++) for (let j = i + 1; j < plan.trees.length; j++) {
        const a = plan.trees[i], b = plan.trees[j], d = Math.hypot(a.x - b.x, a.z - b.z);
        if (d > 6) continue;
        minGap = Math.min(minGap, d - firBlockingRadius(a) - firBlockingRadius(b));
    }
    assert.ok(minGap >= .6, `保留树间最紧净距 ${minGap.toFixed(3)} 低于角色直径`);
});

test('回退渲染、图集 LOD 与碰撞共用同一保留树表，移除的树不进入任何副本，几何预算保持', async () => {
    const line = buildViaduct();
    const fallback = new Map(['霜林西坡', '霜林东坡'].map(name => [name, line.getObjectByName(name)]));
    for (const [side, name] of [[-1, '霜林西坡'], [1, '霜林东坡']]) {
        assert.ok(fallback.get(name)?.isMesh, `${name} 回退批次缺失`);
        // 回退批次必须恰好等于用保留树表重建的批次。
        const grove = new Facets();
        for (const t of plan.trees) if (t.side === side) addFirFallback(grove, t);
        const expected = grove.mesh(name, new MeshBasicMaterial()).geometry;
        const actual = fallback.get(name).geometry;
        assert.equal(actual.index.count, expected.index.count, `${name} 回退三角数不符保留树表`);
        for (const attr of ['position', 'color', 'uv']) {
            assert.deepEqual(Array.from(actual.attributes[attr].array), Array.from(expected.attributes[attr].array),
                `${name} 回退 ${attr} 与保留树表不一致`);
        }
    }

    // 图集 LOD：mock document 与纹理加载，同步走 loadFirNeedles 的真实替换路径。
    const group = new Group();
    for (const name of ['霜林西坡', '霜林东坡']) {
        const mesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial());
        mesh.name = name;
        group.add(mesh);
    }
    const proto = TextureLoader.prototype, originalLoad = proto.load, requests = [];
    proto.load = function (url, onLoad) {
        const tex = new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RGBAFormat);
        requests.push([url, tex]);
        onLoad(tex);
        return tex;
    };
    const hadDocument = 'document' in globalThis;
    globalThis.document = {};
    try {
        loadFirNeedles(group, plan.trees);
    } finally {
        proto.load = originalLoad;
        if (!hadDocument) delete globalThis.document;
    }
    assert.equal(requests.length, 2, '应同时请求图集与树皮');
    const materials = new Set();
    for (const [side, name] of [[-1, '霜林西坡'], [1, '霜林东坡']]) {
        const actual = group.getObjectByName(name);
        materials.add(actual.material);
        // 图集 LOD 必须恰好等于用保留树表重建的 addTree 批次。
        const grove = new Facets();
        for (const t of plan.trees) if (t.side === side) addTree(grove, t);
        const expected = grove.mesh(name, new MeshBasicMaterial()).geometry;
        assert.equal(actual.geometry.index.count, expected.index.count, `${name} 图集 LOD 三角数不符保留树表`);
        for (const attr of ['position', 'color', 'uv']) {
            assert.deepEqual(Array.from(actual.geometry.attributes[attr].array), Array.from(expected.attributes[attr].array),
                `${name} 图集 LOD ${attr} 与保留树表不一致`);
        }
        // 图集 LOD 比回退多，说明确实完成了替换而不是沿用回退批次。
        assert.notEqual(actual.geometry, fallback.get(name).geometry, `${name} 图集 LOD 未落地`);
        assert.ok(actual.material.userData.atlas && actual.material.userData.bark, `${name} 图集/树皮未绑定`);
    }
    assert.equal(materials.size, 1, '两坡图集 LOD 应共享同一材质与纹理');

    // 预算：构图总量 = 非林地 65588 + 保留树；回退/正常两套都在 85k 内且留有余量。
    const tri = mesh => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    let fallbackTotal = 0;
    line.traverse(o => { if (o.isMesh) fallbackTotal += tri(o); });
    const fallbackTree = ['霜林西坡', '霜林东坡'].reduce((sum, name) => sum + tri(fallback.get(name)), 0);
    let normalTotal = 0;
    for (const side of [-1, 1]) {
        const grove = new Facets();
        for (const t of plan.trees) if (t.side === side) addTree(grove, t);
        normalTotal += tri(grove.mesh('正常树预算', new MeshBasicMaterial()));
    }
    const nonTree = fallbackTotal - fallbackTree;
    assert.equal(nonTree, 65588, '非林地物件三角数必须保持不变');
    assert.equal(fallbackTree, 12484, '回退树批预算');
    assert.equal(normalTotal, 14116, '图集树批预算');
    assert.ok(fallbackTotal < 85000, `回退总三角 ${fallbackTotal}`);
    assert.ok(nonTree + normalTotal < 85000, `正常总三角 ${nonTree + normalTotal}`);
    assert.ok(fallbackTotal < 80000 && nonTree + normalTotal < 81000, '疏林后应保留预算余量');
});
