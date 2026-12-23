import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { registerHooks } from 'node:module';
import {
    BufferGeometry, Group, Mesh, MeshToonNodeMaterial, NormalBlending, AdditiveBlending, Vector3,
} from 'three/webgpu';
import { float, vec3 } from 'three/tsl';

// 主角月光边缘（路线A-webgpu）：纯 node 定向验证，不启动浏览器/GPU。
// - 材质分类只看真实 PMX 材质名，排除脸/眼/皮肤/鞋/饰件/加算/半透明/描边壳/plain；
// - 夜晚权重与 Background 同式；暖反光只在 feast/done 近蛋糕时 > 0；
// - installMoonRim 真实包装 TSL colorNode，保留 alpha 语义与 opacityNode；
// - `?mrim=0` 回退为 null，不改原材质。
const srcUrl = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(srcUrl) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
        return next(id, ctx);
    },
});
const rim = await import('../src/components/columbina/moonRim.ts');
const { classifyMoonRimMaterial, isMoonRimEnabled, installMoonRim, updateMoonRimWarm,
    moonRimWarmStrength, moonRimNightWeight, MOON_RIM_GAIN, MOON_RIM_WARM_NEAR, MOON_RIM_WARM_FAR } = rim;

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

test('材质分类：只接受真实 PMX 主发「髮」与主衣物，排除饰件/脸眼皮肤/鞋/眼罩/描边壳/加算/半透明/plain', () => {
    // 真实 PMX 材质表（少女.pmx 26 份）
    const hair = ['髮'];
    const cloth = ['体', '袖', '裙', '披肩', '披风'];
    const rejected = [
        '顏', '颜', '颜2', '睫眉', '白目', '口舌', '齿', '目', '星目', '髮+', '髮饰', '头饰', '头饰2',
        '袖饰', '肌', '肌2', '披肩饰', '披风饰', '带', '眼罩', '鞋',
    ];
    for (const n of hair) assert.equal(classifyMoonRimMaterial(fakeMat(n)), 'hair', n);
    for (const n of cloth) assert.equal(classifyMoonRimMaterial(fakeMat(n)), 'cloth', n);
    for (const n of rejected) assert.equal(classifyMoonRimMaterial(fakeMat(n)), null, n);

    // 排除条件逐项：描边壳、加算层、alphaBlend、transparent、非 NormalBlending、opacity<1、
    // 无 colorNode、无 mmdMaterial（plain/plaintex 诊断材质）。
    assert.equal(classifyMoonRimMaterial(fakeMat('髮', { ud: { mmdTslOutlineMaterial: { sourceMaterialIndex: 8 } } })), null);
    assert.equal(classifyMoonRimMaterial(fakeMat('髮', { meta: { sphereMode: 'add' } })), null);
    assert.equal(classifyMoonRimMaterial(fakeMat('披风', { meta: { transparencyMode: 'alphaBlend' } })), null);
    assert.equal(classifyMoonRimMaterial(fakeMat('髮', { m: { transparent: true } })), null);
    assert.equal(classifyMoonRimMaterial(fakeMat('髮', { m: { blending: AdditiveBlending } })), null);
    assert.equal(classifyMoonRimMaterial(fakeMat('髮', { m: { opacity: 0.75 } })), null);
    assert.equal(classifyMoonRimMaterial(fakeMat('髮', { m: { colorNode: null } })), null);
    assert.equal(classifyMoonRimMaterial({ colorNode: {}, userData: {} }), null);
    assert.equal(classifyMoonRimMaterial(null), null);
    // 加算层即使名字不符也必须靠 sphereMode 排除（髮+）。
    assert.equal(classifyMoonRimMaterial(fakeMat('髮+', { meta: { sphereMode: 'add' } })), null);
});

test('?mrim=0 回退：只认查询串显式 0，默认开启', () => {
    assert.equal(isMoonRimEnabled(''), true);
    assert.equal(isMoonRimEnabled(undefined), true);
    assert.equal(isMoonRimEnabled('?foo=1&bar=2'), true);
    assert.equal(isMoonRimEnabled('?mrim=0'), false);
    assert.equal(isMoonRimEnabled('?foo=1&mrim=0'), false);
    assert.equal(isMoonRimEnabled('?mrim=0&foo=1'), false);
    assert.equal(isMoonRimEnabled('?mrim=1'), true);
    assert.equal(isMoonRimEnabled('?amrim=0'), true);
    assert.equal(isMoonRimEnabled('?mrim=00'), true);
});

test('installMoonRim：真实包装 colorNode、保留 opacityNode/alpha、排除材质原样、不重复包裹', () => {
    const mkReal = (name, setup = () => {}) => {
        const m = new MeshToonNodeMaterial();
        m.colorNode = vec3(0.18, 0.14, 0.26);
        const opacity = float(0.85);
        m.opacityNode = opacity;
        m.userData.mmdMaterial = mmdMeta(name);
        m.userData.mmdTslMaterialUniforms = { lightDirection: LIGHT };
        setup(m);
        return m;
    };
    const hair = mkReal('髮');
    const hairBase = hair.colorNode;
    const hairOpacity = hair.opacityNode;
    const dress = mkReal('裙');
    const dressBase = dress.colorNode;
    const add = mkReal('髮+', (m) => { m.userData.mmdMaterial.sphereMode = 'add'; m.transparent = true; m.blending = AdditiveBlending; });
    const addBase = add.colorNode;
    const outline = mkReal('髮', (m) => { m.userData.mmdTslOutlineMaterial = { sourceMaterialIndex: 8 }; });
    const outlineBase = outline.colorNode;
    const face = mkReal('颜');
    const faceBase = face.colorNode;
    const plain = new MeshToonNodeMaterial();
    plain.colorNode = vec3(0.5, 0.5, 0.5);
    const plainBase = plain.colorNode;

    const mesh = new Mesh(new BufferGeometry(), [hair, dress, add, outline, face, plain]);
    const root = new Group();
    root.add(mesh);

    const handle = installMoonRim(root, true);
    assert.ok(handle, '应至少包裹髮 与 裙');
    assert.equal(handle.materials.length, 2);
    assert.deepEqual(handle.materials.map((m) => m.userData.mmdMaterial.name), ['髮', '裙']);

    assert.notEqual(hair.colorNode, hairBase, '髮 colorNode 应被包装');
    assert.notEqual(dress.colorNode, dressBase, '裙 colorNode 应被包装');
    assert.equal(hair.opacityNode, hairOpacity, 'opacityNode 必须原样保留');
    assert.equal(hair.transparent, false, '不应改透明状态');
    assert.equal(hair.userData.__moonRim.kind, 'hair');
    assert.equal(hair.userData.__moonRim.base, hairBase, '原 colorNode 应保留在 userData 供诊断');
    assert.equal(dress.userData.__moonRim.kind, 'cloth');

    // 排除材质一个字节都不动。
    assert.equal(add.colorNode, addBase);
    assert.equal(outline.colorNode, outlineBase);
    assert.equal(face.colorNode, faceBase);
    assert.equal(plain.colorNode, plainBase);
    assert.equal(add.userData.__moonRim, undefined);
    assert.equal(face.userData.__moonRim, undefined);

    // 重复安装不会二次包裹，返回 null。
    const wrapped = hair.colorNode;
    const second = installMoonRim(root, true);
    assert.equal(second, null);
    assert.equal(hair.colorNode, wrapped);

    // enabled=false（?mrim=0）完全不改材质。
    const hair2 = mkReal('髮');
    const base2 = hair2.colorNode;
    const root2 = new Group();
    root2.add(new Mesh(new BufferGeometry(), hair2));
    assert.equal(installMoonRim(root2, false), null);
    assert.equal(hair2.colorNode, base2);
    assert.equal(hair2.userData.__moonRim, undefined);
});

test('夜晚权重：仅夜晚且非真空为 1（与 Background 同式）', () => {
    assert.equal(moonRimNightWeight(0, 0), 1);
    assert.equal(moonRimNightWeight(1, 0), 0);
    assert.equal(moonRimNightWeight(0, 1), 0);
    assert.equal(moonRimNightWeight(1, 1), 0);
    assert.ok(Math.abs(moonRimNightWeight(0.3, 0.2) - 0.56) < 1e-9);
    const src = readFileSync(new URL('../src/components/columbina/moonRim.ts', import.meta.url), 'utf8');
    assert.match(src, /float\(1\)\.sub\(uSkyBlend\)\.mul\(float\(1\)\.sub\(uVacuumNight\)\)/);
    assert.match(src, /\.mul\(night\)/, '月光边缘应乘 nightW');
    assert.match(src, /\.mul\(u\.warm\)\s*\n?\s*\.mul\(night\)/, '暖反光应乘 nightW 与 warm');
    assert.match(src, /vec4\(original\.rgb\.add\(moonRim\)\.add\(warmRim\), original\.a\)/, '必须保留原 alpha');
    assert.match(src, /from '\.\.\/\.\.\/core\/shaders\/uniforms'/);
});

test('暖反光：仅 feast/done 近蛋糕时 > 0，方向指向蛋糕；其余阶段与远处为 0', () => {
    const CAKE = [0, -6.61];
    assert.equal(moonRimWarmStrength('feast', 0, -10, ...CAKE), 1);
    assert.equal(moonRimWarmStrength('done', 0, -10, ...CAKE), 1);
    for (const phase of ['letter', 'quest', '', undefined]) {
        assert.equal(moonRimWarmStrength(phase, 0, -10, ...CAKE), 0, String(phase));
    }
    assert.equal(moonRimWarmStrength('feast', 0, 10, ...CAKE), 0, '远离蛋糕应为 0');
    const dMid = (MOON_RIM_WARM_NEAR + MOON_RIM_WARM_FAR) / 2;
    const near = moonRimWarmStrength('feast', 0, CAKE[1] + dMid, ...CAKE);
    assert.ok(near > 0 && near < 1, `窗口内应平滑过渡（${near}）`);
    assert.ok(moonRimWarmStrength('feast', 0, CAKE[1] + MOON_RIM_WARM_NEAR, ...CAKE) === 1);
    assert.ok(moonRimWarmStrength('feast', 0, CAKE[1] + MOON_RIM_WARM_FAR, ...CAKE) === 0);
    assert.equal(moonRimWarmStrength('feast', NaN, -10, ...CAKE), 0);

    // update 写 uniform：feast 近处 strength=1 且 warmDir ≈ 角色→蛋糕（+z 略上倾）。
    const hair = new MeshToonNodeMaterial();
    hair.colorNode = vec3(0.18, 0.14, 0.26);
    hair.userData.mmdMaterial = mmdMeta('髮');
    hair.userData.mmdTslMaterialUniforms = { lightDirection: LIGHT };
    const root = new Group();
    root.add(new Mesh(new BufferGeometry(), hair));
    const handle = installMoonRim(root, true);
    assert.ok(handle);
    assert.equal(updateMoonRimWarm(handle, 'feast', 0, -10, ...CAKE), 1);
    assert.equal(handle.uniforms.warm.value, 1);
    const dir = handle.uniforms.warmDir.value;
    assert.ok(dir.z > 0.9, 'warmDir.z 应指向 +z 的蛋糕侧');
    assert.ok(dir.y > 0, 'warmDir 略上倾到蛋糕');
    assert.ok(Math.abs(dir.length() - 1) < 1e-5, 'warmDir 应为单位向量');
    assert.equal(updateMoonRimWarm(handle, 'quest', 0, -10, ...CAKE), 0);
    assert.equal(handle.uniforms.warm.value, 0);
    assert.equal(updateMoonRimWarm(handle, 'feast', 0, 10, ...CAKE), 0);
    assert.equal(updateMoonRimWarm(null, 'feast', 0, -10, ...CAKE), 0);
});

test('接入契约：仅玩家文件挂接，安装位于 plain 诊断之后并在卸载时释放引用；不新增光源/纹理/varying', () => {
    const tsx = readFileSync(new URL('../src/components/columbina/MmdCharacter.tsx', import.meta.url), 'utf8');
    const rimSrc = readFileSync(new URL('../src/components/columbina/moonRim.ts', import.meta.url), 'utf8');
    const rimCode = rimSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const installAt = tsx.indexOf('installMoonRim(model.mesh)');
    const plainAfter = tsx.indexOf('applyCharacterRenderLayers(model.mesh);');
    assert.ok(installAt > 0 && plainAfter > 0 && installAt > plainAfter, '安装必须在 plain 诊断替换与渲染层级标记之后');
    assert.match(tsx, /updateMoonRimWarm\(moonRimRef\.current, quest\.phase,[^)]*CAKE_XZ\[0\], CAKE_XZ\[1\]\)/);
    assert.match(tsx, /moonRimRef\.current = null;/);
    assert.match(tsx, /import \{ CAKE_XZ, DESK_XZ, DESK_YAW \} from '\.\.\/\.\.\/core\/game\/layout'/);

    // 不新增光源/绘制/纹理/几何；只碰 colorNode。
    assert.doesNotMatch(rimCode, /new\s+THREE\.(?:Light|DirectionalLight|PointLight|SpotLight|AmbientLight|Texture|DataTexture|CanvasTexture|Mesh|BufferGeometry)/);
    assert.doesNotMatch(rimCode, /\bvarying\b/);
    assert.doesNotMatch(rimCode, /lightNode|setupLighting|lights\s*\(/);
    assert.match(rimSrc, /normalView/);
    assert.match(rimSrc, /positionViewDirection/);
    assert.doesNotMatch(rimSrc, /\.opacityNode\s*=/);
    assert.doesNotMatch(rimSrc, /\.transparent\s*=(?!=)/);
    // 增益克制（总和远小于 1，避免全白描边/染发）。
    assert.ok(MOON_RIM_GAIN.hair > 0 && MOON_RIM_GAIN.hair <= 0.25);
    assert.ok(MOON_RIM_GAIN.cloth > 0 && MOON_RIM_GAIN.cloth <= 0.15);
    assert.ok(MOON_RIM_GAIN.warm > 0 && MOON_RIM_GAIN.warm <= 0.1);
});

test('transparent 写回检测：拒绝赋值，不把 === 比较误报为赋值', () => {
    const assign = /\.transparent\s*=(?!=)/;
    assert.match('m.transparent = false;', assign);
    assert.match('m.transparent=true;', assign);
    assert.match('m.transparent = true', assign);
    assert.doesNotMatch('if (m.transparent === true) return null;', assign);
    assert.doesNotMatch('if (m.transparent !== true) return null;', assign);
    assert.doesNotMatch('m.transparent == true', assign);
});
