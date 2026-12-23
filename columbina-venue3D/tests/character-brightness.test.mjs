import { test, beforeEach } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
const {
    CHARACTER_BRIGHTNESS_LEVELS, DEFAULT_CHARACTER_BRIGHTNESS, parseCharacterBrightness,
    readCharacterBrightnessFromSearch, getCharacterBrightnessId, getCharacterBrightnessLevel,
    getCharacterBrightnessMultiplier, isValidCharacterBrightness, registerCharacterBrightnessLight,
    setCharacterBrightness, resetCharacterBrightnessRegistry,
} = await import('../src/core/characterBrightness.ts');

beforeEach(() => {
    resetCharacterBrightnessRegistry();
    setCharacterBrightness(DEFAULT_CHARACTER_BRIGHTNESS);
});

test('挡位表：0..4 五个整档，倍率随挡位单调压暗，缺省=3（柔和）', () => {
    assert.deepEqual(CHARACTER_BRIGHTNESS_LEVELS.map(l => l.id), [0, 1, 2, 3, 4]);
    assert.equal(DEFAULT_CHARACTER_BRIGHTNESS, 3);
    for (const kind of ['player', 'npc', 'sisters']) {
        for (let i = 1; i < CHARACTER_BRIGHTNESS_LEVELS.length; i++) {
            assert.ok(CHARACTER_BRIGHTNESS_LEVELS[i].multipliers[kind] < CHARACTER_BRIGHTNESS_LEVELS[i - 1].multipliers[kind], `${kind}@${i}`);
        }
    }
    assert.deepEqual(CHARACTER_BRIGHTNESS_LEVELS[0].multipliers, { player: 1, npc: 1, sisters: 1 });
    // 每个挡位下女神都被压得比主角更暗（原样除外）
    for (const level of CHARACTER_BRIGHTNESS_LEVELS) {
        if (level.id === 0) continue;
        assert.ok(level.multipliers.sisters < level.multipliers.player, `sisters@${level.id}`);
        assert.ok(level.multipliers.npc <= level.multipliers.player, `npc@${level.id}`);
    }
});

test('parse：只接受 0..4 的整数文本，其余一律 null', () => {
    assert.equal(parseCharacterBrightness('0'), 0);
    assert.equal(parseCharacterBrightness(' 3 '), 3);
    assert.equal(parseCharacterBrightness('4'), 4);
    for (const bad of ['', ' ', '5', '-1', '2.5', '1e1', 'abc', '04x', undefined, null]) {
        assert.equal(parseCharacterBrightness(bad), null, String(bad));
    }
});

test('readCharacterBrightnessFromSearch：缺省/非法回落到柔和档', () => {
    assert.equal(readCharacterBrightnessFromSearch(''), 3);
    assert.equal(readCharacterBrightnessFromSearch('?charbright=1'), 1);
    assert.equal(readCharacterBrightnessFromSearch('?a=1&charbright=3'), 3);
    assert.equal(readCharacterBrightnessFromSearch('charbright=0'), 0);
    assert.equal(readCharacterBrightnessFromSearch('?charbright=9'), 3);
    assert.equal(readCharacterBrightnessFromSearch('?charbright=abc'), 3);
    assert.equal(readCharacterBrightnessFromSearch('?other=1'), 3);
    assert.equal(readCharacterBrightnessFromSearch(undefined), 3);
});

test('缺省档位为 3，倍数与表一致；非法 set 返回 false 且不改状态', () => {
    assert.equal(getCharacterBrightnessId(), 3);
    assert.equal(getCharacterBrightnessLevel().name, '柔和');
    assert.equal(getCharacterBrightnessMultiplier('player'), 0.68);
    assert.equal(getCharacterBrightnessMultiplier('npc'), 0.62);
    assert.equal(getCharacterBrightnessMultiplier('sisters'), 0.38);
    assert.equal(isValidCharacterBrightness(4), true);
    assert.equal(isValidCharacterBrightness(5), false);
    assert.equal(isValidCharacterBrightness(1.5), false);
    assert.equal(setCharacterBrightness(9), false);
    assert.equal(getCharacterBrightnessId(), 3);
});

test('登记后跟随挡位：登记时立即应用，切换时同步，原样档回到基准', () => {
    const light = { intensity: 1 };
    registerCharacterBrightnessLight(light, 1, 'player');
    assert.equal(light.intensity, 0.68);
    assert.equal(setCharacterBrightness(4), true);
    assert.equal(light.intensity, 0.56);
    assert.equal(setCharacterBrightness(0), true);
    assert.equal(light.intensity, 1);
    assert.equal(setCharacterBrightness(2), true);
    assert.equal(light.intensity, 0.8);
});

test('按基准强度缩放；注销后不再被切换影响；同灯重复登记用引用计数', () => {
    const light = { intensity: 1 };
    const releaseA = registerCharacterBrightnessLight(light, 2, 'sisters');
    assert.equal(light.intensity, 0.76); // 2 × 0.38（默认柔和档）
    const releaseB = registerCharacterBrightnessLight(light, 2, 'sisters');
    releaseA();
    setCharacterBrightness(4);
    assert.equal(light.intensity, 0.56); // 仍有效（2 × 0.28）
    releaseB();
    setCharacterBrightness(0);
    assert.equal(light.intensity, 0.56); // 已注销：停在被切换前的值
    releaseB(); // 重复调用幂等
});

test('三类灯各自独立：主角/群像/女神在同一挡位下互不串扰', () => {
    const player = { intensity: 1 }, npc = { intensity: 1 }, sisters = { intensity: 1 };
    registerCharacterBrightnessLight(player, 1, 'player');
    registerCharacterBrightnessLight(npc, 1, 'npc');
    registerCharacterBrightnessLight(sisters, 1, 'sisters');
    setCharacterBrightness(3);
    assert.deepEqual([player.intensity, npc.intensity, sisters.intensity], [0.68, 0.62, 0.38]);
});
