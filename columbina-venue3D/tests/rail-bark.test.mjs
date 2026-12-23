import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import {
    DataTexture, DoubleSide, MeshBasicMaterial, RGBAFormat, RepeatWrapping, SRGBColorSpace,
} from 'three/webgpu';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };

const {
    FIR_BARK_URL, addTree, addTrunk, firCollision, firMaterial, firShape, firTrunk, prepareBarkTexture,
} = await import('../src/components/rail/firNeedles.ts');
const { Facets } = await import('../src/components/rail/sceneryMesh.ts');
const { rockTile } = await import('../src/core/shaders/worldHeight.ts');

const tree = (seed, side = -1, i = 0) => ({
    x: 78 + i * 5.7 + seed * 2.3,
    y: -3.8 - (i % 4) * .7,
    z: -96 - i * 4.1 + seed * 3.7,
    h: 4.6 + seed * 8.6,
    seed,
    side,
});

const samples = Array.from({ length: 48 }, (_, i) => tree((i + .37) / 48, i % 2 ? 1 : -1, i));

function meshFor(t) {
    const s = firShape(t);
    const grove = new Facets();
    addTrunk(grove, t, s);
    return { s, mesh: grove.mesh('树干测试', new MeshBasicMaterial()) };
}

const uvArea = (uv, a, b, c) => {
    const ax = uv.getX(a), ay = uv.getY(a);
    return Math.abs((uv.getX(b) - ax) * (uv.getY(c) - ay) - (uv.getY(b) - ay) * (uv.getX(c) - ax));
};

/** 逐面读取四边形侧面的 u 跨度；闭合面必须仍是 1/sides，而不是跨回 0。 */
function quadUSpans(uv, index) {
    const spans = [];
    for (let i = 0; i < index.count;) {
        if (index.getX(i) === index.getX(i + 3) && index.getX(i + 2) === index.getX(i + 4)) {
            spans.push(uv.getX(index.getX(i + 2)) - uv.getX(index.getX(i)));
            i += 6;
        } else i += 3;
    }
    return spans;
}

test('首站树干骨架：6~7 边 5~7 环、顶环收尖入冠、腰移、外扩根与错位上扬侧枝', () => {
    const shapes = new Set();
    for (let i = 0; i < 600; i++) {
        const t = tree((i + .37) / 600, i % 2 ? 1 : -1, i);
        const spec = firTrunk(t, firShape(t));
        shapes.add(`${spec.sides}x${spec.rings.length}`);
    }
    for (const shape of ['6x5', '6x6', '6x7', '7x5', '7x6', '7x7']) {
        assert.ok(shapes.has(shape), `缺少形态 ${shape}`);
    }

    const sidesSeen = new Set(), ringCounts = new Set(), waistSeen = new Set();
    for (const t of samples) {
        const s = firShape(t), spec = firTrunk(t, s);
        assert.ok(spec.sides === 6 || spec.sides === 7, `边数 ${spec.sides}`);
        assert.ok(spec.rings.length >= 5 && spec.rings.length <= 7, `环数 ${spec.rings.length}`);
        sidesSeen.add(spec.sides);
        ringCounts.add(spec.rings.length);
        assert.ok(spec.topY > spec.groundY && spec.groundY > spec.bottomY);
        for (let i = 1; i < spec.rings.length; i++) {
            assert.ok(spec.rings[i].y > spec.rings[i - 1].y, '环高未递增');
        }
        const apex = spec.rings.at(-1), topReal = spec.rings.at(-2);
        assert.ok(apex.radius <= s.trunkR * .08, `顶环未收细到 8%：${apex.radius}/${s.trunkR}`);
        assert.ok(apex.y >= t.y + s.crownBase + s.crownH * .45, '顶环没有深入冠内');
        assert.ok(Math.abs(apex.center.x - (t.x + s.lean * .62)) < .08
            && Math.abs(apex.center.z - t.z) < .08, '顶环未收向冠心');
        assert.ok(topReal.radius < spec.rings[0].radius * .75, '上下粗细变化不足');
        assert.ok(spec.rings[0].radius > spec.rings[1].radius, '地面喇叭口没有外扩');

        // 腰线相对根部到冠内顶点的直线轴错开 0.7~1.4 倍干半径。
        const base = spec.rings[0].center, top = apex.center;
        const shifts = spec.rings.map(r => Math.hypot(
            r.center.x - (base.x + (top.x - base.x) * r.f),
            r.center.z - (base.z + (top.z - base.z) * r.f),
        ));
        const waist = Math.max(...shifts);
        assert.ok(waist >= s.trunkR * .7 && waist <= s.trunkR * 1.4,
            `腰移 ${waist.toFixed(3)} 不在 0.7~1.4×${s.trunkR.toFixed(3)}`);
        assert.ok(new Set(shifts.map(v => v.toFixed(4))).size >= 3, '环心沿同一条直线');
        waistSeen.add((waist / s.trunkR).toFixed(2));

        assert.ok(spec.branches.length >= 1 && spec.branches.length <= 2, '每树应 1~2 根侧枝');
        const starts = spec.branches.map(b => b.startF);
        assert.deepEqual([...starts].sort((a, b) => a - b), starts, '侧枝起始高度应错开递增');
        if (starts.length === 2) assert.ok(starts[1] - starts[0] > .1, `侧枝同高 ${starts}`);
        assert.ok(spec.branches[0].start.y < t.y + s.crownBase, '下部缺可见外伸侧枝');
        const crownX = t.x + s.lean * .62;
        for (const b of spec.branches) {
            assert.ok(b.tip.y > t.y + s.crownBase && b.tip.y < t.y + s.crownBase + s.crownH,
                '侧枝末梢不在冠内高度');
            const tipR = Math.hypot(b.tip.x - crownX, b.tip.z - t.z);
            const startR = Math.hypot(b.start.x - crownX, b.start.z - t.z);
            const controlR = Math.hypot(b.control.x - crownX, b.control.z - t.z);
            assert.ok(tipR >= s.radius * .4 && tipR <= s.radius * .78,
                `侧枝末梢超出合理冠内半径 ${tipR.toFixed(2)}/${s.radius.toFixed(2)}`);
            assert.ok(tipR > startR + s.radius * .08, '侧枝没有外展');
            assert.ok(controlR < tipR * 1.6, '控制臂过长导致回头钩');
            const v1 = b.control.clone().sub(b.start), v2 = b.tip.clone().sub(b.control);
            assert.ok(v1.dot(v2) > 0, '侧枝在分叉中段急折回头');
            const ratio = b.tipRadius / b.baseRadius;
            assert.ok(ratio >= .22 && ratio <= .5, `侧枝末梢比例异常 ${ratio}`);
            assert.ok(b.baseRadius < b.localRadius * .9, '侧枝根部未嵌进主干');
        }
    }
    assert.deepEqual([...sidesSeen].sort(), [6, 7]);
    assert.ok(ringCounts.size >= 2, `环数样本 ${[...ringCounts]}`);
    assert.ok(waistSeen.size >= 8, '树形腰移过于统一');
});

test('树干/侧枝几何：UV 恒绕一周含闭合边、颜色冷灰褐有明暗且无交替、按树错开、生成确定', () => {
    const minUs = new Set(), geometryKeys = new Set();
    for (const t of samples.slice(0, 12)) {
        const { s, mesh } = meshFor(t);
        const spec = firTrunk(t, s);
        const geometry = mesh.geometry;
        const { position, color, uv } = geometry.attributes;
        const index = geometry.index;
        assert.equal(color.count, position.count);
        assert.equal(uv.count, position.count);
        assert.ok(position.count > 100, `树干顶点过少 ${position.count}`);
        const expectedTris = spec.sides * (spec.rings.length - 2) * 2 + spec.sides + spec.branches.length * 13;
        assert.equal(index.count / 3, expectedTris, '树干/侧枝三角数与共享骨架不符');
        const quadSpans = quadUSpans(uv, index);
        const expectedQuads = spec.sides * (spec.rings.length - 2) + spec.branches.length * 6;
        assert.equal(quadSpans.length, expectedQuads, '四边形侧面数不符');
        for (const du of quadSpans) {
            const sideWrap = du > .25 ? 1 / 3 : 1 / spec.sides;
            assert.ok(Math.abs(du - sideWrap) < 1e-4,
                `UV 环闭合跨度异常 du=${du.toFixed(4)}（应约 ${sideWrap.toFixed(4)}）`);
        }

        let minLuma = Infinity, maxLuma = -Infinity, maxDu = 0;
        for (let i = 0; i < position.count; i++) {
            for (const v of [position.getX(i), position.getY(i), position.getZ(i),
                uv.getX(i), uv.getY(i), color.getX(i), color.getY(i), color.getZ(i)]) {
                assert.ok(Number.isFinite(v), '出现非有限位/UV/色');
            }
            assert.ok(uv.getX(i) >= 1.25 - 1e-6, `树干 UV 落入冠区 u=${uv.getX(i)}`);
            assert.ok(uv.getX(i) < 2.9 && uv.getY(i) > 0 && uv.getY(i) < 4, 'UV 范围失控');
            const luma = (color.getX(i) + color.getY(i) + color.getZ(i)) / 3;
            minLuma = Math.min(minLuma, luma);
            maxLuma = Math.max(maxLuma, luma);
        }
        assert.ok(minLuma > .018, `出现黑枝 ${minLuma}`);
        assert.ok(maxLuma < .45, `树干发白 ${maxLuma}`);
        assert.ok(maxLuma / minLuma > 2.5, `明暗对比不足 ${minLuma}/${maxLuma}`);

        // 同位置的重复角点必须同色：不能是逐面交替条纹。
        const byPos = new Map();
        for (let i = 0; i < position.count; i++) {
            const key = `${position.getX(i).toFixed(5)},${position.getY(i).toFixed(5)},${position.getZ(i).toFixed(5)}`;
            const rgb = [color.getX(i), color.getY(i), color.getZ(i)];
            const prev = byPos.get(key);
            if (prev) {
                for (let k = 0; k < 3; k++) assert.ok(Math.abs(prev[k] - rgb[k]) < 1e-6, '相邻面颜色断裂');
            } else byPos.set(key, rgb);
        }
        for (let i = 0; i < index.count; i += 3) {
            const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
            assert.ok(uvArea(uv, a, b, c) > 1e-10, `UV 退化三角 ${i / 3}`);
            for (const [p, q] of [[a, b], [b, c], [c, a]]) {
                maxDu = Math.max(maxDu, Math.abs(uv.getX(p) - uv.getX(q)));
            }
        }
        assert.ok(maxDu <= 1 / 3 + 1e-4, `三角内 UV 跨度过大 ${maxDu}`);

        // 根比干顶粗、最低点入地、喇叭口外扩。
        const bottom = [];
        let minY = Infinity;
        for (let i = 0; i < position.count; i++) {
            const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
            minY = Math.min(minY, y);
            if (y < t.y - .1) bottom.push(Math.hypot(x - t.x, z - t.z));
        }
        assert.ok(minY < t.y - .55, '板根主体没有埋入地下');
        assert.ok(Math.max(...bottom) > s.trunkR * 1.45, '板根/喇叭口外扩不足');

        let minU = Infinity;
        for (let i = 0; i < uv.count; i++) minU = Math.min(minU, uv.getX(i));
        minUs.add(minU.toFixed(3));
        geometryKeys.add([position.getX(0), position.getY(0), position.getZ(0)].map(v => v.toFixed(4)).join(','));

        const again = meshFor(t).mesh.geometry;
        for (const name of ['position', 'color', 'uv']) {
            assert.deepEqual(Array.from(geometry.attributes[name].array),
                Array.from(again.attributes[name].array), `${name} 非确定`);
        }
    }
    assert.ok(minUs.size >= 9, `按树 UV 错开不足 ${[...minUs]}`);
    assert.ok(geometryKeys.size >= 9, '不同树的几何未错开');
});

test('霜松碰撞环与可见树干共用同一副顶点：含根部喇叭口，不含树冠外扩且不新增几何', () => {
    for (const t of samples) {
        const s = firShape(t), spec = firTrunk(t, s);
        const rings = firCollision(t);
        // 环数 = 可见树干环（末环收成冠内尖点）+ 尖点；每环边数与树干一致。
        assert.equal(rings.length, spec.rings.length, '碰撞环数与 firTrunk 不符');
        for (let j = 0; j < spec.rings.length - 1; j++) {
            assert.equal(rings[j].length, spec.sides, `第 ${j} 环边数不符`);
            // 每环圆心保持在 firTrunk 的弓曲轴线上，半径不超过（喇叭口×摆动后的）可见环半径范围。
            const cx = rings[j].reduce((a, p) => a + p.x, 0) / rings[j].length;
            const cz = rings[j].reduce((a, p) => a + p.z, 0) / rings[j].length;
            const mean = rings[j].reduce((a, p) => a + Math.hypot(p.x - cx, p.z - cz), 0) / rings[j].length;
            assert.ok(Math.abs(cx - spec.rings[j].center.x) < s.trunkR * .2 + .02, '根环偏离弓曲轴线');
            assert.ok(Math.abs(cz - spec.rings[j].center.z) < s.trunkR * .2 + .02, '根环偏离弓曲轴线');
            const lo = spec.rings[j].radius * .85;
            const hi = spec.rings[j].radius * (j === 0 ? 1.6 : j === 1 ? 1.25 : 1.15);
            assert.ok(mean >= lo && mean <= hi, `树身环半径偏离 firTrunk ${mean}/${spec.rings[j].radius}`);
        }
        // 尖点为冠内树干顶环，不含树冠叶片。
        assert.deepEqual(rings.at(-1).map(p => [p.x, p.y, p.z]),
            [[spec.rings.at(-1).center.x, spec.rings.at(-1).center.y, spec.rings.at(-1).center.z]]);

        // 渲染出的树干网格包含碰撞用的全部环顶点（同一副壳体），因此碰撞不会和树身错位。
        const grove = new Facets();
        addTrunk(grove, t, s);
        const mesh = grove.mesh('碰撞贴合测试', new MeshBasicMaterial());
        const pos = mesh.geometry.attributes.position, rendered = [];
        for (let i = 0; i < pos.count; i++) rendered.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
        // BufferGeometry 存 float32，按 1 mm 容差核对每个碰撞环顶点都落在可见树干上。
        for (const p of rings.flat()) {
            const hit = rendered.some(([x, y, z]) =>
                Math.abs(x - p.x) < 1e-3 && Math.abs(y - p.y) < 1e-3 && Math.abs(z - p.z) < 1e-3);
            assert.ok(hit, `碰撞顶点不在可见树干上 ${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`);
        }
        // 碰撞整体横向范围明显小于树冠半径（不把树冠当成阻挡）。
        const reach = Math.max(...rings.flat().map(p => Math.max(Math.abs(p.x - t.x), Math.abs(p.z - t.z))));
        assert.ok(reach < s.radius * .5, `碰撞超出树身范围 ${reach}/${s.radius}`);
        // 同一树重复生成的碰撞环确定一致。
        assert.deepEqual(firCollision(t), rings);
    }
});

test('正常/回退共用新树干：两坡合批均用哨兵区，图集树皮替换树干 rockTile，树皮阻塞仍有圆冠和明暗', () => {
    assert.equal(FIR_BARK_URL, '/venue/tex/Area_Yq_Tree_XSJ_Dahua_01_Bark_Diffuse.png');
    assert.ok(existsSync(new URL(`../public${FIR_BARK_URL}`, import.meta.url)), '原手绘树皮资产缺失');

    const dummy = () => new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RGBAFormat);
    const atlas = dummy(), bark = dummy();
    prepareBarkTexture(bark);
    assert.equal(bark.colorSpace, SRGBColorSpace);
    assert.equal(bark.wrapS, RepeatWrapping);
    assert.equal(bark.wrapT, RepeatWrapping);

    const textures = material => {
        const seen = new Set();
        material.colorNode.traverse(n => { if (n.value?.isTexture) seen.add(n.value); });
        return seen;
    };
    const normal = firMaterial(atlas, bark);
    assert.ok(normal.vertexColors && normal.side === DoubleSide && normal.alphaTest === .35);
    assert.ok(textures(normal).has(atlas) && textures(normal).has(bark), '正常材料未同时取冠图集与树皮');
    assert.ok(textures(normal).has(rockTile), '正常材料的冠叶岩纹明暗被移除');
    assert.equal(normal.userData.bark, bark);

    // 模拟树皮请求失败：仍然给图集冠和可乘顶点色的岩纹树干。
    const blocked = firMaterial(atlas);
    assert.ok(blocked.opacityNode && blocked.colorNode);
    assert.ok(textures(blocked).has(atlas) && textures(blocked).has(rockTile), '树皮阻塞后缺少冠或树干回退');
    assert.equal(blocked.userData.bark, null);
});

test('霜林西坡/东坡回退批次都由共享树干替换，保留圆冠 UV 与哨兵树皮 UV', async () => {
    const { buildViaduct } = await import('../src/components/rail/viaduct.ts');
    const line = buildViaduct();
    for (const name of ['霜林西坡', '霜林东坡']) {
        const mesh = line.getObjectByName(name);
        assert.ok(mesh?.isMesh, `${name} 缺失`);
        const { position, color, uv } = mesh.geometry.attributes;
        const index = mesh.geometry.index;
        assert.ok(position && color && uv && index, `${name} 属性不全`);
        let crown = 0, bark = 0;
        for (let i = 0; i < uv.count; i++) {
            assert.ok(Number.isFinite(uv.getX(i)) && Number.isFinite(uv.getY(i)));
            if (uv.getX(i) >= 1.25) bark++; else crown++;
        }
        assert.ok(crown > 200 && bark > 200, `${name} 冠/干顶点数 crown=${crown} bark=${bark}`);
        for (let i = 0; i < index.count; i += 3) {
            assert.ok(uvArea(uv, index.getX(i), index.getX(i + 1), index.getX(i + 2)) > 0,
                `${name} UV 退化三角 ${i / 3}`);
        }
        for (const du of quadUSpans(uv, index)) {
            if (du <= 0) continue;
            const ok = Math.abs(du - 1 / 3) < 1e-4 || Math.abs(du - 1 / 6) < 1e-4 || Math.abs(du - 1 / 7) < 1e-4;
            assert.ok(ok, `${name} 树干 UV 闭合跨度异常 ${du.toFixed(4)}`);
        }
    }
});

test('正常与回退两套树几何都低于 85k 硬预算，疏林后树量/预算与目标一致，非林地不变', async () => {
    const { buildViaduct } = await import('../src/components/rail/viaduct.ts');
    const { firGrovePlan } = await import('../src/components/rail/scenery.ts');
    const line = buildViaduct();
    const tri = mesh => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
    const fallbackTree = ['霜林西坡', '霜林东坡'].reduce((sum, name) => sum + tri(line.getObjectByName(name)), 0);
    let fallbackTotal = 0;
    line.traverse(o => { if (o.isMesh) fallbackTotal += tri(o); });
    assert.ok(fallbackTotal < 85000, `回退总三角 ${fallbackTotal}`);

    const plan = firGrovePlan();
    const trees = plan.trees;
    assert.equal(trees.length, 136, 'V19 保留树总数');
    assert.equal(trees.filter(t => t.side < 0).length, 72, '西坡保留 72 棵（移除 16 棵 = 18.2%）');
    assert.equal(trees.filter(t => t.side > 0).length, 64, '东坡保留 64 棵（移除 24 棵 = 27.3%）');
    assert.equal(plan.removed.length, 40);
    let normalTree = 0;
    for (const side of [-1, 1]) {
        const grove = new Facets();
        for (const t of trees) if (t.side === side) addTree(grove, t);
        normalTree += grove.mesh('正常树测试', new MeshBasicMaterial()).geometry.index.count / 3;
    }
    const nonTree = fallbackTotal - fallbackTree;
    assert.equal(nonTree, 65588, '非林地三角数不应被本轮改动');
    assert.equal(fallbackTree, 12484, '回退树批三角数（136 棵）');
    assert.equal(normalTree, 14116, '图集树批三角数（136 棵）');
    assert.ok(normalTree > fallbackTree, '正常图集接冠叶簇没有进入几何');
    assert.ok(nonTree + normalTree < 85000, `正常总三角 ${nonTree + normalTree}`);
    assert.ok(fallbackTotal < 80000 && nonTree + normalTree < 81000, '疏林后应保留 5k 以上预算余量');
});
