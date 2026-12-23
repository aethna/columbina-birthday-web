import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import {
    Box3, DataTexture, MeshBasicMaterial, RGBAFormat, RepeatWrapping, SRGBColorSpace, TextureLoader,
} from 'three/webgpu';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
// loadFirNeedles 在 node 下默认走同步回退；这里只打开异步分支，并用假的
// TextureLoader 控制图集/树皮回调的先后，验证真实 buildViaduct + createRailView。
globalThis.document = {};

const { FIR_ATLAS_URL, FIR_BARK_URL } = await import('../src/components/rail/firNeedles.ts');
const { buildViaduct, createRailView } = await import('../src/components/rail/viaduct.ts');

const dummy = rgb => new DataTexture(new Uint8Array([...rgb, 255]), 1, 1, RGBAFormat);

function buildWithLoader(immediate) {
    const requests = new Map();
    const original = TextureLoader.prototype.load;
    TextureLoader.prototype.load = function (url, onLoad, onProgress, onError) {
        assert.ok(url === FIR_ATLAS_URL || url === FIR_BARK_URL, `意外纹理请求 ${url}`);
        const loaded = url === FIR_ATLAS_URL ? dummy([200, 180, 160]) : dummy([128, 120, 110]);
        requests.set(url, { loaded, onLoad, onProgress, onError });
        if (immediate) onLoad(loaded);
        return loaded;
    };
    try {
        return { line: buildViaduct(), requests };
    } finally {
        TextureLoader.prototype.load = original;
    }
}

const copies = (line, base) => {
    const nodes = [];
    line.traverse(o => {
        if (o.isMesh && (o.name === base || o.name === `${base} · 邻段`)) nodes.push(o);
    });
    return nodes;
};

const sameBox = (a, b) => {
    for (const key of ['min', 'max']) for (const axis of ['x', 'y', 'z']) {
        assert.ok(Math.abs(a[key][axis] - b[key][axis]) < 1e-6, `包围盒 ${key}.${axis}: ${a[key][axis]} vs ${b[key][axis]}`);
    }
};

const visibleSnapshot = line => {
    line.updateMatrixWorld(true);
    const out = [];
    line.traverseVisible(o => {
        if (!o.isMesh) return;
        const base = o.name.replace(/ · 邻段$/, '');
        const [ox, , oz] = o.matrixWorld.elements.slice(12, 15);
        const tris = (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
        out.push(`${base}@${ox},${oz}:${tris}`);
    });
    return out.sort();
};

test('原点先建邻段，图集与树皮延迟落地后两坡的隐藏/折返/月坑副本全部共享新资源', () => {
    const delayed = buildWithLoader(false);
    const line = delayed.line;
    const west = line.getObjectByName('霜林西坡');
    const east = line.getObjectByName('霜林东坡');
    assert.ok(west?.isMesh && east?.isMesh, '两坡母本缺失');
    const old = new Map([
        ['霜林西坡', { geometry: west.geometry, material: west.material }],
        ['霜林东坡', { geometry: east.geometry, material: east.material }],
    ]);

    const update = createRailView(line);
    update(0, 0);
    line.updateMatrixWorld(true);
    const westClone = line.getObjectByName('霜林西坡 · 邻段');
    const eastClone = line.getObjectByName('霜林东坡 · 邻段');
    assert.ok(westClone && eastClone, '原点未创建两坡邻段');
    assert.ok(westClone.geometry === old.get('霜林西坡').geometry, '邻段应克隆自旧回退几何');
    assert.ok(westClone.material === old.get('霜林西坡').material, '西坡邻段应克隆自旧回退材质');
    assert.ok(eastClone.geometry === old.get('霜林东坡').geometry, '东坡邻段应克隆自旧回退几何');
    assert.ok(eastClone.material === old.get('霜林东坡').material, '东坡邻段应克隆自旧回退材质');

    // 两坡自身正上方：邻段隐藏，母本可见。
    update(0, -106);
    line.updateMatrixWorld(true);
    assert.equal(westClone.visible, false);
    assert.equal(eastClone.visible, false);
    assert.deepEqual(copies(line, '霜林西坡').filter(o => o.visible).map(o => o.name), ['霜林西坡']);
    assert.deepEqual(copies(line, '霜林东坡').filter(o => o.visible).map(o => o.name), ['霜林东坡']);

    const atlasRequest = delayed.requests.get(FIR_ATLAS_URL);
    const barkRequest = delayed.requests.get(FIR_BARK_URL);
    // 图集先到、树皮未到：两者都结束前不落地。
    atlasRequest.onLoad(atlasRequest.loaded);
    assert.ok(west.geometry === old.get('霜林西坡').geometry, '仅图集到达时不应替换西坡几何');
    assert.ok(west.material === old.get('霜林西坡').material, '仅图集到达时不应替换西坡材质');
    // 树皮到达后两坡母本换成新几何/共享材质。
    barkRequest.onLoad(barkRequest.loaded);
    assert.ok(west.geometry !== old.get('霜林西坡').geometry, '西坡几何未换新');
    assert.ok(west.material !== old.get('霜林西坡').material, '西坡材质未换新');
    assert.ok(east.geometry !== old.get('霜林东坡').geometry, '东坡几何未换新');
    assert.ok(west.material === east.material, '两坡应共享同一图集材质');
    const material = west.material;
    assert.match(material.name, /garden-v3/);
    assert.match(material.name, /树皮/);
    assert.ok(material.userData.atlas === atlasRequest.loaded, '材质未引用图集纹理');
    assert.ok(material.userData.bark === barkRequest.loaded, '材质未引用树皮纹理');
    assert.equal(atlasRequest.loaded.colorSpace, SRGBColorSpace);
    assert.equal(atlasRequest.loaded.anisotropy, 4);
    assert.equal(barkRequest.loaded.colorSpace, SRGBColorSpace);
    assert.equal(barkRequest.loaded.wrapS, RepeatWrapping);
    assert.equal(barkRequest.loaded.wrapT, RepeatWrapping);

    // 邻段隐藏时下一帧也要同步几何/材质。
    update(0, -106);
    line.updateMatrixWorld(true);
    assert.equal(westClone.visible, false);
    assert.equal(eastClone.visible, false);
    assert.ok(westClone.geometry === west.geometry, '西坡隐藏邻段未共享新几何');
    assert.ok(westClone.material === material, '西坡隐藏邻段未共享新材质');
    assert.ok(eastClone.geometry === east.geometry, '东坡隐藏邻段未共享新几何');
    assert.ok(eastClone.material === material, '东坡隐藏邻段未共享新材质');

    // 新几何包围盒由视图更新，并与顶点实际范围一致。
    for (const [name, source] of [['霜林西坡', west], ['霜林东坡', east]]) {
        const box = source.geometry.boundingBox;
        assert.ok(box, `${name} 新几何包围盒未重算`);
        sameBox(box, new Box3().setFromBufferAttribute(source.geometry.attributes.position));
    }

    // 月坑 (2,-218)：循环偏移让原点创建的克隆落到近处 (0,0)，不能再画旧树。
    update(2, -218);
    line.updateMatrixWorld(true);
    assert.equal(westClone.visible, true, '月坑处近邻段应重新显示');
    assert.ok(westClone.position.x === 0, `月坑处邻段 X 偏移 ${westClone.position.x}`);
    assert.ok(westClone.position.z === 0, `月坑处邻段 Z 偏移 ${westClone.position.z}`);
    assert.equal(west.position.z, -544, '母本应承担 -544 偏移');
    assert.ok(westClone.geometry === west.geometry, '月坑处西坡邻段未共享新几何');
    assert.ok(westClone.material === west.material, '月坑处西坡邻段未共享新材质');
    assert.equal(eastClone.visible, true);
    assert.ok(eastClone.position.z === 0, `东坡邻段 Z 偏移 ${eastClone.position.z}`);
    assert.ok(eastClone.geometry === east.geometry, '月坑处东坡邻段未共享新几何');
    assert.ok(eastClone.material === material, '月坑处东坡邻段未共享新材质');

    const positions = [[0, 0], [0, 121], [0, 159], [0, 160], [768, -384], [-1536, 1248]];
    for (const [x, z] of positions) {
        update(x, z);
        line.updateMatrixWorld(true);
        for (const name of ['霜林西坡', '霜林东坡']) {
            const source = line.getObjectByName(name);
            const nodes = copies(line, name);
            const visible = nodes.filter(o => o.visible);
            assert.ok(visible.length > 0, `${name} 在 (${x},${z}) 不可见`);
            assert.equal(new Set(visible.map(o => `${o.position.x},${o.position.z}`)).size, visible.length,
                `${name} 在 (${x},${z}) 重叠绘制`);
            for (const node of nodes) {
                assert.ok(node.geometry === source.geometry, `${node.name}@${x},${z} 仍用旧几何`);
                assert.ok(node.material === source.material, `${node.name}@${x},${z} 仍用旧材质`);
                assert.ok(node.geometry !== old.get(name).geometry, `${node.name}@${x},${z} 仍引用旧几何`);
                assert.ok(node.material !== old.get(name).material, `${node.name}@${x},${z} 仍引用旧材质`);
            }
        }
    }

    // 与“一开始就加载完成”的参考构建对比：每个机位可见批次的偏移与三角数完全相同。
    const reference = buildWithLoader(true);
    const referenceUpdate = createRailView(reference.line);
    for (const [x, z] of [[0, 0], [0, -106], [2, -218], ...positions]) {
        referenceUpdate(x, z);
        update(x, z);
        assert.deepEqual(visibleSnapshot(line), visibleSnapshot(reference.line),
            `(${x},${z}) 邻段/三角预算与同步加载参考不一致`);
    }
});

test('仅换材质时现存邻段立即共享新材质，几何与包围盒不动；加载后才创建的邻段也一致', () => {
    const { line } = buildWithLoader(true);
    const west = line.getObjectByName('霜林西坡');
    const east = line.getObjectByName('霜林东坡');
    const update = createRailView(line);
    update(0, 0);
    line.updateMatrixWorld(true);

    const westClone = line.getObjectByName('霜林西坡 · 邻段');
    assert.ok(westClone, '加载完成后创建两坡邻段失败');
    // 加载完成后才创建的克隆直接共享新几何/材质和已算好的包围盒。
    for (const [name, source, clone] of [
        ['霜林西坡', west, westClone],
        ['霜林东坡', east, line.getObjectByName('霜林东坡 · 邻段')],
    ]) {
        assert.ok(clone, `${name} 邻段缺失`);
        assert.ok(clone.geometry === source.geometry, `${name} 新克隆未共享几何`);
        assert.ok(clone.material === source.material, `${name} 新克隆未共享材质`);
        assert.ok(source.geometry.boundingBox);
        sameBox(source.geometry.boundingBox, new Box3().setFromBufferAttribute(source.geometry.attributes.position));
    }

    const geoBefore = west.geometry;
    const boxBefore = geoBefore.boundingBox;
    const eastGeo = east.geometry;
    const eastMat = east.material;
    const countBefore = copies(line, '霜林西坡').length;
    const swapped = new MeshBasicMaterial({ color: 0x123456 });
    west.material = swapped;
    update(0, 0);
    line.updateMatrixWorld(true);
    for (const node of copies(line, '霜林西坡')) {
        assert.ok(node.material === swapped, `${node.name} 未换用新材质`);
        assert.ok(node.geometry === geoBefore, `${node.name} 几何被误改`);
        assert.ok(node.geometry.boundingBox === boxBefore, '仅换材质不应重算包围盒');
    }
    assert.equal(copies(line, '霜林西坡').length, countBefore, '单换材质不应增删邻段');
    assert.ok(east.material === eastMat, '东坡材质不应受影响');
    assert.ok(east.geometry === eastGeo, '东坡几何不应受影响');
    assert.equal(westClone.visible, true);
});

test('换几何后重算包围盒并立即用于视距剔除，隐藏副本同步且位置随新边界变化', () => {
    const { line } = buildWithLoader(true);
    const west = line.getObjectByName('霜林西坡');
    const update = createRailView(line);
    update(0, 0);
    line.updateMatrixWorld(true);
    const westClone = line.getObjectByName('霜林西坡 · 邻段');
    assert.ok(westClone);
    assert.ok(west.position.z === 0, `母本初始 Z 偏移 ${west.position.z}`);
    assert.equal(westClone.position.z, 544);

    // 旧边界下在 (0,-106) 邻段隐藏；此时替换几何，隐藏副本也必须收到新引用。
    update(0, -106);
    assert.equal(westClone.visible, false);
    const moved = west.geometry.clone();
    moved.translate(0, 0, 1000);
    moved.boundingBox = null;
    moved.boundingSphere = null;
    const expected = new Box3().setFromBufferAttribute(moved.attributes.position);
    west.geometry = moved;
    update(0, -106);
    line.updateMatrixWorld(true);
    assert.ok(westClone.geometry === moved, '隐藏邻段未共享新几何');
    assert.ok(moved.boundingBox, '新几何包围盒未重算');
    sameBox(moved.boundingBox, expected);

    // 新边界 z 约 878..910：从原点可见偏移应为 -1088 与 -544，而不是旧的 0 与 544。
    update(0, 0);
    line.updateMatrixWorld(true);
    assert.ok(west.geometry === moved, '母本未使用新几何');
    assert.ok(westClone.geometry === moved, '邻段未使用新几何');
    assert.equal(west.position.z, -1088, '母本未按新包围盒落到 -1088 偏移');
    assert.equal(westClone.position.z, -544, '邻段未按新包围盒落到 -544 偏移');
    assert.equal(west.visible, true);
    assert.equal(westClone.visible, true);
    sameBox(moved.boundingBox, expected);
});
