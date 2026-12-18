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
    return { mount, advance, win, calls, disposed, pipelines, roster: exports.NPC_ROSTER, released: () => released,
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

test('15 人真实 PMX：导航角色先出，全员换桌不重载且重新站立不残留坐姿或悬浮偏移', async () => {
    const sim = setup({ n: 15, nav: { interactId: 'npc:paimon' } });
    const scatter = sim.roster.map((_, i) => ({ x: i * 11, yaw: i * .1, z: -4 }));
    const seats = sim.roster.map((_, i) => ({ x: (i - 7) * .65, yaw: i * .15, z: -5 }));
    const stand = sim.mount(false, scatter);
    await sim.advance(() => sim.win.__npc.count() === 1);
    assert.deepEqual(sim.win.__npc.perf().order, ['paimon']);
    assert.equal(sim.win.__npc.ready(), false);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.errors(), []);
    const first = sim.win.__npc.relAll();
    assert.equal(first.length, 15);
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
    assert.equal(sim.win.__npc.perf().reused, 15);
    assert.equal(sim.win.__npc.perf().active.length, 15);
    assert.deepEqual(sim.win.__npc.relAll().map(p => [p.id, p.x, p.z]), seats.map((p, i) => [ids[i], +p.x.toFixed(3), p.z]));
    assert.ok(knees(feast.host).every(angle => angle > .5));
    assert.ok(sim.win.__npc.rel('paimon').holderY > first[14].holderY);
    feast.stop();
    const reset = sim.mount(false, scatter);
    await sim.advance();
    assert.deepEqual(sim.win.__npc.relAll(), first);
    assert.ok(knees(reset.host).every(angle => angle === 0));
    assert.equal(sim.calls.length, 15);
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
