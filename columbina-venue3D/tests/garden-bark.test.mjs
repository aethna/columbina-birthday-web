import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { DataTexture, DoubleSide, RGBAFormat, RepeatWrapping, SRGBColorSpace } from 'three/webgpu';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };

const {
    GARDEN_BARK_URL, GARDEN_TRUNK_HEIGHT, GARDEN_TRUNK_RADIUS, applyGardenBark, buildMoonGarden,
    disposeMoonGarden, prepareGardenBarkTexture, releaseGardenBarkTexture, releaseGardenColliders,
    retainGardenBarkTexture,
} = await import('../src/components/world/gardenGeometry.ts');
const { decorColliderCount, pushDecor } = await import('../src/core/world/decorCollision.ts');

const dummy = () => new DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, RGBAFormat);
const delay = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));
/** 从树皮几何里找圆心最接近碰撞圆心的那圈 14 个独立顶点（根环，收口列与首列重合），返回其均值。 */
const rootRingCenter = (g, c) => {
    const pos = g.getObjectByName('garden-bark').geometry.attributes.position;
    let best = Infinity, bestCenter = null;
    for (let i = 0; i + 14 <= pos.count; i++) {
        let cx = 0, cy = 0, cz = 0;
        for (let j = 0; j < 14; j++) {
            cx += pos.getX(i + j); cy += pos.getY(i + j); cz += pos.getZ(i + j);
        }
        cx /= 14; cy /= 14; cz /= 14;
        const d = Math.hypot(cx - c.x, cz - c.z) + Math.abs(cy - c.y);
        if (d < best) { best = d; bestCenter = { x: cx, y: cy, z: cz }; }
    }
    assert.ok(best < 0.002, `找不到实际根环：最近环心偏差 ${best.toFixed(4)}，目标 (${c.x.toFixed(3)},${c.y.toFixed(3)},${c.z.toFixed(3)})`);
    return bestCenter;
};
const uvArea = (uv, a, b, c) => {
    const ax = uv.getX(a), ay = uv.getY(a);
    return Math.abs((uv.getX(b) - ax) * (uv.getY(c) - ay) - (uv.getY(b) - ay) * (uv.getX(c) - ax));
};

test('花园树皮：共享手绘纹理、环形UV闭合、纵向连续、冷灰底带暖受光且根外扩', () => {
    assert.equal(GARDEN_BARK_URL, '/venue/tex/Area_Yq_Tree_XSJ_Dahua_01_Bark_Diffuse.png');
    assert.ok(existsSync(new URL(`../public${GARDEN_BARK_URL}`, import.meta.url)), '原手绘树皮资产缺失');
    const bark = prepareGardenBarkTexture(dummy());
    assert.equal(bark.colorSpace, SRGBColorSpace);
    assert.equal(bark.wrapS, RepeatWrapping);
    assert.equal(bark.wrapT, RepeatWrapping);
    assert.equal(bark.anisotropy, 4);

    const g = buildMoonGarden(16 / 9, 50, { texture: dummy(), bark });
    assert.deepEqual(g.children.map(c => c.name), [
        'garden-bark', 'garden-cards-rose', 'garden-cards-silver', 'garden-cards-wisteria',
        'garden-cards-ground', 'garden-dust',
    ]);
    assert.deepEqual(
        [g.userData.garden.cards, g.userData.garden.stars, g.userData.garden.clusters],
        [876, 0, 40], '开场只保留自然树花：花叶/簇数不变，人工星灯数为 0',
    );
    assert.equal(g.getObjectByName('garden-star-lanterns'), undefined);
    assert.equal(g.getObjectByName('garden-lantern-cords'), undefined);
    assert.equal(g.getObjectByName('garden-lantern-halos'), undefined);

    const mesh = g.getObjectByName('garden-bark');
    assert.equal(mesh.material.map, bark);
    assert.equal(mesh.material.vertexColors, true);
    assert.equal(mesh.material.metalness, 0);
    assert.ok(mesh.material.roughness >= 0.85 && mesh.material.emissiveIntensity <= 0.5);
    const { position, color, uv } = mesh.geometry.attributes;
    const index = mesh.geometry.index;
    assert.equal(position.count, color.count);
    assert.equal(position.count, uv.count);
    assert.equal(index.count / 3, 3648, '枝干三角数/合批应保持');

    // 首根主干：每环 15 列（14 边 + 1 收口列），U 单调递增并在收口列对齐整周重复。
    const cols = 15;
    const uFirst = uv.getX(0), uLast = uv.getX(cols - 1);
    const uRepeat = uLast - uFirst;
    assert.ok(Math.abs(uRepeat - Math.round(uRepeat)) < 1e-5 && uRepeat >= 1, `U 未对齐整周 ${uRepeat}`);
    for (let j = 1; j < cols; j++) assert.ok(uv.getX(j) > uv.getX(j - 1), '环向 U 未单调');
    const v0 = uv.getY(0);
    assert.ok(uv.getY(cols) > v0, '沿干 V 未推进');
    for (let j = 0; j < cols; j++) {
        assert.ok(Math.abs(uv.getY(j) - v0) < 1e-6, '同环 V 应一致');
        assert.ok(uv.getY(cols + j) > uv.getY(j), '相邻环 V 应递增');
    }

    let maxDu = 0, maxDv = 0, minUvArea = Infinity;
    for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
        minUvArea = Math.min(minUvArea, uvArea(uv, a, b, c));
        for (const [p, q] of [[a, b], [b, c], [c, a]]) {
            maxDu = Math.max(maxDu, Math.abs(uv.getX(p) - uv.getX(q)));
            maxDv = Math.max(maxDv, Math.abs(uv.getY(p) - uv.getY(q)));
        }
    }
    assert.ok(minUvArea > 1e-9, `UV 退化三角 ${minUvArea}`);
    assert.ok(maxDu < 0.26, `存在跨缝拉丝 du=${maxDu.toFixed(3)}`);
    assert.ok(maxDv < 0.5, `纵向 UV 跳变 dv=${maxDv.toFixed(3)}`);

    let minLuma = Infinity, maxLuma = -Infinity, warm = 0, cool = 0;
    for (let i = 0; i < color.count; i++) {
        const r = color.getX(i), g = color.getY(i), b = color.getZ(i);
        const luma = (r + g + b) / 3;
        minLuma = Math.min(minLuma, luma);
        maxLuma = Math.max(maxLuma, luma);
        if (r > b) warm++;
        if (b > r + 0.05) cool++;
    }
    assert.ok(minLuma > 0.06, `树皮过暗/发黑 ${minLuma}`);
    assert.ok(maxLuma < 0.85, `树皮过亮 ${maxLuma}`);
    assert.ok(maxLuma / minLuma > 2.5, `树皮明暗层次不足 ${minLuma}/${maxLuma}`);
    assert.ok(warm > 0 && cool > 0, `应同时保留冷灰背光与暖受光 warm=${warm} cool=${cool}`);

    // 主干首环（根）相对次环略外扩且更暗：根环 = 首 15 列，次环 = 后 15 列。
    const ringStats = (ring) => {
        let cx = 0, cy = 0, cz = 0, luma = 0;
        for (let j = 0; j < cols; j++) {
            const i = ring * cols + j;
            cx += position.getX(i); cy += position.getY(i); cz += position.getZ(i);
            luma += (color.getX(i) + color.getY(i) + color.getZ(i)) / 3;
        }
        cx /= cols; cz /= cols;
        let spread = 0;
        for (let j = 0; j < cols; j++) {
            const i = ring * cols + j;
            spread = Math.max(spread, Math.hypot(position.getX(i) - cx, position.getZ(i) - cz));
        }
        return { spread, luma: luma / cols };
    };
    const rootRing = ringStats(0), nextRing = ringStats(1);
    assert.ok(rootRing.spread > nextRing.spread * 1.08,
        `根底外扩不足 ${rootRing.spread.toFixed(3)}/${nextRing.spread.toFixed(3)}`);
    assert.ok(rootRing.luma < nextRing.luma, `根底未压暗 ${rootRing.luma.toFixed(3)}/${nextRing.luma.toFixed(3)}`);
    disposeMoonGarden(g);
});

test('树皮回退/晚到替换/释放：保留顶点色、不重建、共享贴图不被误释放', () => {
    const bark = dummy();
    const plain = buildMoonGarden(16 / 9, 50, { texture: dummy() });
    const textured = buildMoonGarden(16 / 9, 50, { texture: dummy(), bark });
    assert.equal(plain.getObjectByName('garden-bark').material.map, null);
    assert.equal(plain.getObjectByName('garden-bark').material.vertexColors, true);
    assert.deepEqual(
        Array.from(plain.getObjectByName('garden-bark').geometry.attributes.position.array),
        Array.from(textured.getObjectByName('garden-bark').geometry.attributes.position.array),
    );
    assert.ok(applyGardenBark(plain, bark), '晚到树皮未应用到回退材质');
    assert.equal(plain.getObjectByName('garden-bark').material.map, bark);
    assert.equal(plain.getObjectByName('garden-bark').material.vertexColors, true);
    assert.equal(applyGardenBark(plain, null), false);
    assert.equal(plain.getObjectByName('garden-bark').material.map, bark, '无树皮回调不应清掉已换上的贴图');
    disposeMoonGarden(plain);
    disposeMoonGarden(textured);

    let matDisposed = 0, geoDisposed = 0, instDisposed = 0, texDisposed = 0, atlasDisposed = 0;
    const ownBark = dummy(), atlas = dummy();
    const spyTexture = (tex, onDispose) => {
        const orig = tex.dispose.bind(tex);
        tex.dispose = () => { onDispose(); orig(); };
    };
    spyTexture(ownBark, () => texDisposed++);
    spyTexture(atlas, () => atlasDisposed++);
    const g = buildMoonGarden(16 / 9, 50, { texture: atlas, bark: ownBark, showLanterns: true });
    const barkMesh = g.getObjectByName('garden-bark');
    const mat = barkMesh.material, star = g.getObjectByName('garden-star-lanterns');
    const md = mat.dispose.bind(mat), gd = barkMesh.geometry.dispose.bind(barkMesh.geometry);
    const id = star.dispose.bind(star);
    mat.dispose = () => { matDisposed++; md(); };
    barkMesh.geometry.dispose = () => { geoDisposed++; gd(); };
    star.dispose = () => { instDisposed++; id(); };
    disposeMoonGarden(g);
    assert.equal(matDisposed, 1);
    assert.equal(geoDisposed, 1);
    assert.equal(instDisposed, 1);
    assert.equal(texDisposed, 1);
    assert.equal(atlasDisposed, 1);

    let sharedDisposed = 0;
    const shared = dummy();
    shared.userData.gardenSharedBark = true;
    spyTexture(shared, () => sharedDisposed++);
    const g2 = buildMoonGarden(16 / 9, 50, { texture: dummy(), bark: shared });
    disposeMoonGarden(g2);
    assert.equal(sharedDisposed, 0, '共享树皮应由缓存引用计数释放');
});

test('星灯：原轮廓/灯数/实例不变，八芒星带切面厚度与香槟金明暗', () => {
    // 人工挂灯只在显式请求时生成（生产开场不请求）；这里保留原星灯几何/实例数的回归。
    const g = buildMoonGarden(16 / 9, 50, { texture: dummy(), showLanterns: true });
    assert.equal(g.userData.garden.stars, 10, '灯数不应改变');
    const star = g.getObjectByName('garden-star-lanterns');
    assert.equal(star.count, 20, '每灯两片交叉实例数不变');
    assert.equal(g.getObjectByName('garden-lantern-cords').count, 10);
    assert.equal(g.getObjectByName('garden-lantern-halos').geometry.attributes.position.count, 10);
    assert.equal(star.material.vertexColors, true);
    assert.equal(star.material.side, DoubleSide);
    assert.equal(star.material.isMeshBasicMaterial, true, '切面明暗烘入顶点色，不应被统一自发光压平');
    assert.equal(star.material.color.getHex(), 0xffffff);

    const geo = star.geometry;
    const pos = geo.attributes.position, col = geo.attributes.color, nor = geo.attributes.normal;
    assert.equal(pos.count, 192, '64 小切面三角，非索引展开');
    assert.equal(pos.count / 3, 64);
    assert.equal(col.count, pos.count);
    let zMin = Infinity, zMax = -Infinity, rMax = 0, minShade = Infinity, maxShade = -Infinity;
    const normals = new Set();
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        zMin = Math.min(zMin, z); zMax = Math.max(zMax, z);
        rMax = Math.max(rMax, Math.hypot(x, y));
        const r = col.getX(i), gg = col.getY(i), b = col.getZ(i);
        assert.ok(r >= gg && gg >= b && r > b, '切面色相应为香槟金');
        const luma = (r + gg + b) / 3;
        minShade = Math.min(minShade, luma); maxShade = Math.max(maxShade, luma);
        normals.add([nor.getX(i).toFixed(2), nor.getY(i).toFixed(2), nor.getZ(i).toFixed(2)].join(','));
    }
    assert.ok(zMax - zMin > 0.3, `星灯厚度不足 ${zMax - zMin}`);
    assert.ok(zMax > 0.15 && zMin < -0.15, '应双面凸起出体积');
    assert.ok(Math.abs(rMax - 1) < 1e-5, `轮廓外径改变 ${rMax}`);
    assert.ok(normals.size >= 24, `切面法线过少 ${normals.size}`);
    assert.ok(maxShade / minShade > 1.5, `切面明暗不足 ${minShade}/${maxShade}`);
    for (let i = 0; i < pos.count; i += 3) {
        const ab = [pos.getX(i + 1) - pos.getX(i), pos.getY(i + 1) - pos.getY(i), pos.getZ(i + 1) - pos.getZ(i)];
        const ac = [pos.getX(i + 2) - pos.getX(i), pos.getY(i + 2) - pos.getY(i), pos.getZ(i + 2) - pos.getZ(i)];
        const n = [
            ab[1] * ac[2] - ab[2] * ac[1],
            ab[2] * ac[0] - ab[0] * ac[2],
            ab[0] * ac[1] - ab[1] * ac[0],
        ];
        assert.ok(Math.hypot(...n) > 1e-6, `星灯退化三角 ${i / 3}`);
    }
    disposeMoonGarden(g);
});

test('开场自然树干：按实际画幅根位置登记碰撞，隐藏/卸载即停，不产生人工装饰碰撞', () => {
    const g = buildMoonGarden(16 / 9, 50, { texture: dummy() });
    const cols = g.userData.garden.colliders;
    assert.equal(cols.length, 2, '开场两棵自然树各一条树干碰撞');
    assert.ok(cols.every(c => c.r === GARDEN_TRUNK_RADIUS && c.h === GARDEN_TRUNK_HEIGHT));
    assert.equal(decorColliderCount(), 2);

    // 碰撞圆心必须等于实际渲染出的树干根环中心（不是名义屏幕点）。
    for (let i = 0; i < cols.length; i++) {
        const c = rootRingCenter(g, cols[i]);
        assert.ok(Math.hypot(c.x - cols[i].x, c.z - cols[i].z) < 1e-3, `第 ${i} 棵树碰撞不在实际根部`);
        assert.ok(Math.abs(c.y - cols[i].y) < 1e-3, `第 ${i} 棵树碰撞底面高度不在根部`);
    }

    // 走进树心会被推出到 树干半径 + 角色半径 之外。
    const p = { x: cols[0].x, y: cols[0].y, z: cols[0].z };
    assert.equal(pushDecor(p, 0.3), true);
    assert.ok(Math.hypot(p.x - cols[0].x, p.z - cols[0].z) >= GARDEN_TRUNK_RADIUS + 0.3 - 1e-6);

    // 整组隐藏（宴会/VisGate）→ 不挡人。
    g.visible = false;
    assert.equal(decorColliderCount(), 0);
    assert.equal(pushDecor({ x: cols[0].x, y: cols[0].y, z: cols[0].z }, 0.3), false);
    g.visible = true;
    assert.equal(decorColliderCount(), 2);

    // 清理先注销碰撞，再延后 dispose 也不会留下隐形碰撞。
    releaseGardenColliders(g);
    assert.equal(decorColliderCount(), 0);
    disposeMoonGarden(g);
    assert.equal(pushDecor({ x: cols[0].x, y: cols[0].y, z: cols[0].z }, 0.3), false);
});

test('不同画幅的根位置各自跟随；hideForeground 不生成树也不登记碰撞', () => {
    const wide = buildMoonGarden(16 / 9, 50, { texture: dummy() });
    const tall = buildMoonGarden(9 / 16, 50, { texture: dummy() });
    const w = wide.userData.garden.colliders, t = tall.userData.garden.colliders;
    assert.equal(w.length, 2);
    assert.equal(t.length, 2);
    assert.ok(Math.hypot(w[0].x - t[0].x, w[0].z - t[0].z) > 0.5, '画幅变化后根位置应随之改变');
    // 树皮几何的根环中心与各自登记值一致。
    for (const [g, cols] of [[wide, w], [tall, t]]) {
        for (const c of cols) {
            const ring = rootRingCenter(g, c);
            assert.ok(Math.hypot(ring.x - c.x, ring.z - c.z) < 1e-3);
        }
    }
    const hidden = buildMoonGarden(16 / 9, 50, { texture: dummy(), hideForeground: true });
    assert.equal(hidden.userData.garden.colliders.length, 0);
    assert.equal(hidden.getObjectByName('garden-bark').geometry.attributes.position.count, 0,
        'hideForeground 时不再生成树干几何');
    disposeMoonGarden(wide);
    disposeMoonGarden(tall);
    disposeMoonGarden(hidden);
});

test('树皮缓存：仅请求一次、失败回退顶点色、晚到/卸载释放纹理不泄漏', async () => {
    let loads = 0, disposed = 0;
    let onLoad = null;
    const tex = dummy();
    const oldDispose = tex.dispose.bind(tex);
    tex.dispose = () => { disposed++; oldDispose(); };
    const loader = {
        load(url, loaded, _progress, failed) {
            loads++;
            assert.equal(url, GARDEN_BARK_URL);
            onLoad = loaded;
            loader.fail = failed;
        },
    };
    const p1 = retainGardenBarkTexture(loader);
    const p2 = retainGardenBarkTexture(loader);
    assert.equal(loads, 1, '并发/StrictMode 重挂不应重复请求');
    onLoad(tex);
    assert.equal(await p1, tex);
    assert.equal(await p2, tex);
    assert.equal(tex.userData.gardenSharedBark, true);
    assert.equal(tex.colorSpace, SRGBColorSpace);
    const p3 = retainGardenBarkTexture(loader);
    assert.equal(loads, 1, '已有贴图应直接复用');
    assert.equal(await p3, tex);
    releaseGardenBarkTexture();
    releaseGardenBarkTexture();
    releaseGardenBarkTexture();
    await delay();
    assert.equal(disposed, 1, '引用归零后应释放贴图');

    // 失败：本次挂载内不反复请求，返回 null 保留顶点色。
    let failLoads = 0;
    const badLoader = { load(_url, _loaded, _progress, failed) { failLoads++; badLoader.fail = failed; } };
    const f1 = retainGardenBarkTexture(badLoader);
    const f2 = retainGardenBarkTexture(badLoader);
    assert.equal(failLoads, 1);
    badLoader.fail(new Error('offline'));
    assert.equal(await f1, null);
    assert.equal(await f2, null);
    assert.equal(await retainGardenBarkTexture(badLoader), null);
    assert.equal(failLoads, 1, '失败后本次挂载不应重复请求');
    releaseGardenBarkTexture();
    releaseGardenBarkTexture();
    releaseGardenBarkTexture();
    await delay();

    // 卸载后才回来的贴图：不得悬挂在缓存里。
    let lateLoad = null, lateDisposed = 0;
    const late = dummy();
    const lateOrig = late.dispose.bind(late);
    late.dispose = () => { lateDisposed++; lateOrig(); };
    const lateLoader = { load(_url, loaded) { lateLoad = loaded; } };
    const pending = retainGardenBarkTexture(lateLoader);
    releaseGardenBarkTexture();
    await delay();
    lateLoad(late);
    assert.equal(await pending, null);
    assert.equal(lateDisposed, 1, '卸载后到达的树皮应直接释放');
});
