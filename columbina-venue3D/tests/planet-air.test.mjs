import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    PLANET_AIR_BAND_AZ,
    PLANET_AIR_BAND_BASE,
    PLANET_AIR_BAND_COLOR,
    PLANET_AIR_BAND_STRENGTH,
    PLANET_AIR_HALO_COLOR,
    PLANET_AIR_HALO_INNER_COS,
    PLANET_AIR_HALO_OUTER_COS,
    PLANET_AIR_HALO_STRENGTH,
    TEYVAT_AIR_AMBIENT_COLOR,
    TEYVAT_AIR_AMBIENT_POWER,
    TEYVAT_AIR_AMBIENT_STRENGTH,
    TEYVAT_AIR_OCEAN_DARK_HI,
    TEYVAT_AIR_OCEAN_DARK_LO,
    TEYVAT_AIR_OCEAN_LIFT_STRENGTH,
    TEYVAT_AIR_RIM_LIT_COLOR,
    TEYVAT_AIR_RIM_NIGHT_COLOR,
    TEYVAT_AIR_RIM_NIGHT_GAIN,
    TEYVAT_AIR_RIM_POWER,
    TEYVAT_AIR_RIM_STRENGTH,
    parseAirglowSwitch,
    planetAirBand,
    planetAirHalo,
    planetAirWeight,
    teyvatAirAmbient,
    teyvatAirGrade,
    teyvatAirLit,
    teyvatAirRim,
    teyvatAirSurface,
    uPlanetAir,
    uPlanetAirDir,
} from '../src/components/background/planetAir.ts';
import {
    TEYVAT_ORBIT_HEIGHT,
    TEYVAT_ORBIT_PERIOD,
    TEYVAT_ORBIT_RADIUS,
    TEYVAT_RADIUS,
    TEYVAT_SHADE_LIGHT_VIEW,
    TEYVAT_SHADE_SOFT_HI,
    TEYVAT_SHADE_SOFT_LO,
    teyvatOrbitPosition,
} from '../src/components/background/teyvat.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
const BG_DIR = join(APP, 'src', 'components', 'background');
const readSrc = (name) => readFileSync(join(BG_DIR, name), 'utf8').replace(/\r\n/g, '\n');
const venue = readSrc('VenueSky.tsx');
const bg = readSrc('Background.tsx');
const air = readSrc('planetAir.ts');

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstepJs = (lo, hi, x) => {
    const t = clamp01((x - lo) / (hi - lo));
    return t * t * (3 - 2 * t);
};
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const L = TEYVAT_SHADE_LIGHT_VIEW;
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm3 = (a) => {
    const len = Math.hypot(a[0], a[1], a[2]);
    return [a[0] / len, a[1] / len, a[2] / len];
};
const ndlOf = (n) => n[0] * L[0] + n[1] * L[1] + n[2] * L[2];

/* ---------------- 1. 独立开关 ?airglow=0 与隐藏/诊断权重 ---------------- */
test('?airglow=0 独立关闭，缺省/其他值开启（语义与 QNUM(...,1)>0 一致）', () => {
    for (const off of ['?airglow=0', '?airglow=0.0', '?sky=day&airglow=0', 'airglow=0']) {
        assert.equal(parseAirglowSwitch(off), false, `应关闭：${off}`);
    }
    assert.equal(parseAirglowSwitch(new URLSearchParams('airglow=0')), false);
    for (const on of [undefined, null, '', '?sky=night', '?airglow=1', '?airglow=0.5', '?airglow=',
        '?airglow=false', '?airglow=abc', '?foo=1&airglow=2']) {
        assert.equal(parseAirglowSwitch(on), true, `应开启：${String(on)}`);
    }
});

test('权重：缺省 1；earth=0 / moon=0 / sky=fe / earthlit=1 / airglow=0 一律为 0（无鬼影）', () => {
    assert.equal(planetAirWeight({}), 1);
    assert.equal(planetAirWeight({ airglowOn: true, earthOn: true, moonOn: true, earthLit: false, skyMode: 'night' }), 1);
    assert.equal(planetAirWeight({ airglowOn: true, earthOn: true, moonOn: true, earthLit: false, skyMode: 'day' }), 1);
    assert.equal(planetAirWeight({ airglowOn: false }), 0);
    assert.equal(planetAirWeight({ earthOn: false }), 0);
    assert.equal(planetAirWeight({ moonOn: false }), 0);
    assert.equal(planetAirWeight({ earthLit: true }), 0);
    assert.equal(planetAirWeight({ skyMode: 'fe' }), 0);
    // 共享 uniform 在未初始化（没有 VenueSky 设置权重）时缺省为 0，不会单独留下外晕。
    assert.equal(uPlanetAir.value, 0);
});

/* ---------------- 2. 方向：相机→球心 = normalize(teyvatOrbitPosition(t))，相机平移/转向不漂移 ---------------- */
test('共享方向 uniform 与轨道世界方向一致，相机平移/朝向变化都不改变它', () => {
    assert.ok(Math.abs(uPlanetAirDir.value.length() - 1) < 1e-12, '方向 uniform 必须是单位向量');
    const p0 = norm3(teyvatOrbitPosition(0));
    assert.ok(Math.abs(uPlanetAirDir.value.x - p0[0]) < 1e-6);
    assert.ok(Math.abs(uPlanetAirDir.value.y - p0[1]) < 1e-6);
    assert.ok(Math.abs(uPlanetAirDir.value.z - p0[2]) < 1e-6);

    const cams = [[0, 1.62, -14.81], [23, 4.2, 40], [-60, 1.62, 10], [0, 30, 0], [123, -5, -88]];
    for (let t = 0; t < TEYVAT_ORBIT_PERIOD; t += 13.5) {
        const off = teyvatOrbitPosition(t);
        const dir = norm3(off);
        for (const cam of cams) {
            // 星球世界位置 = 相机位置 + 轨道偏移（VenueSky 里 skyRef 每帧 copy(camera.position)）
            const world = [cam[0] + off[0], cam[1] + off[1], cam[2] + off[2]];
            const rel = norm3([world[0] - cam[0], world[1] - cam[1], world[2] - cam[2]]);
            for (let k = 0; k < 3; k++) {
                assert.ok(Math.abs(rel[k] - dir[k]) < 1e-12, `相机移动导致方向漂移 t=${t}`);
            }
        }
    }
    // 方向随公转匀速走：1/4 周期正好转 90°，整周期回原位（连续、不跳变）
    const a0 = norm3(teyvatOrbitPosition(0));
    const a90 = norm3(teyvatOrbitPosition(TEYVAT_ORBIT_PERIOD / 4));
    const elCos = TEYVAT_ORBIT_HEIGHT / Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT);
    assert.ok(Math.abs(dot3(a0, a90) - elCos * elCos) < 1e-9, '1/4 周期水平方位应转 90°（仰角不变）');
    assert.ok(Math.abs(a0[1] - a90[1]) < 1e-12, '仰角分量恒定');
    assert.ok(Math.abs(Math.atan2(a90[0], a90[2]) - Math.atan2(a0[0], a0[2]) - Math.PI / 2) < 1e-9);
    const a360 = norm3(teyvatOrbitPosition(TEYVAT_ORBIT_PERIOD));
    assert.ok(dot3(a0, a360) > 1 - 1e-12, '整周期回原位');
    let prev = a0, maxStep = 0;
    for (let t = 0.25; t <= TEYVAT_ORBIT_PERIOD; t += 0.25) {
        const cur = norm3(teyvatOrbitPosition(t));
        maxStep = Math.max(maxStep, Math.acos(Math.min(1, dot3(prev, cur))));
        prev = cur;
    }
    assert.ok(maxStep < 0.01, `0.25 s 步进角位移 ${maxStep} 应连续很小`);

    // 源码接线：VenueSky 的 useFrame 由 teyvatOrbitPosition 写入共享方向（不读相机朝向），Background 用 dot(viewDir, uPlanetAirDir)
    const ufStart = venue.indexOf('useFrame(({ camera }) => {');
    const ufEnd = venue.indexOf('});', ufStart);
    assert.ok(ufStart > 0 && ufEnd > ufStart, '应存在 useFrame');
    const uf = venue.slice(ufStart, ufEnd);
    assert.ok(uf.includes('const pos = teyvatOrbitPosition(t)'));
    assert.ok(uf.includes('uPlanetAirDir.value.set(pos[0], pos[1], pos[2]).normalize()'));
    assert.ok(!/camera\.(quaternion|rotation)\b/.test(uf), '方向只能来自世界轴轨道偏移');
    assert.ok(!/\bnew\s/.test(uf), 'useFrame 内不得 new 对象（每帧零分配）');
    assert.ok(!/\.clone\(/.test(uf), 'useFrame 内不得 clone');
    assert.ok(bg.includes('const planetDot = dot(viewDir, uPlanetAirDir)'), '背景外晕必须按实际球心方向计算');
    assert.ok(venue.includes('import {\n    TEYVAT_AIR_AMBIENT_COLOR'), 'VenueSky 应从 planetAir 共享常量');
});

/* ---------------- 3. 背景外晕：连续淡出、无硬环、无实体月亮 ---------------- */
test('外晕从球缘到外缘连续单调衰减到严格 0，与星球视角半径对齐，强度克制', () => {
    const D = Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT);
    const alpha = Math.asin(TEYVAT_RADIUS / D);
    assert.ok(Math.abs(PLANET_AIR_HALO_INNER_COS - Math.cos(alpha)) < 1e-12, '内缘余弦 = 星球视角半径');
    assert.ok(Math.abs(PLANET_AIR_HALO_OUTER_COS - Math.cos(alpha * 2.35)) < 1e-12, '外缘 = 2.35 倍视角半径');
    assert.ok(Math.abs(Math.acos(PLANET_AIR_HALO_OUTER_COS) / alpha - 2.35) < 1e-9);
    assert.ok(Math.abs(PLANET_AIR_HALO_STRENGTH - 0.080) < 1e-12, '外晕强度收至 0.080');
    assert.ok(PLANET_AIR_HALO_OUTER_COS < PLANET_AIR_HALO_INNER_COS);
    assert.ok(PLANET_AIR_HALO_OUTER_COS > 0.85, '外晕不应无限宽');

    assert.equal(planetAirHalo(PLANET_AIR_HALO_INNER_COS), 1);
    assert.equal(planetAirHalo(1), 1);
    assert.equal(planetAirHalo(1.0001), 1, '越界输入也有限、不产生 NaN');
    assert.equal(planetAirHalo(PLANET_AIR_HALO_OUTER_COS), 0, '外缘严格归零');
    assert.equal(planetAirHalo(PLANET_AIR_HALO_OUTER_COS - 1e-9), 0);
    assert.equal(planetAirHalo(0), 0);
    assert.equal(planetAirHalo(-1), 0, '背半球严格为 0');
    assert.equal(planetAirHalo(NaN), 0);
    assert.ok(planetAirHalo(PLANET_AIR_HALO_OUTER_COS - 0.002) < 0.02, '外缘外侧应很淡（连续淡出）');
    assert.ok(planetAirHalo(PLANET_AIR_HALO_OUTER_COS + 0.002) < 0.05, '外缘内侧开始时也很淡');
    const mid = planetAirHalo((PLANET_AIR_HALO_OUTER_COS + PLANET_AIR_HALO_INNER_COS) / 2);
    assert.ok(Math.abs(mid - 0.25) < 1e-9, 'smoothstep 中点 0.5 再平方应 = 0.25（边上亮、向外快速淡出）');

    // 单独视角：星球边缘外侧 5% 角半径处有柔光，2.35 倍角半径（2.5 倍）以外严格为 0
    assert.ok(planetAirHalo(Math.cos(alpha * 1.05)) > 0);
    assert.ok(planetAirHalo(Math.cos(alpha * 2.5)) === 0);
    // 平方衰减：靠内比未平方时更集中、向外掉得更快（同一中点从 0.5 降到 0.25）
    const sMid = smoothstepJs(PLANET_AIR_HALO_OUTER_COS, PLANET_AIR_HALO_INNER_COS,
        (PLANET_AIR_HALO_OUTER_COS + PLANET_AIR_HALO_INNER_COS) / 2);
    assert.ok(mid < sMid, '外晕必须比线性 smoothstep 更早淡出');
    const nearLimb = planetAirHalo(PLANET_AIR_HALO_INNER_COS - 0.0005);
    const quarter = planetAirHalo(PLANET_AIR_HALO_OUTER_COS + (PLANET_AIR_HALO_INNER_COS - PLANET_AIR_HALO_OUTER_COS) * 0.25);
    assert.ok(nearLimb > planetAirHalo(PLANET_AIR_HALO_OUTER_COS + (PLANET_AIR_HALO_INNER_COS - PLANET_AIR_HALO_OUTER_COS) * 0.75));
    assert.ok(quarter < mid && nearLimb > mid, '靠球缘更亮、向外单调快速衰减');
    // 单调：从外到内不出现凹陷/环（无硬环）
    let prev = -1;
    for (let i = 0; i <= 400; i++) {
        const d = PLANET_AIR_HALO_OUTER_COS - 0.01 + (0.02 * i) / 400;
        const v = planetAirHalo(Math.min(1, d));
        assert.ok(v >= prev - 1e-12, `外晕非单调 @${i}`);
        prev = v;
    }
    // 连续：相邻点差很小（无阶跃）
    for (let i = 1; i <= 400; i++) {
        const a = PLANET_AIR_HALO_OUTER_COS - 0.02 + (0.04 * (i - 1)) / 400;
        const b = PLANET_AIR_HALO_OUTER_COS - 0.02 + (0.04 * i) / 400;
        // 步长 1e-4 的 dot 采样；平方 smoothstep 的最大斜率 ≈ 2/(inner−outer) ≈ 110，故单步差上限约 0.011
        assert.ok(Math.abs(planetAirHalo(b) - planetAirHalo(a)) < 0.02, '外晕不应有硬边/阶跃');
    }
    // 强度克制：峰值加色（线性）= 0.080 × 最大通道 0.90 = 0.072 ≤ 0.09
    const peak = PLANET_AIR_HALO_STRENGTH * Math.max(...PLANET_AIR_HALO_COLOR);
    assert.ok(peak > 0.04 && peak <= 0.09, `外晕峰值 ${peak} 应可见但更克制`);
    // 同色柔和：蓝 > 红（与球面大气边缘同族）
    assert.ok(PLANET_AIR_HALO_COLOR[2] > PLANET_AIR_HALO_COLOR[0]);
});

/* ---------------- 4. 低空薰衣草蓝空气色带：低空、非对称、克制 ---------------- */
test('低空空气色带只在低仰角出现，沿星球方位非对称，幅度克制', () => {
    const ground = planetAirBand(0, 1);
    const groundBack = planetAirBand(0, 0);
    assert.ok(ground > groundBack && groundBack > 0, '迎星球方位应强于背侧（非对称）');
    assert.ok(ground / groundBack > 1.8, '不对称要能看出来');
    assert.ok(ground / groundBack <= (PLANET_AIR_BAND_AZ + PLANET_AIR_BAND_BASE) / PLANET_AIR_BAND_BASE + 1e-9);
    assert.equal(planetAirBand(0.6, 1), 0, '高空不应有色带');
    assert.equal(planetAirBand(0.31, 1), 0);
    assert.ok(planetAirBand(0.12, 1) < ground && planetAirBand(0.12, 1) > 0, '随仰角抬起连续淡出');
    assert.ok(Math.abs(planetAirBand(-0.5, 1) - planetAirBand(-0.02, 1)) < 1e-12, '地平线以下不再继续增强');
    // 幅度克制：地平线最亮处 0.3~1 权重乘颜色 ≤ 0.04 线性
    const peak = planetAirBand(-0.1, 1) * Math.max(...PLANET_AIR_BAND_COLOR);
    assert.ok(peak > 0.005 && peak <= 0.04, `空气色带峰值 ${peak} 应克制`);
    // 薰衣草蓝：蓝 > 红 > 绿（偏紫的淡蓝）
    assert.ok(PLANET_AIR_BAND_COLOR[2] > PLANET_AIR_BAND_COLOR[0]);
    assert.ok(PLANET_AIR_BAND_COLOR[0] > PLANET_AIR_BAND_COLOR[1]);
    // 连续：仰角前后相邻采样无跳变
    let prev = planetAirBand(-0.05, 0.5);
    for (let i = 1; i <= 200; i++) {
        const y = -0.05 + (0.5 * i) / 200;
        const v = planetAirBand(y, 0.5);
        assert.ok(Math.abs(v - prev) < 0.004, `空气色带跳变 @y=${y}`);
        assert.ok(Number.isFinite(v));
        prev = v;
    }
});

/* ---------------- 5. 球面大气边缘：薄、贴边、非均匀、淡蓝/青白 ---------------- */
test('球面边缘：中心为 0、贴边幂次很薄、受光侧青白更亮、夜侧淡蓝更弱', () => {
    for (const ndl of [-1, 0, 0.6, 1]) {
        const center = teyvatAirRim(ndl, 1);
        assert.deepEqual(center, [0, 0, 0], '球心正对处不应有大气边缘');
    }
    const litLimb = teyvatAirRim(1, 0);
    const darkLimb = teyvatAirRim(-1, 0);
    const mid = teyvatAirRim(0.2, 0);
    for (const c of [litLimb, darkLimb, mid]) {
        assert.ok(c.every((v) => Number.isFinite(v) && v >= 0));
        assert.ok(c[2] > c[0], '边缘应偏蓝/青白（B > R）');
        assert.ok(c[1] > c[0], '边缘应偏青（G > R）');
    }
    // 非均匀：受光侧比夜侧更强；中间亮度居中
    assert.ok(litLimb[2] > darkLimb[2] * 2, '受光侧边缘应明显强于夜侧');
    assert.ok(litLimb[2] > mid[2] && mid[2] > darkLimb[2], '沿晨昏线应连续过渡');
    // 受光侧更白（R/B 更接近 1），夜侧更蓝
    assert.ok(litLimb[0] / litLimb[2] > darkLimb[0] / darkLimb[2]);
    // 薄：只在最外圈
    const innerEdge = teyvatAirRim(1, 0.9);
    assert.ok(innerEdge[2] / litLimb[2] < 0.05, '0.9 的 N·V 处边缘应不足 5%（薄）');
    const half = teyvatAirRim(1, 0.5);
    assert.ok(half[2] / litLimb[2] < 0.15, '半侧面应很淡');
    // 贴边幂次与常数一致
    assert.ok(Math.abs(litLimb[2] / (TEYVAT_AIR_RIM_LIT_COLOR[2] * TEYVAT_AIR_RIM_STRENGTH) - 1) < 1e-9);
    assert.ok(Math.abs(darkLimb[2] / (TEYVAT_AIR_RIM_NIGHT_COLOR[2] * TEYVAT_AIR_RIM_NIGHT_GAIN * TEYVAT_AIR_RIM_STRENGTH) - 1) < 1e-9);
    // 峰值克制
    const peak = TEYVAT_AIR_RIM_STRENGTH * Math.max(
        Math.max(...TEYVAT_AIR_RIM_LIT_COLOR),
        Math.max(...TEYVAT_AIR_RIM_NIGHT_COLOR),
    );
    assert.ok(peak > 0.1 && peak <= 0.3, `边缘峰值 ${peak} 应精致不曝白`);
    assert.ok(TEYVAT_AIR_RIM_POWER >= 2.5 && TEYVAT_AIR_RIM_POWER <= 4, '贴边幂次过小会成厚晕、过大成硬线');
    assert.ok(TEYVAT_AIR_RIM_NIGHT_GAIN > 0.3 && TEYVAT_AIR_RIM_NIGHT_GAIN < 1);
});

/* ---------------- 6. 夜侧冷色环境光 ---------------- */
test('夜侧环境光：暗面强、亮面归零、偏冷蓝、幅度克制', () => {
    const dark = teyvatAirAmbient(-1);
    const mid = teyvatAirAmbient(0);
    const lit = teyvatAirAmbient(1);
    assert.deepEqual(lit, [0, 0, 0], '受光侧不应再叠环境光（原明暗已含）');
    assert.ok(dark[2] > mid[2] && mid[2] > 0);
    assert.ok(dark[2] > dark[0] * 2 && dark[1] > dark[0], '夜侧环境光应冷色（蓝 > 绿 > 红）');
    assert.ok(Math.abs(dark[2] - TEYVAT_AIR_AMBIENT_COLOR[2] * TEYVAT_AIR_AMBIENT_STRENGTH) < 1e-9);
    assert.ok(dark.reduce((s, v) => s + v, 0) <= 0.18, '环境光峰值应克制，不能把夜面洗亮');
    assert.ok(TEYVAT_AIR_AMBIENT_POWER >= 1.5 && TEYVAT_AIR_AMBIENT_POWER <= 3);
    // 连续：ndl 扫过晨昏线无跳变
    let prev = teyvatAirAmbient(-1.2);
    for (let i = 1; i <= 500; i++) {
        const ndl = -1.2 + (2.4 * i) / 500;
        const cur = teyvatAirAmbient(ndl);
        for (let k = 0; k < 3; k++) assert.ok(Math.abs(cur[k] - prev[k]) < 0.003);
        prev = cur;
    }
    // 与 teyvatShade 同一 smoothstep 区间：t=0 在 SOFT_LO 以下、t=1 在 SOFT_HI 以上
    assert.equal(teyvatAirLit(TEYVAT_SHADE_SOFT_LO - 0.01), 0);
    assert.equal(teyvatAirLit(TEYVAT_SHADE_SOFT_HI + 0.01), 1);
});

/* ---------------- 7. 地表微调：略收暖黄、轻抬过黑海洋，其余颜色不变 ---------------- */
test('地表色微调：金黄去饱和压暗一点、过黑海洋抬冷色，中性/其他色保持不变', () => {
    // 非暖、非暗海洋：原样（不改原有颜色）
    const neutral = teyvatAirGrade([0.10, 0.40, 0.30]);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(neutral[k] - [0.10, 0.40, 0.30][k]) < 1e-12);

    // 刺眼金黄（线性空间样本）：R−B 收窄、整体略压、仍保持暖黄而非漂白
    const gold = [0.55, 0.36, 0.08];
    const g = teyvatAirGrade(gold);
    assert.ok(g[0] - g[2] < gold[0] - gold[2], '暖黄饱和度应略收');
    assert.ok(lum(g) < lum(gold), '暖黄亮度应略压');
    assert.ok(lum(g) > lum(gold) * 0.86, '只略收，不能洗灰/丢地表层次');
    assert.ok(g[0] > g[1] && g[1] > g[2], '仍应是暖色，不偏蓝');
    assert.ok(g[0] > 0 && g[1] > 0);

    // 过黑海洋（暗且蓝绿）：抬升且保持冷色
    const ocean = [0.01, 0.05, 0.10];
    const o = teyvatAirGrade(ocean);
    assert.ok(lum(o) > lum(ocean), '过黑海洋应被抬亮');
    assert.ok(lum(o) - lum(ocean) < 0.12, '抬升要克制');
    assert.ok(o[2] > o[0] && o[1] > o[0], '抬升后仍应是冷色海面');
    for (let k = 0; k < 3; k++) assert.ok(o[k] >= ocean[k] - 1e-12);

    // 更亮的暖色（不应被过度压暗）与中性海底（不在暗部掩码内不抬）
    const bright = [0.80, 0.70, 0.35];
    const gb = teyvatAirGrade(bright);
    assert.ok(Math.abs(lum(gb) - lum(bright)) / lum(bright) < 0.06, '亮色只微调');
    const deepBlueNotDark = [0.08, 0.16, 0.38];
    const nb = teyvatAirGrade(deepBlueNotDark);
    assert.ok(Math.abs(nb[0] - deepBlueNotDark[0]) < 1e-12, '未落入暗部掩码的蓝色不抬');
    assert.ok(TEYVAT_AIR_OCEAN_DARK_LO < TEYVAT_AIR_OCEAN_DARK_HI);
    assert.ok(TEYVAT_AIR_OCEAN_LIFT_STRENGTH > 0 && TEYVAT_AIR_OCEAN_LIFT_STRENGTH < 0.15);
});

/* ---------------- 8. 合成：球面仍清楚、峰值不曝白；airW=0 退回原式 ---------------- */
test('合成球面：贴图明暗梯度保留、边缘/夜侧加色有界；airglow=0 时退回原式', () => {
    const view = [0, 0, 1];
    const centerN = [0, 0, 1];
    const limbN = norm3([-1, 0, 0]);
    const shaded = [0.55 * 1.04, 0.36 * 1.04, 0.08 * 1.04]; // 亮面金色
    const c = teyvatAirSurface(shaded, ndlOf(centerN), dot3(centerN, view));
    const l = teyvatAirSurface(shaded, ndlOf(limbN), dot3(limbN, view));
    assert.ok(c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
    assert.ok(l.every((v) => Number.isFinite(v) && v >= 0 && v <= 1), '边缘加色不应曝白');
    // 边缘比中心更偏蓝白（B 增得多）
    assert.ok(l[2] - shaded[2] > c[2] - shaded[2]);
    // 夜侧样本：冷蓝环境光抬升但整体仍暗
    const darkN = norm3([1, -1, 0.1]);
    const darkShaded = [0.02, 0.05, 0.10];
    const d = teyvatAirSurface(darkShaded, ndlOf(darkN), dot3(darkN, view));
    assert.ok(d[2] > darkShaded[2], '夜侧海洋应被冷光抬亮');
    assert.ok(lum(d) < 0.35, '夜侧不能亮成白天');

    // 源码：airW 包含 uPlanetAir，且最终用 mix(shaded, withAir, airW)（0 即原样退回）
    const start = venue.indexOf('const shadedMat = useMemo');
    const end = venue.indexOf('shadedMat.dispose()', start);
    const block = venue.slice(start, end);
    assert.ok(block.includes('const airW = float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight)).mul(uPlanetAir)'));
    assert.ok(block.includes('mat.colorNode = mix(shaded, withAir, airW)'));
    assert.ok(block.includes('mat.colorNode = texture(surface, uv()).rgb.mul(base.add(rim))'), '保留原贴图×明暗表达式');
    assert.ok(block.includes('teyvatOrbitPosition') === false);
    // 只用一次贴图采样：没有新纹理/第二层壳/额外采样
    assert.equal((block.match(/texture\(/g) || []).length, 1, '球面只保留原有的一次贴图采样');
    assert.ok(!/noise|fbm|hash|voronoi/i.test(block + air), '不引入噪声函数');
    assert.ok(!/TextureLoader|new THREE\.Texture|new THREE\.Mesh|new THREE\.ShaderMaterial/.test(air), 'planetAir 不应创建资源');
    // 材质/几何仍在原有 useMemo 里只建一次
    assert.equal((venue.match(/new MeshBasicNodeMaterial\(\)/g) || []).length, 1);
    assert.equal((venue.match(/new THREE\.SphereGeometry\(/g) || []).length, 1);
    const matStart = block.indexOf('const mat = new MeshBasicNodeMaterial()');
    assert.ok(matStart === -1 || !/useFrame/.test(block.slice(matStart)), '材质不得在 useFrame 内创建');
});

/* ---------------- 9. 背景接线：共享 uniform、nightW 淡出、原有月光/星图不改 ---------------- */
test('背景：外晕按 nightW 连续淡出并受 uPlanetAir 控制；原有月光/星图/渐变/诊断表达式保留', () => {
    assert.ok(venue.includes("} from './planetAir'"));
    assert.ok(bg.includes("} from './planetAir'"));
    assert.ok(bg.includes('const planetDot = dot(viewDir, uPlanetAirDir)'));
    assert.ok(bg.includes('smoothstep(float(PLANET_AIR_HALO_OUTER_COS), float(PLANET_AIR_HALO_INNER_COS), planetDot)'));
    assert.ok(bg.includes('planetHaloBase.mul(planetHaloBase).mul(uPlanetAir).mul(PLANET_AIR_HALO_STRENGTH)'),
        '背景外晕必须对 smoothstep 结果平方后再乘权重与强度');
    assert.ok(bg.includes('.mul(uPlanetAir)'));
    assert.ok((bg.match(/\.mul\(uPlanetAir\)/g) || []).length >= 2, '外晕与低空色带都要受总开关控制');
    assert.ok(bg.includes('const nightBase = nightSky.add(planetGlow).add(airBand).mul(nightW)'),
        '外晕与色带必须乘 nightW（白天 uSkyBlend=1 / 真空 uVacuumNight=1 时连续为 0）');
    // 原有路径逐项保留
    assert.ok(bg.includes('const nightW = float(1).sub(uSkyBlend).mul(float(1).sub(uVacuumNight))'));
    assert.ok(bg.includes('const sunDot = dot(viewDir, uSunDir).max(0)'));
    assert.ok(bg.includes('const nightSky = nightGrad.add(moonGlow).add(horizonGlow)'));
    assert.ok(bg.includes('const starMap = texture(map, finalUVs).rgb.mul(uniforms.uIntensity).add(nightBase)'));
    assert.ok(bg.includes('scene.backgroundNode = mix(skyNode, starMap, uStarIntensity)'));
    assert.ok(bg.includes('mix(skyNode, nightSky, nightW)'));
    // 不新增 draw/pass/实体月亮/灯光/后处理
    assert.ok(!/new THREE\.(Mesh|PointLight|DirectionalLight|Group|Texture)/.test(bg));
    assert.ok(!/EffectComposer|postProcessing|render\(|addLights/.test(bg));
    assert.ok(bg.includes('import { uTime, uStarIntensity, uSkyTop, uSkyHorizon, uVacuumNight, uSkyBlend, uSunDir }'),
        '仍只从 uniforms 取原有共享 uniform');
});

/* ---------------- 10. VenueSky 开关接线：模块初始化时按查询参数与可见性写权重 ---------------- */
test('VenueSky 接线：AIRGLOW_ON 来自查询参数；权重包含 earth/moon/earthlit/skyMode；方向初始化为首帧值', () => {
    assert.ok(venue.includes("const AIRGLOW_ON = parseAirglowSwitch(typeof window !== 'undefined' ? window.location.search : '')"));
    const wStart = venue.indexOf('uPlanetAir.value = planetAirWeight({');
    const wEnd = venue.indexOf('});', wStart);
    assert.ok(wStart > 0 && wEnd > wStart);
    const w = venue.slice(wStart, wEnd);
    for (const token of ['airglowOn: AIRGLOW_ON', 'earthOn: EARTH_ON', 'moonOn: MOON_ON', 'earthLit: EARTH_LIT', 'skyMode: SKY_MODE']) {
        assert.ok(w.includes(token), `权重缺少 ${token}`);
    }
    assert.ok(venue.includes('uPlanetAirDir.value.set(p0[0], p0[1], p0[2]).normalize()'), '首帧前写入 t=0 方向');
    // 原有导入与时间线保持不变
    assert.ok(venue.includes("import { uTime } from '../../core/shaders/uniforms'"));
    assert.ok(venue.includes("import { uSkyBlend, uVacuumNight } from '../../core/shaders/uniforms'"));
    assert.ok(venue.includes('const pos = teyvatOrbitPosition(t)'));
});
