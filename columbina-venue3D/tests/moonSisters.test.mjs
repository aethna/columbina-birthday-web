import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import * as THREE from 'three/webgpu';

const moduleUrl = new URL('../src/components/rail/moonSisters.ts', import.meta.url);
const sisters = [
    { name: '卡侬', key: 'kanon', file: '卡侬.pmx', hair: 'Hair.png', skinTexture: true },
    { name: '艾莉亚', key: 'aliya', file: '艾莉亚.pmx', hair: 'hair.png', skinTexture: false },
    { name: '桑娜妲', key: 'sannada', file: '桑娜妲.pmx', hair: 'Hair.png', skinTexture: true },
];

function harness({ failName, failAttachName, largeSkeleton, dressAlpha } = {}) {
    const calls = { loaded: [], attached: [], detached: [], disposed: [], render: [], pipelineDisposed: 0 };
    const actors = new Map();
    class Loader {
        async loadAnimation(bytes) {
            assert.ok(bytes instanceof Uint8Array);
            return { animation: { metadata: { maxFrame: 30 }, boneTracks: {} } };
        }
        async loadModel(url, options) {
            const sister = sisters.find(({ file }) => url.endsWith(file));
            assert.ok(sister, `unexpected PMX URL: ${url}`);
            calls.loaded.push(sister.name);
            if (sister.name === failName) throw new Error('synthetic PMX failure');
            const root = new THREE.Group();
            const geometry = new THREE.BoxGeometry(1, 20, 1);
            const mesh = largeSkeleton ? new THREE.SkinnedMesh(geometry,new THREE.MeshBasicMaterial()) : new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
            if (dressAlpha) {
                const atlas = new THREE.Texture();
                atlas.userData.moonSistersMeanAlpha = dressAlpha[sister.key];
                mesh.material = ['服', '裙', '肌'].map(name => {
                    const m = new THREE.MeshBasicMaterial({map:atlas});
                    m.userData.mmdMaterial = {name, sphereMode:'add', transparencyMode:'opaque'};
                    return m;
                });
            }
            const leg = new THREE.Bone(); leg.name = '左足'; leg.userData.mmdBoneName = '左足';
            const torso = new THREE.Bone(); torso.name = '上半身'; torso.userData.mmdBoneName = '上半身';
            root.add(mesh, leg, torso);
            if(largeSkeleton){
                const count=geometry.attributes.position.count;
                geometry.setAttribute('skinIndex',new THREE.Uint16BufferAttribute(Array(count).fill([1,0,0,0]).flat(),4));
                geometry.setAttribute('skinWeight',new THREE.Float32BufferAttribute(Array(count).fill([1,0,0,0]).flat(),4));
                mesh.bind(new THREE.Skeleton([leg,torso,...Array.from({length:1269},()=>new THREE.Bone())]));
            }
            const model = {
                root, mesh: largeSkeleton?mesh:Object.assign(mesh, { skeleton: { bones: [leg, torso], update() {} } }),
                setAnimation() {},
                update() {
                    leg.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.4);
                    torso.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.2);
                    root.updateMatrixWorld(true);
                },
            };
            actors.set(sister.name, { model, leg, torso, options });
            return model;
        }
    }
    const pipeline = {
        createModelLoadOptions: () => ({}),
        attach(model, options) {
            calls.attached.push(model); assert.ok(options.light);
            // pipeline.js swaps CPU positions for an initially empty sparse GPU output.
            if (largeSkeleton && options.sparseMorphs !== false) {
                const geom=model.mesh.geometry;
                geom.setAttribute('position',new THREE.Float32BufferAttribute(new Float32Array(geom.attributes.position.count*3),3));
            }
            const [name] = [...actors.entries()].find(([, actor]) => actor.model === model) ?? [];
            if (name === failAttachName) throw new Error('synthetic pipeline attach failure');
            return true;
        },
        detach(model) { calls.detached.push(model); },
        prepareRender(scene) { calls.render.push(scene); },
        dispose() { calls.pipelineDisposed++; },
    };
    const imports = {
        'three/webgpu': THREE,
        '@yohawing/three-mmd-loader': {
            ThreeMmdLoader: Loader,
            disposeMmdModel(model) { calls.disposed.push(model); model.root.removeFromParent(); },
        },
        '@yohawing/three-mmd-loader/webgpu': {
            createMmdTslPipeline: async renderer => {
                assert.equal(renderer, fakeRenderer);
                return pipeline;
            },
        },
    };
    const fakeRenderer = { isWebGPURenderer: true, backend: { isWebGPUBackend: true } };
    const { outputText } = ts.transpileModule(readFileSync(moduleUrl, 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    const require = createRequire(import.meta.url);
    new Function('require', 'exports', outputText)(id => imports[id] ?? require(id), exports);
    return { api: exports, calls, actors, pipeline, renderer: fakeRenderer };
}

async function withMotionFetch(fn) {
    const before = globalThis.fetch;
    globalThis.fetch = async url => {
        assert.match(String(url), /05_standard_loop\.vmd$/);
        return new Response(new Uint8Array([1, 2, 3]));
    };
    try { return await fn(); }
    finally { globalThis.fetch = before; }
}

test('includes each original model, referenced texture, and its readme attribution locally', () => {
    for (const { key, file, name, hair, skinTexture } of sisters) {
        const dir = new URL(`../public/moon-sisters/${key}/`, import.meta.url);
        assert.ok(existsSync(new URL(file, dir)), `${name} PMX missing`);
        assert.ok(existsSync(new URL('读我.txt', dir)), `${name} attribution missing`);
        const readme = readFileSync(new URL('读我.txt', dir), 'utf8');
        assert.match(readme, /miHoYo\/玉花了了/);
        assert.match(readme, /禁止各种形式的二配/);
        assert.ok(existsSync(new URL('Toon.png', dir)));
        assert.ok(existsSync(new URL('skin.png', dir)));
        assert.ok(existsSync(new URL(hair, dir)));
        assert.ok(existsSync(new URL('textures/服.png', dir)));
        if (skinTexture) assert.ok(existsSync(new URL('textures/肌.png', dir)));
        assert.ok(existsSync(new URL('textures/面.png', dir)));
        assert.ok(existsSync(new URL('textures/髪.png', dir)));
        assert.ok(existsSync(new URL('textures/髪+.png', dir)));
    }
});

test('loads and positions each sister facing local +Z, bakes a static standing pose, and releases all resources', async () => {
    await withMotionFetch(async () => {
        const sim = harness();
        const spots = sisters.map(({ name }, i) => ({ name, x: i * 3 - 3, z: 7 + i }));
        const { root, dispose, prepareRender } = await sim.api.loadMoonSisters(sim.renderer, spots);
        assert.equal(root.position.y, 0);
        assert.deepEqual(root.children.map(child => child.name), sisters.map(s => s.name));
        for (let i = 0; i < sisters.length; i++) {
            const { name } = sisters[i];
            const holder = root.getObjectByName(name);
            const { model, leg, torso } = sim.actors.get(name);
            assert.ok(holder);
            assert.equal(holder.position.x, spots[i].x);
            assert.equal(holder.position.y, 0);
            assert.equal(holder.position.z, spots[i].z);
            assert.equal(holder.rotation.y, 0, 'zero yaw faces local +Z');
            assert.equal(model.root.position.y, 10 * 1.62 / 20.52, 'feet are grounded after scale');
            assert.ok(leg.quaternion.angleTo(new THREE.Quaternion()) < 1e-6, 'leg chain reset to standing bind pose');
            assert.ok(torso.quaternion.angleTo(new THREE.Quaternion()) > 0.1, 'reference motion baked into torso');
        }
        const scene = new THREE.Scene();
        prepareRender(scene);
        assert.deepEqual(sim.calls.render, [scene]);
        dispose(); dispose();
        assert.equal(sim.calls.detached.length, 3);
        assert.equal(sim.calls.disposed.length, 3);
        assert.equal(sim.calls.pipelineDisposed, 1);
    });
});

test('1271 骨站姿保留顶点变换、法线和材质，不向 WebGPU 提交超过 64 KiB 的骨矩阵',async()=>{
    await withMotionFetch(async()=>{
        const sim=harness({largeSkeleton:true});
        const loaded=await sim.api.loadMoonSisters(sim.renderer,[{name:'卡侬',x:0,z:0}]);
        const visible=[];loaded.root.traverseVisible(o=>{if(o.isMesh)visible.push(o)});
        assert.equal(visible.length,1);
        const shown=visible[0],source=sim.actors.get('卡侬').model.mesh;
        assert.ok(!shown.isSkinnedMesh || shown.skeleton.bones.length*64<=65536,'站姿不应继续上传 81344 字节的骨矩阵');
        const vector=(mesh,attr)=>new THREE.Vector3().fromBufferAttribute(mesh.geometry.attributes[attr],0);
        for(const attr of ['position','normal']){
            const expected=vector({geometry:new THREE.BoxGeometry(1,20,1)},attr).applyAxisAngle(new THREE.Vector3(0,0,1),.2);
            assert.ok(vector(shown,attr).distanceTo(expected)<1e-5,attr);
        }
        assert.equal(shown.material,source.material);
        loaded.dispose();
    });
});

test('三套服装图集均值虽高，衣裙透明孔不写深度，实体布料与内层仍不透明',async()=>{
    await withMotionFetch(async()=>{
        const sim=harness({dressAlpha:{kanon:216,aliya:232,sannada:202}});
        const group=await sim.api.loadMoonSisters(sim.renderer,sisters.map(({name},i)=>({name,x:i,z:0})));
        assert.equal(group.root.children.length,3);
        for(const holder of group.root.children){
            const [coat,skirt,skin]=holder.children[0].children[0].material;
            for(const m of [coat,skirt]){
                assert.ok(m.alphaTest>0 && m.alphaTest<1,`${holder.name} ${m.userData.mmdMaterial.name} 未裁切透明孔`);
                assert.equal(m.transparent,false);
                assert.equal(m.depthWrite,true);
                assert.equal(m.blending,THREE.NormalBlending);
            }
            assert.equal(skin.alphaTest,0,'共用图集的肌肤不应被修改');
        }
        group.dispose();
    });
});

test('one missing model is skipped without shifting the remaining named spots', async () => {
    await withMotionFetch(async () => {
        const sim = harness({ failName: '艾莉亚' });
        const spots = sisters.map(({ name }, i) => ({ name, x: 20 + i, z: -i }));
        const loaded = await sim.api.loadMoonSisters(sim.renderer, spots);
        assert.deepEqual(loaded.root.children.map(child => child.name), ['卡侬', '桑娜妲']);
        assert.equal(loaded.root.getObjectByName('桑娜妲').position.x, 22);
        assert.equal(loaded.root.getObjectByName('桑娜妲').position.z, -2);
        loaded.dispose();
        assert.equal(sim.calls.disposed.length, 2);
        assert.equal(sim.calls.pipelineDisposed, 1);
    });
});

test('a rejected pipeline attachment is detached and disposed without blocking later sisters', async () => {
    await withMotionFetch(async () => {
        const sim = harness({ failAttachName: '艾莉亚' });
        const spots = sisters.map(({ name }, i) => ({ name, x: i, z: -i }));
        const loaded = await sim.api.loadMoonSisters(sim.renderer, spots);
        assert.deepEqual(loaded.root.children.map(child => child.name), ['卡侬', '桑娜妲']);
        assert.equal(sim.calls.detached.length, 1);
        assert.equal(sim.calls.disposed.length, 1);
        loaded.dispose();
        assert.equal(sim.calls.disposed.length, 3);
        assert.equal(sim.calls.pipelineDisposed, 1);
    });
});
