import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import * as THREE from 'three/webgpu';
import {
    NPC_SEAT_WARM_DEFAULTS, decideSeatWarm, seatWarmDrawCount, createSeatWarmRunner,
} from '../src/components/npc/seatWarm.ts';
import { createSeatLodRig } from '../src/components/npc/SeatedLod.ts';

const VIEW = {
    enabled: true, stand: true, ready: true, delivered: 0, dialog: false, dt: 1 / 60, move: 0, turn: 0,
};

/* ───────────────────────── 门控（纯函数） ───────────────────────── */

test('预热门控：仅站姿 ready + delivered<11；静止阅读对话优先，跑动/快速转镜/关闭一律跳过', () => {
    assert.ok(Object.isFrozen(NPC_SEAT_WARM_DEFAULTS));
    assert.equal(NPC_SEAT_WARM_DEFAULTS.maxDeliveredExclusive, 11);
    assert.deepEqual(decideSeatWarm({ ...VIEW }), { allow: true, reason: 'idle' });
    assert.deepEqual(decideSeatWarm({ ...VIEW, dialog: true }), { allow: true, reason: 'reading' });
    for (const over of [{ enabled: false }, { stand: false }, { ready: false }]) {
        assert.equal(decideSeatWarm({ ...VIEW, ...over }).allow, false);
    }
    assert.equal(decideSeatWarm({ ...VIEW, delivered: 10 }).allow, true, 'delivered=10 仍在宴前阶段');
    assert.equal(decideSeatWarm({ ...VIEW, delivered: 11 }).allow, false, 'delivered>=11 让位给宴会道具预热');
    assert.equal(decideSeatWarm({ ...VIEW, delivered: 13 }).allow, false);
    assert.equal(decideSeatWarm({ ...VIEW, delivered: NaN }).allow, false);
    // 跑动 3.26 m/s（dt=1/60 时 move≈0.0543m）：阅读对话中也跳过
    assert.equal(decideSeatWarm({ ...VIEW, dialog: true, move: 3.26 / 60 }).allow, false);
    // 快速转镜（0.02 rad / 1/60s = 1.2 rad/s > 0.35）：跳过
    assert.equal(decideSeatWarm({ ...VIEW, dialog: true, turn: 0.02 }).allow, false);
    // 非对话时慢速漂移（0.3 m/s：> idle 0.12、< fast 0.6）不预热；同一帧阅读对话里可预热
    assert.equal(decideSeatWarm({ ...VIEW, move: 0.3 / 60 }).allow, false);
    assert.equal(decideSeatWarm({ ...VIEW, dialog: true, move: 0.3 / 60 }).allow, true);
    // 首帧 dt=0 不判静止
    assert.equal(decideSeatWarm({ ...VIEW, dt: 0 }).allow, false);
    // 非法数值不产生 NaN 误判
    assert.equal(decideSeatWarm({ ...VIEW, move: NaN, turn: -1 }).allow, true);
    // 自定义阈值
    assert.equal(decideSeatWarm({ ...VIEW, delivered: 3 }, { ...NPC_SEAT_WARM_DEFAULTS, maxDeliveredExclusive: 3 }).allow, false);
    // 与 r182 RenderObject.getDrawParameters 同口径的交集计数
    assert.equal(seatWarmDrawCount({ start: 10, count: 0 }, { start: 10, count: 6 }), 0);
    assert.equal(seatWarmDrawCount({ start: 10, count: 0 }, { start: 0, count: 30 }), 0);
    assert.equal(seatWarmDrawCount({ start: 0, count: Infinity }, { start: 10, count: 6 }), 6);
    assert.equal(seatWarmDrawCount({ start: 12, count: 0 }, { start: 0, count: 10 }), null, '相交为负时 r182 直接跳过 draw');
});

/* ───────────────────────── 真实轻档 rig（无 GPU） ───────────────────────── */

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

/** 3 个桶：texA 不透明（原组 0+3 合并）、texB 镂空、texB 加算；另带一组描边壳应被跳过。 */
function sourceMesh() {
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();
    let texDisposed = 0;
    texA.addEventListener('dispose', () => texDisposed++);
    texB.addEventListener('dispose', () => texDisposed++);
    const geometry = new THREE.BufferGeometry();
    const position = new THREE.BufferAttribute(new Float32Array([
        0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0,
        0, 2, 0, 0, 3, 0, 1, 2, 0, 1, 3, 0,
    ]), 3);
    const normal = new THREE.BufferAttribute(new Float32Array(24).fill(0).map((_, i) => (i % 3 === 2 ? 1 : 0)), 3);
    const uv = new THREE.BufferAttribute(new Float32Array(16), 2);
    const skinIndex = new THREE.BufferAttribute(new Uint16Array(32), 4);
    const skinWeight = new THREE.BufferAttribute(new Float32Array(32).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4);
    geometry.setAttribute('position', position);
    geometry.setAttribute('normal', normal);
    geometry.setAttribute('uv', uv);
    geometry.setAttribute('skinIndex', skinIndex);
    geometry.setAttribute('skinWeight', skinWeight);
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(24), 1));
    // 原材质组：0(不透明 texA) / 1(镂空 texB) / 2(加算 texB) / 3(同 0 合并) / 4(描边壳跳过)
    geometry.addGroup(0, 3, 0);
    geometry.addGroup(3, 3, 1);
    geometry.addGroup(6, 3, 2);
    geometry.addGroup(9, 3, 3);
    geometry.addGroup(0, 3, 4);

    const face = { mmdMaterial: { name: 'face', diffuse: [1, 0.9, 0.85, 1], ambient: [0.5, 0.45, 0.4] },
        mmdTslTextureReferences: { diffuseMap: texA }, charLayer: 0 };
    const mats = [
        fakeMaterial({ userData: face }),
        fakeMaterial({ alphaTest: 0.5, userData: { mmdMaterial: { name: 'hair', diffuse: [0.8, 0.7, 0.6, 1], ambient: [0.3, 0.3, 0.3] },
            mmdTslTextureReferences: { diffuseMap: texB }, charLayer: 2 } }),
        fakeMaterial({ transparent: true, blending: 2, depthWrite: false,
            userData: { mmdMaterial: { name: 'add', diffuse: [1, 1, 1, 1], ambient: [0, 0, 0] },
                mmdTslTextureReferences: { diffuseMap: texB }, charLayer: 2 } }),
        fakeMaterial({ userData: face }),
        fakeMaterial({ userData: { mmdTslOutlineMaterial: { sourceMaterialIndex: 0 } } }),
    ];
    const bones = [new THREE.Bone(), new THREE.Bone()];
    bones[0].add(bones[1]);
    const skeleton = new THREE.Skeleton(bones);
    const original = new THREE.SkinnedMesh(geometry, mats);
    original.bind(skeleton);
    original.frustumCulled = true;
    original.castShadow = false;
    original.position.set(0.2, 1, -0.4);
    original.scale.setScalar(0.8);
    const holder = new THREE.Group();
    holder.name = 'holder';
    holder.position.set(5, 2, -3);
    holder.rotation.y = 0.7;
    holder.scale.setScalar(0.5);
    holder.add(original);
    holder.updateMatrixWorld(true);
    return {
        original, holder, geometry, textureA: texA, textureB: texB, mats,
        texDisposed: () => texDisposed,
    };
}

function mountSource() {
    const s = sourceMesh();
    const scene = new THREE.Scene();
    scene.add(s.holder);
    scene.updateMatrixWorld(true);
    const rig = createSeatLodRig(s.original);
    assert.ok(rig, '测试模型应能建轻档 rig');
    assert.equal(rig.bucketCount, 3, '5 个原组 → 3 个材质桶（描边壳跳过，同材质合并）');
    return { ...s, scene, rig };
}

/* ───────────────────────── 零图元 + 逐帧切换 ───────────────────────── */

test('零图元预热：每帧至多一个桶、drawRange 计数 0、仅当前材质可见、暂挂 scene 根，下帧全部还原', () => {
    const s = mountSource();
    const { rig, scene, original } = s;
    const originalParent = original.parent;
    const originalLocal = original.matrix.clone();
    const originalWorld = original.matrixWorld.clone();
    const originalFrustum = original.frustumCulled;
    const originalVisible = original.visible;
    const originalIndex = s.geometry.index;
    const originalDrawRange = { ...s.geometry.drawRange };
    const lightIndex = rig.mesh.geometry.index;
    const bucketMaterials = rig.bucketMaterials.slice();
    const groups = rig.mesh.geometry.groups;
    assert.equal(groups.length, 3);
    assert.equal(rig.mesh.visible, false);
    assert.equal(rig.mesh.parent, originalParent);

    const runner = createSeatWarmRunner(scene);
    runner.setTargets([{ id: 'furina', rig }]);
    assert.deepEqual(runner.counters(), {
        enabled: true, flag: true, rigs: 1, buckets: 3, warmed: 0, frames: 0,
        restores: 0, failures: 0, skipped: 0, active: false, lastId: null, lastBucket: -1, reason: 'idle',
    });

    // 模拟站姿 holder 在 proxy/hidden 档被隐藏：预热暂挂到 scene 直接子级，不受它影响。
    s.holder.visible = false;
    const geo = rig.mesh.geometry;
    const view = { ...VIEW, dialog: true };
    const sceneWorldInverse = new THREE.Matrix4().copy(scene.matrixWorld).invert();

    for (let b = 0; b < 3; b++) {
        assert.equal(runner.step(view), true, `第 ${b} 桶应被挂出`);
        assert.equal(runner.isArmed(), true);
        assert.equal(rig.mesh.parent, scene, '暂挂为 scene 直接子级');
        assert.equal(rig.mesh.visible, true, '轻档网格本帧可见（但 0 顶点）');
        assert.equal(rig.mesh.frustumCulled, false, '不受站姿视锥剔除影响');
        assert.equal(original.visible, originalVisible, '原 MMD 显隐不能被改');
        assert.equal(geo.drawRange.count, 0, 'drawRange 顶点数必须为 0');
        assert.equal(geo.drawRange.start, groups[b].start, 'drawRange.start 对齐当前 bucket group');
        assert.equal(seatWarmDrawCount(geo.drawRange, groups[b]), 0, '当前 bucket 交集 0 顶点');
        for (let i = 0; i < groups.length; i++) {
            const n = seatWarmDrawCount(geo.drawRange, groups[i]);
            assert.ok(n === 0 || n === null, `group ${i} 也不产出图元（0 或 null）`);
        }
        for (let i = 0; i < bucketMaterials.length; i++) {
            assert.equal(bucketMaterials[i].visible, i === b, `仅 bucket ${b} 材质可见`);
        }
        const world = new THREE.Matrix4().multiplyMatrices(scene.matrixWorld, rig.mesh.matrix);
        assert.ok(world.equals(original.matrixWorld), '暂挂世界矩阵与原网格一致');
        assert.ok(rig.mesh.matrixWorld.equals(original.matrixWorld));
        assert.equal(rig.mesh.layers.mask, original.layers.mask);
        assert.equal(runner.counters().lastId, 'furina');
        assert.equal(runner.counters().lastBucket, b);
        assert.equal(runner.counters().reason, 'reading');
        assert.equal(runner.counters().frames, b + 1);
        assert.equal(runner.counters().warmed, b, '上一桶在本帧开头恢复后才计入 warmed');
    }
    assert.equal(runner.counters().frames, 3);
    assert.equal(runner.counters().warmed, 2);

    // 第 4 帧：先恢复上一桶，队列已走完，不再挂新桶。
    assert.equal(runner.step(view), false);
    assert.equal(runner.isArmed(), false);
    assert.equal(runner.counters().warmed, 3);
    assert.equal(runner.counters().reason, 'done');
    assert.equal(rig.mesh.parent, originalParent, '归还原父级');
    assert.equal(rig.mesh.visible, false, '恢复隐藏');
    assert.equal(geo.drawRange.start, originalDrawRange.start);
    assert.equal(geo.drawRange.count, originalDrawRange.count);
    assert.equal(rig.mesh.frustumCulled, originalFrustum);
    assert.deepEqual(bucketMaterials.map(m => m.visible), [true, true, true]);
    assert.ok(rig.mesh.matrix.equals(originalLocal), '局部矩阵还原');
    assert.ok(rig.mesh.matrixWorld.equals(originalWorld), '世界矩阵还原');
    assert.equal(original.visible, originalVisible);
    assert.equal(original.frustumCulled, originalFrustum);
    assert.equal(s.holder.visible, false, 'holder 显隐状态不被触碰');
    assert.equal(s.geometry.index, originalIndex, '原索引不动');
    assert.equal(rig.mesh.geometry.index, lightIndex, '轻量索引仍是同一个，未重建');
    assert.equal(rig.mesh.geometry.groups, groups, 'group 对象未替换');
    assert.equal(s.texDisposed(), 0, '共享贴图不被释放');
    assert.equal(scene.children.includes(rig.mesh), false, 'scene 根不残留轻量网格');

    // 预热完成后同一 rig 仍可直接当坐姿轻档切换复用（同一 mesh / 材质 / 索引）。
    assert.equal(rig.setTier('light'), true);
    assert.equal(rig.mesh.visible, true);
    assert.equal(original.visible, false);
    assert.equal(rig.mesh.parent, originalParent);
    assert.equal(rig.mesh.geometry.index, lightIndex);
    assert.equal(rig.mesh.material[0], bucketMaterials[0]);
    assert.equal(rig.setTier('full'), true);
    assert.equal(original.visible, true);
    assert.equal(rig.mesh.visible, false);
});

/* ───────────────────────── 多人轮转 + 门控不消耗进度 ───────────────────────── */

test('多人轮转：先每人第 0 桶再第 1 桶，每帧只一个 rig/一个桶；跑动/未 ready/尾段不消耗进度', () => {
    const scene = new THREE.Scene();
    const a = sourceMesh();
    const b = sourceMesh();
    b.holder.position.set(-4, 1, 2);
    b.holder.rotation.y = -0.4;
    b.holder.scale.setScalar(0.4);
    b.original.updateMatrixWorld(true);
    scene.add(a.holder, b.holder);
    scene.updateMatrixWorld(true);
    const rigA = createSeatLodRig(a.original);
    const rigB = createSeatLodRig(b.original);
    assert.ok(rigA && rigB);

    const runner = createSeatWarmRunner(scene);
    runner.setTargets([{ id: 'a', rig: rigA }, { id: 'b', rig: rigB }]);
    assert.equal(runner.counters().buckets, 6);

    const view = { ...VIEW, dialog: true };
    const expectOrder = [['a', 0], ['b', 0], ['a', 1], ['b', 1], ['a', 2], ['b', 2]];
    for (let k = 0; k < expectOrder.length; k++) {
        const [id, bucket] = expectOrder[k];
        if (k === 3) {
            // 跑动帧 / delivered >= 11 / 未 ready：先恢复上一桶但绝不消耗队列下一个。
            assert.equal(runner.step({ ...view, move: 3.26 / 60 }), false);
            assert.equal(runner.step({ ...view, delivered: 11 }), false);
            assert.equal(runner.step({ ...view, ready: false }), false);
            assert.equal(runner.isArmed(), false);
            assert.equal(runner.counters().warmed, k, '上一桶已恢复并计入');
            assert.equal(runner.counters().skipped, 3);
            assert.deepEqual(rigA.bucketMaterials.map(m => m.visible), [true, true, true]);
            assert.deepEqual(rigB.bucketMaterials.map(m => m.visible), [true, true, true]);
            assert.equal(rigA.mesh.parent, a.original.parent);
            assert.equal(rigB.mesh.parent, b.original.parent);
        }
        assert.equal(runner.step(view), true, `第 ${k} 次应预热 ${id}#${bucket}`);
        assert.equal(runner.counters().lastId, id);
        assert.equal(runner.counters().lastBucket, bucket);
        // 每帧只有一个 rig 处于暂挂（scene 直接子级），另一 rig 完全恢复。
        const armedA = rigA.mesh.parent === scene;
        const armedB = rigB.mesh.parent === scene;
        assert.equal(armedA !== armedB, true, '恰好一个 rig 暂挂');
        const armedRig = armedA ? rigA : rigB;
        const idleRig = armedA ? rigB : rigA;
        for (let i = 0; i < armedRig.bucketMaterials.length; i++) {
            assert.equal(armedRig.bucketMaterials[i].visible, i === bucket, '仅当前桶材质可见');
        }
        assert.ok(idleRig.bucketMaterials.every(m => m.visible), '另一 rig 材质全部恢复正常可见');
        assert.equal(idleRig.mesh.visible, false);
        assert.equal(idleRig.mesh.geometry.drawRange.count, Infinity);
        assert.equal(armedRig.mesh.geometry.drawRange.count, 0);
    }
    // 走完后再调不再挂桶，且全部恢复。
    assert.equal(runner.step(view), false);
    assert.equal(runner.counters().warmed, 6);
    assert.equal(runner.counters().reason, 'done');
    assert.equal(rigA.mesh.parent, a.original.parent);
    assert.equal(rigB.mesh.parent, b.original.parent);
    assert.equal(rigA.mesh.visible, false);
    assert.equal(rigB.mesh.visible, false);
    assert.equal(rigA.mesh.geometry.drawRange.count, Infinity);
    assert.equal(rigB.mesh.geometry.drawRange.count, Infinity);
    assert.ok(rigA.bucketMaterials.every(m => m.visible) && rigB.bucketMaterials.every(m => m.visible));
    assert.equal(a.original.visible, true);
    assert.equal(b.original.visible, true);
    assert.equal(a.texDisposed() + b.texDisposed(), 0);
});

/* ───────────────────────── 清理/取消/回退 ───────────────────────── */

test('清理/取消：clear 立刻还原暂挂且幂等；不释放材质，dispose 只发生一次', () => {
    const s = mountSource();
    const { rig, scene, original } = s;
    let disposed = 0;
    for (const m of rig.bucketMaterials) m.addEventListener('dispose', () => disposed++);
    const runner = createSeatWarmRunner(scene);
    runner.setTargets([{ id: 'a', rig }]);
    const view = { ...VIEW, dialog: true };
    const geo = rig.mesh.geometry;
    const lightIndex = geo.index;

    // 门控拒绝时绝不挂载。
    for (const over of [{ ready: false }, { delivered: 11 }, { enabled: false }, { stand: false }, { move: 3.26 / 60 }]) {
        assert.equal(runner.step({ ...view, ...over }), false);
        assert.equal(runner.isArmed(), false);
        assert.equal(rig.mesh.parent, original.parent);
        assert.equal(rig.mesh.visible, false);
        assert.equal(geo.drawRange.count, Infinity);
    }
    assert.equal(runner.counters().warmed, 0);

    // 挂出一帧后 clear（模拟切入宴会/卸载取消/回退）。
    assert.equal(runner.step(view), true);
    assert.equal(runner.isArmed(), true);
    assert.equal(rig.mesh.parent, scene);
    assert.equal(geo.drawRange.count, 0);
    runner.clear();
    assert.equal(runner.isArmed(), false);
    assert.equal(rig.mesh.parent, original.parent, '归还原父级');
    assert.equal(rig.mesh.visible, false);
    assert.equal(geo.drawRange.start, 0);
    assert.equal(geo.drawRange.count, Infinity);
    assert.equal(rig.mesh.frustumCulled, original.frustumCulled);
    assert.equal(rig.mesh.matrixAutoUpdate, false, '恢复建 rig 时的 matrixAutoUpdate');
    assert.ok(rig.bucketMaterials.every(m => m.visible));
    assert.equal(runner.counters().warmed, 1);
    assert.equal(runner.counters().active, false);
    assert.equal(scene.children.includes(rig.mesh), false);
    // 二次清理/恢复是安全的 no-op，不会重复计数。
    runner.clear();
    runner.restore();
    assert.equal(runner.counters().warmed, 1);
    assert.equal(runner.step(view), false, 'clear 清空队列后不再预热');
    assert.equal(disposed, 0, '预热与清理都不释放材质');
    assert.equal(original.visible, true, '原 MMD 保持可见');
    assert.equal(s.texDisposed(), 0, '共享贴图不被释放');

    // rig 还能正常当坐姿轻档用，随后只释放一次。
    assert.equal(rig.setTier('light'), true);
    assert.equal(rig.mesh.visible, true);
    assert.equal(original.visible, false);
    assert.equal(rig.mesh.parent, original.parent);
    assert.equal(rig.mesh.geometry.index, lightIndex);
    assert.equal(rig.setTier('full'), true);
    assert.equal(rig.mesh.visible, false);
    assert.equal(original.visible, true);
    rig.dispose();
    rig.dispose();
    assert.equal(disposed, 3, '3 个桶材质只释放一次');
    assert.equal(original.visible, true);
    assert.equal(s.geometry.index !== null, true);
});

test('预热后骨架 hook 卸载顺序：先还轻量网格的钩子再还原模型钩子，skeleton.update 恢复原函数', async () => {
    const { attachMmdSkeletonBuffers } = await import('../src/components/npc/MmdSkeletonBuffers.ts');
    const s = mountSource();
    const originalUpdate = s.original.skeleton.update;
    let draw = null;
    const backend = {
        isWebGPUBackend: true, device: { queue: { writeBuffer() {} } },
        get(key) { return key.__rec || (key.__rec = {}); },
        bindingUtils: { createBindGroup() {}, updateBinding() {} },
    };
    const gl = {
        isWebGPURenderer: true, backend,
        getRenderObjectFunction: () => draw, setRenderObjectFunction: fn => { draw = fn; },
        renderObject() {},
    };
    const undoModel = attachMmdSkeletonBuffers(gl, s.original);
    const undoRig = attachMmdSkeletonBuffers(gl, s.rig.mesh);
    assert.notEqual(s.original.skeleton.update, originalUpdate);
    // 会话清理顺序：先拆 rig hook（后挂的在外层），再拆原模型 hook。
    undoRig();
    undoRig(); // 幂等
    undoModel();
    undoModel();
    assert.equal(s.original.skeleton.update, originalUpdate, 'skeleton.update 包装链完全还原');
    assert.equal(draw, null, 'renderObjectFunction 还原');
    assert.equal(gl.backend.bindingUtils.createBindGroup !== undefined, true);
});

/* ───────────────────────── 真实 NpcCrowd 组件链路（只替换 DOM/R3F/GPU 边界） ───────────────────────── */

const SRC = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(SRC) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
const { nearestRegionCenter } = await import('../src/core/worldRegions.ts');
delete globalThis.window;
hooks.deregister();

const { ThreeMmdLoader, disposeMmdModel } = await import('@yohawing/three-mmd-loader');
const { createModelLoadOptions } = await import('@yohawing/three-mmd-loader/webgpu');
const streamMod = await import('../src/components/npc/NpcStream.ts');
const texturesMod = await import('../src/components/npc/NpcTextureAssets.ts');
const buffersMod = await import('../src/components/npc/MmdSkeletonBuffers.ts');
const boundsMod = await import('../src/components/columbina/MmdViewBounds.ts');
const alphaMod = await import('../src/components/npc/NpcAlpha.ts');
const lodMod = await import('../src/components/npc/NpcLod.ts');
const seatedLodMod = await import('../src/components/npc/SeatedLod.ts');
const seatTierMod = await import('../src/components/npc/seatTier.ts');
const seatWarmMod = await import('../src/components/npc/seatWarm.ts');
const alphaJson = JSON.parse(readFileSync(new URL('../src/components/npc/npcAlpha.json', import.meta.url), 'utf8'));
const { outputText: crowdOutput } = ts.transpileModule(
    readFileSync(new URL('../src/components/npc/NpcCrowd.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } },
);

function asset(path) { return readFileSync(new URL(`../public${path}`, import.meta.url)); }

function seatLodMeshes(root) {
    const out = [];
    root.traverse((o) => { if (o.isSkinnedMesh && / seat-lod$/.test(o.name ?? '')) out.push(o); });
    return out;
}

function setupCrowd({ n = 2, flags = {} } = {}) {
    const calls = [], disposed = [], errors = [], pipelines = [], frames = new Map();
    let frameId = 0, effects = [], tick;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, .1, 300);
    camera.position.set(0, 1.6, 0);
    camera.updateMatrixWorld(true);
    const gameState = { phase: 'quest', dialog: null, delivered: [] };
    const state = { scene, camera, gl: { domElement: { height: 720 }, backend: { isWebGPUBackend: true } } };
    const win = {
        requestAnimationFrame(cb) { frames.set(++frameId, cb); return frameId; },
        cancelAnimationFrame(id) { frames.delete(id); },
    };
    const doc = Object.assign(new EventTarget(), { hidden: false, createElement: () => ({ getContext: () => null }) });
    const loader = new ThreeMmdLoader();
    const texture = new THREE.Texture({ width: 16, height: 16 });
    let released = 0;
    texture.addEventListener('dispose', () => released++);
    class LocalLoader {
        loadAnimation(url) { return loader.loadAnimation(typeof url === 'string' ? asset(url) : url); }
        async loadModel(url, options) {
            const id = url.split('/')[2];
            calls.push(id);
            const model = await loader.loadModel(asset(url), options);
            model.mesh.material[0].map = texture;
            model.mesh.geometry.addEventListener('dispose', () => disposed.push(id));
            return model;
        }
    }
    const imports = {
        'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
        react: { useEffect: fn => effects.push(fn), useRef: current => ({ current }), useMemo: fn => fn() },
        '@react-three/fiber': { useThree: fn => fn(state), useFrame: fn => { tick = fn; } },
        'three/webgpu': THREE,
        './NpcTextureAssets': texturesMod,
        './npcTextures.json': { default: {} },
        './npcAlpha.json': { default: alphaJson },
        './NpcAlpha': alphaMod,
        './NpcLod': lodMod,
        './SeatedLod': seatedLodMod,
        './seatTier': seatTierMod,
        './seatWarm': seatWarmMod,
        '@yohawing/three-mmd-loader': { ThreeMmdLoader: LocalLoader, disposeMmdModel },
        '@yohawing/three-mmd-loader/webgpu': { createMmdTslPipeline: async (_, { light }) => {
            const attached = new Set();
            pipelines.push(attached);
            return { light, attach: model => attached.add(model), detach: model => attached.delete(model),
                dispose: () => attached.clear(), prepareRender() {}, createModelLoadOptions };
        } },
        '../../core/quality': { qualityProfile: { tier: 'balanced', npcTextureMax: 2048, uploadBudgetMiB: 16 } },
        '../../core/utils/query': { QNUM: (key, d) => key === 'npcn' ? n : flags[key] ?? d, QSTR: (_, d) => d ?? null },
        '../../core/store/gameStore': { useGameStore: { getState: () => ({ characterRef: { current: { position: camera.position } } }) } },
        '../../core/game/questStore': { useGameStore2: { getState: () => gameState } },
        '../../core/game/autowalk': { navState: { target: null } },
        '../../core/game/interact': { interactState: { id: '' } },
        '../../ui/guideState': { questArrowState: { questId: null } },
        '../../core/game/copy': { QUESTS: [] },
        '../../core/worldRegions': { worldHeightCPU: () => 0, nearestRegionCenter },
        '../../core/venueRing': { hash01: () => .5, treeColliders: () => [] },
        '../../core/shaders/uniforms': { uTime: { value: 0 } },
        '../DirectionalLight': { SUN_REF: { current: new THREE.DirectionalLight() } },
        './NpcStream': streamMod, './MmdSkeletonBuffers': buffersMod, '../columbina/MmdViewBounds': boundsMod,
        '../../core/characterRenderLayer': { tagCharacterRenderLayers() {}, applyCharacterRenderLayers() {} },
        '../../core/characterBrightness': { registerCharacterBrightnessLight: () => () => {} },
    };
    const exports = {};
    new Function('require', 'exports', 'window', 'document', 'console', 'requestAnimationFrame', 'cancelAnimationFrame', 'fetch', crowdOutput)(
        k => imports[k] ?? {}, exports, win, doc, { log() {}, warn() {}, error: (...a) => errors.push(a) },
        win.requestAnimationFrame, win.cancelAnimationFrame, async url => new Response(asset(url)));
    const stand = [{ x: -160, z: 0, yaw: 0 }, { x: 4, z: -1, yaw: 0 }];
    const boundary = exports.VenueNpcCrowd({ sit: false, spots: stand });
    const cleanup = effects.map(fn => fn());
    function mount(sit, spots = stand) {
        effects = [];
        const el = exports.NpcCrowd({ ...boundary.props, spots, pose: sit ? 'sit' : 'stand' });
        const host = el.props.ref.current = new THREE.Group();
        scene.add(host);
        const undo = effects.map(fn => fn());
        return { host, stop() { host.removeFromParent(); undo.forEach(fn => fn?.()); } };
    }
    async function advance(until = () => win.__npc.ready()) {
        const deadline = performance.now() + 10000;
        while (!until() && performance.now() < deadline) {
            if (frames.size) await turn();
            else await new Promise(resolve => setTimeout(resolve, 1));
            const work = [...frames.values()]; frames.clear(); work.forEach(fn => fn());
            tick(state);
            scene.updateMatrixWorld();
        }
        assert.ok(until(), `NPC 未就绪: ${calls.length} 次加载，${frames.size} 帧等待，${errors}`);
    }
    return { mount, advance, win, calls, disposed, pipelines, released: () => released, scene, camera, gameState,
        frame() { tick(state); scene.updateMatrixWorld(); },
        async close() { cleanup.forEach(fn => fn?.()); await turn(); } };
}

test('真实组件链路：站姿共享会话提前建 rig、零图元预热、坐姿复用同一 rig、卸载只释放一次', async () => {
    const sim = setupCrowd();
    // 先在 delivered=11 下加载，确保 ready 那一刻不会顺手挂出预热，便于逐帧断言。
    sim.gameState.delivered = Array.from({ length: 11 }, () => 'q');
    const stand = sim.mount(false);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.errors(), []);
    const rigMeshes = seatLodMeshes(sim.scene);
    assert.equal(rigMeshes.length, 2, '站姿 ready 后共享会话里应为每人提前建好一个隐藏轻档 mesh');
    assert.ok(rigMeshes.every(m => m.visible === false), '站姿阶段轻档 mesh 隐藏，不改站姿画面');
    const originalMeshes = [];
    for (const holder of stand.host.children) {
        holder.traverse((o) => { if (o.isSkinnedMesh && !/ seat-lod$/.test(o.name ?? '')) originalMeshes.push(o); });
    }
    assert.equal(originalMeshes.length, 2);
    assert.ok(originalMeshes.every(m => m.visible === true), '原 MMD 网格可见性不变');
    const perf0 = sim.win.__npc.perf().seatWarm;
    assert.equal(perf0.enabled, true, '共享会话 + 坐姿 LOD 开启时预热器存在');
    assert.equal(perf0.rigs, 2);
    assert.ok(perf0.buckets > 0 && perf0.warmed === 0 && perf0.warmed <= perf0.buckets);
    assert.equal(perf0.frames, 0);

    // 对话阅读中逐帧预热：每帧至多一个 bucket 暂挂 scene 根，且 drawRange 计数为 0。
    sim.gameState.delivered = [];
    sim.gameState.dialog = { npc: 'furina', line: 0 };
    const total = perf0.buckets;
    let sawArmed = 0;
    for (let i = 0; i < total + 2 && sim.win.__npc.perf().seatWarm.warmed < total; i++) {
        sim.frame();
        const armed = seatLodMeshes(sim.scene).filter(m => m.parent === sim.scene);
        assert.ok(armed.length <= 1, '每帧至多一个 bucket 暂挂');
        if (armed.length === 1) {
            sawArmed++;
            assert.equal(armed[0].geometry.drawRange.count, 0, '预热 drawRange 计数必须为 0');
            assert.equal(armed[0].frustumCulled, false);
            const vis = (Array.isArray(armed[0].material) ? armed[0].material : [armed[0].material])
                .filter(m => m.visible !== false);
            assert.equal(vis.length, 1, '仅当前 bucket 材质可见');
        }
        assert.ok(originalMeshes.every(m => m.visible === true), '原 MMD 网格始终可见');
        assert.equal(rigMeshes.filter(m => m.visible && m.parent !== sim.scene).length, 0, '非暂挂轻档 mesh 不可见');
    }
    const perf1 = sim.win.__npc.perf().seatWarm;
    assert.equal(perf1.warmed, total, '所有桶都在委托阶段预热完毕');
    assert.ok(sawArmed > 0, '应当观察到零图元预热帧');
    assert.equal(perf1.active, false);
    assert.ok(rigMeshes.every(m => m.parent !== sim.scene && m.visible === false), '预热后轻档网格全部归还原父级并隐藏');
    assert.ok(rigMeshes.every(m => m.geometry.drawRange.count === Infinity && m.geometry.drawRange.start === 0));
    assert.ok(rigMeshes.every(m => (Array.isArray(m.material) ? m.material : [m.material]).every(x => x.visible !== false)));
    // 站姿阶段没有进入坐姿档位切换：不能把轻档显示到站姿角色身上。
    const lodStand = sim.win.__npc.lod();
    assert.equal(lodStand.seatLod.rigs, 0, '站姿阶段 L.seats 不挂载，绝不切换站姿外观');
    assert.ok(lodStand.seatLod.items.every(it => it.seatTier === 'full'));

    // 切到坐姿：必须复用同一批轻档 mesh（不重新 createSeatLodRig）。
    stand.stop();
    const feast = sim.mount(true, [{ x: 2, z: -6, yaw: 1 }, { x: 1, z: 0, yaw: -1 }]);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.errors(), []);
    const lod = sim.win.__npc.lod();
    assert.equal(lod.seatLod.rigs, 2, '坐姿两人都有轻档 rig');
    const feastMeshes = [];
    for (const holder of feast.host.children) {
        holder.traverse((o) => { if (o.isSkinnedMesh && / seat-lod$/.test(o.name ?? '')) feastMeshes.push(o); });
    }
    assert.equal(feastMeshes.length, 2);
    assert.ok(feastMeshes.every(m => rigMeshes.includes(m)), '坐姿直接复用站姿建好的同一个轻档 mesh');
    assert.equal(sim.calls.length, 2, '换桌没有重新加载模型');

    // 会话清理：每个轻档材质只 dispose 一次，共享贴图只释放一次。
    const mats = new Set();
    for (const m of rigMeshes) {
        for (const mat of (Array.isArray(m.material) ? m.material : [m.material])) mats.add(mat);
    }
    const counts = new Map();
    for (const mat of mats) mat.addEventListener('dispose', () => counts.set(mat, (counts.get(mat) ?? 0) + 1));
    feast.stop();
    await sim.close();
    assert.equal(rigMeshes.filter(m => m.parent !== null).length, 0, '会话清理后轻档 mesh 全部移除');
    for (const mat of mats) assert.equal(counts.get(mat) ?? 0, 1, '每个轻档材质只 dispose 一次');
    assert.equal(sim.released(), 1, '共享贴图整体只释放一次');
    assert.equal(sim.win.__npc, undefined);
});

test('?npcseatwarm=0 回退：站姿不提前建/不预热，坐姿仍按原路径建 rig 并正常清理', async () => {
    const sim = setupCrowd({ flags: { npcseatwarm: 0 } });
    const stand = sim.mount(false);
    await sim.advance();
    assert.equal(seatLodMeshes(sim.scene).length, 0, '关闭预热后站姿阶段没有额外轻档 mesh');
    const perf = sim.win.__npc.perf().seatWarm;
    assert.equal(perf.enabled, false);
    assert.equal(perf.flag, false);
    assert.equal(perf.warmed, 0);
    for (let i = 0; i < 5; i++) sim.frame();
    assert.equal(sim.win.__npc.perf().seatWarm.enabled, false);
    stand.stop();
    const feast = sim.mount(true, [{ x: 2, z: -6, yaw: 1 }, { x: 1, z: 0, yaw: -1 }]);
    await sim.advance();
    assert.equal(sim.win.__npc.lod().seatLod.rigs, 2, '坐姿仍按原路径建轻档 rig');
    const mats = new Set();
    for (const m of seatLodMeshes(sim.scene)) {
        for (const mat of (Array.isArray(m.material) ? m.material : [m.material])) mats.add(mat);
    }
    const counts = new Map();
    for (const mat of mats) mat.addEventListener('dispose', () => counts.set(mat, (counts.get(mat) ?? 0) + 1));
    feast.stop();
    await sim.close();
    assert.equal(seatLodMeshes(sim.scene).length, 0);
    for (const mat of mats) assert.equal(counts.get(mat) ?? 0, 1);
    assert.equal(sim.released(), 1);
});

test('delivered>=11 不预热（让位宴会道具预热），仍提前建好并缓存 rig 供坐姿复用', async () => {
    const sim = setupCrowd();
    sim.gameState.delivered = Array.from({ length: 11 }, (_, i) => `q${i}`);
    const stand = sim.mount(false);
    await sim.advance();
    const meshes = seatLodMeshes(sim.scene);
    assert.equal(meshes.length, 2, 'rig 仍提前建好缓存');
    for (let i = 0; i < 12; i++) sim.frame();
    const perf = sim.win.__npc.perf().seatWarm;
    assert.equal(perf.enabled, true);
    assert.equal(perf.warmed, 0);
    assert.equal(perf.frames, 0);
    assert.equal(perf.active, false);
    assert.equal(perf.reason, 'late');
    assert.ok(meshes.every(m => m.parent !== sim.scene && m.visible === false && m.geometry.drawRange.count === Infinity));
    assert.ok(meshes.every(m => (Array.isArray(m.material) ? m.material : [m.material]).every(x => x.visible !== false)));
    stand.stop();
    await sim.close();
});

test('跑动/快速转镜帧不预热且不消耗进度；恢复静止阅读后开始', async () => {
    const sim = setupCrowd();
    sim.gameState.delivered = Array.from({ length: 11 }, () => 'q');
    const stand = sim.mount(false);
    await sim.advance();
    sim.gameState.delivered = [];
    sim.gameState.dialog = { npc: 'furina', line: 0 };
    for (let i = 0; i < 6; i++) {
        sim.camera.position.x += 0.25;
        sim.camera.updateMatrixWorld(true);
        sim.frame();
    }
    let perf = sim.win.__npc.perf().seatWarm;
    assert.equal(perf.frames, 0, '跑动帧一个桶都不挂');
    assert.equal(perf.warmed, 0);
    assert.ok(perf.skipped >= 6);
    assert.ok(seatLodMeshes(sim.scene).every(m => m.parent !== sim.scene && m.geometry.drawRange.count === Infinity));
    for (let i = 0; i < 3; i++) sim.frame();
    perf = sim.win.__npc.perf().seatWarm;
    assert.ok(perf.frames > 0, '静止后开始预热');
    assert.ok(perf.frames <= 3, '只有静止帧在预热（跑动帧没有消耗队列）');
    assert.equal(perf.warmed + (perf.active ? 1 : 0), perf.frames, '每个预热帧恰好推进一个桶');
    stand.stop();
    await sim.close();
});
