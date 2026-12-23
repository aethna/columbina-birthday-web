import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
    createBanquetWarm,
    hasExternalGeometryUse,
    planBanquetWarm,
} from '../src/components/venue/banquetWarm.ts';

function mat(name, extra = {}) {
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, ...extra });
    m.name = name;
    return m;
}

function mesh(geometry, material, name = 'mesh') {
    const m = new THREE.Mesh(geometry, material);
    m.name = name;
    return m;
}

/* ── 1. 计划：跳过隐藏子树 / 外部共享几何 / 材质数组；InstancedMesh 保留；去重；不透明在前 ─ */
function planFixture() {
    const scene = new THREE.Scene();
    const root = new THREE.Group();
    root.name = 'banquet';
    root.visible = false;
    scene.add(root);

    const tableGeom = new THREE.BoxGeometry(1, 1, 1);
    const tableMat = mat('table');
    const tableMesh = mesh(tableGeom, tableMat, 'table_top');
    const tableGroup = new THREE.Group();
    tableGroup.name = 'banquet_table_0';
    tableGroup.add(tableMesh);
    root.add(tableGroup);

    const glowGeom = new THREE.PlaneGeometry(1, 1);
    const glowMat = mat('glow', { transparent: true });
    const glowMesh = mesh(glowGeom, glowMat, 'glow');
    root.add(glowMesh);

    const hiddenMesh = mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), mat('hidden'), 'hidden');
    hiddenMesh.visible = false;
    root.add(hiddenMesh);

    /* 根内 + 根外共用同一几何 ⇒ 必须跳过。 */
    const sharedGeom = new THREE.BoxGeometry(0.3, 0.3, 0.3);
    const sharedInRoot = mesh(sharedGeom, mat('shared'), 'shared_in_root');
    root.add(sharedInRoot);
    const external = new THREE.Group();
    external.name = 'external';
    external.add(mesh(sharedGeom, mat('external'), 'external_piece'));
    scene.add(external);

    /* ③ 合批后的 InstancedMesh：几何只在内部分享给隐藏原 Mesh ⇒ 允许预热。 */
    const instGeom = new THREE.CylinderGeometry(0.1, 0.1, 0.2, 8);
    const instMat = mat('plate');
    const source = mesh(instGeom, instMat, 'source');
    source.visible = false;
    const propGroup = new THREE.Group();
    propGroup.name = 'prop';
    propGroup.add(source);
    root.add(propGroup);
    const inst = new THREE.InstancedMesh(instGeom, instMat, 2);
    inst.name = 'batch';
    inst.setMatrixAt(0, new THREE.Matrix4());
    inst.setMatrixAt(1, new THREE.Matrix4().makeTranslation(1, 0, 0));
    root.add(inst);

    /* 同 geom+mat 的两个普通 Mesh ⇒ 只保留第一个。 */
    const dupGeom = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const dupMat = mat('dup');
    const dupA = mesh(dupGeom, dupMat, 'dupA');
    const dupB = mesh(dupGeom, dupMat, 'dupB');
    root.add(dupA, dupB);

    /* 材质数组 ⇒ 跳过。 */
    const multi = mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), [mat('a'), mat('b')], 'multi');
    root.add(multi);

    scene.updateMatrixWorld(true);
    return {
        scene, root, tableMesh, glowMesh, hiddenMesh, sharedInRoot, external,
        instGeom, inst, source, dupA, dupB, multi, tableGeom, glowGeom,
    };
}

test('plan：忽略 root.visible=false，跳过隐藏子树/外部共享/材质数组，InstancedMesh 保留且去重', () => {
    const f = planFixture();
    const plan = planBanquetWarm(f.scene, f.root);

    assert.deepEqual(plan.candidates.map((c) => c.mesh), [f.tableMesh, f.inst, f.dupA, f.glowMesh]);
    assert.deepEqual(plan.candidates.map((c) => c.kind), ['opaque', 'opaque', 'opaque', 'transparent']);
    assert.equal(plan.skippedShared, 1, 'root 外共享几何的 Mesh 必须跳过');
    assert.ok(plan.skippedSpecial >= 1, '材质数组应计入 skippedSpecial');
    for (const m of [f.hiddenMesh, f.sharedInRoot, f.dupB, f.multi]) {
        assert.equal(plan.candidates.some((c) => c.mesh === m), false, `${m.name} 不应进入候选`);
    }
    assert.equal(plan.candidates.some((c) => c.mesh === f.source), false, '隐藏的原 Mesh 不应进入候选');

    assert.equal(hasExternalGeometryUse(f.scene, f.root, f.instGeom), false,
        '只在内部分享的几何不算外部共享');
    assert.equal(hasExternalGeometryUse(f.scene, f.root, f.sharedInRoot.geometry), true);
});

/* ── 2. 生命周期：单帧 1 个、次帧完整还原、父子顺序/变换/visible/frustum/drawRange ───── */
function lifecycleFixture() {
    const scene = new THREE.Scene();
    const root = new THREE.Group();
    root.name = 'banquet';
    root.visible = false;
    scene.add(root);

    const parent = new THREE.Group();
    parent.name = 'parent';
    const before = new THREE.Group();
    before.name = 'before';
    const g1 = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    g1.setDrawRange(2, 10);
    const target = mesh(g1, mat('m1'), 'target');
    target.position.set(1, 2, 3);
    target.rotation.set(0.1, 0.2, 0.3);
    target.scale.set(1.1, 0.9, 1.2);
    target.frustumCulled = true;
    const after = new THREE.Group();
    after.name = 'after';
    parent.add(before, target, after);
    root.add(parent);

    const parent2 = new THREE.Group();
    parent2.name = 'parent2';
    const g2 = new THREE.BoxGeometry(0.3, 0.3, 0.3);
    g2.setDrawRange(4, 12);
    const target2 = mesh(g2, mat('m2'), 'target2');
    const before2 = new THREE.Group();
    before2.name = 'before2';
    parent2.add(before2, target2);
    root.add(parent2);

    scene.updateMatrixWorld(true);
    return {
        scene, root, parent, before, after, target, g1,
        parent2, before2, target2, g2,
    };
}

test('step：每帧最多 1 个，临时挂到 scene 且零图元；次帧先还原再挂下一个', () => {
    const f = lifecycleFixture();
    const session = createBanquetWarm({ root: f.root, scene: f.scene });
    const cam = new THREE.PerspectiveCamera();
    const qBefore = f.target.quaternion.clone();

    assert.equal(session.step(cam, 1000), true);
    assert.equal(session.stats.total, 2);
    assert.equal(session.stats.warmed, 1);
    assert.equal(session.stats.pending, 1);
    assert.equal(session.stats.active, true);
    assert.equal(session.stats.current, 'target');

    /* 临时挂载：parent 是 scene，世界位姿保留（attach），零图元 + 不剔除。 */
    assert.equal(f.target.parent, f.scene);
    assert.equal(f.root.visible, false, '不得把整棵 root 变可见');
    assert.equal(f.target.visible, true);
    assert.equal(f.target.frustumCulled, false);
    assert.equal(f.g1.drawRange.start, 0);
    assert.equal(f.g1.drawRange.count, 0);
    assert.deepEqual(f.parent.children, [f.before, f.after], '原位置暂时让出');
    assert.equal(f.scene.children.filter((c) => c !== f.root).length, 1, '场景里只多出这一个临时 mesh');

    /* 下一帧：先完整还原 target，再挂 target2（仍只有 1 个临时 mesh）。 */
    assert.equal(session.step(cam, 1016), true);
    assert.equal(session.stats.restored, 1);
    assert.equal(session.stats.warmed, 2);
    assert.equal(session.stats.pending, 0);
    assert.equal(f.target.parent, f.parent);
    assert.equal(f.parent.children.indexOf(f.target), 1);
    assert.deepEqual(f.parent.children, [f.before, f.target, f.after]);
    assert.equal(f.g1.drawRange.start, 2);
    assert.equal(f.g1.drawRange.count, 10);
    assert.equal(f.target.frustumCulled, true);
    assert.deepEqual(f.target.position.toArray(), [1, 2, 3]);
    assert.deepEqual(f.target.scale.toArray(), [1.1, 0.9, 1.2]);
    assert.ok(f.target.quaternion.equals(qBefore), '四元数必须逐位还原');
    assert.equal(f.target2.parent, f.scene);
    assert.equal(f.target2.frustumCulled, false);
    assert.equal(f.g2.drawRange.start, 0);
    assert.equal(f.g2.drawRange.count, 0);
    assert.equal(f.scene.children.filter((c) => c !== f.root).length, 1);

    /* 一定为空队列后不再挂东西，但上一帧仍会被还原。 */
    const attached = f.target2;
    assert.equal(session.step(cam, 1032), false);
    assert.equal(attached.parent, f.parent2);
    assert.equal(f.parent2.children.indexOf(attached), 1);
    assert.equal(f.g2.drawRange.start, 4);
    assert.equal(f.g2.drawRange.count, 12);
    assert.equal(session.stats.active, false);

    /* restore 幂等。 */
    assert.equal(session.restore(), false);
    assert.equal(session.step(cam, 1048), false);
});

test('InstancedMesh 也能零图元预热，且还原后 count 与 drawRange 不变', () => {
    const f = planFixture();
    const session = createBanquetWarm({ root: f.root, scene: f.scene });
    const cam = new THREE.PerspectiveCamera();
    const original = { start: f.instGeom.drawRange.start, count: f.instGeom.drawRange.count };

    assert.equal(session.step(cam, 0), true, '第一个是桌子');
    assert.equal(f.tableMesh.parent, f.scene);
    assert.equal(session.step(cam, 16), true, '第二个是 InstancedMesh 批');
    assert.equal(f.tableMesh.parent, f.root.children[0], '桌子先被还原回原父组');
    assert.equal(f.inst.parent, f.scene);
    assert.equal(f.inst.count, 2, '实例数不变，只把 drawRange 归零');
    assert.equal(f.inst.visible, true);
    assert.equal(f.inst.frustumCulled, false);
    assert.equal(f.instGeom.drawRange.count, 0);

    assert.equal(session.restore(), true);
    assert.equal(f.inst.parent, f.root);
    assert.equal(f.instGeom.drawRange.start, original.start);
    assert.equal(f.instGeom.drawRange.count, original.count);
    assert.equal(f.inst.frustumCulled, true);
});

test('相机层看不到时不消耗候选；之后可见再预热', () => {
    const f = lifecycleFixture();
    const session = createBanquetWarm({ root: f.root, scene: f.scene });
    const cam = new THREE.PerspectiveCamera();
    cam.layers.set(3);

    assert.equal(session.step(cam, 0), false);
    assert.equal(session.stats.total, 2);
    assert.equal(session.stats.warmed, 0);
    assert.equal(session.stats.pending, 2);
    assert.equal(f.target.parent, f.parent);
    assert.equal(f.g1.drawRange.count, 10);

    cam.layers.set(0);
    assert.equal(session.step(cam, 16), true);
    assert.equal(f.target.parent, f.scene);
    assert.equal(session.stats.warmed, 1);
    assert.equal(session.stats.pending, 1);
});

test('计划之后才被外部组件共用的几何：step 复检并跳过', () => {
    const f = lifecycleFixture();
    const session = createBanquetWarm({ root: f.root, scene: f.scene });
    const cam = new THREE.PerspectiveCamera();
    session.refresh();
    assert.equal(session.stats.total, 2);

    const ext = mesh(f.g1, mat('external_late'), 'external_late');
    f.scene.add(ext);
    assert.equal(hasExternalGeometryUse(f.scene, f.root, f.g1), true);

    assert.equal(session.step(cam, 0), true);
    assert.equal(f.target.parent, f.parent, '被外部共用的 target 不得临时挂载');
    assert.equal(f.g1.drawRange.start, 2);
    assert.equal(f.g1.drawRange.count, 10);
    assert.ok(session.stats.skippedShared >= 1);
    assert.equal(f.target2.parent, f.scene, '跳过不安全项后在本帧选下一个安全候选');
    assert.equal(session.stats.warmed, 1);
});

test('dispose / enabled=false：还原当前临时 mesh，之后不再动作', () => {
    const f = lifecycleFixture();
    const session = createBanquetWarm({ root: f.root, scene: f.scene });
    const cam = new THREE.PerspectiveCamera();
    assert.equal(session.step(cam, 0), true);
    assert.equal(f.target.parent, f.scene);

    session.dispose();
    assert.equal(f.target.parent, f.parent);
    assert.equal(f.parent.children.indexOf(f.target), 1);
    assert.equal(f.g1.drawRange.count, 10);
    assert.equal(f.target.frustumCulled, true);
    assert.equal(session.stats.active, false);
    assert.equal(session.stats.enabled, false);
    assert.equal(session.step(cam, 16), false);
    assert.equal(f.target2.parent, f.parent2);
    session.dispose();

    const off = createBanquetWarm({ root: f.root, scene: f.scene, enabled: false });
    const before = f.parent.children.slice();
    assert.equal(off.step(cam, 32), false);
    assert.deepEqual(f.parent.children, before);
    assert.equal(f.target.parent, f.parent);
    assert.equal(off.stats.enabled, false);
    off.dispose();
});

test('Banquet 接入契约：?bprewarm=0 回退、11 项后启动、visible 前还原、不调用 compileAsync', () => {
    const source = readFileSync(
        new URL('../src/components/venue/Banquet.tsx', import.meta.url), 'utf8',
    );
    assert.ok(source.includes("QNUM('bprewarm', 1)"), '需要 ?bprewarm=0 开关');
    assert.ok(source.includes('createBanquetWarm'), '需要复用 banquetWarm 模块');
    assert.ok(source.includes('st.delivered.length >= QUESTS.length - 2'), '必须在已交 11 项后启动');
    assert.ok(/visible\s*\|\|\s*!enough\s*\|\|\s*!stageOk/.test(source),
        'visible=true / 阶段切换时必须走还原分支');
    assert.ok(source.includes('session.restore()'), '阶段切换前需要 restore');
    assert.equal(/compileAsync\s*\(/.test(source), false,
        '不得调用 compileAsync（副场景 target 已实测失败）');
    assert.ok(source.includes('group.userData.banquetWarm'), '需要 group.userData 观测计数');
    assert.ok(source.includes('__banquetWarm'), '需要 window 观测探针');
    assert.equal(/from\s+['"][^'"]*core\/store\/gameStore['"]/.test(source), false,
        'Banquet.tsx 不得依赖 gameStore.ts（enum 会打断 Node strip-only 加载链）');
    assert.ok(source.includes('camera.position'), '动静判定应使用 useFrame 的 camera.position');
    assert.equal(source.includes('characterRef'), false, '预热判定不应读取角色引用');
    assert.equal(source.includes("setPhase('feast')"), false, '旧 setPhase 注释需更正');
});
