import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import 'leva';
import '@react-three/fiber';
import { Mesh, PerspectiveCamera, RedFormat, Scene, Vector3, WebGPURenderer } from 'three/webgpu';

// Only construct the real TSL graphs on CPU. Never initialize a canvas, device, or GPU queue.
const src = new URL('../src/', import.meta.url).href;
const pkg = new URL('../packages/', import.meta.url).href;
registerHooks({
    resolve(name, ctx, next) {
        if (!name.startsWith('.') || !(ctx.parentURL?.startsWith(src) || ctx.parentURL?.startsWith(pkg)))
            return next(name, ctx);
        const url = new URL(name, ctx.parentURL);
        if (!/\.\w+$/.test(url.pathname)) url.pathname += name.endsWith('/Banquet') ? '.tsx' : '.ts';
        url.search = new URL(ctx.parentURL).search;
        return next(url.href, ctx);
    },
    load(url, ctx, next) {
        if (!url.startsWith(src) || !new URL(url).pathname.endsWith('.tsx')) return next(url, ctx);
        const { outputText } = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
            compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
        });
        return { source: outputText, format: 'module', shortCircuit: true };
    },
});
globalThis.window = {location: {search: '?perf=1'}};

// Parse only the vertex output struct (inputs are also @location and must not be
// confused with interpolants). WebGPU guarantees 16 vertex output locations per
// stage; scene lighting/shadows add engine interpolants on top of these, so the
// grass material itself must stay well below the hard limit.
function assertVertexOutputs(shader, label) {
    const struct = shader.match(/struct VaryingsStruct \{([\s\S]*?)\};/);
    assert.ok(struct, `${label}: 缺少 VaryingsStruct`);
    const outputs = [...struct[1].matchAll(/@location\(\s*(\d+)\s*\)\s*(\w+)\s*:\s*([^,\n]+)/g)]
        .map(([, location, name, type]) => ({ location: Number(location), name, type: type.trim() }));
    assert.ok(outputs.length >= 6, `${label}: 顶点输出数量异常 ${outputs.length}`);
    const seen = new Set();
    for (const { location, name } of outputs) {
        assert.ok(Number.isInteger(location) && location >= 0 && location < 16,
            `${label}: 顶点输出 ${name} @location(${location}) 必须 <16（WebGPU 硬件上限）`);
        assert.ok(!seen.has(location), `${label}: 顶点输出 location ${location} 重复`);
        seen.add(location);
    }
    const max = Math.max(...seen);
    // Sanity check: after packing (blade vec4 + biome vec4) the CPU-built shader
    // peaks at location 11. Keep >=4 locations of headroom for real-device
    // lighting/shadow interpolants; the mobile log failed at nodeVarying16.
    assert.ok(max <= 12, `${label}: 最大顶点输出 location ${max} 过高，真实设备缺少内置 varying 余量`);
    return outputs;
}

for (const tier of ['balanced', 'low', 'high']) test(`${tier}: 实际 reset、裁剪提交与三档 WGSL 构图；静止也保留动态风`, async () => {
    const load = name => import(`${src}${name}.ts?${tier}`);
    const grass = name => load(`components/grass/${name}`);
    (await load('core/quality')).selectProfile(tier, 'auto');
    const { createGrassUniforms, syncKeepOutUniforms, updateGrassContact } = await grass('hooks/useGrassUniforms');
    const uniforms = createGrassUniforms();
    const { createGrassResources } = await grass('hooks/useGrassCompute');
    const { createBladeGeometry } = await grass('core/grassGeometry');
    const { createGrassMaterial } = await grass('core/grassMaterial');
    const { uTime, uSkyBlend, uVacuumNight, uSunDir } = await load('core/shaders/uniforms');
    const r = new WebGPURenderer({canvas: {width: 4, height: 4}});
    r.hasFeature = () => false;
    const camera = new PerspectiveCamera(60, 1.78, .1, 200);
    camera.position.set(0, 2, 0);
    const scene = new Scene();
    function build(node) {
        const b = r.backend.createNodeBuilder(node, r);
        b.camera = camera;
        b.scene = scene;
        b.lightsNode = r.lighting.createNode([]);
        b.build();
        return b;
    }
    const calls = [];
    r.compute = (node, size) => calls.push({node, size});
    const resources = createGrassResources(uniforms);
    try {
        const tick = v => resources.tick(r, v, camera);
        tick(false);
        assert.equal(calls.length, 0);
        tick(true);
        assert.equal(calls.length, 2);
        assert.equal(window.__grassPerf().tier, tier);
        const [x, y, z] = calls[1].size;
        assert.equal(z, 1);
        assert.equal(window.__grassPerf().candidates, x * y * 64);
        assert.ok(x * y * 64 < window.__grassPerf().capacity);
        const [,, groups, rows]=window.__grassPerf().rectangle;
        assert.ok(x*y*64 < groups*64*rows*.65,`${tier} 仍按完整视锥矩形派发`);
        const { middle, detail }=window.__grassPerf();
        assert.ok(middle>0 && detail>0 && Math.ceil((middle+detail)/64)===x);
        uTime.value += .2;
        tick(true);
        const n = tier === 'high' ? 4 : 2;
        assert.equal(calls.length, n);
        if (tier !== 'high') assert.equal(window.__grassPerf().middle + window.__grassPerf().detail,0,'复用帧不能把上一帧的计算算进去');
        syncKeepOutUniforms();
        tick(true);
        assert.equal(calls.length, n + 2);
        const player = {userData: {locomotion: {contact: true, airWeight: 0, mode: 'ground'}}};
        const contact = () => uniforms.compute.uContact.value;
        assert.equal(contact(), 0);
        updateGrassContact(uniforms.compute, player);
        assert.equal(contact(), 1);
        tick(true);
        assert.equal(calls.length, n + 4);
        player.userData.locomotion = {contact: false, airWeight: 1, mode: 'glide'};
        updateGrassContact(uniforms.compute, player);
        assert.equal(contact(), 0);
        tick(true);
        assert.equal(calls.length, n + 6);
        player.userData.locomotion = {contact: true, mode: 'swim'};
        updateGrassContact(uniforms.compute, player);
        assert.equal(contact(), 0);
        player.userData.locomotion.mode = 'wade';
        updateGrassContact(uniforms.compute, player);
        assert.equal(contact(), 1);
        updateGrassContact(uniforms.compute, undefined);
        assert.equal(contact(), 0);
        tick(false);
        assert.equal(calls.length, n + 6);
        assert.equal(window.__grassPerf().candidates, 0);
        assert.equal(window.__grassPerf().middle + window.__grassPerf().detail,0,'关草帧不派发任何层');
        const reset = build(calls[0].node), main = build(calls[1].node);
        assert.equal(reset.computeShader.match(/atomicStore\(/g)?.length, 3);
        assert.equal(main.computeShader.match(/atomicAdd\(/g)?.length, 3);
        // 各档和地形共用山脊与海岸高度图；只有平衡/轻量再采会场净空图。
        const {rangeTexture,mineralTexture}=await load('core/shaders/worldHeight');
        const {coastField}=await load('core/world/coasts');
        assert.ok(main.computeShader.includes('textureSampleLevel'));
        const textures=new Set(main.uniforms.compute.map(u=>u.node.value).filter(t=>t?.isTexture));
        assert.ok(textures.delete(rangeTexture));
        assert.ok(textures.delete(mineralTexture),'南坡长草带与岩面同图');
        assert.ok(textures.delete([...textures].find(t=>t.image?.data===coastField)), '海岸高度和碰撞必须同源');
        assert.equal(main.uniforms.compute.some(u=>u.node===uniforms.compute.uClearanceMap),tier!=='high');
        if(tier!=='high') assert.ok(textures.delete([...textures].find(t=>t.isDataTexture && t.format===RedFormat)), '会场净空遮罩');
        assert.equal(textures.size,0,'不应引入多余计算纹理');
        assert.equal(main.uniforms.compute.some(u => u.node === uTime), tier === 'high');
        assert.ok(main.uniforms.compute.some(u => u.node === uniforms.compute.uContact));
        for (const lod of resources.lodBuffers) {
            const geo = createBladeGeometry(lod.segments, lod.cluster);
            const { material } = createGrassMaterial(resources.grassData, lod.indices, uniforms.material, lod.cluster);
            const b = build(new Mesh(geo, material));
            assertVertexOutputs(b.vertexShader, `${tier}/lod${lod.segments}`);
            assert.ok(b.uniforms.vertex.some(u => u.node === uTime));
            assert.ok(b.uniforms.vertex.some(u => u.node.value === mineralTexture),'草尖跟随草坡色带');
            assert.ok(b.uniforms.vertex.some(u => u.node === uSunDir),'每一档都应随太阳方向改变地块明暗');
            assert.ok(b.uniforms.vertex.some(u => u.node === uniforms.material.uFootprint), '草叶要能响应实际落点');
            assert.ok(b.uniforms.fragment.some(u => u.node === uSkyBlend) && b.uniforms.fragment.some(u => u.node === uVacuumNight),
                '草的夜间补光要跟随昼夜与月面分区，不能常亮');
            assert.equal(b.vertexShader.includes('fan : f32'), lod.cluster);
            assert.ok(b.fragmentShader.length > 100);
            geo.dispose();
            material.dispose();
        }
    } finally {
        resources.dispose();
        assert.equal(window.__grassPerf, undefined);
    }
});

test('真实任务阶段只在可见目标下压草，拾取及 NPC 换桌后刷新遮罩', async () => {
    const load = name => import(`${src}${name}.ts?footprints`);
    const { venueClearance } = await load('components/grass/core/venueClearance');
    const { useGameStore2: game } = await load('core/game/questStore');
    const { setNpcMarks } = await load('ui/npcMapState');
    const { DESK_XZ, MAILBOX_XZ, BANQUET_XZ, pointXZ } = await load('core/game/layout');
    const [item] = pointXZ('firewood');
    const field = venueClearance();
    const origin = new Vector3(), map = new Vector3();
    const tick = () => field.update(origin, map);
    const height = ([x, z]) => {
        const {data, width, height} = field.texture.image;
        const i = Math.floor((x - map.x) * map.z * width);
        const j = Math.floor((z - map.y) * map.z * height);
        return data[i + j * width];
    };
    try {
        tick();
        assert.ok(height(DESK_XZ) < 128);
        origin.set(768,0,-544);
        tick();
        assert.ok(height([DESK_XZ[0]+768,DESK_XZ[1]-544])<128,'副本桌脚不应长高草');
        origin.set(0,0,0);
        tick();
        assert.equal(height(MAILBOX_XZ), 255);
        assert.equal(height(BANQUET_XZ), 255);
        assert.equal(height(item), 255);
        const repeated=tick();
        assert.equal(tick(), repeated);
        game.setState({phase: 'quest', lettersSent: true});
        assert.ok(tick() > repeated);
        assert.ok(height(MAILBOX_XZ) < 128);
        assert.ok(height(item) < 128);
        assert.equal(height(BANQUET_XZ), 255);
        setNpcMarks('stand', [{id: 'npc', name: 'npc', x: 12, z: 5}]);
        tick();
        assert.ok(height([12,5]) < 128);
        game.setState({picked: {'firewood:0': true}});
        tick();
        assert.equal(height(item), 255);
        setNpcMarks('seat', [{id: 'npc', name: 'npc', x: 2.8, z: -6.61}]);
        game.setState({phase: 'feast'});
        tick();
        assert.equal(height([12,5]), 255);
        assert.ok(height(BANQUET_XZ) > 0 && height(BANQUET_XZ) < 128);
        assert.ok(height([2.8,-6.61]) < 128);
        // 宴会周边压草：内圈（椅脚/椅背）约 10%，外圈 2.25 m 软坡，5.6 m 外恢复原高。
        const at = (r) => height([r, -6.61]);
        assert.ok(at(2.82) <= 40 && at(3.3) <= 40, `椅脚/椅背草高 ${at(2.82)}/${at(3.3)}`);
        assert.ok(at(4.5) > at(3.3) && at(4.5) < 200, `软坡中段 ${at(4.5)}`);
        assert.equal(at(5.8), 255, '宴会压草外圈之外应恢复原高');
    } finally {
        field.texture.dispose();
    }
});
