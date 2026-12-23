import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import * as THREE from 'three/webgpu';
import { ThreeMmdLoader, disposeMmdModel } from '@yohawing/three-mmd-loader';
import { createModelLoadOptions } from '@yohawing/three-mmd-loader/webgpu';
import * as stream from '../src/components/npc/NpcStream.ts';
import * as textures from '../src/components/npc/NpcTextureAssets.ts';
import * as buffers from '../src/components/npc/MmdSkeletonBuffers.ts';
import * as bounds from '../src/components/columbina/MmdViewBounds.ts';
import * as alpha from '../src/components/npc/NpcAlpha.ts';
import * as lod from '../src/components/npc/NpcLod.ts';

const alphaJson = JSON.parse(readFileSync(new URL('../src/components/npc/npcAlpha.json', import.meta.url), 'utf8'));

const src = new URL('../src/',import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id+='.ts';
    return next(id,ctx);
} });
globalThis.window={location:{search:''}};
const { nearestRegionCenter } = await import('../src/core/worldRegions.ts');
delete globalThis.window;
hooks.deregister();

// 用真实 PMX、VMD、Three 场景和组件逻辑，只替换 DOM/R3F 生命周期、HTTP 及 GPU 边界。
const { outputText } = ts.transpileModule(readFileSync(new URL('../src/components/npc/NpcCrowd.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
});
const asset = path => readFileSync(new URL(`../public${path}`, import.meta.url));
function setup({ fail, pause, n = 2, flags = {}, nav = null } = {}) {
    const calls = [], disposed = [], errors = [], pipelines = [], frames = new Map();
    let frameId = 0, effects = [], tick;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, .1, 300);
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
            if (pause && calls.length === 1) await pause;
            if (id === fail) model.setAnimation = () => { throw Error('烘焙异常'); };
            return model;
        }
    }
    const imports = {
        'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
        react: { useEffect: fn => effects.push(fn), useRef: current => ({ current }), useMemo: fn => fn() },
        '@react-three/fiber': { useThree: fn => fn(state), useFrame: fn => { tick = fn; } },
        'three/webgpu': THREE,
        './NpcTextureAssets': textures,
        './npcTextures.json': { default: {} },
        './npcAlpha.json': { default: alphaJson },
        './NpcAlpha': alpha,
        './NpcLod': lod,
        '@yohawing/three-mmd-loader': { ThreeMmdLoader: LocalLoader, disposeMmdModel },
        '@yohawing/three-mmd-loader/webgpu': { createMmdTslPipeline: async (_, {light}) => {
            const attached = new Set();
            pipelines.push(attached);
            return { light, attach: model => attached.add(model), detach: model => attached.delete(model),
                dispose: () => attached.clear(), prepareRender() {}, createModelLoadOptions };
        } },
        '../../core/quality': { qualityProfile: { tier: 'balanced', npcTextureMax: 2048, uploadBudgetMiB: 16 } },
        '../../core/utils/query': { QNUM: (key, d) => key === 'npcn' ? n : flags[key] ?? d, QSTR: (_, d) => d ?? null },
        '../../core/store/gameStore': { useGameStore: { getState: () => ({ characterRef: { current: { position: camera.position } } }) } },
        '../../core/game/questStore': { useGameStore2: { getState: () => ({ phase: 'quest', dialog: null, delivered: [] }) } },
        '../../core/game/autowalk': { navState: { target: nav } },
        '../../core/game/interact': { interactState: { id: '' } },
        '../../ui/guideState': { questArrowState: { questId: null } },
        '../../core/game/copy': { QUESTS: [] },
        '../../core/worldRegions': { worldHeightCPU: () => 0, nearestRegionCenter },
        '../../core/venueRing': { hash01: () => .5, treeColliders: () => [] },
        '../../core/shaders/uniforms': { uTime: { value: 0 } },
        '../DirectionalLight': { SUN_REF: { current: new THREE.DirectionalLight() } },
        './NpcStream': stream, './MmdSkeletonBuffers': buffers, '../columbina/MmdViewBounds': bounds,
        '../../core/characterRenderLayer': { tagCharacterRenderLayers() {}, applyCharacterRenderLayers() {} },
        '../../core/characterBrightness': { registerCharacterBrightnessLight: () => () => {} },
    };
    const exports = {};
    new Function('require','exports','window','document','console','requestAnimationFrame','cancelAnimationFrame','fetch',outputText)(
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
        // A thousand idle turns can run out before the PMX decoder gets CPU
        // during a parallel test run. Bound elapsed time, not event loop speed.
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
    return { mount, advance, win, calls, disposed, pipelines, roster: exports.NPC_ROSTER, released: () => released, scene,
        camera, frame() { tick(state); scene.updateMatrixWorld(); },
        async close() { cleanup.forEach(fn => fn?.()); await turn(); } };
}

test('跨界先加载最近的真人模型，移回基本域不重载、不改变名册原始站位', async()=>{
    const sim=setup();
    sim.camera.position.set(768+137,0,89-544);
    const stand=sim.mount(false,[{x:137,z:89,yaw:0},{x:215,z:-159,yaw:0}]);
    await sim.advance();
    assert.equal(sim.calls[0],'furina');
    const holder=stand.host.children[0];
    assert.equal(holder.position.x,768+137);assert.equal(holder.position.z,89-544);
    assert.equal(sim.win.__npc.list()[0].z,89);
    sim.camera.position.set(137,0,89);sim.frame();
    assert.equal(holder.position.x,137);assert.equal(holder.position.z,89);
    assert.equal(sim.calls.length,2);
    stand.stop();await sim.close();
});

test('先到近处但保留名册索引，换桌不重载，站姿直腿、坐姿 IK，离场逐个归还模型和共享贴图', async () => {
    const sim = setup();
    const stand = sim.mount(false);
    await sim.advance();
    assert.deepEqual(sim.calls, ['lauma', 'furina']);
    const timings = sim.win.__npc.perf().timings;
    assert.deepEqual(timings.map(row => row.id), sim.calls);
    assert.ok(timings.every(row => row.loadMs >= 0 && row.bakeMs >= 0 && row.waitMs >= 0 && row.warmMs >= 0));
    assert.deepEqual(sim.win.__npc.list().map(p => [p.id, p.x]), [['furina', -160], ['lauma', 4]]);
    const knee = host => {
        let bone;
        host.children[0].traverse(o => { if (o.userData.mmdBoneName === '左ひざ') bone = o; });
        return bone;
    };
    const bone = knee(stand.host);
    assert.equal(bone.quaternion.angleTo(new THREE.Quaternion()), 0);
    stand.stop();
    const feast = sim.mount(true, [{ x: 2, z: -6, yaw: 1 }, { x: 1, z: 0, yaw: -1 }]);
    await sim.advance();
    assert.equal(knee(feast.host), bone);
    assert.ok(bone.quaternion.angleTo(new THREE.Quaternion()) > .5);
    assert.equal(sim.win.__npc.rel('furina').x, 2);
    assert.equal(sim.calls.length, 2);
    assert.equal(sim.pipelines.length, 1);
    assert.equal(sim.released(), 0);
    feast.stop(); await sim.close();
    assert.deepEqual(sim.disposed.sort(), ['furina', 'lauma']);
    assert.equal(sim.released(), 1);
    assert.equal(sim.pipelines[0].size, 0);
    assert.equal(sim.win.__npc, undefined);
});

test('单人烘焙失败不会留下幽灵占位、损坏缓存或导致下一位互动坐标错位', async () => {
    const sim = setup({ fail: 'lauma' });
    const stand = sim.mount(false);
    await sim.advance();
    assert.equal(sim.win.__npc.errors().length, 1);
    assert.equal(stand.host.children.length, 1);
    assert.equal(sim.win.__npc.rel('furina').x, -160);
    assert.deepEqual(sim.disposed, ['lauma']);
    assert.equal(sim.pipelines[0].size, 1);
    stand.stop(); await sim.close();
    assert.equal(sim.released(), 1);
});

test('卸载后异步解码才返回：不再挂载，不再排队，仍然释放迟到资源', async () => {
    const { promise, resolve } = Promise.withResolvers();
    const sim = setup({ pause: promise });
    const stand = sim.mount(false);
    await sim.advance(() => sim.calls.length === 1);
    stand.stop(); await sim.close();
    resolve();
    await sim.advance(() => sim.disposed.length === 1);
    assert.equal(stand.host.children.length, 0);
    assert.equal(sim.calls.length, 1);
    assert.equal(sim.released(), 1);
});

test('站姿解码迟于换桌完成：迟到的旧副本不能删除同名新演员或释放它的贴图', async () => {
    const { promise, resolve } = Promise.withResolvers();
    const sim = setup({ pause: promise });
    const stand = sim.mount(false);
    await sim.advance(() => sim.calls.length === 1);
    stand.stop();
    const feast = sim.mount(true);
    await sim.advance();
    resolve();
    await sim.advance(() => sim.disposed.length === 1);
    assert.equal(sim.win.__npc.perf().pooled, 2);
    assert.equal(sim.win.__npc.count(), 2);
    assert.equal(sim.released(), 0);
    feast.stop(); await sim.close();
    assert.equal(sim.disposed.length, 3);
    assert.equal(sim.released(), 1);
});

test('14 人真实 PMX：导航角色先出，全员换桌不重载且重新站立不残留坐姿或悬浮偏移', async () => {
    const sim = setup({ n: 14, nav: { interactId: 'npc:paimon' } });
    const scatter = sim.roster.map((_, i) => ({ x: i * 11, yaw: i * .1, z: -4 }));
    const seats = sim.roster.map((_, i) => ({ x: (i - 7) * .65, yaw: i * .15, z: -5 }));
    const stand = sim.mount(false, scatter);
    await sim.advance(() => sim.win.__npc.count() === 1);
    assert.deepEqual(sim.win.__npc.perf().order, ['paimon']);
    assert.equal(sim.win.__npc.ready(), false);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.errors(), []);
    const first = sim.win.__npc.relAll();
    assert.equal(first.length, 14);
    const ids = sim.roster.map(entry => entry.id);
    assert.deepEqual(first.map(p => p.id), ids);
    assert.ok(sim.win.__npc.perf().active.length < first.length);
    const knees = host => host.children.map(holder => {
        let rotation;
        holder.traverse(o => { if (o.userData.mmdBoneName === '左ひざ') rotation = o.quaternion.clone(); });
        return rotation.angleTo(new THREE.Quaternion());
    });
    assert.ok(knees(stand.host).every(angle => angle === 0));
    stand.stop();
    const feast = sim.mount(true, seats);
    await sim.advance();
    assert.equal(sim.win.__npc.perf().reused, 14);
    assert.equal(sim.win.__npc.perf().active.length, 14);
    assert.deepEqual(sim.win.__npc.relAll().map(p => [p.id, p.x, p.z]), seats.map((p, i) => [ids[i], +p.x.toFixed(3), p.z]));
    assert.ok(knees(feast.host).every(angle => angle > .5));
    assert.ok(sim.win.__npc.rel('paimon').holderY > first.find(p => p.id === 'paimon').holderY);
    feast.stop();
    const reset = sim.mount(false, scatter);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.relAll(), first);
    assert.ok(knees(reset.host).every(angle => angle === 0));
    assert.equal(sim.calls.length, 14);
    reset.stop(); await sim.close();
    assert.deepEqual(sim.disposed.sort(), ids.sort());
    assert.equal(sim.released(), 1);
});

test('总回退开关恢复名册加载顺序、全员更新和分阶段释放重载', async () => {
    const sim = setup({ flags: { npcperf: 0 } });
    const stand = sim.mount(false);
    await sim.advance();
    assert.deepEqual(sim.calls, ['furina', 'lauma']);
    assert.equal(sim.win.__npc.perf().active.length, 2);
    stand.stop();
    assert.equal(sim.disposed.length, 2);
    const feast = sim.mount(true);
    await sim.advance();
    assert.equal(sim.win.__npc.perf().reused, 0);
    assert.equal(sim.calls.length, 4);
    assert.equal(sim.pipelines.length, 2);
    feast.stop(); await sim.close();
    assert.equal(sim.disposed.length, 4);
    assert.equal(sim.released(), 2);
});

test('远端真 LOD：投影/距离带滞回，替身单 mesh 在 scene 根、host 仍只放 holder，近景完整恢复', async () => {
    const sim = setup({ nav: { interactId: 'npc:furina' } });
    const stand = sim.mount(false);
    await sim.advance();
    const proxy = sim.scene.children.find(o => o.name === 'npc-lod-proxy');
    assert.ok(proxy, '替身场应挂在 scene 根（不能挂 host，否则探针 idx 错位）');
    assert.equal(stand.host.children.length, 2, 'host.children 必须仍只含 holder');
    const tierOf = (l, id) => l.items.find(i => i.id === id);
    const at = (x, z) => { sim.camera.position.set(x, 1.6, z); sim.frame(); return sim.win.__npc.lod(); };

    // 相机原点：lauma 4m 全模；furina 160m 但被导航焦点钉在 full
    let l = at(0, 0);
    assert.equal(l.enabled, true);
    assert.deepEqual(l.proxySlots, ['furina', 'lauma']);
    assert.equal(l.tiers.full, 2);
    assert.equal(tierOf(l, 'furina').tier, 'full');
    assert.equal(tierOf(l, 'lauma').tier, 'full');
    assert.equal(tierOf(l, 'lauma').visible, true);
    assert.equal(l.proxyVisible, 0);
    assert.equal(proxy.visible, false);
    assert.ok(l.proxyVertexCount > 100 && l.proxyVertexCount < 3000, `模板顶点数 ${l.proxyVertexCount}`);
    assert.equal(proxy.geometry.attributes.position.count, 2 * l.proxyVertexCount);
    assert.match(proxy.material.type, /MeshBasic/);
    assert.equal(proxy.material.vertexColors, true);

    // 26m（投影 ≈50px <64）：lauma → proxy（1 个合并 mesh / 1 draw）；焦点 furina 仍 full
    l = at(4, 25);
    assert.equal(tierOf(l, 'lauma').tier, 'proxy');
    assert.equal(tierOf(l, 'lauma').visible, false, 'proxy 档全模 holder 必须隐藏');
    assert.equal(tierOf(l, 'furina').tier, 'full');
    assert.equal(l.proxyVisible, 1);
    assert.equal(proxy.visible, true);
    const pos = proxy.geometry.attributes.position;
    // 可见 slot 的顶点不再是塌缩点：包围盒高度约等于角色身高
    let minY = Infinity, maxY = -Infinity;
    const laumaSlot = l.proxySlots.indexOf('lauma');
    for (let i = laumaSlot * l.proxyVertexCount; i < (laumaSlot + 1) * l.proxyVertexCount; i++) {
        minY = Math.min(minY, pos.getY(i)); maxY = Math.max(maxY, pos.getY(i));
    }
    assert.ok(maxY - minY > 0.5 && maxY - minY < 2.2, `替身人形高度 ${(maxY - minY).toFixed(3)}`);

    // 17m（投影 ≈77px <90 且 >12m）落在 64~90px / 12~16m 滞回带：仍 proxy，不来回翻档
    assert.equal(tierOf(at(4, 16), 'lauma').tier, 'proxy');
    // 11m：回 full（holder 重新可见、替身退场）
    l = at(4, 10);
    assert.equal(tierOf(l, 'lauma').tier, 'full');
    assert.equal(tierOf(l, 'lauma').visible, true);
    assert.equal(l.proxyVisible, 0);
    assert.equal(proxy.visible, false);

    // 91m：投影 ≈14px <16px 且距离 > 45m → hidden；焦点 furina 仍 full
    l = at(4, 90);
    assert.equal(tierOf(l, 'lauma').tier, 'hidden');
    assert.equal(tierOf(l, 'lauma').visible, false);
    assert.equal(tierOf(l, 'furina').tier, 'full');
    assert.equal(l.proxyVisible, 0);
    // 61m：落在 hidden 回差带（33 < d 且 16 ≤ px < 26）仍 hidden
    assert.equal(tierOf(at(4, 60), 'lauma').tier, 'hidden');
    // 31m（投影 ≈42px ≥26 且 ≤33m）：回到 proxy
    assert.equal(tierOf(at(4, 30), 'lauma').tier, 'proxy');
    stand.stop(); await sim.close();
    assert.equal(sim.scene.children.some(o => o.name === 'npc-lod-proxy'), false, '卸载后替身 mesh 必须移除并释放');
});

test('?npclod=0 完全回退原行为：不建替身、全部 holder 可见、不写 lod 档位', async () => {
    const sim = setup({ flags: { npclod: 0 }, nav: { interactId: 'npc:paimon' } });
    const stand = sim.mount(false);
    await sim.advance();
    sim.camera.position.set(0, 1.6, 0);
    sim.frame();
    const l = sim.win.__npc.lod();
    assert.equal(l.enabled, false);
    assert.equal(sim.scene.children.some(o => o.name === 'npc-lod-proxy'), false);
    assert.equal(l.proxySlots.length, 0);
    assert.equal(l.proxyVisible, 0);
    assert.ok(l.items.every(i => i.tier === 'full' && i.visible === true));
    assert.ok(stand.host.children.every(h => h.visible === true));
    stand.stop(); await sim.close();
});
