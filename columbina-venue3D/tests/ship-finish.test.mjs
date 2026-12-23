import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import * as T from 'three/webgpu';
import { lights } from 'three/tsl';

// 翼船材质收尾（V12 月坑中心白色翼船）纯 node 定向回归：
// - 原色遮罩不把冷白瓷面当成宝石/金边；
// - 近/远两档复用原 map/normal/AO 引用，保留标准 map×color 受光管线与几何；
// - 发光收尾只多读一次原色 map（无新纹理绑定/uniform/time），零新增绘制；
// - WingShipApi 两档都走同一收尾，没有新增 GLB/贴图请求。
const srcUrl = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(srcUrl) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
        return next(id, ctx);
    },
});

const { finishShipMaterial, classifyShipBase } = await import('../src/components/world/shipFinish.ts');

function dataTexture(value = 255) {
    const data = new Uint8Array(2 * 2 * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = value; data[i + 1] = value; data[i + 2] = value; data[i + 3] = 255;
    }
    const tex = new T.DataTexture(data, 2, 2);
    tex.colorSpace = T.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

function buildFragment(material) {
    const mesh = new T.Mesh(new T.PlaneGeometry(1, 1, 1, 1), material);
    const renderer = new T.WebGPURenderer({ canvas: { width: 1, height: 1 } });
    renderer.hasFeature = () => false;
    const builder = renderer.backend.createNodeBuilder(mesh, renderer);
    builder.scene = new T.Scene();
    builder.camera = new T.PerspectiveCamera();
    builder.context.material = material;
    builder.lightsNode = lights([new T.DirectionalLight()]);
    builder.build();
    return builder;
}

const textureReads = (shader, bindingName) => shader.split(`textureLoad( ${bindingName},`).length - 1;

test('原色遮罩：只有青蓝与暖金被识别，冷白瓷面/暗部不被污染', () => {
    const coolWhite = classifyShipBase(0.70, 0.75, 0.84);
    assert.ok(coolWhite.gem < 0.001, `冷白瓷面 gem=${coolWhite.gem}`);
    assert.ok(coolWhite.gold < 0.001, `冷白瓷面 gold=${coolWhite.gold}`);
    assert.ok(coolWhite.porcelain > 0.99, `冷白瓷面 porcelain=${coolWhite.porcelain}`);

    const neutralWhite = classifyShipBase(0.87, 0.89, 0.88);
    assert.ok(neutralWhite.gem < 0.001 && neutralWhite.gold < 0.001 && neutralWhite.porcelain > 0.99);

    const cyan = classifyShipBase(0.0, 0.48, 0.77);
    assert.ok(cyan.gem > 0.99 && cyan.gold < 0.001 && cyan.porcelain < 0.001);
    const cyanShadow = classifyShipBase(0.0, 0.12, 0.26);
    assert.ok(cyanShadow.gem > 0.5, `青蓝阴影仍需可辨 gem=${cyanShadow.gem}`);

    const gold = classifyShipBase(0.76, 0.60, 0.38);
    assert.ok(gold.gold > 0.99 && gold.gem < 0.001 && gold.porcelain < 0.001);
    const goldHighlight = classifyShipBase(0.80, 0.73, 0.52);
    assert.ok(goldHighlight.gold > 0.99);

    const dark = classifyShipBase(0.02, 0.02, 0.03);
    assert.ok(dark.gem < 0.001 && dark.gold < 0.001 && dark.porcelain < 0.001);
});

test('近/远两档：复用原 map/normal/AO 引用，保留受光管线与几何，不改常量粗糙/金属度', () => {
    const geometry = new T.PlaneGeometry(1, 1, 1, 1);
    const posBefore = Array.from(geometry.attributes.position.array);
    const nodes = [];

    for (const variant of ['near', 'far']) {
        const map = dataTexture(200);
        const normalMap = variant === 'near' ? dataTexture(128) : null;
        const aoMap = variant === 'near' ? dataTexture(255) : null;
        const material = new T.MeshStandardNodeMaterial();
        material.map = map;
        if (normalMap) material.normalMap = normalMap;
        if (aoMap) material.aoMap = aoMap;
        material.color.setRGB(0.9, 0.9, 0.9);
        const mesh = new T.Mesh(geometry, material);

        finishShipMaterial(material, {
            roughness: 0.34, metalness: 0.45, glow: variant === 'far' ? 1.15 : 1,
        });

        assert.equal(material.map, map, `${variant} map 必须复用原引用`);
        assert.equal(material.normalMap, normalMap, `${variant} normalMap 必须保留`);
        assert.equal(material.aoMap, aoMap, `${variant} aoMap 必须保留`);
        assert.ok(material.colorNode == null, `${variant} 不应替换默认 map×color 管线`);
        assert.ok(material.roughnessNode == null && material.metalnessNode == null,
            `${variant} 保留原常数 BRDF，不另接贴图节点`);
        assert.equal(material.metalnessMap ?? null, null, `${variant} 不新增金属度贴图采样`);
        assert.equal(material.roughness, 0.34);
        assert.equal(material.metalness, 0.45);
        assert.ok(material.emissiveNode, `${variant} 应挂上发光收尾`);
        assert.equal(mesh.material, material);
        assert.equal(mesh.geometry, geometry);
        assert.equal(material.isMeshStandardNodeMaterial, true);
        nodes.push(material.emissiveNode);
    }

    assert.notEqual(nodes[0], nodes[1], '近/远两档应各自持有独立的发光节点');
    assert.deepEqual(Array.from(geometry.attributes.position.array), posBefore, '收尾不得改写几何');
});

test('节点编译：只在原色 map 上多读一次，不新增纹理绑定/uniform/time', () => {
    const map = dataTexture(200);

    const base = new T.MeshStandardNodeMaterial();
    base.map = map;
    const baseBuilder = buildFragment(base);
    const baseBindings = baseBuilder.uniforms.fragment.filter((u) => u.value === map);
    assert.equal(baseBindings.length, 1);
    const baseReads = textureReads(baseBuilder.fragmentShader, baseBindings[0].name);
    const baseTextureDecls = (baseBuilder.fragmentShader.match(/var \w+ : texture_2d<f32>;/g) || []).length;

    const finished = new T.MeshStandardNodeMaterial();
    finished.map = map;
    finishShipMaterial(finished, { roughness: 0.34, metalness: 0.45, glow: 1 });
    const builder = buildFragment(finished);
    const bindings = builder.uniforms.fragment.filter((u) => u.value === map);
    assert.equal(bindings.length, 1, '仍只绑定同一张原色贴图');
    const reads = textureReads(builder.fragmentShader, bindings[0].name);
    assert.equal(baseReads, 1, '基准材质读原色 map 一次');
    assert.equal(reads, baseReads + 1, '收尾只允许再读一次原色 map');
    const textureDecls = (builder.fragmentShader.match(/var \w+ : texture_2d<f32>;/g) || []).length;
    assert.equal(textureDecls, baseTextureDecls, '不得新增纹理绑定');

    const finishSource = readFileSync(new URL('../src/components/world/shipFinish.ts', import.meta.url), 'utf8');
    assert.ok(!/\buniform\(/.test(finishSource), '收尾不新增 uniform');
    assert.ok(!/\btime\(/.test(finishSource), '收尾不引入逐帧时间项');
    assert.ok(!/\bnew THREE\./.test(finishSource), '收尾不新建 three 资源');
});

test('V14 暗部冷蓝下限：有 map 结果在乘 glow 前取 max，亮部不叠加，wemis=0 全关', () => {
    const emissiveLine = (material) => {
        const match = buildFragment(material).fragmentShader.match(/EmissiveColor = (.*);/);
        assert.ok(match, '编译结果里应有 EmissiveColor');
        return match[1];
    };

    const withMap = (glow) => {
        const material = new T.MeshStandardNodeMaterial();
        material.map = dataTexture(200);
        finishShipMaterial(material, { roughness: 0.34, metalness: 0.45, glow });
        return material;
    };

    const on = emissiveLine(withMap(1));
    // 最外层 = max(整段收尾之和, 冷蓝下限)，之后才乘 glow：暗部抬到下限，亮部不被叠加。
    assert.match(on, /^\( max\( .* \), vec3<f32>\( 0\.018, 0\.023, 0\.033 \) \) \* vec3<f32>\( 1\.0 \) \)$/);

    const off = emissiveLine(withMap(0));
    assert.match(off, /^\( max\( .* \), vec3<f32>\( 0\.018, 0\.023, 0\.033 \) \) \* vec3<f32>\( 0\.0 \) \)$/,
        'wemis=0（glow=0）时下限也被乘成 0，自发光仍全关');

    const noMap = new T.MeshStandardNodeMaterial();
    finishShipMaterial(noMap, { glow: 1 });
    assert.ok(!emissiveLine(noMap).includes('0.018, 0.023, 0.033'),
        '无 map 回退保留原极弱冷白自发光，不套用下限');
});

test('无 map 回退：仍有极弱冷白自发光，不崩溃也不新建贴图', () => {
    const material = new T.MeshStandardNodeMaterial();
    finishShipMaterial(material, { glow: 1 });
    assert.equal(material.map ?? null, null);
    assert.ok(material.emissiveNode);
    assert.equal(material.roughness, 0.34);
    assert.equal(material.metalness, 0.45);
});

test('WingShipApi 近/远两档都走同一收尾，原 GLB 请求不增加', () => {
    const source = readFileSync(new URL('../src/components/world/WingShipApi.tsx', import.meta.url), 'utf8');
    assert.match(source, /import \{ finishShipMaterial \} from '\.\/shipFinish'/);
    assert.match(source, /finishShipMaterial\(m, \{ roughness: API_ROUGH, metalness: API_METAL, glow: finishGlow \}\)/);
    assert.match(source, /url === lodUrl \? 1\.15 : 1/, '远档 LOD 略抬发光，近档保持基准');
    assert.equal((source.match(/Ship01(?:-lod)?\.glb/g) || []).length, 2, '仍只引用既有近/远 GLB');
    assert.equal((source.match(/new GLTFLoader\(\)/g) || []).length, 1, '仍只由同一 loadShip 解析两个 GLB');
    assert.equal(/new THREE\.(?:Texture|TextureLoader|DataTexture|CubeTexture)/.test(source), false,
        '不得新增贴图对象或贴图请求');
});
