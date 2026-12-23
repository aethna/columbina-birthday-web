/**
 * banquet-flicker.test.mjs —— 生日宴烛光微动的定向测试。
 * 只验证 CandleGlow.ts 的纯逻辑与 Banquet.tsx 接线；不启动浏览器、不跑全量测试。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const {
    CANDLE_GLOW_NAME,
    CANDLE_FLICKER_GAIN,
    CANDLE_FLICKER_HALO_AMP,
    CANDLE_FLICKER_POOL_AMP,
    CANDLE_FLICKER_PHASE_STEP,
    candleFlickerWave,
    planCandleGlow,
    createCandleGlow,
    createCandleFlicker,
} = await import('../src/components/venue/CandleGlow.ts');

const TABLE_TOP = 0.78;
const CANDLES = [
    { x: -1.0, y: TABLE_TOP, z: 0.0, flames: [{ x: -1.0, y: 1.02, z: 0.0 }] },
    { x: 1.0, y: TABLE_TOP, z: 0.0, flames: [{ x: 1.0, y: 1.02, z: 0.0 }] },
    { x: 0.0, y: TABLE_TOP, z: -1.0, flames: [{ x: 0.0, y: 1.02, z: -1.0 }] },
    { x: 0.0, y: TABLE_TOP, z: 1.0, flames: [{ x: 0.0, y: 1.02, z: 1.0 }] },
];
const PLATES = [
    { x: -1.2, y: TABLE_TOP + 0.045, z: 0.1 },
    { x: 1.2, y: TABLE_TOP + 0.045, z: 0.1 },
    { x: 0.1, y: TABLE_TOP + 0.045, z: -1.2 },
    { x: 0.1, y: TABLE_TOP + 0.045, z: 1.2 },
];

function plan() {
    return planCandleGlow({ candles: CANDLES, plates: PLATES, tabletopY: TABLE_TOP });
}

function vertexBase(patches, q) {
    const p = patches[q];
    return [
        p.color[0] * p.strength,
        p.color[1] * p.strength,
        p.color[2] * p.strength,
    ];
}

test('规划：每片预计算最近烛台；桌面/焰晕/盘面共享下标，四组相位错开', () => {
    const patches = plan();
    const table = patches.filter((p) => p.kind === 'table');
    const halo = patches.filter((p) => p.kind === 'halo');
    const plate = patches.filter((p) => p.kind === 'plate');
    assert.equal(table.length, CANDLES.length);
    assert.equal(halo.length, CANDLES.length * 2, '每个真实火苗两片十字柔光');
    assert.equal(plate.length, PLATES.length);

    for (let i = 0; i < CANDLES.length; i++) {
        assert.equal(table[i].candleIndex, i, '桌面光池归属自己的烛台');
        assert.equal(plate[i].candleIndex, i, '盘面光池取最近烛台');
        assert.deepEqual(
            halo.filter((p) => p.candleIndex === i).length,
            2,
            '同一烛台的两片十字柔光共享一个烛台下标',
        );
    }
    assert.ok(CANDLE_FLICKER_PHASE_STEP > 0 && CANDLE_FLICKER_PHASE_STEP < Math.PI,
        '相位差应让四组略错开而不是完全反相');

    const t = 0.73;
    const waves = CANDLES.map((_, i) => candleFlickerWave(t, i));
    assert.equal(new Set(waves.map((v) => v.toFixed(6))).size, CANDLES.length,
        '四支蜡烛在同一时刻的波形应彼此错开');
    for (const w of waves) assert.ok(w >= -1 - 1e-12 && w <= 1 + 1e-12, '归一化波形范围 [-1,1]');
});

test('微动只写原 color 属性：单批网格/材质/几何不变，基准 ×1.10，焰晕 ±8% 光池 ±5%', () => {
    const patches = plan();
    const mesh = createCandleGlow(patches);
    assert.ok(mesh);
    assert.equal(mesh.name, CANDLE_GLOW_NAME);
    const pos = mesh.geometry.getAttribute('position');
    const uv = mesh.geometry.getAttribute('uv');
    const colorAttr = mesh.geometry.getAttribute('color');
    const index = mesh.geometry.getIndex();
    const material = mesh.material;
    const base = Array.from(colorAttr.array);
    const versionBefore = colorAttr.version;
    const flicker = createCandleFlicker(mesh, { hz: 0 });
    assert.ok(flicker, '有烛光贴片时应能建立微动会话');
    assert.equal(flicker.candleCount, CANDLES.length);
    assert.equal(flicker.gain, CANDLE_FLICKER_GAIN);
    assert.ok(flicker.gain >= 1.08 && flicker.gain <= 1.12, '基准增益落在 8~12%');

    const t = 0.73;
    assert.equal(flicker.update(t), true);
    assert.equal(flicker.update(t), false, '同一时间不重复写缓冲');
    assert.equal(mesh.geometry.getAttribute('position'), pos);
    assert.equal(mesh.geometry.getAttribute('uv'), uv);
    assert.equal(mesh.geometry.getAttribute('color'), colorAttr);
    assert.equal(mesh.geometry.getIndex(), index);
    assert.equal(mesh.material, material, '不新增材质/绘制');
    assert.ok(colorAttr.version > versionBefore, '更新的是原 color BufferAttribute');
    const waves = flicker.waves;
    for (let c = 0; c < CANDLES.length; c++) {
        assert.ok(Math.abs(waves[c] - candleFlickerWave(t, c)) < 1e-6, 'Float32 波形缓存应与纯函数一致');
    }
    for (let q = 0; q < patches.length; q++) {
        const p = patches[q];
        const amp = p.kind === 'halo' ? CANDLE_FLICKER_HALO_AMP : CANDLE_FLICKER_POOL_AMP;
        const factor = flicker.gain * (1 + amp * waves[p.candleIndex]);
        const expected = vertexBase(patches, q);
        for (let k = 0; k < 4; k++) {
            const i = (q * 4 + k) * 3;
            for (let ch = 0; ch < 3; ch++) {
                assert.ok(
                    Math.abs(colorAttr.array[i + ch] - expected[ch] * factor) < 1e-6,
                    `patch ${q} vertex ${k} channel ${ch} 应按烛台波形缩放`,
                );
            }
        }
    }
});

test('强度边界：焰晕 ±8%、光池 ±5%，同烛台同相，不同烛台不同相；确定性可复现', () => {
    const patches = plan();
    const meshA = createCandleGlow(patches);
    const meshB = createCandleGlow(patches);
    const flickerA = createCandleFlicker(meshA, { hz: 0 });
    const flickerB = createCandleFlicker(meshB, { hz: 0 });
    assert.ok(flickerA && flickerB);
    const colorA = meshA.geometry.getAttribute('color');
    const colorB = meshB.geometry.getAttribute('color');

    for (let step = 0; step < 80; step++) {
        const t = step * 0.37;
        assert.equal(flickerA.update(t), true);
        assert.equal(flickerB.update(t), true);
        assert.deepEqual(Array.from(colorA.array), Array.from(colorB.array),
            '同输入同时间应得到完全相同的结果（无随机闪烁）');
        for (let q = 0; q < patches.length; q++) {
            const p = patches[q];
            const amp = p.kind === 'halo' ? CANDLE_FLICKER_HALO_AMP : CANDLE_FLICKER_POOL_AMP;
            const base = vertexBase(patches, q);
            const i = q * 4 * 3;
            const ratio = colorA.array[i] / base[0] / flickerA.gain;
            assert.ok(ratio >= 1 - amp - 1e-9 && ratio <= 1 + amp + 1e-9,
                `${p.kind} 相对基准的波动不得超过 ±${amp * 100}%`);
            if (p.kind === 'halo') {
                assert.ok(ratio >= 1 - CANDLE_FLICKER_HALO_AMP - 1e-9);
                assert.ok(ratio <= 1 + CANDLE_FLICKER_HALO_AMP + 1e-9);
            } else {
                assert.ok(ratio >= 1 - CANDLE_FLICKER_POOL_AMP - 1e-9);
                assert.ok(ratio <= 1 + CANDLE_FLICKER_POOL_AMP + 1e-9);
            }
        }
    }

    // 同一烛台的桌面/焰晕/盘面共享同一个归一化波形。
    const t = 0.73;
    flickerA.update(t);
    const table0 = patches.find((p) => p.kind === 'table' && p.candleIndex === 0);
    const halo0 = patches.find((p) => p.kind === 'halo' && p.candleIndex === 0);
    const plate0 = patches.find((p) => p.kind === 'plate' && p.candleIndex === 0);
    for (const p of [table0, halo0, plate0]) {
        const q = patches.indexOf(p);
        const amp = p.kind === 'halo' ? CANDLE_FLICKER_HALO_AMP : CANDLE_FLICKER_POOL_AMP;
        const base = vertexBase(patches, q);
        const i = q * 4 * 3;
        const wave = (colorA.array[i] / base[0] / flickerA.gain - 1) / amp;
        assert.ok(Math.abs(wave - flickerA.waves[0]) < 1e-5,
            `${p.kind} 应与同烛台其它贴片同相`);
    }
    const waveTable = (colorA.array[patches.indexOf(table0) * 12] / vertexBase(patches, patches.indexOf(table0))[0]
        / flickerA.gain - 1) / CANDLE_FLICKER_POOL_AMP;
    const waveTable1 = (colorA.array[patches.findIndex((p) => p.kind === 'table' && p.candleIndex === 1) * 12]
        / vertexBase(patches, patches.findIndex((p) => p.kind === 'table' && p.candleIndex === 1))[0]
        / flickerA.gain - 1) / CANDLE_FLICKER_POOL_AMP;
    assert.notEqual(waveTable.toFixed(6), waveTable1.toFixed(6), '不同烛台应略错开相位');
});

test('30 Hz 限频、冻结固定；无烛光网格时返回 null（不产生额外开销）', () => {
    const patches = plan();
    const mesh = createCandleGlow(patches);
    const flicker = createCandleFlicker(mesh);
    assert.ok(flicker);
    assert.equal(flicker.update(0), true);
    assert.equal(flicker.update(0.01), false, '低于 1/30 s 的帧不重写颜色缓冲');
    assert.equal(flicker.update(1 / 30 + 1e-4), true);
    assert.equal(flicker.update(1 / 30 + 0.02), false);
    assert.equal(flicker.update(2 / 30 + 2e-4), true);

    const frozenMesh = createCandleGlow(patches);
    const frozen = createCandleFlicker(frozenMesh, { freezeTime: 1.25, hz: 0 });
    assert.ok(frozen);
    assert.equal(frozen.update(10), true);
    const fixed = Array.from(frozenMesh.geometry.getAttribute('color').array);
    assert.equal(frozen.update(20), false, '冻结时间下第二次不再写入');
    assert.deepEqual(Array.from(frozenMesh.geometry.getAttribute('color').array), fixed);

    const liveMesh = createCandleGlow(patches);
    const live = createCandleFlicker(liveMesh, { hz: 0 });
    assert.ok(live);
    live.update(1.25);
    assert.deepEqual(Array.from(liveMesh.geometry.getAttribute('color').array), fixed,
        '?tfreeze=1.25 应等于实时时间 1.25 s 的确定性状态');

    assert.equal(createCandleGlow([]), null, '无贴片不占 draw call');
    assert.equal(createCandleFlicker({ userData: {}, geometry: { getAttribute: () => null } }), null,
        '没有烛光颜色属性时不建会话');
});

test('Banquet.tsx 接线：默认启用、?bflicker=0 关、?tfreeze 定格、只在 group.visible 且贴片存在时更新', () => {
    const source = readFileSync(new URL('../src/components/venue/Banquet.tsx', import.meta.url), 'utf8');
    assert.ok(source.includes("QNUM('bflicker', 1)"), '需要 ?bflicker=0 开关');
    assert.ok(source.includes("QNUM('tfreeze')"), '需要 ?tfreeze 定格语义');
    assert.ok(/if \(FLICKER_ON\)/.test(source), '?bflicker=0 时不得创建/运行微动会话');
    assert.ok(/createCandleFlicker\(glow, \{ freezeTime: T_FREEZE \}\)/.test(source),
        '微动挂在原单个烛光 mesh 上，并传入冻结时间');
    assert.ok(/if \(group\.visible\) \{[\s\S]*?flicker\.update\(clock\.elapsedTime\)/.test(source),
        '只在已有可见性 useFrame 中、group.visible 时更新');
    assert.ok(source.includes('root.userData.banquetCandleFlicker'), '会话需挂在组上，逐帧不遍历场景');
    assert.doesNotMatch(source, /from\s+['"][^'"]*core\/store\/gameStore['"]/,
        'Banquet.tsx 不得引入 gameStore.ts');
    assert.doesNotMatch(source, /from\s+['"][^'"]*core\/shaders\/uniforms['"]/,
        'Banquet.tsx 不得引入 core/shaders/uniforms');
    const candleSource = readFileSync(
        new URL('../src/components/venue/CandleGlow.ts', import.meta.url), 'utf8',
    );
    assert.doesNotMatch(candleSource, /from\s+['"][^'"]*(gameStore|core\/shaders\/uniforms)/,
        'CandleGlow.ts 必须保持轻量，供 grass-shader 导入链使用');
});
