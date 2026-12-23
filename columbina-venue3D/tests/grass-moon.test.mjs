import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// P3 风格化草原：干玫瑰酒红主调、夜色蓝紫根/银蓝尖、低频风浪色块的数值镜像与
// 着色器源码契约检查（不启动浏览器/GPU，不新增依赖）。
const loadTone = () => import('../src/components/grass/core/grassTone.ts');
const src = readFileSync(new URL('../src/components/grass/core/grassMaterial.ts', import.meta.url), 'utf8');

const hex = (h) => {
    const n = parseInt(h.replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

test('P3 色调常数：干玫瑰酒红主调、夜色冷蓝紫根与细银蓝尖，幅度克制', async () => {
    const t = await loadTone();
    const [br, bg, bb] = hex(t.GRASS_ROSE_BASE);
    const [tr, tg, tb] = hex(t.GRASS_ROSE_TIP);
    assert.ok(br > bg && br > bb, '草根染色应偏干玫瑰酒红');
    assert.ok(br + bg + bb < 3 * 110, '草根不应被提亮成浅色');
    assert.ok(tr > tg && tr > tb, '草尖染色应偏干玫瑰');
    assert.ok(Math.abs(tb - tg) <= 12, '草尖应带一点灰调而不是纯橙');
    assert.ok(t.GRASS_ROSE_BASE_MIX > 0 && t.GRASS_ROSE_BASE_MIX <= 0.7);
    assert.ok(t.GRASS_ROSE_TIP_MIX > 0 && t.GRASS_ROSE_TIP_MIX <= 0.7);

    const [rr, rg, rb] = t.GRASS_NIGHT_ROOT_GAIN;
    const [nr, ng, nb] = t.GRASS_NIGHT_TIP_GAIN;
    assert.ok(rb > rr && rb > rg, '夜色草根应偏冷蓝紫');
    assert.ok(rr < 0.8 && rg < 0.8, '夜色草根增益需克制');
    assert.ok(nb >= nr && nb >= ng && nr > 0.8, '夜色草尖应为柔和细银蓝');
    assert.ok(nr >= rr, '草尖夜色不应比草根更暗');
    assert.ok(t.GRASS_NIGHT_GREEN_SCALE > 0 && t.GRASS_NIGHT_GREEN_SCALE < 1, '绿色区域夜间增益应减弱但保留');
    assert.ok(t.GRASS_NIGHT_FAR_GLOW > 0 && t.GRASS_NIGHT_FAR_GLOW < 1, '远处补光应随距离收窄');
    assert.ok(t.GRASS_FAR_TINT_LEVEL > 0.4 && t.GRASS_FAR_TINT_LEVEL < 0.8, '远处色块应为中间调');

    assert.ok(t.GRASS_SPARK_STRENGTH > 0 && t.GRASS_SPARK_STRENGTH <= 0.15, '点光需少量克制');
    assert.ok(t.GRASS_SPARK_THRESHOLD_LO > 0.95 && t.GRASS_SPARK_THRESHOLD_HI <= 1, '点光只抽样极少数叶片');
    assert.ok(t.GRASS_FAR_SHEEN_START < t.GRASS_FAR_SHEEN_END, '远处高光收窄区间应单调');
});

test('P3 低频风浪：世界坐标成片、均值≈1、幅度受控、远处收窄、随时间缓慢移动', async () => {
    const t = await loadTone();
    assert.ok(t.GRASS_WIND_SWEEP > 0 && t.GRASS_WIND_SWEEP <= 0.1, '风浪色块幅度应克制');
    assert.ok(t.GRASS_WIND_FREQ > 0 && t.GRASS_WIND_FREQ < 0.3, '风浪应为约 50 m 的大尺度');
    assert.ok(t.GRASS_WIND_SPEED > 0 && t.GRASS_WIND_SPEED < 1, '风浪推进应缓慢');

    let sum = 0;
    let n = 0;
    let min = Infinity;
    let max = -Infinity;
    let maxTemporal = 0;
    let farChecked = false;
    for (let x = -60; x <= 60; x += 1.5) {
        for (let z = -60; z <= 60; z += 1.5) {
            const w = t.grassWindSweep(x, z, 0);
            assert.ok(w >= -1 - 1e-9 && w <= 1 + 1e-9, `sweep 越界 ${w}`);
            const f = t.grassWindFactor(x, z, 0);
            assert.ok(f >= 1 - t.GRASS_WIND_SWEEP - 1e-9 && f <= 1 + t.GRASS_WIND_SWEEP + 1e-9,
                `风浪因子越界 ${f}`);
            const fLater = t.grassWindFactor(x, z, 0.25);
            maxTemporal = Math.max(maxTemporal, Math.abs(fLater - f));
            if (Math.abs(f - 1) > 0.01) {
                const far = t.grassWindFactor(x, z, 0, 1);
                assert.ok(Math.abs(far - 1) < Math.abs(f - 1), '远处风浪幅度应收窄');
                farChecked = true;
            }
            min = Math.min(min, f);
            max = Math.max(max, f);
            sum += f;
            n++;
        }
    }
    assert.ok(farChecked, '应有非零风浪样本');
    assert.ok(Math.abs(sum / n - 1) < 0.01, `风浪整体均值应≈1，实际 ${sum / n}`);
    assert.ok(max - min > 0.02, `风浪应有成片变化：${min}..${max}`);
    assert.ok(max - min <= 2 * t.GRASS_WIND_SWEEP + 1e-6, '风浪不能全屏闪动');
    assert.ok(maxTemporal < 0.03, `0.25s 内风浪变化应很小：${maxTemporal}`);

    // 空间成片：1 m 邻域内变化远小于整体幅度。
    let maxStep = 0;
    for (let x = -30; x <= 30; x += 1) {
        for (let z = -30; z <= 30; z += 3) {
            maxStep = Math.max(maxStep, Math.abs(t.grassWindFactor(x + 1, z, 0) - t.grassWindFactor(x, z, 0)));
        }
    }
    assert.ok(maxStep < t.GRASS_WIND_SWEEP * 0.5, `1 m 内风浪变化过大（碎块化）：${maxStep}`);

    // 默认风向与 uniforms 的 WIND_DEFAULT_DIR (1, -0.8) 同向。
    const a = t.grassWindFactor(4, 2, 0);
    const b = t.grassWindFactor(4, 2, 0, 0, 1, -0.8);
    assert.equal(a, b, '默认风向镜像应与 uniforms 默认值一致');
});

test('P3 着色器源码契约：不新增 varying/uniform/纹理/灯，权重不复用相机，风浪与夜色按既有 varying', async () => {
    assert.equal((src.match(/\bvarying\(/g) || []).length, 6, '禁止新增 varying（已有 6 个）');
    assert.equal((src.match(/\buniform\(/g) || []).length, 1, '不得新增 uniform（仅保留 uGroupOffset 回退）');
    assert.equal((src.match(/\buniformArray\(/g) || []).length, 0, '不得新增 uniform 数组');
    assert.ok(!/^\s*if \(reference\) vWorldPos\.assign/m.test(src), 'vWorldPos 应对所有画质档赋值（复用既有 varying）');
    assert.match(src, /^\s*vWorldPos\.assign\(worldPosFinal\);/m);

    // 风浪色块只用已有 vWorldPos / uTime / uWindDir，不含相机。
    const windBlock = src.slice(src.indexOf('P3：低频风浪色块'), src.indexOf('let finalColor'));
    assert.ok(windBlock.length > 0, '缺少低频风浪色块');
    for (const key of ['uWindDir', 'uTime', 'GRASS_WIND_FREQ', 'GRASS_WIND_SWEEP', 'GRASS_WIND_SPEED', 'uWindDir']) {
        assert.ok(windBlock.includes(key), `风浪块缺少 ${key}`);
    }
    assert.ok(!windBlock.includes('cameraPosition'), '风浪色块不得追镜头');

    // 干玫瑰染色避开绿色区域；花海为独立网格不受影响。
    assert.ok(src.includes('greenK') && src.includes('oneMinus(greenK)'), '绿色区域应被排除在玫瑰染色外');
    assert.ok(src.includes('GRASS_ROSE_BASE') && src.includes('GRASS_ROSE_TIP'));
    assert.ok(src.includes('vBiome.z') && src.includes('wCrater'), '绿色区域保护应覆盖月坑与铁路南坡');

    // 夜色/真空权重继续控制补光与染色；远处高光/法线/补光均有收窄。
    assert.ok(src.includes('oneMinus(uSkyBlend)') && src.includes('oneMinus(uVacuumNight)'));
    assert.ok(src.includes('GRASS_NIGHT_FAR_GLOW'));
    assert.ok(src.includes('GRASS_FAR_SHEEN_START') && src.includes('GRASS_FAR_SHEEN_END'));
    assert.match(src, /baseRoughness\.mul\(float\(0\.82\)\)/, '近处高光应被柔化');
    assert.match(src, /farSheen\.mul\(GRASS_FAR_NORMAL_FLATTEN\)/, '远处法线应收平');
    assert.match(src, /farSheen\.mul\(float\(0\.6\)\)/, '远处环境高光应收窄');

    // 近处点光为稳定抽样，不随时间闪烁。
    const sparkBlock = src.slice(src.indexOf('const sparkSeed'), src.indexOf('const sparkGlow'));
    assert.ok(sparkBlock.length > 0 && !sparkBlock.includes('uTime'), '近处点光不得随时间闪动');
    assert.ok(src.includes('const nightW') && src.includes('GRASS_NIGHT_GREEN_SCALE'));
});
