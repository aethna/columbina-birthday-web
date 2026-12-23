import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three/webgpu';
import { applyThreeMmdMaterialTextures, createThreeMmdMaterials } from '@yohawing/three-mmd-loader';
import * as alpha from '../src/components/npc/NpcAlpha.ts';

const module = () => import('../src/components/npc/NpcTextureAssets.ts');
const manifest = () => JSON.parse(readFileSync(new URL('../src/components/npc/npcTextures.json', import.meta.url)));
const path = '/models/lyney/tex/颜.png';
const url = `https://stage.test${encodeURI(path)}`;
const index = { [path]: '/npc-textures/a.ktx2' };
function mock({ fail = false, bc = true, maxSize = 2048 } = {}) {
    const calls = [];
    const original = new THREE.Texture({ width: 2048, height: 2048 });
    const params = {
        maxSize, assets: index, renderer: { hasFeature: k => bc && k === 'texture-compression-bc' },
        image: { load(src, done) { calls.push(src); done(original); return original; } },
        basis: () => ({ async loadAsync(src) {
            calls.push(src);
            if (fail) throw Error('bad KTX');
            const mips = Array.from({ length: 12 }, (_, i) => {
                const side = 2048 >> i;
                return { width: side, height: side, data: new Uint8Array(Math.ceil(side / 4) ** 2 * 16) };
            });
            return new THREE.CompressedTexture(mips, 2048, 2048, THREE.RGBA_BPTC_Format);
        } }),
    };
    return { calls, original, params };
}
const load = (loader, src = url) => new Promise((resolve, reject) => loader.load(src, resolve, undefined, reject));

test('只替换清单内的原图；高档、无硬件支持、带透明度的原图和转码失败均保留原链路', async () => {
    const { createNpcTextureLoader } = await module();
    for (const opts of [{maxSize:4096}, {bc:false}, {fail:true}, {src:'/models/lyney/tex/spa_h.png'}]) {
        const { params, original, calls } = mock(opts);
        const src = opts.src ?? url;
        assert.equal(await load(createNpcTextureLoader(params), src), original);
        assert.deepEqual(calls, opts.fail ? [index[path], src] : [src]);
        assert.deepEqual(original.userData, {});
    }
});

test('保留 2K 主图和完整 mip，低档直接使用 1K 及以下数据，不再生成 canvas', async () => {
    const { createNpcTextureLoader } = await module();
    for (const maxSize of [2048, 1024]) {
        const { params, calls } = mock({maxSize});
        const { promise, resolve, reject } = Promise.withResolvers();
        const pending = createNpcTextureLoader(params).load(url, resolve, undefined, reject);
        const texture = await promise;
        assert.equal(pending === texture, true, '与 ThreeMmdTextureLoader 同步返回的纹理一致');
        assert.deepEqual(calls, [index[path]]);
        assert.equal(texture.image.width, maxSize);
        assert.equal(texture.mipmaps[0].width, maxSize);
        assert.equal(texture.mipmaps.at(-1).width, 1);
        assert.equal(texture.userData.mmdTextureAlphaMode, 'opaque');
        assert.equal(texture.userData.npcMeanAlpha, 255, '不把派蒙等 ADD 主材质误转成加算层');
        assert.equal(texture.generateMipmaps, false);
    }
});

test('静态 NPC 压缩图只在实际上传后放开 CPU 数据，保留尺寸和同一纹理供宴会复用', async () => {
    const { createNpcTextureLoader } = await module();
    const { params } = mock();
    const tex = await load(createNpcTextureLoader(params));
    const size = () => tex.mipmaps.reduce((total, level) => total + level.data.byteLength, 0);
    assert.equal(size(), 5592432);
    const version = tex.version;
    let disposed = false;
    tex.addEventListener('dispose', () => { disposed = true; });
    tex.source.dataReady = false;
    tex.onUpdate?.(tex);
    assert.equal(size(), 5592432, '没有上传数据时不能释放');
    tex.source.dataReady = true;
    tex.onUpdate?.(tex);
    assert.equal(size(), 0);
    assert.equal(tex.version, version);
    assert.equal(disposed, false);
    assert.equal(tex.image.width, 2048);
    assert.equal(tex.minFilter, THREE.LinearMipmapLinearFilter);
});

test('实走 MMD 邻接路径、相同材质缓存与 sRGB/翻转配置，不重复解码', async () => {
    const { createNpcTextureLoader } = await module();
    const { params, calls } = mock();
    const mat = {name:'head',englishName:'head',texturePath:'tex\\颜.png',toonTexturePath:'',sphereTexturePath:'',sphereMode:'none',flags:{},diffuse:[1,1,1,1],specular:[0,0,0],ambient:[0,0,0],edgeColor:[0,0,0,1]};
    const defs = [mat, {...mat, name:'head2'}], materials = createThreeMmdMaterials(defs);
    const diagnostics = await applyThreeMmdMaterialTextures(materials, defs, {modelUrl:'https://stage.test/models/lyney/main.pmx',textureCache:new Map(),textureLoader:createNpcTextureLoader(params)});
    assert.deepEqual(diagnostics, []);
    assert.deepEqual(calls, [index[path]]);
    assert.equal(materials[0].map, materials[1].map);
    assert.equal(materials[0].map.colorSpace, THREE.SRGBColorSpace);
    assert.equal(materials[0].map.flipY, false);
});

test('14 人不透明贴图具备原件与完整 2K KTX2；加算、透明蒙版、渐变不截取', () => {
    const entries = Object.entries(manifest());
    assert.equal(new Set(entries.map(([url]) => url.split('/')[2])).size, 14);
    assert.equal(entries.some(([src]) => /neuvillette|那维莱特/.test(src)), false);
    for (const [src, dst] of entries) {
        assert.doesNotMatch(src, /(?:spa?_?h?|肌|表情|脸红|toon)\./i);
        assert.ok(readFileSync(new URL('../public'+src, import.meta.url)).length);
        const bytes = readFileSync(new URL('../public'+dst, import.meta.url));
        assert.equal(bytes.toString('hex',0,12), 'ab4b5458203230bb0d0a1a0a');
        assert.deepEqual([20,24,40,44].map(x=>bytes.readUInt32LE(x)), [2048,2048,12,2]);
        for (let i = 0; i < 12; i++) {
            const p = 80 + i * 24;
            assert.ok(bytes.readBigUInt64LE(p) + bytes.readBigUInt64LE(p+8) <= BigInt(bytes.length));
            assert.equal(Number(bytes.readBigUInt64LE(p+16)), Math.ceil((2048>>i)/4)**2 * 16);
        }
    }
});

test('离线 alpha 元数据覆盖清单全部原图与 14 位角色；KTX2 经清单反查、URL/编码/查询串均可归一', () => {
    const alphaJson = JSON.parse(readFileSync(new URL('../src/components/npc/npcAlpha.json', import.meta.url), 'utf8'));
    const entries = Object.entries(manifest());
    for (const [src] of entries) {
        assert.equal(typeof alphaJson.alpha[src], 'number', `${src} 缺离线 alpha`);
        assert.ok(Number.isFinite(alphaJson.alpha[src]) && alphaJson.alpha[src] >= 0 && alphaJson.alpha[src] <= 255);
    }
    const ids = ['furina', 'lauma', 'lyney', 'lynette', 'naifuer', 'lumine', 'sandrone', 'ineffa',
        'arlecchino', 'aino', 'flins', 'freminet', 'aether', 'paimon'];
    assert.deepEqual(Object.keys(alphaJson.palettes).sort(), [...ids].sort());
    assert.equal(Object.keys(alphaJson.palettes).includes('neuvillette'), false);
    for (const id of ids) {
        const p = alphaJson.palettes[id];
        assert.ok(Array.isArray(p.hair) && p.hair.length === 3);
        assert.ok(Array.isArray(p.outfit) && p.outfit.length === 3);
        for (const c of [...p.hair, ...p.outfit, ...(p.skin ?? [])]) {
            assert.ok(Number.isFinite(c) && c >= 0 && c <= 1);
        }
    }
    const ktxToSrc = alpha.createNpcKtxReverse(manifest());
    const lookup = alpha.createNpcAlphaLookup(alphaJson.alpha, ktxToSrc);
    const ktx = manifest()[path];
    const expect = alphaJson.alpha[path];
    // 原图 URL：带域名、百分号编码、查询串
    assert.equal(lookup({ image: { currentSrc: url } }), expect);
    assert.equal(lookup({ image: { src: `${url}?v=2#frag` } }), expect);
    assert.equal(lookup({ source: { data: { src: encodeURI(path) } } }), expect);
    // KTX2：反查回原图
    assert.equal(lookup({ name: ktx }), expect);
    assert.equal(lookup({ userData: { mmdTexturePath: `https://cdn.test${ktx}?x=1` } }), expect);
    // Windows 反斜杠写法与 /models 前缀
    assert.equal(lookup({ name: 'C:\\assets\\models\\lyney\\tex\\颜.png' }), expect);
    assert.equal(lookup({ name: 'models/lyney/tex/颜.png' }), expect);
    // 显式标记优先（压缩块直接写 255，不依赖路径）
    assert.equal(lookup({ name: '/npc-textures/unknown.ktx2', userData: { npcMeanAlpha: 255 } }), 255);
    // 查不到返回 undefined，交给 canvas 回退（不猜数值）
    assert.equal(lookup({ name: '/npc-textures/none.ktx2' }), undefined);
    assert.equal(lookup({ image: { src: 'https://stage.test/unknown.png' } }), undefined);
    assert.equal(lookup(null), undefined);
    // 路径归一器把反斜杠、域名、编码都折回清单 key
    assert.equal(alpha.npcTexturePath('https://stage.test' + encodeURI(path) + '?v=1'), path);
    assert.equal(alpha.npcTexturePath(ktx), ktx);
});
