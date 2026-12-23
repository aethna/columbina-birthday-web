import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';
import ts from 'typescript';
import * as THREE from 'three/webgpu';
import { ThreeMmdLoader, disposeMmdModel } from '@yohawing/three-mmd-loader';
import { createModelLoadOptions } from '@yohawing/three-mmd-loader/webgpu';
import * as streamMod from '../src/components/npc/NpcStream.ts';
import * as texturesMod from '../src/components/npc/NpcTextureAssets.ts';
import * as buffersMod from '../src/components/npc/MmdSkeletonBuffers.ts';
import * as boundsMod from '../src/components/columbina/MmdViewBounds.ts';
import * as alphaMod from '../src/components/npc/NpcAlpha.ts';
import * as lodMod from '../src/components/npc/NpcLod.ts';
import * as seatedLodMod from '../src/components/npc/SeatedLod.ts';
import * as seatTierMod from '../src/components/npc/seatTier.ts';
import * as seatWarmMod from '../src/components/npc/seatWarm.ts';

const SRC = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(SRC) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
const { nearestRegionCenter } = await import('../src/core/worldRegions.ts');
delete globalThis.window;
hooks.deregister();

const alphaJson = JSON.parse(readFileSync(new URL('../src/components/npc/npcAlpha.json', import.meta.url), 'utf8'));
const { outputText: crowdOutput } = ts.transpileModule(
    readFileSync(new URL('../src/components/npc/NpcCrowd.tsx', import.meta.url), 'utf8'),
    { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } },
);

function asset(path) { return readFileSync(new URL(`../public${path}`, import.meta.url)); }

// 只替换 DOM/R3F 生命周期、HTTP 及 GPU 边界；模型解码与 NpcCrowd 逻辑全部走真实实现。
function setupFeast({ n = 2 } = {}) {
    const calls = [], disposed = [], errors = [], pipelines = [], frames = new Map();
    let frameId = 0, effects = [], tick;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, .1, 300);
    camera.position.set(0, 1.6, 0);
    camera.updateMatrixWorld(true);
    const gameState = { phase: 'quest', dialog: null, delivered: [], feastLoad: { active: false } };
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
        '../../core/utils/query': { QNUM: (key, d) => key === 'npcn' ? n : d, QSTR: (_, d) => d ?? null },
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
    async function flush() { for (let i = 0; i < 4; i++) await turn(); }
    function pumpFrame() {
        const work = [...frames.values()];
        frames.clear();
        work.forEach(fn => fn());
    }
    async function advance(until = () => win.__npc?.ready()) {
        const deadline = performance.now() + 20000;
        while (!until() && performance.now() < deadline) {
            if (frames.size) await turn();
            else await new Promise(resolve => setTimeout(resolve, 1));
            pumpFrame();
            tick(state);
            scene.updateMatrixWorld();
        }
        assert.ok(until(), `NPC 未就绪: ${calls.length} 次加载，${frames.size} 帧等待，${errors}`);
    }
    return { mount, advance, flush, pumpFrame, frames, doc, win, calls, disposed, pipelines,
        released: () => released, scene, camera, gameState,
        async close() { cleanup.forEach(fn => fn?.()); await turn(); } };
}

const scatter14 = i => ({ x: i * 11, z: -4, yaw: i * .1 });
const seats14 = i => ({ x: (i - 7) * .65, z: -5, yaw: i * .15 });

test('宴会黑幕 active + 全员缓存：坐姿按帧分摊，首句先得一帧，单帧至多一名', async () => {
    const sim = setupFeast({ n: 14 });
    // 先站姿加载并驻留全部 14 个真实模型。
    const ids = Array.from({ length: 14 }, (_, i) => i);
    const scatterSpots = ids.map(scatter14);
    const seatSpots = ids.map(seats14);
    const stand = sim.mount(false, scatterSpots);
    await sim.advance();
    const idsByIdx = sim.win.__npc.relAll().map(p => p.id);
    assert.equal(sim.calls.length, 14, '站姿应加载 14 个模型');
    stand.stop();
    await sim.flush();

    // 真实进入宴会：黑幕 active，且所有模型已缓存。
    sim.gameState.feastLoad = { active: true };
    const feast = sim.mount(true, seatSpots);
    await sim.flush();
    assert.equal(sim.win.__npc.count(), 0, '黑幕下首个 NPC 之前必须让出一帧给首句');
    assert.equal(sim.win.__npc.ready(), false);
    assert.equal(sim.frames.size, 1, '应通过 waitForNpcFrame 排队等待下一帧');

    let prev = 0;
    for (let f = 1; f <= 13; f++) {
        assert.ok(sim.frames.size > 0, `第 ${f} 帧应有等待中的下一名 NPC`);
        sim.pumpFrame();
        await sim.flush();
        const now = sim.win.__npc.count();
        assert.ok(now - prev >= 1 && now - prev <= 1, `第 ${f} 帧应只新增 1 名，实际 ${now - prev}`);
        assert.equal(sim.win.__npc.ready(), false, '13 名时还不能就绪');
        assert.ok(sim.frames.size <= 1, '每帧只保留一个可取消的等待');
        prev = now;
    }
    assert.equal(prev, 13);
    assert.equal(sim.win.__npc.count(), 13);
    sim.pumpFrame();
    await sim.flush();
    assert.equal(sim.win.__npc.ready(), true);
    assert.equal(sim.win.__npc.count(), 14, 'NPC 数量保持 14');
    assert.equal(sim.win.__npc.perf().reused, 14, '全部缓存命中复用');
    assert.equal(sim.calls.length, 14, '不重新加载模型');
    assert.deepEqual(sim.win.__npc.errors(), []);
    assert.deepEqual(sim.win.__npc.list().map(p => [p.id, p.x, p.z]),
        seatSpots.map((p, i) => [idsByIdx[i], +p.x.toFixed(3), p.z]), '坐姿坐标保持原座位');
    feast.stop();
    await sim.close();
    assert.equal(sim.released(), 1);
});

test('非黑幕与缺 feastLoad 的旧场景：全员缓存坐姿仍整批复用就座，不额外等帧', async () => {
    const sim = setupFeast({ n: 2 });
    const scatterSpots = [scatter14(0), scatter14(1)];
    const seatSpots = [seats14(0), seats14(1)];
    const stand = sim.mount(false, scatterSpots);
    await sim.advance();
    assert.equal(sim.calls.length, 2);
    stand.stop();
    await sim.flush();

    const modes = [{ name: '黑幕未激活', value: { active: false } }, { name: '旧存档无 feastLoad', value: undefined }];
    for (const mode of modes) {
        if (mode.value === undefined) delete sim.gameState.feastLoad;
        else sim.gameState.feastLoad = mode.value;
        const feast = sim.mount(true, seatSpots);
        await sim.flush();
        assert.equal(sim.frames.size, 0, `${mode.name}: 不应请求动画帧`);
        assert.equal(sim.win.__npc.ready(), true, `${mode.name}: 应一次完成`);
        assert.equal(sim.win.__npc.count(), 2, `${mode.name}: NPC 数量不变`);
        assert.equal(sim.win.__npc.perf().reused, 2, `${mode.name}: 全部复用缓存`);
        assert.equal(sim.calls.length, 2, `${mode.name}: 不重新加载`);
        feast.stop();
        await sim.flush();
    }
    await sim.close();
});

test('黑幕分帧兼容隐藏页与卸载取消：隐藏时不排帧，恢复可见继续；卸载后不留下未就座演员', async () => {
    const sim = setupFeast({ n: 2 });
    const scatterSpots = [scatter14(0), scatter14(1)];
    const seatSpots = [seats14(0), seats14(1)];
    const stand = sim.mount(false, scatterSpots);
    await sim.advance();
    stand.stop();
    await sim.flush();

    sim.gameState.feastLoad = { active: true };
    sim.doc.hidden = true;
    const feast = sim.mount(true, seatSpots);
    await sim.flush();
    assert.equal(sim.frames.size, 0, '隐藏页不发动画帧请求');
    assert.equal(sim.win.__npc.count(), 0, '隐藏页不消耗就座队列');

    sim.doc.hidden = false;
    sim.doc.dispatchEvent(new Event('visibilitychange'));
    await sim.flush();
    assert.equal(sim.frames.size, 1, '恢复可见后继续排队下一帧');
    sim.pumpFrame();
    await sim.flush();
    assert.equal(sim.win.__npc.count(), 1, '恢复后先就座一名');

    // 卸载取消：abort 释放等待，迟到帧不得再挂载第二名。
    feast.stop();
    await sim.flush();
    for (let i = 0; i < 4; i++) {
        sim.pumpFrame();
        await sim.flush();
    }
    assert.equal(sim.win.__npc, undefined, '卸载后探针应清理');
    assert.equal(feast.host.children.length, 0, '卸载后不残留任何 holder');
    assert.equal(sim.disposed.length, 0, '驻留模型不因阶段取消被提前释放');
    await sim.close();
    assert.equal(sim.released(), 1);
});
