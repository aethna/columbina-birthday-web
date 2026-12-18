import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import * as T from 'three/webgpu';
import { lights, uniform } from 'three/tsl';

const src = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id))
            id += id === './LakeGround' ? '.tsx' : '.ts';
        return next(id, ctx);
    },
    load(url, ctx, next) {
        if (!url.startsWith(src) || !url.endsWith('.tsx')) return next(url, ctx);
        const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
            compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
        }).outputText;
        return { format: 'module', source, shortCircuit: true };
    },
});
globalThis.window = { location: { search: '' } };
const { buildMaterial, buildSurface } = await import('../src/components/water/CraterWater.tsx');
const sea = await import('../src/components/water/CoastalSea.tsx');
const { COASTS } = await import('../src/core/world/coasts.ts');
const { rippleProfile } = await import('../src/core/world/waterState.ts');

// Evaluate the actual scalar TSL graph offline, not a JS copy of its ripple formula.
function evaluate(n) {
    if (n.isConstNode || n.isUniformNode) return n.value;
    if (n.node) return evaluate(n.node);
    const a = evaluate(n.aNode), b = n.bNode && evaluate(n.bNode);
    switch (n.method ?? n.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        case 'max': return Math.max(a, b);
        case 'min': return Math.min(a, b);
        case 'fract': return a - Math.floor(a);
        case 'abs': return Math.abs(a);
        case 'oneMinus': return 1 - a;
        case 'smoothstep': return T.MathUtils.smoothstep(evaluate(n.cNode), a, b);
        default: throw Error(`Unexpected TSL ${n.method ?? n.op}`);
    }
}

function profile(time, pixel = .004) {
    const r = uniform(0), node = rippleProfile(r, uniform(time), uniform(pixel));
    return metres => { r.value = metres; return evaluate(node); };
}

test('俯拍：环间必须透出原水色，三列波峰从近到远渐弱，主峰半高宽不到旧版一半', () => {
    const mask = profile(10 / 33); // 1/6 周期，主波在 0.30 / 0.90 / 1.50 米。
    const peaks = [.3, .9, 1.5].map(mask);
    assert.ok(peaks[0] > peaks[1] && peaks[1] > peaks[2] && peaks[2] > .01);
    for (const radius of [.3, .9, 1.5]) {
        let mm = 0;
        for (let i = -100; i <= 100; i++) if (mask(radius + i / 1000) >= mask(radius) / 2) mm++;
        assert.ok(mm >= 12 && mm <= 55, `r=${radius} m: FWHM=${mm} mm`);
        assert.equal(mask(radius + .10), 0);
    }
});

test('回波与主峰可分辨，回波较淡，不在角色中心生成白盘', () => {
    const mask = profile(10 / 33);
    const echo = Math.max(...Array.from({ length: 201 }, (_, i) => mask(.64 + i / 1000)));
    assert.ok(echo > .20 * mask(.9) && echo < .65 * mask(.9));
    assert.equal(mask(.85), 0);
    assert.equal(profile(0)(0), 0);
});

test('掠射时半像素错位仍能看到主纹，近景覆盖度受限，不能把海色洗成白色', () => {
    const near = profile(10 / 33), grazing = profile(10 / 33, .05);
    assert.ok(near(.3) > .10 && near(.3) < .40, `主峰覆盖度 ${near(.3)}`);
    assert.ok(grazing(.325) >= .20 * near(.3));
    assert.ok(grazing(.30) <= near(.3));
    assert.equal(grazing(1.95), 0);
});

test('月湖与两海的细纹按像素覆盖过滤，导数不能落在近身片元的非一致分支里', t => {
    t.mock.method(T.TextureLoader.prototype, 'load', () => new T.Texture());
    const renderer = new T.WebGPURenderer({ canvas: { width: 1, height: 1 } });
    renderer.hasFeature = () => false;
    function check(name, geometry, material) {
        const b = renderer.backend.createNodeBuilder(new T.Mesh(geometry, material), renderer);
        b.camera = new T.PerspectiveCamera();
        b.scene = new T.Scene();
        b.context.material = material;
        b.lightsNode = lights([new T.DirectionalLight()]);
        b.build();
        const frag = b.fragmentShader.slice(b.fragmentShader.indexOf('@fragment'));
        const filter = frag.indexOf('fwidth(');
        assert.ok(filter >= 0, `${name}: 斜视时细圆波不能随采样位置闪灭`);
        const prefix = frag.slice(0, filter);
        assert.equal(prefix.split('{').length - prefix.split('}').length, 1, `${name}: fwidth 必须在分支外`);
    }
    check('月湖', buildSurface(), buildMaterial());
    for (const coast of COASTS) check(coast.name, new T.CircleGeometry(61, 64), sea.seaMaterial(coast));
});
