import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
    NPC_SEAT_LOD_DEFAULTS, resolveNpcSeatMaterialTier, seatSoftTint,
    seatMaterialUsable, planSeatMaterialLod, buildSeatLodIndex,
    NPC_SEAT_RESTORE_DEFAULTS, stepNpcSeatRestoreGate,
} from '../src/components/npc/seatTier.ts';
import { createSeatLodRig } from '../src/components/npc/SeatedLod.ts';

/* ───────────────────────── 距离滞回分档（纯函数） ───────────────────────── */

test('坐姿材质 LOD 默认阈值冻结：4m 恢复原 MMD，5m 起用轻材质', () => {
    assert.ok(Object.isFrozen(NPC_SEAT_LOD_DEFAULTS));
    assert.deepEqual({ ...NPC_SEAT_LOD_DEFAULTS }, { restoreDist: 4, lightDist: 5 });
});

test('分档：初始 full 需 >=5m 才进 light；light 需 <=4m 才回 full；中间带保持上一档', () => {
    const at = (prev, dist, extra = {}) => resolveNpcSeatMaterialTier(prev, { dist, ...extra });
    assert.equal(at(undefined, 7), 'light');
    assert.equal(at(undefined, 12), 'light');
    assert.equal(at(undefined, 5), 'light', '恰好 5m 进 light（含）');
    assert.equal(at(undefined, 4.99), 'full');
    assert.equal(at('full', 4), 'full');
    assert.equal(at('full', 6), 'light');
    // 滞回带 (4,5)：full 维持 full，light 维持 light，不来回翻
    for (const d of [4.01, 4.5, 4.99]) {
        assert.equal(at('full', d), 'full', `full 在 ${d}m 保持 full`);
        assert.equal(at('light', d), 'light', `light 在 ${d}m 保持 light`);
    }
    assert.equal(at('light', 4), 'full', '恰好 4m 恢复原 MMD（含）');
    assert.equal(at('light', 3.9), 'full');
    assert.equal(at('light', 5.01), 'light');
    assert.equal(at('light', 7), 'light');
});

test('焦点 / 禁用 / 非法距离一律回退 full（不隐藏原 MMD）；自定义阈值与顺序异常被夹紧', () => {
    const at = (prev, dist, extra) => resolveNpcSeatMaterialTier(prev, { dist, ...extra });
    assert.equal(at('light', 9, { focus: true }), 'full');
    assert.equal(at(undefined, 9, { focus: true }), 'full');
    assert.equal(at('light', 9, { enabled: false }), 'full');
    assert.equal(at(undefined, 9, { enabled: false }), 'full');
    for (const bad of [NaN, Infinity, -Infinity, undefined, null, '7']) {
        assert.equal(at(undefined, bad), 'full');
        assert.equal(at('light', bad), 'full');
    }
    assert.equal(at(undefined, -3), 'full');
    assert.equal(at('light', -3), 'full');
    assert.equal(at(undefined, 0.01), 'full');
    const custom = { restoreDist: 3, lightDist: 4 };
    assert.equal(resolveNpcSeatMaterialTier(undefined, { dist: 3.9 }, custom), 'full');
    assert.equal(resolveNpcSeatMaterialTier(undefined, { dist: 4 }, custom), 'light');
    assert.equal(resolveNpcSeatMaterialTier('light', { dist: 3 }, custom), 'full');
    assert.equal(resolveNpcSeatMaterialTier('light', { dist: 3.1 }, custom), 'light');
    // restoreDist > lightDist 时夹到 lightDist：不会出现 full→light 又立刻 light→full 的矛盾
    const crossed = { restoreDist: 8, lightDist: 5 };
    assert.equal(resolveNpcSeatMaterialTier(undefined, { dist: 5 }, crossed), 'light');
    assert.equal(resolveNpcSeatMaterialTier('light', { dist: 5 }, crossed), 'full');
    assert.equal(resolveNpcSeatMaterialTier('light', { dist: 5.1 }, crossed), 'light');
    // 非法阈值回退默认值
    assert.equal(resolveNpcSeatMaterialTier(undefined, { dist: 5 }, { restoreDist: NaN, lightDist: NaN }), 'light');
    assert.equal(resolveNpcSeatMaterialTier('light', { dist: 4 }, { restoreDist: NaN, lightDist: NaN }), 'full');
});

/* ───────────────────────── 近景恢复短稳定门槛 ───────────────────────── */

test('恢复门槛默认冻结：约 0.18s 稳定；单帧最多累计 0.05s，防止单次长帧误触发', () => {
    assert.ok(Object.isFrozen(NPC_SEAT_RESTORE_DEFAULTS));
    assert.deepEqual({ ...NPC_SEAT_RESTORE_DEFAULTS }, {
        hold: 0.18, maxStep: 0.05, maxMoveSpeed: 4.5, maxTurnSpeed: 1.5,
    });
});

test('恢复门槛：焦点/禁用立即 full；非 near 不累计；稳定约 0.18s 才恢复', () => {
    const focus = stepNpcSeatRestoreGate(0.15, { near: true, focus: true });
    assert.deepEqual(focus, { restore: true, immediate: true, hold: 0, movingFast: false });
    const off = stepNpcSeatRestoreGate(0.15, { near: true, enabled: false });
    assert.deepEqual(off, { restore: true, immediate: true, hold: 0, movingFast: false });
    const far = stepNpcSeatRestoreGate(0.15, { near: false, dt: 0.2 });
    assert.deepEqual(far, { restore: false, immediate: false, hold: 0, movingFast: false });
    // 60fps 静止：0.16s 还不够，累计到 0.192s 才允许恢复
    let hold = 0, restoredAt = -1;
    for (let i = 0; i < 14; i++) {
        const r = stepNpcSeatRestoreGate(hold, { near: true, dt: 1 / 60 });
        hold = r.hold;
        if (r.restore && restoredAt < 0) restoredAt = (i + 1) / 60;
        assert.equal(r.immediate, false);
    }
    assert.ok(restoredAt >= 0.18 && restoredAt < 0.20, `恢复时刻 ${restoredAt}`);
    // 累计到达后保持 restore
    const after = stepNpcSeatRestoreGate(hold, { near: true, dt: 1 / 60 });
    assert.equal(after.restore, true);
    assert.ok(Math.abs(after.hold - 0.18) < 1e-9);
});

test('恢复门槛：快速转镜/快速位移清零；慢速正常行走（3.26m/s）可累计；单次长帧不误判', () => {
    const slowStep = 3.26 / 60;
    // 正常步行约 3.26 m/s，每帧位移约 0.0543m，低于 4.5 m/s 上限
    let h = 0.12;
    for (let i = 0; i < 4; i++) {
        const r = stepNpcSeatRestoreGate(h, { near: true, dt: 1 / 60, move: slowStep, turn: 0 });
        assert.equal(r.movingFast, false);
        h = r.hold;
    }
    assert.equal(h, 0.18);
    // 快速平移/平移 teleport（速度 > 4.5 m/s）清零
    const fastMove = stepNpcSeatRestoreGate(0.17, { near: true, dt: 1 / 60, move: 0.3 });
    assert.equal(fastMove.movingFast, true);
    assert.equal(fastMove.restore, false);
    assert.equal(fastMove.hold, 0);
    // 快速转镜（>1.5 rad/s）清零
    const fastTurn = stepNpcSeatRestoreGate(0.17, { near: true, dt: 1 / 60, turn: 0.08 });
    assert.equal(fastTurn.movingFast, true);
    assert.equal(fastTurn.restore, false);
    assert.equal(fastTurn.hold, 0);
    // 单次长帧（卡顿 2s）：只计 maxStep 0.05s，绝不独自凑满 0.18s
    const longFrame = stepNpcSeatRestoreGate(0, { near: true, dt: 2.0 });
    assert.equal(longFrame.restore, false);
    assert.equal(longFrame.hold, 0.05);
    const longFrame2 = stepNpcSeatRestoreGate(longFrame.hold, { near: true, dt: 2.0 });
    assert.equal(longFrame2.restore, false);
    assert.equal(longFrame2.hold, 0.10);
    // 首帧/冻结 dt=0 不累计；非法数值不产生 NaN/误恢复
    assert.equal(stepNpcSeatRestoreGate(0, { near: true, dt: 0 }).hold, 0);
    const bad = stepNpcSeatRestoreGate(0.1, { near: true, dt: NaN, move: NaN, turn: -5 });
    assert.equal(bad.restore, false);
    assert.ok(Number.isFinite(bad.hold));
    // 自定义阈值：hold=0.1, maxStep=0.03
    const custom = { hold: 0.1, maxStep: 0.03, maxMoveSpeed: 4.5, maxTurnSpeed: 1.5 };
    assert.equal(stepNpcSeatRestoreGate(0, { near: true, dt: 0.5 }, custom).hold, 0.03);
});

/* ───────────────────────── 柔和色调 ───────────────────────── */

test('柔和色调：所有通道落在可读区间 [0.62,1]，保留原色相顺序，非法输入不产生 NaN', () => {
    const white = seatSoftTint([1, 1, 1], [1, 1, 1]);
    assert.ok(white.every(v => v >= 0.62 && v <= 1));
    assert.ok(white.every(v => v >= 0.99), '白色贴图不变暗');
    const black = seatSoftTint([0, 0, 0], [0, 0, 0]);
    black.forEach(v => assert.ok(v >= 0.62 && v <= 1), '全黑材质被抬到可读下限，不黑成剪影');
    const pink = seatSoftTint([1, 0.4, 0.4], [0.5, 0.2, 0.2]);
    assert.ok(pink[0] > pink[1] && pink[0] > pink[2], '暖色相保持');
    const cool = seatSoftTint([0.4, 0.5, 1], [0.2, 0.25, 0.5]);
    assert.ok(cool[2] > cool[0] && cool[2] > cool[1], '冷色相保持');
    const bad = seatSoftTint([NaN, 'x', Infinity, 0.2], null);
    assert.equal(bad.length, 3);
    bad.forEach(v => assert.ok(Number.isFinite(v) && v >= 0.62 && v <= 1));
    const short = seatSoftTint([1], [0]);
    short.forEach(v => assert.ok(Number.isFinite(v) && v >= 0.62 && v <= 1));
});

/* ───────────────────────── 材质桶归并（纯函数） ───────────────────────── */

function source(index, over = {}) {
    const tint = [0.9, 0.8, 0.75];
    return {
        index, visible: true, outline: false, colorWrite: true, map: null,
        transparent: false, blending: 1, alphaTest: 0, opacity: 1, side: 0,
        depthWrite: true, depthTest: true, forceSinglePass: false, charLayer: 0,
        tint, ...over,
    };
}

test('材质桶：相同 diffuseMap + 渲染状态 + 色调的非相邻原组归并成一个 draw，原范围按序保留', () => {
    const tex = { uuid: 'tex-a' };
    const mats = [
        source(0, { map: tex }),
        source(1, { map: tex, alphaTest: 0.5, transparent: false }), // 镂空：独立桶
        source(2, { map: tex }), // 与 #0 相同：非相邻也并入
        source(3, { map: tex }), // 再并入
    ];
    const groups = [
        { start: 0, count: 3, materialIndex: 0 },
        { start: 3, count: 6, materialIndex: 1 },
        { start: 9, count: 9, materialIndex: 2 },
        { start: 18, count: 12, materialIndex: 3 },
    ];
    const plan = planSeatMaterialLod(groups, mats);
    assert.equal(plan.buckets.length, 2, '4 个原 group 合并成 2 个材质桶');
    assert.equal(plan.totalCount, 30);
    assert.equal(plan.sourceGroups, 4);
    assert.equal(plan.skippedGroups, 0);
    assert.equal(plan.buckets[0].count, 24);
    assert.deepEqual(plan.buckets[0].ranges, [{ start: 0, count: 3 }, { start: 9, count: 9 }, { start: 18, count: 12 }]);
    assert.deepEqual(plan.buckets[0].sourceMaterials, [0, 2, 3]);
    assert.equal(plan.buckets[1].count, 6);
    assert.equal(plan.buckets[1].state.alphaTest, 0.5);
    assert.notEqual(plan.buckets[0].key, plan.buckets[1].key);
});

test('材质桶：不同贴图对象 / 透明 / 混合 / 写深度 / 双面 / 单遍 / 图层 / 色调都不合并', () => {
    const a = { uuid: 'a' }, b = { uuid: 'b' };
    const mats = [
        source(0, { map: a }),
        source(1, { map: b }),
        source(2, { map: a, transparent: true }),
        source(3, { map: a, blending: 2 }),
        source(4, { map: a, depthWrite: false }),
        source(5, { map: a, side: 2 }),
        source(6, { map: a, forceSinglePass: true }),
        source(7, { map: a, charLayer: 2 }),
        source(8, { map: a, tint: [1, 1, 1] }),
        source(9, { map: a, alphaTest: 0.5 }),
        source(10, { map: a, opacity: 0.5 }),
    ];
    const groups = mats.map((m, i) => ({ start: i * 3, count: 3, materialIndex: m.index }));
    const plan = planSeatMaterialLod(groups, mats);
    assert.equal(plan.buckets.length, mats.length, '每个状态差异都独立成桶');
    assert.equal(new Set(plan.buckets.map(x => x.key)).size, mats.length);
    assert.equal(plan.buckets[0].sourceMaterials.length, 1);
});

test('材质桶：隐藏材质 / 描边壳 / 不写色 / 全透明 / 非法 group 被跳过；加算层与非加算分开', () => {
    const tex = { uuid: 'sp' };
    const mats = [
        source(0, { map: tex, visible: false }),
        source(1, { map: tex, outline: true }),
        source(2, { map: tex, colorWrite: false }),
        source(3, { map: tex, opacity: 0 }),
        source(4, { map: tex, blending: 2, transparent: true, depthWrite: false }), // 加算层
        source(5, { map: tex }), // 不透明真材质
        null,
    ];
    const groups = [
        { start: 0, count: 3, materialIndex: 0 },
        { start: 3, count: 3, materialIndex: 1 },
        { start: 6, count: 3, materialIndex: 2 },
        { start: 9, count: 3, materialIndex: 3 },
        { start: 12, count: 4, materialIndex: 4 },
        { start: 16, count: 5, materialIndex: 5 },
        { start: 21, count: 5, materialIndex: 6 },
        { start: 26, count: 0, materialIndex: 5 },
        { start: -1, count: 3, materialIndex: 5 },
        { start: 30, count: 3, materialIndex: 99 },
    ];
    const plan = planSeatMaterialLod(groups, mats);
    assert.equal(plan.buckets.length, 2);
    assert.equal(plan.totalCount, 9);
    assert.equal(plan.sourceGroups, 10);
    assert.equal(plan.skippedGroups, 8);
    const additive = plan.buckets.find(b => b.state.blending === 2);
    const opaque = plan.buckets.find(b => b.state.blending === 1);
    assert.ok(additive && opaque);
    assert.equal(additive.state.transparent, true);
    assert.equal(additive.state.depthWrite, false, '加算层保留 depthWrite=false');
    assert.equal(opaque.state.transparent, false);
    assert.equal(seatMaterialUsable(mats[0]), false);
    assert.equal(seatMaterialUsable(mats[1]), false);
    assert.equal(seatMaterialUsable(mats[5]), true);
});

test('材质桶：materialIndex 缺省为 0；全空返回空计划不产生 NaN', () => {
    const plan = planSeatMaterialLod([{ start: 0, count: 3 }], [source(0, { map: null })]);
    assert.equal(plan.buckets.length, 1);
    assert.equal(plan.buckets[0].count, 3);
    assert.equal(plan.totalCount, 3);
    const empty = planSeatMaterialLod([], []);
    assert.deepEqual(empty.buckets, []);
    assert.equal(empty.totalCount, 0);
    assert.equal(empty.sourceGroups, 0);
    const bad = planSeatMaterialLod([null, undefined, { start: NaN, count: 3 }, { start: 0, count: NaN }], [source(0)]);
    assert.equal(bad.buckets.length, 0);
    assert.equal(bad.skippedGroups, 4);
});

test('索引重排：按 bucket 连续复制原索引；16/32 位按顶点数选；无索引几何退回顺序索引', () => {
    const tex = { uuid: 't' };
    const mats = [source(0, { map: tex }), source(1, { map: tex, alphaTest: 0.5 })];
    const groups = [
        { start: 0, count: 3, materialIndex: 0 }, // A
        { start: 3, count: 4, materialIndex: 1 }, // B
        { start: 7, count: 5, materialIndex: 0 }, // A
    ];
    const plan = planSeatMaterialLod(groups, mats);
    const original = Array.from({ length: 12 }, (_, i) => 100 + i);
    const built = buildSeatLodIndex(plan, (i) => original[i], 200);
    assert.ok(built.index instanceof Uint16Array);
    assert.equal(built.index.length, 12);
    assert.equal(built.groups.length, 2);
    // bucket0 = 原 [0..3) + [7..12)，bucket1 = 原 [3..7)
    assert.deepEqual([...built.index], [
        ...original.slice(0, 3), ...original.slice(7, 12),
        ...original.slice(3, 7),
    ]);
    assert.deepEqual(built.groups, [
        { start: 0, count: 8, materialIndex: 0 },
        { start: 8, count: 4, materialIndex: 1 },
    ]);
    // 顶点数 > 65535 用 Uint32；大索引值不截断
    const big = buildSeatLodIndex(plan, (i) => 70000 + original[i], 70000);
    assert.ok(big.index instanceof Uint32Array);
    assert.equal(big.index[0], 70100);
    assert.equal(big.index[11], 70106);
    // 顶点数非法/0 时保守用 Uint32，不丢高位
    const unknown = buildSeatLodIndex(plan, (i) => 70000 + original[i], NaN);
    assert.ok(unknown.index instanceof Uint32Array);
    // 无索引几何：readSourceIndex 返回顺序号
    const plain = buildSeatLodIndex(plan, (i) => i, 12);
    assert.deepEqual([...plain.index], [0, 1, 2, 7, 8, 9, 10, 11, 3, 4, 5, 6]);
    // 空计划给出空索引与空 groups
    const empty = buildSeatLodIndex(planSeatMaterialLod([], []), (i) => i, 10);
    assert.equal(empty.index.length, 0);
    assert.deepEqual(empty.groups, []);
});

/* ───────────────────────── 运行时轻量网格（无 GPU） ───────────────────────── */

function fakeMaterial(over = {}) {
    return {
        visible: true, transparent: false, blending: 1, alphaTest: 0, opacity: 1,
        side: 0, depthWrite: true, depthTest: true, forceSinglePass: false, colorWrite: true,
        map: null,
        userData: {
            mmdMaterial: { name: 'm', diffuse: [1, 1, 1, 1], ambient: [0.5, 0.5, 0.5] },
            mmdTslTextureReferences: {}, charLayer: 0,
        },
        ...over,
    };
}

function sourceMesh() {
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();
    let texDisposed = 0;
    texA.addEventListener('dispose', () => texDisposed++);
    texB.addEventListener('dispose', () => texDisposed++);
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0]), 3);
    const normal = new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3);
    const uv = new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 1, 0, 1, 1]), 2);
    const skinIndex = new THREE.BufferAttribute(new Uint16Array(16), 4);
    const skinWeight = new THREE.BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), 4);
    geometry.setAttribute('position', position);
    geometry.setAttribute('normal', normal);
    geometry.setAttribute('uv', uv);
    geometry.setAttribute('skinIndex', skinIndex);
    geometry.setAttribute('skinWeight', skinWeight);
    const originalIndex = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 1, 3, 2]), 1);
    geometry.setIndex(originalIndex);
    // 原材质组：0(不透明 texA) / 1(镂空 texB) / 2(outline) / 3(同 texA 与 0 状态相同) / 4(加算层)
    geometry.addGroup(0, 3, 0);
    geometry.addGroup(3, 3, 1);
    geometry.addGroup(0, 3, 2);
    geometry.addGroup(0, 3, 3);
    geometry.addGroup(3, 3, 4);

    const mats = [
        fakeMaterial({ userData: { mmdMaterial: { name: 'face', diffuse: [1, 0.9, 0.85, 1], ambient: [0.5, 0.45, 0.4] },
            mmdTslTextureReferences: { diffuseMap: texA }, charLayer: 0 } }),
        fakeMaterial({ alphaTest: 0.5, userData: { mmdMaterial: { name: 'hair', diffuse: [0.8, 0.7, 0.6, 1], ambient: [0.3, 0.3, 0.3] },
            mmdTslTextureReferences: { diffuseMap: texB }, charLayer: 2 } }),
        fakeMaterial({ userData: { mmdTslOutlineMaterial: { sourceMaterialIndex: 0 } } }),
        fakeMaterial({ userData: { mmdMaterial: { name: 'face2', diffuse: [1, 0.9, 0.85, 1], ambient: [0.5, 0.45, 0.4] },
            mmdTslTextureReferences: { diffuseMap: texA }, charLayer: 0 } }),
        fakeMaterial({ transparent: true, blending: 2, depthWrite: false,
            userData: { mmdMaterial: { name: 'add', diffuse: [1, 1, 1, 1], ambient: [0, 0, 0] },
                mmdTslTextureReferences: { diffuseMap: texB }, charLayer: 2 } }),
    ];
    const bones = [new THREE.Bone(), new THREE.Bone()];
    bones[0].add(bones[1]);
    const skeleton = new THREE.Skeleton(bones);
    const original = new THREE.SkinnedMesh(geometry, mats);
    original.bind(skeleton);
    original.frustumCulled = false;
    original.castShadow = false;
    const parent = new THREE.Group();
    parent.add(original);
    parent.updateMatrixWorld(true);
    return { original, parent, geometry, position, normal, uv, skinIndex, skinWeight, originalIndex, texA, texB, mats,
        texDisposed: () => texDisposed };
}

test('轻量 SkinnedMesh：共享原顶点属性与骨骼、按桶重排索引、不复制描边壳与隐藏组', () => {
    const s = sourceMesh();
    const rig = createSeatLodRig(s.original);
    assert.ok(rig, '混合材质应能建轻量 rig');
    assert.equal(rig.mesh.isSkinnedMesh, true);
    assert.equal(rig.mesh.skeleton, s.original.skeleton, '共用同一个 Skeleton 对象');
    assert.equal(rig.mesh.geometry === s.geometry, false, '轻量几何是新几何');
    for (const name of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
        assert.equal(rig.mesh.geometry.getAttribute(name), s.geometry.getAttribute(name), `${name} 共用同一 BufferAttribute`);
    }
    assert.notEqual(rig.mesh.geometry.index, s.geometry.index, '索引是轻量网格独占的新缓冲');
    // 原组 0/3 的 texA 不透明桶合并；texB 镂空桶；texB 加算桶 = 3 个桶
    assert.equal(rig.bucketCount, 3);
    assert.equal(rig.sourceGroups, 5);
    assert.equal(rig.mesh.geometry.groups.length, 3, 'draw 数 = bucket 数');
    assert.ok(rig.mesh.material.length === 3);
    const maps = rig.bucketMaterials.map(m => m.map);
    assert.equal(maps.filter(m => m === s.texA).length, 1);
    assert.equal(maps.filter(m => m === s.texB).length, 2);
    const cutout = rig.bucketMaterials.find(m => m.alphaTest === 0.5);
    assert.ok(cutout, '镂空材质保留 alphaTest=0.5');
    assert.equal(cutout.transparent, false);
    const additive = rig.bucketMaterials.find(m => m.blending === THREE.AdditiveBlending);
    assert.ok(additive, '加算层保留 AdditiveBlending');
    assert.equal(additive.transparent, true);
    assert.equal(additive.depthWrite, false);
    assert.ok(rig.bucketMaterials.every(m => m.isMeshBasicNodeMaterial === true));
    assert.ok(rig.bucketMaterials.every(m => m.toneMapped === false && m.fog === false && m.colorWrite === true));
    assert.ok(rig.bucketMaterials.every(m => m.colorNode != null), '轻档材质带柔和月光分层 colorNode');
    assert.ok(rig.bucketMaterials.every(m => m.color.r >= 0.62 && m.color.r <= 1 && m.color.g >= 0.62 && m.color.g <= 1 && m.color.b >= 0.62 && m.color.b <= 1));
    assert.ok(rig.bucketMaterials.every(m => !m.userData.mmdTslOutlineMaterial), '轻量材质不复制描边壳');
    assert.equal(rig.mesh.userData.npcSeatLod.buckets, 3);
    assert.equal(rig.mesh.parent, s.parent, '与原网格同父，共享 holder 变换');
    assert.equal(s.parent.children.includes(rig.mesh), true);
});

test('档位切换只改可见性并同步矩阵；卸载释放轻量资源但不释放共享贴图/原几何', () => {
    const s = sourceMesh();
    let originalGeoDisposed = 0;
    s.geometry.addEventListener('dispose', () => originalGeoDisposed++);
    const releasedIndex = [];
    const rig = createSeatLodRig(s.original, { releaseIndex: (a) => releasedIndex.push(a) });
    const lightIndex = rig.mesh.geometry.index;
    assert.ok(lightIndex && lightIndex !== s.originalIndex, '轻量索引是独占的新缓冲');
    assert.equal(rig.tier, 'full');
    assert.equal(s.original.visible, true);
    assert.equal(rig.mesh.visible, false);
    let lightGeoDisposed = 0, matDisposed = 0;
    rig.mesh.geometry.addEventListener('dispose', () => lightGeoDisposed++);
    for (const m of rig.bucketMaterials) m.addEventListener('dispose', () => matDisposed++);
    // light：原 MMD 网格整棵隐藏，轻量网格显示
    assert.equal(rig.setTier('light'), true);
    assert.equal(rig.tier, 'light');
    assert.equal(s.original.visible, false);
    assert.equal(rig.mesh.visible, true);
    assert.equal(rig.setTier('light'), false, '同档重复设置不算变化');
    // 原网格被重新摆放后 setTier/sync 会复制局部变换与图层
    s.original.position.set(1, 2, 3);
    s.original.rotation.y = 0.5;
    s.original.layers.set(2);
    assert.equal(rig.setTier('light'), false);
    assert.equal(rig.mesh.position.x, 1); assert.equal(rig.mesh.position.y, 2); assert.equal(rig.mesh.position.z, 3);
    assert.ok(Math.abs(rig.mesh.rotation.y - 0.5) < 1e-6);
    assert.equal(rig.mesh.layers.mask, s.original.layers.mask);
    // full：近景/焦点恢复原 MMD
    assert.equal(rig.setTier('full'), true);
    assert.equal(rig.tier, 'full');
    assert.equal(s.original.visible, true);
    assert.equal(rig.mesh.visible, false);
    // 卸载
    rig.dispose();
    assert.equal(rig.mesh.parent, null);
    assert.equal(s.original.visible, true, '卸载恢复原 MMD 可见性');
    assert.equal(s.parent.children.includes(rig.mesh), false);
    assert.equal(lightGeoDisposed, 0, '不能调用轻量几何 dispose（会连带 destroy 共享顶点属性的 GPU 缓冲）');
    assert.equal(releasedIndex.length, 1, '只显式释放轻量网格独占的索引缓冲');
    assert.equal(releasedIndex[0], lightIndex);
    assert.equal(rig.mesh.geometry.index, null, '释放后不再持有索引引用');
    assert.equal(matDisposed, 3, '轻量材质被释放');
    assert.equal(originalGeoDisposed, 0, '原几何不能被释放');
    assert.equal(s.texDisposed(), 0, '共享贴图不能被轻量材质释放');
    assert.equal(s.geometry.getAttribute('position'), s.position, '共享顶点属性保持不变');
    assert.equal(s.geometry.index, s.originalIndex);
    // 卸载后再切档/释放是安全的 no-op
    assert.equal(rig.setTier('light'), false);
    rig.dispose();
    assert.equal(s.original.visible, true);
});

test('预处理失败回退：非 SkinnedMesh / 缺蒙皮属性 / 无可画材质组返回 null，不抛异常', () => {
    assert.equal(createSeatLodRig(null), null);
    assert.equal(createSeatLodRig(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicNodeMaterial())), null);
    const s = sourceMesh();
    s.geometry.deleteAttribute('skinWeight');
    assert.equal(createSeatLodRig(s.original), null);
    const s2 = sourceMesh();
    for (const m of s2.mats) m.visible = false;
    assert.equal(createSeatLodRig(s2.original), null);
    // 原网格保持可见，父节点下没有留下半成品轻量网格
    assert.equal(s2.parent.children.length, 1);
    assert.equal(s2.original.visible, true);
});
