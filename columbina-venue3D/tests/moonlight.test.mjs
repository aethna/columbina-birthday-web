import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Color } from 'three';

const srcUrl = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(srcUrl) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
        return next(id, ctx);
    },
});
globalThis.window = { location: { search: '' } };
const { sunStateFor } = await import('../src/core/sky/sunCycle.ts');

const source = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const approx = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
const sameColor = (a, b) => {
    approx(a.r, b.r);
    approx(a.g, b.g);
    approx(a.b, b.b);
};

test('P2 夜光：保留原方向与 1.9/.55 基准，月色更柔和且暗部偏红保住肤色', () => {
    const night = sunStateFor(23);
    approx(night.dayness, 0, 1e-9);
    approx(night.starIntensity, 1, 1e-9);
    approx(night.lightIntensity, 1.9, 1e-6);
    approx(night.ambientIntensity, 0.55, 1e-6);
    // 原方向 = (0,2,5) 归一化，保持月灯方向不偏。
    const len = Math.sqrt(29);
    approx(night.lightDir.x, 0);
    approx(night.lightDir.y, 2 / len);
    approx(night.lightDir.z, 5 / len);
    // 月光偏银蓝但不过冷；环境补光比旧 #b5caff 更中性，暗部红通道抬高保肤色。
    assert.ok(night.lightColor.r / night.lightColor.b > 0.6, '月光红蓝比过低');
    assert.ok(night.lightColor.r / night.lightColor.b < 1, '月光偏暖成白昼');
    assert.ok(night.ambientColor.r / night.ambientColor.b > 0.55, '夜环境过蓝，暗部会丢肤色');
    assert.ok(night.ambientColor.r / night.ambientColor.b < 0.85, '夜环境失去冷调');
})

test('P2 昼夜天空/雾基准：白昼与月面真空使用的夜空 uniform 保持旧值，不改其它模块', () => {
    const night = sunStateFor(23);
    // sunStateFor 返回模块级共享单例，取完夜间值立刻拷走再取白昼。
    const nightTop = night.skyTop.clone();
    const nightHorizon = night.skyHorizon.clone();
    const nightFog = night.fogColor.clone();
    const noon = sunStateFor(12);
    // 夜间 uSkyTop/uSkyHorizon 同时喂给 Terrain 月区地面、CraterWater 等；保持旧值不洗亮真空月面。
    sameColor(nightTop, new Color('#04060d'));
    sameColor(nightHorizon, new Color('#0d1522'));
    // 白昼路径逐项保持旧值。
    sameColor(noon.skyTop, new Color('#2f6fc4'));
    sameColor(noon.skyHorizon, new Color('#a8cbe8'));
    approx(noon.dayness, 1, 1e-9);
    approx(noon.starIntensity, 0, 1e-9);
    approx(noon.ambientIntensity, 0.85, 1e-6);
    approx(noon.lightIntensity, 2.2, 1e-6);
    // 夜雾仍是深蓝而非灰白。
    assert.ok(nightFog.b > nightFog.r * 2, '夜雾偏灰白');
    assert.ok(nightFog.r < 0.02, '夜雾亮度被抬高');
})

test('P2 昼夜连续：按 36 秒步进扫全天，状态无跳变、无 NaN', () => {
    let prev = null;
    for (let i = 0; i <= 2400; i++) {
        const s = sunStateFor((i * 0.01) % 24);
        for (const v of [s.lightIntensity, s.ambientIntensity, s.starIntensity, s.dayness,
            s.lightDir.x, s.lightDir.y, s.lightDir.z,
            s.lightColor.r, s.lightColor.g, s.lightColor.b,
            s.ambientColor.r, s.ambientColor.g, s.ambientColor.b,
            s.skyTop.r, s.skyTop.g, s.skyTop.b,
            s.skyHorizon.r, s.skyHorizon.g, s.skyHorizon.b,
            s.fogColor.r, s.fogColor.g, s.fogColor.b]) {
            assert.ok(Number.isFinite(v));
        }
        if (prev) {
            const d = Math.abs(s.lightIntensity - prev.lightIntensity);
            assert.ok(d < 0.06, `lightIntensity 跳变 ${d} @ ${s.hour.toFixed(2)}`);
            for (const [a, b, name] of [
                [s.lightDir.x, prev.lightDir.x, 'lightDir.x'],
                [s.lightDir.y, prev.lightDir.y, 'lightDir.y'],
                [s.lightDir.z, prev.lightDir.z, 'lightDir.z'],
                [s.lightColor.r, prev.lightColor.r, 'lightColor.r'],
                [s.lightColor.g, prev.lightColor.g, 'lightColor.g'],
                [s.lightColor.b, prev.lightColor.b, 'lightColor.b'],
                [s.skyHorizon.r, prev.skyHorizon.r, 'skyHorizon.r'],
                [s.skyHorizon.b, prev.skyHorizon.b, 'skyHorizon.b'],
                [s.fogColor.r, prev.fogColor.r, 'fogColor.r'],
                [s.fogColor.b, prev.fogColor.b, 'fogColor.b'],
            ]) {
                assert.ok(Math.abs(a - b) < 0.06, `${name} 跳变 @ ${s.hour.toFixed(2)}`);
            }
        }
        prev = { ...s, lightDir: s.lightDir.clone(), lightColor: s.lightColor.clone(), ambientColor: s.ambientColor.clone(), skyTop: s.skyTop.clone(), skyHorizon: s.skyHorizon.clone(), fogColor: s.fogColor.clone() };
    }
})

test('P2 夜空层：由 nightW（非白昼且非真空）控制，月光晕沿 uSunDir 且无实体月亮', () => {
    const bg = source('components/background/Background.tsx');
    assert.match(bg, /const nightW = float\(1\)\.sub\(uSkyBlend\)\.mul\(float\(1\)\.sub\(uVacuumNight\)\)/);
    assert.match(bg, /const sunDot = dot\(viewDir, uSunDir\)\.max\(0\)/);
    assert.match(bg, /const nightSky = nightGrad\.add\(moonGlow\)\.add\(horizonGlow\)/);
    assert.match(bg, /const starMap = texture\(map, finalUVs\)\.rgb\.mul\(uniforms\.uIntensity\)\.add\(nightBase\)/);
    assert.match(bg, /scene\.backgroundNode = mix\(skyNode, starMap, uStarIntensity\)/);
    assert.match(bg, /mix\(skyNode, nightSky, nightW\)/);
    assert.ok(bg.includes("from '../../core/shaders/uniforms'"));
    assert.match(bg, /uSunDir/);
    // 没有新增实体月亮/灯光/后处理；星点素材始终叠加而不是被夜色替换。
    assert.ok(!/new THREE\.(Mesh|PointLight|DirectionalLight|Group)/.test(bg));
    assert.ok(!/addLights|postProcessing|EffectComposer/.test(bg));
})

test('P2 空气透视：近 26m 后原浓度 .0046、白昼退回首式、夜间距离分层与月光方向性', () => {
    const fog = source('core/shaders/groundFog.ts');
    assert.match(fog, /const airNear = uniform\(26\)/);
    assert.match(fog, /const airDensity = uniform\(\.0046\)/);
    assert.match(fog, /export function airTint\(direction:any, depthMix:any = float\(0\)\)/);
    // 白昼 tint 逐项沿用旧式，最后才按 uSkyBlend 与夜色层混合。
    assert.match(fog, /const cool = mix\(vec3\(\.012,\.026,\.062\),vec3\(\.205,\.378,\.66\),uSkyBlend\)/);
    assert.match(fog, /const forward = sun\.mul\(sun\)\.mul\(sun\)\.mul\(\.53\)\.add\(\.13\)\.mul\(uSkyBlend\)/);
    assert.match(fog, /const dayTint = mix\(cool,uSkyHorizon,forward\)/);
    assert.match(fog, /return mix\(nightTint, dayTint, uSkyBlend\)/);
    // 夜景：中距浅钢蓝 → 远处深蓝，且靠 uSunDir 侧有柔和银蓝抬升。
    assert.match(fog, /const lay = mix\(vec3\(\.070,\.115,\.220\),vec3\(\.040,\.063,\.135\),layer\)/);
    assert.match(fog, /const moonSide = s4\.mul\(low\.mul\(\.45\)\.add\(\.30\)\)/);
    // 距离分层从 airNear 后 40m 起到 +260m 完成，步行/列车平移起点。
    assert.match(fog, /const layer = smoothstep\(airNear\.add\(40\),airNear\.add\(260\),d\)/);
    assert.match(fog, /return vec4\(mix\(output\.rgb,airTint\(dir,layer\),haze\),output\.a\)/);
    // 未新增 uniform（原 10 个），未引入 pow 依赖。
    assert.equal((fog.match(/\buniform\(/g) || []).length, 10);
    assert.ok(!/\bpow\(/.test(fog));
})
