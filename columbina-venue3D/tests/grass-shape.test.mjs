import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// 只读源码 + 纯数值模型，不启动浏览器/GPU。?gshape 开关通过模块 URL 传播，
// 让 query.ts 在各自的模块实例里读到对应的 window.location.search。
const src = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(name, ctx, next) {
        if (!name.startsWith('.') || !ctx.parentURL?.startsWith(src)) return next(name, ctx);
        const url = new URL(name, ctx.parentURL);
        if (!/\.\w+$/.test(url.pathname)) url.pathname += '.ts';
        url.search = new URL(ctx.parentURL).search;
        return next(url.href, ctx);
    },
});
const loadShape = (search = '') => {
    globalThis.window = { location: { search } };
    return import(`${src}components/grass/core/grassShape.ts${search}`);
};
const read = (rel) => readFileSync(new URL(`../src/components/grass/core/${rel}`, import.meta.url), 'utf8');

test('?gshape=0 回退旧型，缺省与 =1 开启', async () => {
    assert.equal((await loadShape('?gshape=0')).GRASS_SHAPE_ON, false);
    assert.equal((await loadShape('?gshape=1')).GRASS_SHAPE_ON, true);
    assert.equal((await loadShape('')).GRASS_SHAPE_ON, true);
    const shapeSrc = read('grassShape.ts');
    assert.ok(shapeSrc.includes("QNUM('gshape', 1)"), '必须走既有 QNUM 习惯');
    assert.ok(shapeSrc.includes('> 0'), '?gshape=0 必须能关');
});

test('叶形：根更宽、下段更饱满、叶尖单调收束，平均宽度不降', async () => {
    const s = await loadShape('');
    for (const [baseWidth, tipThin] of [[0.35, 0.9], [0.35, 0.6], [0.5, 1.2]]) {
        const oldRoot = s.legacyLeafWidthFactor(0, baseWidth, tipThin);
        const newRoot = s.shapedLeafWidthFactor(0, baseWidth, tipThin);
        assert.ok(newRoot > oldRoot * 2, `根宽应明显增加：${oldRoot} → ${newRoot}`);
        assert.ok(newRoot <= 1.2, `根宽不能膨胀失控：${newRoot}`);
        assert.equal(s.shapedLeafWidthFactor(1, baseWidth, tipThin), 0, '叶尖必须收束到 0');

        let prev = newRoot;
        let oldSum = 0, newSum = 0;
        for (let i = 1; i <= 100; i++) {
            const t = i / 100;
            const w = s.shapedLeafWidthFactor(t, baseWidth, tipThin);
            assert.ok(w <= prev + 1e-12, `宽度必须单调收束（t=${t}: ${prev} → ${w}）`);
            assert.ok(w <= s.shapedLeafWidthFactor(t - 0.01, baseWidth, tipThin) + 1e-12);
            prev = w;
            oldSum += s.legacyLeafWidthFactor(t - 0.005, baseWidth, tipThin) * 0.01;
            newSum += s.shapedLeafWidthFactor(t - 0.005, baseWidth, tipThin) * 0.01;
        }
        assert.ok(newSum > oldSum, '平均叶宽不应变窄');
        assert.ok(newSum < oldSum * 1.4, `平均叶宽上涨应有界：${oldSum} → ${newSum}`);
        // 下段（t≤0.4）比旧型宽松，上段（t≥0.5）收得更细 → 根宽尖细的叶形。
        for (const t of [0, 0.25, 0.4]) {
            assert.ok(s.shapedLeafWidthFactor(t, baseWidth, tipThin) >= s.legacyLeafWidthFactor(t, baseWidth, tipThin) - 1e-12, `下段 t=${t} 不应变窄`);
        }
        for (const t of [0.5, 0.7, 0.85, 0.95]) {
            assert.ok(s.shapedLeafWidthFactor(t, baseWidth, tipThin) <= s.legacyLeafWidthFactor(t, baseWidth, tipThin) + 1e-12, `上段 t=${t} 应收束`);
        }
    }
});

test('控制点：更挺拔（拱弯更小、中段更高），草尖高度与草根位置完全不动', async () => {
    const s = await loadShape('');
    for (const type of [0, 1, 2]) for (const [height, bend] of [[0.4, 0.2], [0.6, 0.5], [0.8, 0.6]]) {
        const old = s.legacyLeafControlPoints(type, height, bend);
        const now = s.shapedLeafControlPoints(type, height, bend);
        assert.deepEqual(now.p3, [0, height, 0], '草尖不得整体抬高（p3 保持原高）');
        assert.deepEqual(now.p1.slice(0, 1), [0]);
        assert.deepEqual(now.p2.slice(0, 1), [0], '根点/中心轴不动');
        assert.ok(now.p1[1] > old.p1[1] && now.p2[1] > old.p2[1], `控制点应更靠上（更挺拔）：${old.p1[1]}/${old.p2[1]} → ${now.p1[1]}/${now.p2[1]}`);
        assert.ok(now.p1[2] < old.p1[2] && now.p2[2] < old.p2[2], `静态拱弯应更小：${old.p1[2]}/${old.p2[2]} → ${now.p1[2]}/${now.p2[2]}`);
        // 旧的 p3 z 本来就是 0；新控制点全部在 p3 下方（不产生额外抬升）。
        assert.ok(now.p1[1] < height && now.p2[1] < height);
    }
    // 旧型镜像与改前公式一致（防回退时偷偷改旧档）。
    const legacy = s.legacyLeafControlPoints(2, 1, 1);
    assert.deepEqual(legacy.p1, [0, 0.3, 0.7]);
    assert.deepEqual(legacy.p2, [0, 0.65, 1.0]);
    assert.equal(s.legacyLeafWidthFactor(0.5, 0.35, 0.9), 0.85 * Math.pow(0.5, 0.9));
});

test('风：原 0..4.5 压成柔和幅度，保留单调/成片变化且随风向仍可压草', async () => {
    const s = await loadShape('');
    assert.equal(s.softenWind(0), 0);
    let prev = 0;
    for (let w = 0.05; w <= 4.5; w += 0.05) {
        const v = s.softenWind(w);
        assert.ok(v > prev, '柔和映射必须保持单调（顺风起伏有强弱层次）');
        prev = v;
    }
    assert.ok(s.softenWind(4.5) < 2.0, `最大风强仍应克制：${s.softenWind(4.5)}`);
    assert.ok(s.softenWind(4.5) > 0.8, '大风仍要能压草，不能软成 0');
    // 参考档（fbm 0..4.5）与缓存档（约 1.575..2.925）都保留可见强弱差。
    assert.ok(s.softenWind(0.35) > 0.15 && s.softenWind(0.35) < 0.5, '小风仍有轻微呼吸');
    assert.ok(s.softenWind(2.925) - s.softenWind(1.575) > 0.15, '缓存档风强差被过度抹平');
    // 旧型 tip push = 0.25*h*raw，新型 = 0.25*h*soften(raw)：近景倒伏明显减弱。
    assert.ok(s.softenWind(4.5) * 2 < 4.5, '最大风强应至少压到旧型的 1/2 以下');
    assert.ok(s.GRASS_WIND_FACING_SCALE > 0 && s.GRASS_WIND_FACING_SCALE <= 0.4, '顺风朝向只剩少量牵引');
});

test('朝向：已有簇/叶种子打散同向排列，幅度足以破除平行倒伏', async () => {
    const s = await loadShape('');
    assert.equal(s.yawDispersion(0.5, 0.5), 0);
    assert.ok(Math.abs(s.yawDispersion(1, 0.5)) > 0.25, '逐叶种子应能明显偏转');
    assert.ok(Math.abs(s.yawDispersion(0.5, 1)) > 0.2, '逐簇种子应能明显偏转');
    const hits = new Set();
    for (let i = 0; i < 20; i++) {
        const disp = s.yawDispersion((i * 7 % 20) / 20, (i * 13 % 20) / 20);
        assert.ok(Math.abs(disp) <= (s.GRASS_YAW_BLADE + s.GRASS_YAW_CLUMP) / 2 + 1e-12);
        hits.add(Math.round(disp * 100));
    }
    assert.ok(hits.size > 15, '组合种子应产生多样朝向');
    // 摆动相位：不同簇/叶错峰，同时随世界坐标行进。
    const a = s.shapedSwayPhase(0, 0, 1, -0.8, 0.2, 0.3);
    const b = s.shapedSwayPhase(0, 0, 1, -0.8, 0.2, 0.7);
    const c = s.shapedSwayPhase(0, 0, 1, -0.8, 0.8, 0.3);
    const d = s.shapedSwayPhase(3, 0, 1, -0.8, 0.2, 0.3);
    assert.ok(Math.abs(a - b) > 0.3 && Math.abs(a - c) > 0.3, '簇/叶应错开相位');
    assert.ok(Math.abs(a - d) > 0.3, '相位应随世界坐标传播');
    assert.ok(s.GRASS_SWAY_GAIN > 0 && s.GRASS_SWAY_GAIN <= 1.5);
    assert.ok(s.GRASS_SWAY_HIGH > 0 && s.GRASS_SWAY_HIGH < 0.8, '高频小颤应比旧 0.8 更克制');
});

test('着色器契约：不新增 varying/uniform/噪声/纹理，回退分支仍在', () => {
    const material = read('grassMaterial.ts');
    const helpers = read('shaderHelpers.ts');
    const compute = read('grassCompute.ts');
    assert.equal((material.match(/\bvarying\(/g) || []).length, 6, '禁止新增 varying');
    assert.equal((material.match(/\buniform\(/g) || []).length, 1, '禁止新增 uniform');
    assert.equal((material.match(/\btexture\(/g) || []).length, 0, '草叶顶点/片元都不新增纹理采样');

    const vertexBlock = material.slice(material.indexOf('const grassVertex'), material.indexOf('material.positionNode'));
    assert.ok(vertexBlock.length > 0);
    for (const key of ['mx_fractal_noise', 'mx_noise', 'texture(', 'varying(', 'uniform(']) {
        assert.ok(!vertexBlock.includes(key), `顶点形状改动不得引入 ${key}`);
    }
    for (const key of ['GRASS_SHAPE_ON', 'softenGrassWind', 'GRASS_YAW_BLADE', 'GRASS_YAW_CLUMP',
        'applyVertexSwayShaped', 'GRASS_LEAF_ROOT_GAIN', 'GRASS_LEAF_SHOULDER',
        'getBezierControlPoints(bladeType, height, bend, GRASS_SHAPE_ON)']) {
        assert.ok(vertexBlock.includes(key), `顶点缺少 gshape 改动 ${key}`);
    }
    // 回退分支必须原样保留旧调用/旧式。
    for (const key of ['applyWindPush(getWindDir)(p1, p2, p3, windStrength, height)',
        'applyVertexSway(', 't.add(uniforms.uBaseWidth).mul(pow(float(1.0).sub(t), uniforms.uTipThin))']) {
        assert.ok(vertexBlock.includes(key), `缺少 ?gshape=0 旧分支：${key}`);
    }
    assert.ok(vertexBlock.includes('W.z.mul(rotCos).sub(W.x.mul(rotSin))'), '顺风推挤需先转到叶片本地系');
    // 参考档风向牵引与缓存档共用同一柔化系数。
    assert.ok(compute.includes('GRASS_SHAPE_ON') && compute.includes('softenGrassWind(wind)') &&
        compute.includes('GRASS_WIND_FACING_SCALE'));
    assert.ok(helpers.includes('softenGrassWind') && helpers.includes('applyVertexSwayShaped'));
    assert.ok(helpers.includes('getBezierControlPoints = (') && helpers.includes('shaped = false'), '缺省参数保证旧调用不变');
    // 夜色、接触阴影、绿红区保持原样。
    assert.ok(material.includes('characterContactFactor(vWorldPos.xz, uSunDir)'));
    assert.ok(material.includes('const nightW = night.mul(mix(float(1.0), float(GRASS_NIGHT_GREEN_SCALE), greenK));'));
});
