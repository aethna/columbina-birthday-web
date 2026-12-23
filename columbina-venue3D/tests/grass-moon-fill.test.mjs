import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// 夜色草海补光：纯数值镜像 + 着色器源码契约（不启动浏览器/GPU，不新增依赖）。
const loadTone = () => import('../src/components/grass/core/grassTone.ts');
const src = readFileSync(new URL('../src/components/grass/core/grassMaterial.ts', import.meta.url), 'utf8');

const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
const mul = (c, g) => c.map((v, i) => v * g[i]);

test('夜色暗叶/亮叶反差收束，暗面下限色彩为蓝紫玫瑰且保住绿相', async () => {
    const t = await loadTone();
    const oldRoot = [0.60, 0.66, 1.12];
    const oldTip = [0.88, 0.95, 1.10];
    const root = t.GRASS_NIGHT_ROOT_GAIN;
    const tip = t.GRASS_NIGHT_TIP_GAIN;

    assert.ok(root[0] > oldRoot[0] + 0.1, '夜色草根红通道应明显抬起，避免暗叶发黑');
    assert.ok(root[0] < 0.8 && root[1] < 0.8, '草根仍克制，不整体提亮');
    assert.ok(root[2] > root[0] && root[2] > root[1], '草根保持冷蓝紫');
    assert.ok(luma(tip) <= luma(oldTip) + 1e-9, '亮尖不继续加亮');
    const oldRatio = luma(mul([1, 1, 1], oldRoot)) / luma(mul([1, 1, 1], oldTip));
    const newRatio = luma(root) / luma(tip);
    assert.ok(newRatio > oldRatio + 0.03, `根/尖夜色增益对比应收束：${oldRatio} → ${newRatio}`);

    assert.ok(t.GRASS_NIGHT_AO_RELIEF > 0.35 && t.GRASS_NIGHT_AO_RELIEF <= 0.6, '根系白压暗缓解应适度');
    const rootAo = 0.35 + (1 - 0.35) * t.GRASS_NIGHT_AO_RELIEF;
    assert.ok(rootAo > 0.58 && rootAo < 0.8, `夜色草根 AO 明度下限应抬高：${rootAo}`);

    const fill = t.GRASS_NIGHT_FILL;
    const fillGreen = t.GRASS_NIGHT_FILL_GREEN;
    assert.ok(fill[2] > fill[0] && fill[0] > fill[1], '填充下限应为蓝紫玫瑰');
    assert.ok(fillGreen[1] > fillGreen[0] && fillGreen[1] > fillGreen[2], '绿色区下限保持绿相');
    assert.ok(luma(fill) > 0.02 && luma(fill) < 0.06, `填充应成柔和下限而非雾：${luma(fill)}`);
    assert.ok(luma(fillGreen) < luma(fill), '绿色区下限不应比玫瑰区更亮');
    assert.ok(t.GRASS_NIGHT_FILL_LO > 0 && t.GRASS_NIGHT_FILL_LO < t.GRASS_NIGHT_FILL_HI && t.GRASS_NIGHT_FILL_HI < 0.6,
        '填充只作用于暗叶');
    assert.ok(t.GRASS_NIGHT_WAVE > 0 && t.GRASS_NIGHT_WAVE <= 0.4, '月光起伏幅度受控');

    const rootGlow = luma(t.GRASS_NIGHT_GLOW_ROOT);
    const tipGlow = luma(t.GRASS_NIGHT_GLOW_TIP);
    assert.ok(rootGlow > luma([0.010, 0.013, 0.032]), '夜色草根补光下限应抬高');
    assert.ok(rootGlow / tipGlow > luma([0.010, 0.013, 0.032]) / tipGlow, '根/尖补光下限差收束');
});

test('数值镜像：只抬暗叶，亮尖基本不动，成片起伏均值 1', async () => {
    const t = await loadTone();
    // 与 grassMaterial 同口径的夜间颜色：草根/草尖代表反照率 + AO + 夜色增益 + 会场草根收色 + 暗叶填充。
    const venueRose = [0.145, 0.090, 0.115];
    const rootAlbedo = [0.145, 0.030, 0.030], tipAlbedo = [0.687, 0.238, 0.194];
    const fillK = (l) => 1 - smooth(t.GRASS_NIGHT_FILL_LO, t.GRASS_NIGHT_FILL_HI, l);
    const nightColor = (albedo, height, aoBase, gains, relief, withFill) => {
        const ao = aoBase + (1 - aoBase) * relief * t.GRASS_NIGHT_AO_RELIEF;
        let c = mul(albedo, gains).map((v) => v * ao);
        const rootMask = 1 - smooth(0.12, 0.62, height);
        c = mix(c, venueRose, rootMask * 0.55);
        if (withFill) {
            const f = t.GRASS_NIGHT_FILL.map((v) => v * fillK(luma(c)));
            c = c.map((v, i) => v + f[i]);
        }
        return c;
    };
    const oldRoot = nightColor(rootAlbedo, 0, 0.35, [0.60, 0.66, 1.12], 0, false);
    const oldTip = nightColor(tipAlbedo, 1, 1, [0.88, 0.95, 1.10], 0, false);
    const newRoot = nightColor(rootAlbedo, 0, 0.35, t.GRASS_NIGHT_ROOT_GAIN, 1, true);
    const newTip = nightColor(tipAlbedo, 1, 1, t.GRASS_NIGHT_TIP_GAIN, 1, true);

    assert.ok(luma(newRoot) > luma(oldRoot) * 1.3, `暗叶应明显抬离黑位：${luma(oldRoot)} → ${luma(newRoot)}`);
    assert.ok(luma(newRoot) < luma(oldRoot) * 2, '暗叶不能整体提亮成雾');
    assert.ok(luma(newRoot) < luma(newTip) * 0.55, '暗叶/亮叶反差应收束但保留层次');
    assert.ok(Math.abs(luma(newTip) - luma(oldTip)) / luma(oldTip) < 0.1, '亮尖基本不动');
    assert.ok((luma(newTip) - luma(newRoot)) < (luma(oldTip) - luma(oldRoot)) * 0.9, '亮暗绝对反差应下降');

    // 填充只由反照率亮度控制，暗→亮单调淡出；风浪/top patch 都是已有乘性项，均值 1。
    let prev = 1;
    for (let l = 0.02; l <= 0.5; l += 0.01) {
        const k = fillK(l);
        assert.ok(k <= prev + 1e-12 && k >= 0 && k <= 1, `填充淡出应单调：${l}`);
        prev = k;
    }
    assert.ok(fillK(0.02) > 0.99 && fillK(t.GRASS_NIGHT_FILL_HI) === 0, '亮尖不填、暗叶全量');
    // 已有风浪 windWave∈[-1,1] × windFade∈[0,1]；均值 0、幅度 ≤ GRASS_NIGHT_WAVE。
    assert.ok(t.GRASS_NIGHT_WAVE < t.GRASS_WIND_SWEEP * 5, '月光起伏不能变成高频闪动');
});

test('着色器源码契约：填充复用既有变量、夜晚门控、接触阴影最后乘入', async () => {
    const fillAt = src.indexOf('const moonFill');
    const contactAt = src.indexOf('characterContactFactor(vWorldPos.xz, uSunDir)');
    assert.ok(fillAt > 0, '缺少暗叶填充实现');
    assert.ok(contactAt > fillAt, '接触阴影必须在暗叶填充之后乘入');
    assert.ok(src.includes('finalColor = finalColor.mul(characterContactFactor(vWorldPos.xz, uSunDir));'),
        '接触阴影保持直接乘在最终草色上');
    assert.ok(src.indexOf('VENUE_NIGHT_SOFT_ROSE') < fillAt, '填充应在会场草根收色之后，避免被覆盖');

    const fillBlock = src.slice(fillAt, contactAt);
    for (const key of ['GRASS_NIGHT_FILL', 'GRASS_NIGHT_FILL_GREEN', 'greenK', 'oneMinus', 'smoothstep',
        'nightW', 'windWave', 'windFade', 'GRASS_NIGHT_WAVE', 'patchFactor']) {
        assert.ok(fillBlock.includes(key), `暗叶填充缺少既有变量 ${key}`);
    }
    assert.ok(!fillBlock.includes('cameraPosition') && !fillBlock.includes('uTime'), '填充不得追镜头/自造时间');
    assert.ok((src.match(/nightW\.mul\(GRASS_NIGHT_AO_RELIEF\)/g) || []).length === 1, 'AO 缓解只作用于草色一处');
    const roughnessBlock = src.slice(src.indexOf('material.roughnessNode'), src.indexOf('material.envNode'));
    assert.ok(!roughnessBlock.includes('GRASS_NIGHT_AO_RELIEF') && src.indexOf('material.envNode') > 0,
        'AO 缓解不改 roughness');
    assert.ok(!src.slice(src.indexOf('material.envNode')).includes('GRASS_NIGHT_AO_RELIEF'), 'AO 缓解不改 env');
    assert.ok(src.includes('mix(ao, float(1.0), nightW.mul(GRASS_NIGHT_AO_RELIEF))'), 'AO 缓解必须由 nightW 门控');
    assert.ok(src.includes('const nightW = night.mul(mix(float(1.0), float(GRASS_NIGHT_GREEN_SCALE), greenK));'),
        '夜色权重保持白天/真空为 0 且绿色区减弱');
    assert.ok(fillBlock.includes('.mul(nightW)'), '暗叶填充必须由 nightW 门控（白天/真空不变）');

    assert.equal((src.match(/\bvarying\(/g) || []).length, 6, '禁止新增 varying');
    assert.equal((src.match(/\buniform\(/g) || []).length, 1, '禁止新增 uniform');
    assert.ok(!fillBlock.includes('texture(') && !fillBlock.includes('setRenderTarget'), '禁止新增纹理/pass');
});
