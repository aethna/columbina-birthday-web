import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import * as THREE from 'three/webgpu';
import {
    NPC_APPROACH_DEFAULTS, npcApproachRange, npcApproachFullDistance, createApproachWarmRunner,
} from '../src/components/npc/approachWarm.ts';

/* ───────────────────────── 纯函数：范围 / 门控 ───────────────────────── */

test('走近预热范围：至少 60m，满模对应距离前 30m；投影/距离阈值取更远者', () => {
    assert.ok(Object.isFrozen(NPC_APPROACH_DEFAULTS));
    assert.equal(NPC_APPROACH_DEFAULTS.minRange, 60);
    assert.equal(NPC_APPROACH_DEFAULTS.lead, 30);
    assert.equal(npcApproachRange(37.5), 67.5, '37.5m 满模 → 提前到 67.5m');
    assert.equal(npcApproachRange(10), 60, '近处满模也至少覆盖 60m');
    assert.equal(npcApproachRange(NaN), 60);
    assert.equal(npcApproachRange(37.5, { minRange: 20, lead: 25 }), 62.5);
    assert.equal(npcApproachRange(37.5, { minRange: 80, lead: 25 }), 80);
    assert.ok(Math.abs(npcApproachFullDistance(1.9, 1122, 90, 12) - 1.9 * 1122 / 90) < 1e-9);
    assert.equal(npcApproachFullDistance(0.814, 623, 90, 12), 12, '派蒙较矮，由 backDist 决定满模距离');
});

function makeModel(specCount, visible, opts = {}) {
    const geometry = new THREE.BufferGeometry();
    const position = new Float32Array(specCount * 3 * 3);
    const index = new Uint16Array(specCount * 3);
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    for (let i = 0; i < specCount; i++) geometry.addGroup(i * 3, 3, i);
    const mats = visible.map((v, i) => ({ visible: v, name: `m${i}` }));
    const mesh = new THREE.SkinnedMesh(geometry, mats);
    mesh.name = 'model';
    mesh.position.set(0.2, 0.9, -0.4);
    mesh.scale.set(0.8, 0.8, 0.8);
    mesh.frustumCulled = true;
    mesh.castShadow = true;
    const caster = new THREE.Mesh(new THREE.BufferGeometry(), { visible: true });
    caster.name = 'shadow-caster';
    caster.visible = true;
    caster.castShadow = true;
    mesh.add(caster);
    const root = new THREE.Group();
    root.name = 'root';
    if (opts.sibling) {
        const before = new THREE.Group(); before.name = 'before';
        const after = new THREE.Group(); after.name = 'after';
        root.add(before, mesh, after);
    } else root.add(mesh);
    const holder = new THREE.Group();
    holder.name = 'holder';
    holder.position.set(5, 0, -3);
    holder.rotation.y = 0.7;
    holder.scale.setScalar(0.5);
    holder.visible = false; // proxy/hidden 档：holder 整棵隐藏
    holder.add(root);
    return { mesh, root, holder, geometry, mats, caster };
}

function view(over = {}) {
    return {
        enabled: true, stand: true, ready: true, lod: true,
        focalPx: 623.5, backPx: 90, backDist: 12, entries: [],
        ...over,
    };
}

function mountScene() {
    const scene = new THREE.Scene();
    const a = makeModel(4, [true, true, true, false], { sibling: true });
    const b = makeModel(3, [true, true, false]);
    b.holder.position.set(-4, 0, 2);
    b.holder.rotation.y = -0.4;
    scene.add(a.holder, b.holder);
    scene.updateMatrixWorld(true);
    return { scene, a, b };
}

/* ───────────────────────── 零图元 + 逐帧还原 + 排序 ───────────────────────── */

test('每帧至多一组零图元：按距离稳定排序、覆盖可见描边材质、跳不可见材质与共享几何、原材质不改', () => {
    const { scene, a, b } = mountScene();
    const aGroups = a.geometry.groups;
    const aGroup0 = aGroups[0];
    const bGroups = b.geometry.groups;
    const aLocal = a.mesh.matrix.clone();
    const aWorld = a.mesh.matrixWorld.clone();
    const bWorld = b.mesh.matrixWorld.clone();
    const aMatsVisible = a.mats.map((m) => m.visible);
    const bMatsVisible = b.mats.map((m) => m.visible);
    const runner = createApproachWarmRunner(scene);
    runner.setTargets([
        { id: 'a', mesh: a.mesh, height: 1.9 },
        { id: 'b', mesh: b.mesh, height: 1.9 },
    ]);
    assert.equal(runner.counters().targets, 2);
    assert.equal(runner.counters().groups, 5, 'A 3 个可见材质 + B 2 个');

    // A / B 等距：稳定按登记顺序选 A；wants 只判断、不挂载、不消耗进度。
    const v = view({
        entries: [
            { id: 'a', tier: 'proxy', dist: 50 },
            { id: 'b', tier: 'hidden', dist: 50 },
        ],
    });
    assert.equal(runner.wants(v), true);
    assert.equal(runner.counters().frames, 0);
    assert.equal(a.mesh.parent, a.root, 'wants 不改父子树');

    assert.equal(runner.step(v), true);
    assert.equal(runner.counters().lastId, 'a');
    assert.equal(runner.counters().lastMaterialIndex, 0);
    assert.equal(a.mesh.parent, scene, '暂挂到 scene 直接子级，不暴露 holder/其它子节点');
    assert.equal(a.mesh.visible, true);
    assert.equal(a.mesh.frustumCulled, false);
    assert.equal(a.mesh.matrixAutoUpdate, false);
    assert.equal(a.mesh.castShadow, false, '暂关自身投影');
    assert.equal(a.caster.visible, false, '影子子节点暂隐');
    assert.notEqual(a.geometry.groups, aGroups, '临时换 groups 引用');
    assert.equal(a.geometry.groups.length, 1, '只留一个可见组');
    assert.equal(a.geometry.groups[0], aGroup0, '单组复用原 group 对象');
    assert.equal(a.geometry.drawRange.start, aGroup0.start);
    assert.equal(a.geometry.drawRange.count, 0, '零图元');
    assert.equal(aGroups.length, 4, '原 groups 数组未被原地修改');
    assert.ok(a.mesh.matrixWorld.equals(aWorld), '暂挂世界矩阵保持原位置（零图元不闪）');
    assert.deepEqual(a.mats.map((m) => m.visible), aMatsVisible, '不改任何原材质 visible（含隐藏描边）');
    assert.equal(b.mesh.parent, b.root, '另一人完全不受影响');
    assert.equal(b.geometry.groups, bGroups);
    assert.equal(scene.children.filter((o) => o.isSkinnedMesh).length, 1, '每帧至多一个暂挂网格');

    // 下一帧：先严格还原 A，再挂 A 的下一组；隐藏描边组（材质 3）不预热。
    assert.equal(runner.step(v), true);
    assert.equal(a.mesh.parent, scene, '同一人下一组仍暂挂 scene');
    assert.equal(a.geometry.groups.length, 1);
    assert.equal(a.geometry.groups[0], aGroups[1], '换到下一组');
    assert.equal(a.geometry.drawRange.start, aGroups[1].start);
    assert.equal(a.geometry.drawRange.count, 0);
    assert.equal(a.caster.visible, false);
    assert.equal(a.mesh.castShadow, false);
    assert.equal(a.mesh.visible, true);
    assert.equal(runner.counters().warmed, 1);
    assert.equal(runner.counters().lastId, 'a');
    assert.equal(runner.counters().lastMaterialIndex, 1);

    // 第三组是可见描边材质 → 必须预热。
    assert.equal(runner.step(v), true);
    assert.equal(runner.counters().lastId, 'a');
    assert.equal(runner.counters().lastMaterialIndex, 2, '可见描边材质也进入预热');
    // 第四步：A 第 4 组材质 visible=false 跳过 → 轮到 B。
    assert.equal(runner.step(v), true);
    assert.equal(runner.counters().lastId, 'b');
    assert.equal(runner.counters().lastMaterialIndex, 0);
    assert.equal(b.mesh.parent, scene);
    assert.equal(b.caster.visible, false);
    assert.equal(a.mesh.parent, a.root, '切到另一人时 A 严格还原');
    assert.equal(a.root.children[1], a.mesh, '原 children 顺序不变');
    assert.equal(a.caster.visible, true);
    assert.equal(a.mesh.castShadow, true);
    assert.equal(a.mesh.visible, true);
    assert.equal(a.mesh.frustumCulled, true);
    assert.equal(a.mesh.matrixAutoUpdate, true);
    assert.ok(a.mesh.matrix.equals(aLocal), '局部矩阵还原');
    assert.ok(a.mesh.matrixWorld.equals(aWorld), '世界矩阵还原');
    assert.equal(a.geometry.groups, aGroups, '原 groups 引用还原');
    assert.equal(a.geometry.drawRange.start, 0);
    assert.equal(a.geometry.drawRange.count, Infinity);
    assert.equal(runner.counters().warmed, 3);
    // B 第二组 → 第五步；然后全部完成。
    assert.equal(runner.step(v), true);
    assert.equal(runner.counters().lastId, 'b');
    assert.equal(runner.counters().lastMaterialIndex, 1);
    assert.equal(runner.step(v), false);
    assert.equal(runner.wants(v), false, '已完成的目标不再 wants');
    assert.equal(runner.counters().reason, 'done');
    assert.equal(runner.counters().active, false);
    assert.equal(runner.counters().warmed, 5);
    assert.equal(runner.counters().frames, 5);
    assert.equal(runner.counters().done, 2);
    assert.equal(a.mesh.parent, a.root);
    assert.equal(b.mesh.parent, b.root);
    assert.ok(a.mesh.matrixWorld.equals(aWorld));
    assert.ok(b.mesh.matrixWorld.equals(bWorld));
    assert.equal(b.geometry.groups, bGroups);
    assert.equal(a.geometry.groups, aGroups);
    assert.equal(a.geometry.drawRange.count, Infinity);
    assert.equal(b.geometry.drawRange.count, Infinity);
    assert.deepEqual(a.mats.map((m) => m.visible), aMatsVisible);
    assert.deepEqual(b.mats.map((m) => m.visible), bMatsVisible);
    assert.equal(scene.children.includes(a.mesh), false);
    assert.equal(scene.children.includes(b.mesh), false);

    // 共享几何（exclusive=false）直接跳过，绝不替换 groups。
    const shared = makeModel(2, [true, true]);
    shared.holder.visible = true;
    scene.add(shared.holder);
    scene.updateMatrixWorld(true);
    const sharedGroups = shared.geometry.groups;
    runner.setTargets([{ id: 's', mesh: shared.mesh, height: 1.9, exclusive: false }]);
    const vs = view({ entries: [{ id: 's', tier: 'proxy', dist: 50 }] });
    assert.equal(runner.wants(vs), false);
    assert.equal(runner.step(vs), false);
    assert.equal(runner.counters().reason, 'shared');
    assert.equal(shared.geometry.groups, sharedGroups);
    assert.equal(shared.mesh.parent, shared.root);
    assert.equal(runner.counters().frames, 0);
});

/* ───────────────────────── 走路也做 / 太远 / full / 坐姿 ───────────────────────── */

test('门控与切换：走路帧照常推进；太远/已 full/升过 full 后/切坐姿停；clear 立即还原', () => {
    const { scene, a } = mountScene();
    const aGroups = a.geometry.groups;
    const runner = createApproachWarmRunner(scene);
    runner.setTargets([{ id: 'a', mesh: a.mesh, height: 1.9 }]);

    // 未 ready / 不在站姿 / LOD 关 / 无投影 / 关闭 → 都不挂，也不消耗进度。
    for (const [over, reason] of [
        [{ ready: false }, 'not-ready'],
        [{ stand: false }, 'sit'],
        [{ lod: false }, 'lod-off'],
        [{ focalPx: 0 }, 'no-projection'],
        [{ enabled: false }, 'off'],
    ]) {
        assert.equal(runner.step(view({
            ...over, entries: [{ id: 'a', tier: 'proxy', dist: 50 }],
        })), false);
        assert.equal(runner.counters().reason, reason);
        assert.equal(runner.counters().frames, 0);
        assert.equal(a.mesh.parent, a.root);
    }

    // 60m 外 → far；59m → 开始；随后每帧保持走路（距离持续变化）也照常每帧一组。
    assert.equal(runner.step(view({ entries: [{ id: 'a', tier: 'proxy', dist: 70 }] })), false);
    assert.equal(runner.counters().reason, 'far');
    assert.equal(runner.step(view({ entries: [{ id: 'a', tier: 'proxy', dist: 59 }] })), true);
    assert.equal(a.geometry.drawRange.count, 0);
    assert.equal(runner.step(view({ entries: [{ id: 'a', tier: 'proxy', dist: 58 }] })), true, '走路帧仍推进');
    assert.equal(runner.counters().frames, 2);
    assert.equal(runner.counters().lastMaterialIndex, 1);
    // 第三组（A 有 3 个可见材质组）；下一帧还原最后一组后停止。
    assert.equal(runner.step(view({ entries: [{ id: 'a', tier: 'proxy', dist: 57 }] })), true);
    assert.equal(runner.counters().lastMaterialIndex, 2);
    assert.equal(runner.step(view({ entries: [{ id: 'a', tier: 'proxy', dist: 56 }] })), false);
    assert.equal(runner.counters().reason, 'done');
    assert.equal(runner.counters().warmed, 3);
    assert.equal(a.mesh.parent, a.root);
    assert.equal(a.geometry.groups, aGroups);
    assert.equal(a.geometry.drawRange.count, Infinity);

    // 新目标：先升过 full（未预热）→ 之后即使回 proxy 也永不预热。
    const b = makeModel(2, [true, true]);
    scene.add(b.holder);
    scene.updateMatrixWorld(true);
    runner.setTargets([{ id: 'b', mesh: b.mesh, height: 1.9 }]);
    assert.equal(runner.step(view({ entries: [{ id: 'b', tier: 'full', dist: 20 }] })), false);
    assert.equal(runner.counters().full, 1);
    assert.equal(runner.step(view({ entries: [{ id: 'b', tier: 'proxy', dist: 50 }] })), false);
    assert.equal(runner.counters().frames, 0, '升过 full 后不再预热');
    assert.equal(runner.counters().reason, 'full');
    assert.equal(b.mesh.parent, b.root);
    assert.equal(runner.wants(view({ entries: [{ id: 'b', tier: 'proxy', dist: 50 }] })), false);
    assert.equal(runner.step(view({ stand: false, entries: [{ id: 'b', tier: 'proxy', dist: 50 }] })), false);
    assert.equal(runner.counters().reason, 'sit');

    // 再取未升过 full 的人：挂一帧后 clear（切坐姿/卸载）立即还原且幂等。
    const c = makeModel(2, [true, true]);
    scene.add(c.holder);
    scene.updateMatrixWorld(true);
    const cGroups = c.geometry.groups;
    runner.setTargets([{ id: 'c', mesh: c.mesh, height: 1.9 }]);
    const vc = view({ entries: [{ id: 'c', tier: 'hidden', dist: 45 }] });
    assert.equal(runner.step(vc), true);
    assert.equal(c.mesh.parent, scene);
    runner.clear();
    assert.equal(runner.counters().active, false);
    assert.equal(c.mesh.parent, c.root);
    assert.equal(c.geometry.groups, cGroups);
    assert.equal(c.geometry.drawRange.count, Infinity);
    assert.equal(c.caster.visible, true);
    runner.clear();
    assert.equal(runner.step(vc), false);
    assert.equal(runner.counters().frames, 1, 'clear 后 queue 为空，不再挂载');
});

/* ───────────────────────── 真实 NpcCrowd 组件链路 ───────────────────────── */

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
const approachMod = await import('../src/components/npc/approachWarm.ts');
const alphaJson = JSON.parse(readFileSync(new URL('../src/components/npc/npcAlpha.json', import.meta.url), 'utf8'));
const { outputText: crowdOutput } = ts.transpileModule(
    readFileSync(new URL('../src/components/npc/NpcCrowd.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } },
);

function asset(path) { return readFileSync(new URL(`../public${path}`, import.meta.url)); }

function setupCrowd({ n = 2, flags = {} } = {}) {
    const calls = [], errors = [], frames = new Map();
    let frameId = 0, effects = [], tick;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, .1, 600);
    camera.position.set(0, 1.6, -300);
    camera.updateMatrixWorld(true);
    const gameState = { phase: 'quest', dialog: null, delivered: Array.from({ length: 11 }, () => 'q') };
    const state = { scene, camera, gl: { domElement: { height: 720 }, backend: { isWebGPUBackend: true } } };
    const win = {
        requestAnimationFrame(cb) { frames.set(++frameId, cb); return frameId; },
        cancelAnimationFrame(id) { frames.delete(id); },
    };
    const doc = Object.assign(new EventTarget(), { hidden: false, createElement: () => ({ getContext: () => null }) });
    const loader = new ThreeMmdLoader();
    class LocalLoader {
        loadAnimation(url) { return loader.loadAnimation(typeof url === 'string' ? asset(url) : url); }
        async loadModel(url, options) {
            const id = url.split('/')[2];
            calls.push(id);
            return loader.loadModel(asset(url), options);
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
        './approachWarm': approachMod,
        '@yohawing/three-mmd-loader': { ThreeMmdLoader: LocalLoader, disposeMmdModel },
        '@yohawing/three-mmd-loader/webgpu': { createMmdTslPipeline: async (_, { light }) => {
            const attached = new Set();
            return {
                light, attach: model => attached.add(model), detach: model => attached.delete(model),
                dispose: () => attached.clear(), prepareRender() {}, createModelLoadOptions,
            };
        } },
        '../../core/quality': { qualityProfile: { tier: 'balanced', npcTextureMax: 2048, uploadBudgetMiB: 16 } },
        '../../core/utils/query': { QNUM: (key, d) => key === 'npcn' ? n : (key in flags ? flags[key] : d), QSTR: (_, d) => d ?? null },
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
    const standSpots = [{ x: 0, z: 50, yaw: 0 }, { x: 3, z: 45, yaw: 0 }];
    const boundary = exports.VenueNpcCrowd({ sit: false, spots: standSpots });
    const cleanup = effects.map(fn => fn());
    function mount(sit, spots = standSpots) {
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
    return { mount, advance, win, calls, scene, camera, gameState, errors,
        frame() { tick(state); scene.updateMatrixWorld(); },
        async close() { cleanup.forEach(fn => fn?.()); await turn(); } };
}

function originalMeshes(host) {
    const out = [];
    host.traverse((o) => {
        if (o.isSkinnedMesh && !/ seat-lod$/.test(o.name ?? '') && !o.userData?.mmdTslShadowCaster) out.push(o);
    });
    return out;
}

function armedMeshes(scene) {
    return scene.children.filter((o) => o.isSkinnedMesh === true);
}

test('真实组件链路：站姿 ready 后才预热、按距离选人、每帧至多一组零图元、走路推进、full 后停、探针独立', async () => {
    const sim = setupCrowd();
    const stand = sim.mount(false);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.errors(), []);
    // 相机初始在 -300m 外：ready 后也不预热（未靠近不强制投绘）。
    assert.equal(sim.win.__npc.perf().approach.enabled, true);
    assert.equal(sim.win.__npc.perf().approach.flag, true);
    assert.equal(sim.win.__npc.perf().approach.targets, 2);
    assert.equal(sim.win.__npc.perf().approach.frames, 0);
    assert.equal(seatProbe(sim).enabled, true, '原 seatWarm 仍独立存在');

    const meshes = originalMeshes(stand.host);
    assert.equal(meshes.length, 2);
    const originalGroups = new Map(meshes.map((m) => [m, m.geometry.groups]));
    const originalMats = new Map(meshes.map((m) => [m, m.material.map((x) => x.visible)]));
    const originalLocal = new Map(meshes.map((m) => [m, m.matrix.clone()]));
    const originalParent = new Map(meshes.map((m) => [m, m.parent]));

    // 靠近到 50/45m：进入预热范围（proxy/hidden）。
    sim.camera.position.set(0, 1.6, 0);
    sim.camera.updateMatrixWorld(true);
    sim.frame();
    let perf = sim.win.__npc.perf().approach;
    assert.equal(perf.frames, 1);
    assert.equal(perf.active, true);
    const lod0 = sim.win.__npc.lod();
    const nearest = lod0.items.filter((it) => it.tier !== 'full').sort((x, y) => x.dist - y.dist)[0];
    assert.equal(perf.lastId, nearest.id, '优先相机附近最近的 proxy/hidden 角色');
    const armed = armedMeshes(sim.scene);
    assert.equal(armed.length, 1, '每帧至多一组暂挂');
    assert.equal(armed[0].geometry.groups.length, 1, '只留一个可见组');
    assert.equal(armed[0].geometry.drawRange.count, 0, '零图元预热');
    assert.equal(armed[0].frustumCulled, false);
    assert.equal(armed[0].matrixAutoUpdate, false);
    assert.equal(armed[0].castShadow, false);
    assert.equal(armed[0].visible, true);
    for (const m of meshes) {
        assert.deepEqual(m.material.map((x) => x.visible), originalMats.get(m), '原材质不改');
    }

    // 走路（持续移动相机）：仍然每帧推进一组；上一帧的网格已严格还原。
    let armedPrev = armed[0];
    for (let i = 0; i < 4; i++) {
        sim.camera.position.z += 0.5;
        sim.camera.updateMatrixWorld(true);
        sim.frame();
        const now = sim.win.__npc.perf().approach;
        assert.equal(now.frames, 2 + i, '走路帧也推进');
        const armedNow = armedMeshes(sim.scene);
        assert.ok(armedNow.length <= 1, '每帧至多一个暂挂网格');
        if (armedNow.length === 1) {
            assert.equal(armedNow[0].geometry.groups.length, 1);
            assert.equal(armedNow[0].geometry.drawRange.count, 0);
        }
        // 上一帧暂挂的网格已归还原父级/原 groups 引用/原矩阵（若仍是同一人换组则又暂挂）。
        const stillArmed = armedNow.includes(armedPrev);
        if (!stillArmed) {
            assert.equal(armedPrev.parent, originalParent.get(armedPrev));
            assert.equal(armedPrev.geometry.groups, originalGroups.get(armedPrev));
            assert.equal(armedPrev.geometry.drawRange.count, Infinity);
            assert.ok(armedPrev.matrix.equals(originalLocal.get(armedPrev)));
        }
        armedPrev = armedNow[0];
    }
    perf = sim.win.__npc.perf().approach;
    assert.equal(perf.warmed + (perf.active ? 1 : 0), perf.frames, '每个已挂帧最终都被还原计数');

    // 走近到 full：本帧不挂载；之后 walk away 回 proxy 也不再把已升过 full 的人重新预热。
    sim.camera.position.set(0, 1.6, 40);
    sim.camera.updateMatrixWorld(true);
    sim.frame();
    perf = sim.win.__npc.perf().approach;
    assert.equal(perf.active, false);
    assert.ok(perf.full >= 1, '升过 full 的人数被记录');
    const framesAtFull = perf.frames;
    assert.equal(armedMeshes(sim.scene).length, 0, 'full 档不再暂挂');
    sim.camera.position.set(0, 1.6, 0);
    sim.camera.updateMatrixWorld(true);
    sim.frame();
    perf = sim.win.__npc.perf().approach;
    assert.equal(perf.frames, framesAtFull, '升过 full 后回 proxy 不再预热');
    assert.equal(armedMeshes(sim.scene).length, 0);

    // 切坐姿：预热暂停/清理，不残留暂挂网格。
    stand.stop();
    const feast = sim.mount(true, [{ x: 2, z: 6, yaw: 1 }, { x: 1, z: 0, yaw: -1 }]);
    await sim.advance();
    assert.equal(sim.win.__npc.perf().approach.enabled, false, '坐姿阶段不启用走近预热');
    assert.equal(armedMeshes(sim.scene).length, 0);
    for (const m of meshes) {
        assert.equal(m.geometry.groups, originalGroups.get(m), '切阶段后原 groups 引用完好');
    }
    feast.stop();
    await sim.close();
    assert.equal(sim.win.__npc, undefined);
});

test('?npcapproach=0 关闭：不创建预热器、不挂载，原 seatWarm 探针仍在', async () => {
    const sim = setupCrowd({ flags: { npcapproach: 0 } });
    const stand = sim.mount(false);
    await sim.advance();
    sim.camera.position.set(0, 1.6, 0);
    sim.camera.updateMatrixWorld(true);
    for (let i = 0; i < 6; i++) sim.frame();
    const perf = sim.win.__npc.perf().approach;
    assert.equal(perf.enabled, false);
    assert.equal(perf.flag, false);
    assert.equal(perf.frames, 0);
    assert.equal(perf.warmed, 0);
    assert.equal(perf.active, false);
    assert.equal(armedMeshes(sim.scene).length, 0);
    assert.equal(seatProbe(sim).enabled, true, 'seatWarm 独立存在且未受影响');
    stand.stop();
    await sim.close();
});

function seatProbe(sim) { return sim.win.__npc.perf().seatWarm; }
