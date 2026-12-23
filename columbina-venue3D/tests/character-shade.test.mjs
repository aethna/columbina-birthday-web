import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { registerHooks } from 'node:module';
import {
    BufferGeometry, Group, Mesh, MeshToonNodeMaterial, NormalBlending, AdditiveBlending, Vector3,
} from 'three/webgpu';
import { float, vec3 } from 'three/tsl';

// 角色月夜色调（路线A-webgpu）：纯 node 定向验证，不启动浏览器/GPU。
// - 脸/皮肤只认 颜/颜2/肌/肌2，排除眼眉嘴齿/发饰/透明特效/描边壳/plain；
// - installCharacterShade 独立包装并保留 alpha/opacityNode/alphaTest/透明状态，不进 __moonRim；
// - ?mshade=0 独立回退；moonRim 仅在开启时给 6 件头发衣物叠加两段式光影，原 mrim 契约不变；
// - 脸/皮肤纯乘性、无加性/菲涅尔/新纹理/新光源；全部新增效果乘 nightW。
const srcUrl = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(srcUrl) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
        return next(id, ctx);
    },
});
const shade = await import('../src/components/columbina/characterShade.ts');
const {
    classifySkinShadeMaterial, isCharacterShadeEnabled, installCharacterShade,
    CHARACTER_SHADE_GAIN, CHARACTER_SHADE_TINT,
} = shade;
const rim = await import('../src/components/columbina/moonRim.ts');

const LIGHT = new Vector3(0.3, 1, 0.2);
const mmdMeta = (name, extra = {}) => ({ name, sphereMode: 'none', transparencyMode: 'opaque', ...extra });
const fakeMat = (name, { meta = {}, ud = {}, m = {} } = {}) => ({
    colorNode: { kind: 'base' },
    transparent: false,
    blending: NormalBlending,
    opacity: 1,
    userData: {
        mmdMaterial: mmdMeta(name, meta),
        mmdTslMaterialUniforms: { lightDirection: LIGHT },
        ...ud,
    },
    ...m,
});

test('脸/皮肤分类：只接受原模型确认的 颜/颜2/肌/肌2，排除眼眉嘴齿/发饰/服饰/鞋/透明特效', () => {
    for (const n of ['颜', '颜2', '顏', '肌', '肌2']) {
        assert.ok(classifySkinShadeMaterial(fakeMat(n)), `${n} 应被识别`);
    }
    assert.equal(classifySkinShadeMaterial(fakeMat('颜')), 'face');
    assert.equal(classifySkinShadeMaterial(fakeMat('颜2')), 'face');
    assert.equal(classifySkinShadeMaterial(fakeMat('肌')), 'skin');
    assert.equal(classifySkinShadeMaterial(fakeMat('肌2')), 'skin');
    const rejected = [
        '睫眉', '白目', '口舌', '齿', '目', '星目', '髮', '髮+', '髮饰', '头饰', '头饰2',
        '体', '袖饰', '裙', '袖', '披肩', '披肩饰', '披风', '披风饰', '带', '眼罩', '鞋',
    ];
    for (const n of rejected) assert.equal(classifySkinShadeMaterial(fakeMat(n)), null, n);

    // 保留 alphaTest 的 肌 仍可包裹；alphaBlend/描边壳/加算/透明/非 Normal/opacity<1/plain 一律跳过。
    assert.equal(classifySkinShadeMaterial(fakeMat('肌', { m: { alphaTest: 0.5 } })), 'skin');
    assert.equal(classifySkinShadeMaterial(fakeMat('颜', { meta: { transparencyMode: 'alphaBlend' } })), null);
    assert.equal(classifySkinShadeMaterial(fakeMat('颜', { ud: { mmdTslOutlineMaterial: {} } })), null);
    assert.equal(classifySkinShadeMaterial(fakeMat('肌', { meta: { sphereMode: 'add' } })), null);
    assert.equal(classifySkinShadeMaterial(fakeMat('颜', { m: { transparent: true } })), null);
    assert.equal(classifySkinShadeMaterial(fakeMat('颜', { m: { blending: AdditiveBlending } })), null);
    assert.equal(classifySkinShadeMaterial(fakeMat('颜', { m: { opacity: 0.5 } })), null);
    assert.equal(classifySkinShadeMaterial(fakeMat('颜', { m: { colorNode: null } })), null);
    assert.equal(classifySkinShadeMaterial({ colorNode: {}, userData: {} }), null);
    assert.equal(classifySkinShadeMaterial(null), null);
});

test('?mshade=0 回退：只认显式 0，默认开启', () => {
    assert.equal(isCharacterShadeEnabled(''), true);
    assert.equal(isCharacterShadeEnabled(undefined), true);
    assert.equal(isCharacterShadeEnabled('?mrim=1'), true);
    assert.equal(isCharacterShadeEnabled('?mshade=0'), false);
    assert.equal(isCharacterShadeEnabled('?foo=1&mshade=0'), false);
    assert.equal(isCharacterShadeEnabled('?mshade=0&foo=1'), false);
    assert.equal(isCharacterShadeEnabled('?mshade=1'), true);
    assert.equal(isCharacterShadeEnabled('?amshade=0'), true);
    assert.equal(isCharacterShadeEnabled('?mshade=00'), true);
});

test('installCharacterShade：独立包装脸/皮肤、保留 alpha/opacityNode/alphaTest、不进 __moonRim、不重复包裹', () => {
    const mkReal = (name, setup = () => {}) => {
        const m = new MeshToonNodeMaterial();
        m.colorNode = vec3(0.78, 0.66, 0.60);
        m.opacityNode = float(0.85);
        m.userData.mmdMaterial = mmdMeta(name);
        m.userData.mmdTslMaterialUniforms = { lightDirection: LIGHT };
        setup(m);
        return m;
    };
    const face = mkReal('颜');
    const faceBase = face.colorNode;
    const faceOpacity = face.opacityNode;
    const skin = mkReal('肌', (m) => { m.alphaTest = 0.5; });
    const skinBase = skin.colorNode;
    const skinOpacity = skin.opacityNode;
    const eye = mkReal('星目');
    const eyeBase = eye.colorNode;
    const hair = mkReal('髮');
    const hairBase = hair.colorNode;
    const outline = mkReal('颜', (m) => { m.userData.mmdTslOutlineMaterial = {}; });
    const outlineBase = outline.colorNode;
    const plain = new MeshToonNodeMaterial();
    plain.colorNode = vec3(0.5, 0.5, 0.5);
    const plainBase = plain.colorNode;

    const mesh = new Mesh(new BufferGeometry(), [face, skin, eye, hair, outline, plain]);
    const root = new Group();
    root.add(mesh);

    const handle = installCharacterShade(root, true);
    assert.ok(handle);
    assert.deepEqual(handle.materials.map((m) => m.userData.mmdMaterial.name), ['颜', '肌']);

    assert.notEqual(face.colorNode, faceBase, '颜 应被包装');
    assert.notEqual(skin.colorNode, skinBase, '肌 应被包装');
    assert.equal(face.opacityNode, faceOpacity, 'opacityNode 必须原样保留');
    assert.equal(skin.opacityNode, skinOpacity, 'opacityNode 必须原样保留');
    assert.equal(skin.alphaTest, 0.5, 'alphaTest 必须保留');
    assert.equal(skin.transparent, false, '不应改透明状态');
    assert.equal(skin.blending, face.blending);
    assert.equal(face.userData.__characterShade.kind, 'face');
    assert.equal(skin.userData.__characterShade.kind, 'skin');
    assert.equal(face.userData.__characterShade.base, faceBase, '原 colorNode 保留供诊断');
    assert.equal(face.userData.__moonRim, undefined, '脸不属于 __moonRim');
    assert.equal(skin.userData.__moonRim, undefined, '皮肤不属于 __moonRim');

    // 非脸/皮肤一个字节都不动。
    assert.equal(eye.colorNode, eyeBase);
    assert.equal(hair.colorNode, hairBase);
    assert.equal(outline.colorNode, outlineBase);
    assert.equal(plain.colorNode, plainBase);
    assert.equal(eye.userData.__characterShade, undefined);
    assert.equal(hair.userData.__characterShade, undefined);

    // 重复安装不会二次包裹。
    const wrapped = face.colorNode;
    assert.equal(installCharacterShade(root, true), null);
    assert.equal(face.colorNode, wrapped);

    // enabled=false（?mshade=0）完全不改材质。
    const face2 = mkReal('颜');
    const base2 = face2.colorNode;
    const root2 = new Group();
    root2.add(new Mesh(new BufferGeometry(), face2));
    assert.equal(installCharacterShade(root2, false), null);
    assert.equal(face2.colorNode, base2);
    assert.equal(face2.userData.__characterShade, undefined);
});

test('moonRim 6 件：保留原轮廓与 alpha；?mshade=0 时回到原节点，开启时仅叠加了两段式增量', () => {
    const mk = (name) => {
        const m = new MeshToonNodeMaterial();
        m.colorNode = vec3(0.18, 0.14, 0.26);
        m.userData.mmdMaterial = mmdMeta(name);
        m.userData.mmdTslMaterialUniforms = { lightDirection: LIGHT };
        return m;
    };
    const hair = mk('髮');
    const cloth = mk('裙');
    const face = mk('颜');
    const faceBase = face.colorNode;
    const root = new Group();
    root.add(new Mesh(new BufferGeometry(), [hair, cloth, face]));

    const off = rim.installMoonRim(root, true, false);
    assert.ok(off);
    assert.deepEqual(off.materials.map((m) => m.userData.mmdMaterial.name), ['髮', '裙']);
    assert.equal(off.materials[0].userData.__moonRim.shadeEnabled, false);
    assert.equal(face.colorNode, faceBase, 'moonRim 绝不包裹脸/皮肤');

    const rootOn = new Group();
    const hairOn = mk('髮');
    const clothOn = mk('裙');
    rootOn.add(new Mesh(new BufferGeometry(), [hairOn, clothOn]));
    const on = rim.installMoonRim(rootOn, true, true);
    assert.ok(on);
    assert.deepEqual(on.materials.map((m) => m.userData.mmdMaterial.name), ['髮', '裙']);
    assert.equal(on.materials[0].userData.__moonRim.shadeEnabled, true);
    assert.notEqual(hairOn.colorNode, hair.colorNode, '开启 mshade 后节点应多出两段式色调');

    const rimSrc = readFileSync(new URL('../src/components/columbina/moonRim.ts', import.meta.url), 'utf8');
    assert.match(rimSrc, /buildSurfaceShadeDelta\(original\.rgb, kind, moonDirView, night, u\.warm, warmDirView\)/);
    assert.match(rimSrc, /rimmed\.add\(vec4\(shadeDelta, 0\)\)/, '色调只改 rgb，alpha 原样保留');
    assert.match(rimSrc, /if \(!shadeEnabled\) return rimmed;/, '?mshade=0 不构建新增节点');
    assert.match(rimSrc, /vec4\(original\.rgb\.add\(moonRim\)\.add\(warmRim\), original\.a\)/, '原轮廓表达式保留');
});

test('接入契约：MmdCharacter 在 moonRim 之后独立安装角色色调，并暴露诊断名单', () => {
    const tsx = readFileSync(new URL('../src/components/columbina/MmdCharacter.tsx', import.meta.url), 'utf8');
    const rimAt = tsx.indexOf('installMoonRim(model.mesh)');
    const shadeAt = tsx.indexOf('installCharacterShade(model.mesh)');
    const layersAt = tsx.indexOf('applyCharacterRenderLayers(model.mesh);');
    assert.ok(rimAt > 0 && shadeAt > 0 && layersAt > 0);
    assert.ok(layersAt < rimAt && rimAt < shadeAt, '安装顺序：渲染层级 → moonRim → 角色色调');
    assert.match(tsx, /__mmd = \{[\s\S]*?characterShade:/);
});

test('数值与纪律：夜/非真空权重、保留贴图与 alpha、无新光源/纹理/绘制、脸不发光不加菲涅尔', () => {
    const src = readFileSync(new URL('../src/components/columbina/characterShade.ts', import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

    // 全部新增效果乘 nightW，且与 moonRim 同式。
    assert.match(src, /float\(1\)\.sub\(uSkyBlend\)\.mul\(float\(1\)\.sub\(uVacuumNight\)\)\.clamp\(0, 1\)/);
    assert.match(src, /return rgb\.mul\(mul\.sub\(1\)\)\.add\(lift\)\.add\(warmAdd\)\.mul\(night\)/);
    assert.match(src, /const factor = mix\(vec3\(1, 1, 1\), tone, night\)/);

    // 不新增光源/绘制/纹理/几何/varying。
    assert.doesNotMatch(code, /new\s+THREE\.(?:Light|DirectionalLight|PointLight|SpotLight|AmbientLight|Texture|DataTexture|CanvasTexture|Mesh|BufferGeometry|ShaderMaterial)/);
    assert.doesNotMatch(code, /\bvarying\b/);
    assert.doesNotMatch(code, /lightNode|setupLighting|lights\s*\(/);
    // 脸/皮肤不透明叠加、不加性、不加菲涅尔/视角项（不发光）。
    assert.match(src, /return vec4\(original\.rgb\.mul\(factor\), original\.a\)/);
    assert.doesNotMatch(code, /positionViewDirection|fresnel|\bpow\s*\(|\bdot\s*\(\s*n\s*,\s*v\s*\)/);
    assert.doesNotMatch(code, /\.opacityNode\s*=|\.alphaTest\s*=|\.transparent\s*=(?!=)/);
    // 发/衣：乘性保留贴图，加性提亮只占很小比例（黑发不过黑但不洗白）。
    assert.match(src, /const shadowMul = mix\(vec3\(1, 1, 1\), vec3\(\.\.\.CHARACTER_SHADE_TINT\.shadow\), shadowW\.mul\(g\.shadow\)\)/);
    assert.match(src, /const lightMul = mix\(vec3\(1, 1, 1\), vec3\(\.\.\.CHARACTER_SHADE_TINT\.silver\), lit\.mul\(g\.light\)\)/);
    assert.ok(CHARACTER_SHADE_GAIN.hair.lift > 0 && CHARACTER_SHADE_GAIN.hair.lift <= 0.09);
    assert.ok(CHARACTER_SHADE_GAIN.cloth.lift > 0 && CHARACTER_SHADE_GAIN.cloth.lift <= 0.05);
    assert.ok(CHARACTER_SHADE_GAIN.hair.shadow < 0.6 && CHARACTER_SHADE_GAIN.cloth.shadow < 0.6);
    assert.ok(CHARACTER_SHADE_GAIN.hair.warm > 0 && CHARACTER_SHADE_GAIN.hair.warm <= 0.6);
    assert.ok(CHARACTER_SHADE_GAIN.cloth.warm > 0 && CHARACTER_SHADE_GAIN.cloth.warm <= 0.6);

    // 颜色方向（线性空间）：暗面偏蓝紫（B>R），银白冷调（B>=R），杏色暖调（R>B）。
    const s = CHARACTER_SHADE_TINT.shadow;
    assert.ok(s[2] > s[1] && s[1] > s[0], '暗面应为淡丁香蓝（B>G>R）');
    const silver = CHARACTER_SHADE_TINT.silver;
    assert.ok(silver[2] >= silver[1] && silver[1] >= silver[0] && silver[0] > 0.9, '月光面近银白');
    const apricot = CHARACTER_SHADE_TINT.apricot;
    assert.ok(apricot[0] > apricot[1] && apricot[1] > apricot[2], '宴会反光应偏杏色暖调');

    // 脸/皮肤：亮面温粉（R>G），暗面冷粉（B>G），且对比极低（不惨白/不暗斑）。
    for (const k of ['face', 'skin']) {
        const { lit, shadow } = CHARACTER_SHADE_GAIN[k];
        assert.ok(lit[0] > lit[1] && lit[1] > 0, `${k} 亮面应偏温粉`);
        assert.ok(shadow[2] > shadow[1] && shadow[2] >= shadow[0] - 0.01, `${k} 暗面应偏冷粉`);
        for (const c of [...lit, ...shadow]) assert.ok(c >= 0.87 && c <= 1, `${k} 色调必须极柔（不暗斑/不惨白）`);
        // 亮面不超出 1（纯乘性无加性，不发光）。
        assert.ok(lit.every((c) => c <= 1));
    }
});
