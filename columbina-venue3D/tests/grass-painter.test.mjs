import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// 轻量调色防回归：V12 重型逐片元混色已撤回，工作版回到 V11 草地着色 + 小幅红草调色。
// 只读源码/常数，不启动浏览器/GPU，不新增依赖。
const tone = await import('../src/components/grass/core/grassTone.ts');
const materialSrc = readFileSync(new URL('../src/components/grass/core/grassMaterial.ts', import.meta.url), 'utf8');
const lightSrc = readFileSync(new URL('../src/components/grass/core/grassLight.ts', import.meta.url), 'utf8');

const hex = (h) => {
    const n = parseInt(h.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

test('红草调色：V11 非绿区暖红基色小幅提亮、尖色保留，混合比在既有约束内', () => {
    assert.deepEqual(hex(tone.GRASS_ROSE_BASE), [0x8b, 0x2a, 0x38]);
    // 尖色保留 V11 原值：#eda091 会令 B-G 灰调差 15，超出既有 grass-moon 约束 |B-G|<=12，旧测试不得改动。
    assert.deepEqual(hex(tone.GRASS_ROSE_TIP), [0xec, 0x9c, 0x90]);
    assert.equal(tone.GRASS_ROSE_BASE_MIX, 0.70);
    assert.equal(tone.GRASS_ROSE_TIP_MIX, 0.68);

    const [br, bg, bb] = hex(tone.GRASS_ROSE_BASE);
    const [tr, tg, tb] = hex(tone.GRASS_ROSE_TIP);
    assert.ok(br > bg && br > bb, '草根染色应偏干玫瑰酒红');
    assert.ok(tr > tg && tr > tb, '草尖染色应偏干玫瑰');
    assert.ok(tone.GRASS_ROSE_TIP_MIX <= 0.7, '草尖混合比不得超过既有上限');
    assert.ok(tone.GRASS_FAR_TINT_LEVEL > 0.4 && tone.GRASS_FAR_TINT_LEVEL < 0.8, '远处色块保持中间调');
});

test('非绿区门控：玫瑰染色仍只作用于 roseW=oneMinus(greenK)，绿区/蓝花不受影响', () => {
    assert.ok(materialSrc.includes('const greenK = greenKNode;'));
    assert.ok(materialSrc.includes('const roseW = oneMinus(greenK);'));
    assert.ok(materialSrc.includes('const baseC = mix(rawBase, mix(rawBase, hexToVec3(GRASS_ROSE_BASE), float(GRASS_ROSE_BASE_MIX)), roseW);'));
    assert.ok(materialSrc.includes('const tipC = mix(rawTip, mix(rawTip, hexToVec3(GRASS_ROSE_TIP), float(GRASS_ROSE_TIP_MIX)), roseW);'));
    // 绿色区（月坑/南坡）判定保持原样，染色只在 roseW 一侧叠加。
    assert.ok(materialSrc.includes('vBiome.z') && materialSrc.includes('wCrater'));
});

test('重型逐片元混色已撤回：V12/V13 试验色阶与月光层不残留在工作版', () => {
    for (const key of [
        'GRASS_PATCH_WINE_TINT', 'GRASS_PATCH_ROSE_TINT', 'GRASS_WAVE_LIT_TINT', 'GRASS_WAVE_SHADE_TINT',
        'GRASS_NIGHT_ROSE_GAIN_SHADE', 'GRASS_NIGHT_ROSE_GAIN_LIT', 'GRASS_NIGHT_ROSE_FILL_TINT',
        'GRASS_FAR_DEPTH_START', 'GRASS_FAR_COOL_TINT', 'GRASS_BLADE_DAMP', 'GRASS_CLUMP_CONTRAST',
        'GRASS_LIGHT_MOON', 'GRASS_LIGHT_WINE', 'roseNight',
    ]) {
        assert.ok(!materialSrc.includes(key), `grassMaterial 不应残留 ${key}`);
    }
    for (const key of ['GRASS_LIGHT_MOON', 'GRASS_LIGHT_WINE', 'GRASS_LIGHT_MOON_GLOW', 'GRASS_LIGHT_HONEY']) {
        assert.ok(!lightSrc.includes(key), `grassLight 不应残留 ${key}`);
    }
    assert.ok(!tone.GRASS_LIGHT_MOON && !tone.GRASS_LIGHT_WINE && !tone.GRASS_BLADE_DAMP,
        'grassTone 不应残留重型试验常数');
    // V11 原有光斑层仍在（画师光斑/树影/条带/暖铜/宴会）。
    for (const key of ['GRASS_LIGHT_KEY', 'GRASS_LIGHT_SHADE', 'GRASS_LIGHT_STROKE',
        'GRASS_LIGHT_BAND', 'GRASS_LIGHT_COPPER']) {
        assert.ok(tone[key], `grassTone 缺少 V11 光斑项 ${key}`);
    }
    assert.ok(materialSrc.includes('grassPaintedGlow(vLand.w, paintedTip, paintedSeed, greenGuard)'),
        '片元辉光应回到 V11 的既有种子抽样入口');
});

test('着色器契约保持 V11：不新增 varying/uniform/纹理，旧夜色与绿区兜底仍在', () => {
    assert.equal((materialSrc.match(/\bvarying\(/g) || []).length, 6, '禁止新增 varying');
    assert.equal((materialSrc.match(/\buniform\(/g) || []).length, 1, '禁止新增 uniform');
    assert.equal((materialSrc.match(/\btexture\(/g) || []).length, 0, '禁止新增纹理采样');
    assert.equal((materialSrc.match(/\buniformArray\(/g) || []).length, 0, '禁止新增 uniform 数组');
    assert.ok(!materialSrc.includes('setRenderTarget') && !lightSrc.includes('setRenderTarget'), '禁止新增 pass');
    assert.ok(materialSrc.includes('const nightW = night.mul(mix(float(1.0), float(GRASS_NIGHT_GREEN_SCALE), greenK));'));
    assert.ok(materialSrc.includes('const farTint = mix(freshBase, freshTip, float(0.5)).mul(GRASS_FAR_TINT_LEVEL).mul(windFactor);'));
    assert.ok(materialSrc.includes('const nightGain = mix('));
    assert.ok(materialSrc.includes('finalColor = finalColor.mul(characterContactFactor(vWorldPos.xz, uSunDir));'));
});
