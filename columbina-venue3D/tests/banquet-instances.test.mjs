import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
    batchBanquetInstances,
    disposeBanquetInstances,
    isBanquetInstanceMaterial,
} from '../src/components/venue/banquetInstances.ts';

function opaque(name, extra = {}) {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, ...extra });
    m.name = name;
    return m;
}

function mesh(geom, mat, { scale = 1, pos = [0, 0, 0], rotY = 0, name = 'mesh' } = {}) {
    const m = new THREE.Mesh(geom, mat);
    m.name = name;
    m.position.set(...pos);
    m.rotation.y = rotY;
    if (Array.isArray(scale)) m.scale.set(...scale);
    else m.scale.setScalar(scale);
    return m;
}

function prop(root, key, index, children, { pos = [0, 0, 0], rotY = 0, dynamic = false } = {}) {
    const g = new THREE.Group();
    g.name = `banquet_${key}_${index}`;
    g.userData.banquetProp = key;
    if (dynamic) g.userData.dynamic = true;
    g.position.set(...pos);
    g.rotation.y = rotY;
    for (const c of children) g.add(c);
    root.add(g);
    return g;
}

function matricesClose(a, b, eps = 1e-6) {
    for (let i = 0; i < 16; i++) {
        if (Math.abs(a.elements[i] - b.elements[i]) > eps) return false;
    }
    return true;
}

function buildFixture() {
    const root = new THREE.Group();
    root.name = 'banquet';
    /* root 初始不是单位阵（真实构建时是单位阵；非单位阵更能证明是按 root 局部系烘焙）。 */
    root.position.set(3, 1.5, -2);
    root.rotation.y = 0.6;

    const geomGoblet = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    const matGoblet = opaque('brass_goblets_01');
    const geomPlate = new THREE.CylinderGeometry(0.2, 0.2, 0.02, 8);
    const matPlate = opaque('carved_wooden_plate');
    const geomUnique = new THREE.SphereGeometry(0.1, 4, 3);
    const matUnique = opaque('jug_metal');

    const propGroups = [];
    const repeated = [];

    /* 3 组高脚杯，每组 2 个同 geometry+material 的 Mesh ⇒ 1 个 InstancedMesh(6)。 */
    for (let i = 0; i < 3; i++) {
        const ms = [0, 1].map((j) => {
            const m = mesh(geomGoblet, matGoblet, {
                scale: 0.22 / (j + 1), pos: [0.1 * j, 0, 0], rotY: 0.3 * j, name: `goblet_${j}`,
            });
            repeated.push(m);
            return m;
        });
        propGroups.push(prop(root, 'goblets_brass', i, ms, { pos: [i * 0.6, 0.78, i * 0.3], rotY: i * 0.7 }));
    }

    /* 2 组盘子，各 1 个同 geometry+material 的 Mesh ⇒ 1 个 InstancedMesh(2)。 */
    for (let i = 0; i < 2; i++) {
        const m = mesh(geomPlate, matPlate, { scale: 0.24, pos: [0, 0.01, 0], name: `plate_${i}` });
        repeated.push(m);
        propGroups.push(prop(root, 'plate_carved', i, [m], { pos: [0.4 * i, 0.78, -0.5 * i], rotY: 0.2 * i }));
    }

    const specialGroups = [];
    const specialMeshes = [];
    const addSpecial = (key, i, mat, geom = geomUnique, opts = {}, groupOpts = {}) => {
        const m = mesh(geom, mat, { name: `${key}_${i}`, ...opts });
        specialMeshes.push(m);
        specialGroups.push(prop(root, key, i, [m], groupOpts));
        return m;
    };

    /* 单件道具 */
    addSpecial('jug_metal', 0, matUnique);
    /* 透明材质 ×2 */
    const matTransparent = opaque('glass_transparent', { transparent: true });
    addSpecial('bottle_glass', 0, matTransparent);
    addSpecial('bottle_glass', 1, matTransparent);
    /* alphaTest（MASK）材质 ×2 */
    const matAlpha = opaque('cork_mask', { alphaTest: 0.5 });
    addSpecial('bottle_cork', 0, matAlpha);
    addSpecial('bottle_cork', 1, matAlpha);
    /* 材质数组 ×2 */
    addSpecial('bottle_multi', 0, [opaque('m_a'), opaque('m_b')]);
    addSpecial('bottle_multi', 1, [opaque('m_a'), opaque('m_b')]);
    /* 负缩放 ×2 */
    addSpecial('mirrored', 0, matUnique, geomUnique, { scale: [-1, 1, 1] });
    addSpecial('mirrored', 1, matUnique, geomUnique, { scale: [-1, 1, 1] });
    /* 动态分组 ×2 */
    addSpecial('dynamic_prop', 0, matUnique, geomUnique, {}, { dynamic: true });
    addSpecial('dynamic_prop', 1, matUnique, geomUnique, {}, { dynamic: true });
    /* 非标准受光材质 ×2 */
    const matBasic = new THREE.MeshBasicMaterial({ color: 0xffffff });
    addSpecial('basic_prop', 0, matBasic);
    addSpecial('basic_prop', 1, matBasic);
    /* 同 geometry 不同 material：各自都是单件，不应合批 */
    addSpecial('diff_mat', 0, opaque('diff_a'));
    addSpecial('diff_mat', 1, opaque('diff_b'));

    /* 桌子（未标记、不在 ③ 分组内）恰好共用了高脚杯的 geometry+material ⇒ 不得被收进去。 */
    const tableGroup = new THREE.Group();
    tableGroup.name = 'banquet_table_0';
    const tableMesh = mesh(geomGoblet, matGoblet, { scale: 1.0, name: 'table_top' });
    tableGroup.add(tableMesh);
    root.add(tableGroup);

    root.updateMatrixWorld(true);
    const allMeshes = [];
    root.traverse((o) => { if (o.isMesh) allMeshes.push(o); });
    const worldBefore = new Map();
    for (const m of allMeshes) worldBefore.set(m, m.matrixWorld.clone());

    return {
        root, propGroups, specialGroups, specialMeshes, tableGroup, tableMesh,
        repeated, geomGoblet, matGoblet, geomPlate, matPlate, worldBefore,
        allPropGroups: [...propGroups, ...specialGroups],
    };
}

test('只合批 ③ 分组内同几何同材质的重复不透明静态件，世界变换与 root 局部矩阵一致', () => {
    const f = buildFixture();
    const rootWorldBefore = f.root.matrixWorld.clone();
    const stats = batchBanquetInstances(f.root, { groups: f.allPropGroups });

    assert.equal(stats.instancedCount, 2);
    assert.equal(stats.batchedMeshes, 8);
    assert.equal(stats.savedDraws, 6);
    assert.equal(stats.batches.reduce((a, b) => a + b.count, 0), 8);
    assert.ok(stats.batches.some((b) => b.count === 6 && b.material === 'brass_goblets_01'));
    assert.ok(stats.batches.some((b) => b.count === 2 && b.material === 'carved_wooden_plate'));

    const holder = f.root.getObjectByName('banquet_instanced');
    assert.ok(holder, '应创建 banquet_instanced 容器');
    assert.equal(holder.children.length, 2);
    assert.ok(holder.children.every((c) => c.isInstancedMesh));

    /* 原 Mesh 只隐藏：分组名/层级保留 */
    for (const m of f.repeated) {
        assert.equal(m.visible, false, `${m.name} 应被隐藏`);
        assert.ok(m.userData.banquetInstancedBy, `${m.name} 应记录所属实例`);
        assert.ok(m.parent && m.parent.name.startsWith('banquet_'), '分组名必须保留');
        assert.ok(f.root.getObjectByName(m.parent.name), '原分组仍在 root 下');
    }
    /* 桌子（未在 ③ 分组内）即使共用几何材质也保持原样 */
    assert.equal(f.tableMesh.visible, true);
    assert.equal(f.tableGroup.name, 'banquet_table_0');
    for (const m of f.specialMeshes) assert.equal(m.visible, true, `特殊件 ${m.name} 不应被隐藏`);
    for (const g of f.specialGroups) assert.ok(g.parent === f.root, '特殊件分组保持原位');

    /* 被跳过的原因覆盖：透明/alpha、数组材质、负缩放、动态、非标准材质、单件 */
    const reasons = new Set(stats.skipped.map((s) => s.reason));
    for (const r of ['transparent-or-alpha', 'array-material', 'negative-scale', 'non-static', 'special-material', 'single']) {
        assert.ok(reasons.has(r), `应记录跳过原因 ${r}`);
    }

    /* 每个实例的局部矩阵 × root.matrixWorld 必须回到原 Mesh 的世界矩阵 */
    for (const inst of holder.children) {
        const sources = inst.userData.banquetSourceMeshes;
        assert.equal(sources.length, inst.count);
        assert.equal(inst.geometry === f.geomGoblet || inst.geometry === f.geomPlate, true);
        const local = new THREE.Matrix4();
        for (let i = 0; i < inst.count; i++) {
            inst.getMatrixAt(i, local);
            const composed = new THREE.Matrix4().multiplyMatrices(rootWorldBefore, local);
            const expected = f.worldBefore.get(sources[i]);
            assert.ok(matricesClose(composed, expected), `实例 ${i} 的世界矩阵应与原 Mesh 一致`);
        }
        assert.ok(inst.boundingSphere && inst.boundingSphere.radius > 0, '应计算实例包围球用于剔除');
    }
});

test('root 跨域平移后实例随 root 一起移动且局部矩阵不漂移', () => {
    const f = buildFixture();
    const stats = batchBanquetInstances(f.root, { groups: f.allPropGroups });
    assert.equal(stats.instancedCount, 2);
    const holder = f.root.getObjectByName('banquet_instanced');

    const localBefore = holder.children.map((inst) => inst.instanceMatrix.array.slice());
    const worldBefore = holder.children.map((inst) => {
        const out = [];
        const local = new THREE.Matrix4();
        for (let i = 0; i < inst.count; i++) {
            inst.getMatrixAt(i, local);
            out.push(new THREE.Matrix4().multiplyMatrices(f.root.matrixWorld, local));
        }
        return out;
    });

    const delta = new THREE.Vector3(9, 0, -4);
    f.root.position.add(delta);
    f.root.updateMatrixWorld(true);

    holder.children.forEach((inst, k) => {
        assert.deepEqual(inst.instanceMatrix.array, localBefore[k], 'root 移动不应改写实例局部矩阵');
        const local = new THREE.Matrix4();
        for (let i = 0; i < inst.count; i++) {
            inst.getMatrixAt(i, local);
            const composed = new THREE.Matrix4().multiplyMatrices(f.root.matrixWorld, local);
            const expected = worldBefore[k][i].clone();
            expected.elements[12] += delta.x;
            expected.elements[13] += delta.y;
            expected.elements[14] += delta.z;
            assert.ok(matricesClose(composed, expected), '跨域平移动后世界矩阵应只多一个 root 平移量');
        }
    });
});

test('enabled=false（?binst=0）完全不改动场景', () => {
    const f = buildFixture();
    const stats = batchBanquetInstances(f.root, { groups: f.allPropGroups, enabled: false });
    assert.equal(stats.instancedCount, 0);
    assert.equal(stats.batchedMeshes, 0);
    assert.equal(stats.savedDraws, 0);
    assert.equal(stats.batches.length, 0);
    assert.equal(f.root.getObjectByName('banquet_instanced'), undefined);
    for (const m of f.repeated) assert.equal(m.visible, true);
});

test('释放只销毁实例自己的资源并恢复原 Mesh，不 dispose 共享几何/材质', () => {
    const root = new THREE.Group();
    root.name = 'banquet';
    const geom = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const mat = opaque('shared_mat');
    const meshes = [];
    const groups = [];
    for (let i = 0; i < 2; i++) {
        const m = mesh(geom, mat, { scale: 0.2, pos: [i, 0, 0], name: `piece_${i}` });
        meshes.push(m);
        groups.push(prop(root, 'teaset_01', i, [m]));
    }
    root.updateMatrixWorld(true);
    const stats = batchBanquetInstances(root, { groups });
    assert.equal(stats.instancedCount, 1);
    const holder = root.getObjectByName('banquet_instanced');
    const inst = holder.children[0];
    assert.equal(inst.geometry, geom);
    assert.equal(inst.material, mat);

    let geomDisposed = 0, matDisposed = 0, instDisposed = 0;
    geom.addEventListener('dispose', () => { geomDisposed++; });
    mat.addEventListener('dispose', () => { matDisposed++; });
    inst.addEventListener('dispose', () => { instDisposed++; });

    const n = disposeBanquetInstances(root);
    assert.equal(n, 1);
    assert.equal(instDisposed, 1, '实例自身 dispose 应被调用');
    assert.equal(geomDisposed, 0, '共享 geometry 不得被 dispose');
    assert.equal(matDisposed, 0, '共享 material 不得被 dispose');
    assert.equal(root.getObjectByName('banquet_instanced'), undefined);
    assert.equal(inst.parent, null);
    for (const m of meshes) {
        assert.equal(m.visible, true, '释放后原 Mesh 应恢复可见');
        assert.equal(m.userData.banquetInstancedBy, undefined);
    }
    assert.equal(root.userData.banquetInstanceStats, undefined);
});

test('材质判定：仅标准受光的 Alpha 不透明材质可合批', () => {
    assert.equal(isBanquetInstanceMaterial(opaque('ok')), true);
    assert.equal(isBanquetInstanceMaterial(opaque('glass', { transparent: true })), false);
    assert.equal(isBanquetInstanceMaterial(opaque('mask', { alphaTest: 0.5 })), false);
    assert.equal(isBanquetInstanceMaterial(opaque('half', { opacity: 0.5 })), false);
    assert.equal(isBanquetInstanceMaterial(new THREE.MeshBasicMaterial()), false);
    assert.equal(isBanquetInstanceMaterial(new THREE.MeshPhysicalMaterial({ transmission: 0.4 })), false);
    assert.equal(isBanquetInstanceMaterial([opaque('a'), opaque('b')]), false);
    assert.equal(isBanquetInstanceMaterial(null), false);
});
