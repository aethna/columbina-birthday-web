import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { Group } from 'three';

const srcURL = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(srcURL) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
        return next(id, ctx);
    },
});
const {
    CONTACT_FOOT_AMOUNT,
    CONTACT_CAST_AMOUNT,
    CONTACT_FADE_START,
    CONTACT_FADE_END,
    VENUE_NIGHT_SOFT_ROSE,
    uCharacterContact,
    uCharacterContactStrength,
    contactShadowShape,
    contactHeightFade,
    contactStrength,
    contactTorusDelta,
    syncCharacterContactUniform,
} = await import('../src/core/shaders/characterContact.ts');

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

const groundState = (extra = {}) => ({
    mode: 'ground',
    y: 1.0,
    groundY: 1.0,
    visible: true,
    ...extra,
});

test('贴地时接触阴影为满强度', () => {
    assert.equal(contactStrength(groundState()), 1);
    // 微幅行走起伏（≤ 起跳阈值）仍视为贴地
    assert.equal(contactStrength(groundState({ y: 1.0 + CONTACT_FADE_START })), 1);
});

test('跳起按离地高度平滑衰减，落地恢复，超过上限消失', () => {
    assert.ok(contactHeightFade(0.2) > 0.9 && contactHeightFade(0.2) < 1);
    assert.ok(contactHeightFade(0.75) > 0.3 && contactHeightFade(0.75) < 0.7);
    assert.ok(contactHeightFade(1.2) > 0 && contactHeightFade(1.2) < 0.3);
    assert.equal(contactHeightFade(CONTACT_FADE_END), 0);
    assert.equal(contactHeightFade(3), 0);
    let prev = contactHeightFade(CONTACT_FADE_START);
    for (let h = CONTACT_FADE_START + 0.02; h <= CONTACT_FADE_END; h += 0.02) {
        const cur = contactHeightFade(h);
        assert.ok(cur <= prev + 1e-12, `height fade must be monotonic at ${h}`);
        prev = cur;
    }
    assert.equal(contactHeightFade(Number.NaN), 0);
    assert.equal(contactStrength(groundState({ mode: 'jump', y: 1.9, groundY: 1.0 })) > 0, true);
});

test('游泳 / 乘车船 / 隐藏 / 滑翔 / 传送时消失', () => {
    assert.equal(contactStrength(groundState({ mode: 'swim' })), 0);
    assert.equal(contactStrength(groundState({ mode: 'glide' })), 0);
    assert.equal(contactStrength(groundState({ swimWeight: 0.5 })), 0);
    assert.equal(contactStrength(groundState({ glideWeight: 0.05 })), 0);
    assert.equal(contactStrength(groundState({ riding: true })), 0);
    assert.equal(contactStrength(groundState({ visible: false })), 0);
    assert.equal(contactStrength(groundState({ hidden: true })), 0);
    assert.equal(contactStrength(groundState({ teleport: true })), 0);
    assert.equal(contactStrength(groundState({ pendingTeleport: true })), 0);
    // 步行/浅水涉水仍保留贴地阴影
    assert.equal(contactStrength(groundState({ mode: 'wade' })), 1);
});

test('syncCharacterContactUniform 写入世界坐标并随状态切换', () => {
    const root = new Group();
    const actor = new Group();
    actor.position.set(12.5, 0.3, -31.25);
    actor.userData.locomotion = { mode: 'ground', y: 1.2, groundY: 1.2 };
    root.add(actor);
    syncCharacterContactUniform(actor);
    assert.equal(uCharacterContactStrength.value, 1);
    assert.equal(uCharacterContact.value.x, 12.5);
    assert.equal(uCharacterContact.value.z, -31.25);

    actor.position.set(-4, 0.3, 8);
    actor.userData.locomotion = { mode: 'jump', y: 1.65, groundY: 1.2 };
    syncCharacterContactUniform(actor);
    assert.equal(uCharacterContact.value.x, -4);
    assert.equal(uCharacterContact.value.z, 8);
    assert.ok(uCharacterContactStrength.value > 0 && uCharacterContactStrength.value < 1);

    actor.userData.locomotion = { mode: 'glide', y: 2.4, groundY: 1.2 };
    syncCharacterContactUniform(actor);
    assert.equal(uCharacterContactStrength.value, 0);

    actor.userData.locomotion = { mode: 'ground', y: 1.2, groundY: 1.2 };
    actor.userData.riding = {};
    syncCharacterContactUniform(actor);
    assert.equal(uCharacterContactStrength.value, 0);

    delete actor.userData.riding;
    root.visible = false;
    syncCharacterContactUniform(actor);
    assert.equal(uCharacterContactStrength.value, 0);

    root.visible = true;
    actor.userData.locomotion = { mode: 'swim', y: -0.4, groundY: 1.2, swimWeight: 1 };
    syncCharacterContactUniform(actor);
    assert.equal(uCharacterContactStrength.value, 0);

    actor.userData.locomotion = { mode: 'ground', y: 1.2, groundY: 1.2 };
    syncCharacterContactUniform(null);
    assert.equal(uCharacterContactStrength.value, 0);
});

test('环面最短差在包裹边界连续', () => {
    const near = contactTorusDelta(0.4, 10, 767.5, -2);
    assert.ok(Math.abs(near.dx - 0.9) < 1e-9);
    assert.ok(Math.abs(near.dz - 12) < 1e-9);
    const mid = contactTorusDelta(384, 0, 0, 0);
    assert.ok(Math.abs(Math.abs(mid.dx) - 384) < 1e-9);
});

test('阴影形状：脚下最深、沿背月方向略长且淡、边缘平滑无硬边', () => {
    // 月亮在 +Z 方向 ⇒ 影子伸向 -Z
    const sun = [0, 1];
    const center = contactShadowShape(0, 0, ...sun);
    assert.ok(Math.abs(center - CONTACT_FOOT_AMOUNT) < 1e-6);

    const behind = contactShadowShape(0, -0.58, ...sun);
    const toward = contactShadowShape(0, 0.58, ...sun);
    assert.ok(behind > 0.1, `cast should be visible behind feet, got ${behind}`);
    assert.ok(behind > toward * 3, `shadow must point away from the moon (${behind} vs ${toward})`);
    assert.ok(behind <= CONTACT_CAST_AMOUNT + 1e-6);
    assert.ok(behind < center, 'cast must be lighter than the foot contact');

    // 略长：影子长度超过横向宽度，且远端衰减到 0
    assert.ok(contactShadowShape(0, -0.85, ...sun) > 0);
    assert.equal(contactShadowShape(0, -2.0, ...sun), 0);
    assert.equal(contactShadowShape(1.2, 0, ...sun), 0);

    // 边缘平滑：沿影向细步进没有跳变
    let prev = contactShadowShape(0, 0, ...sun);
    let maxJump = 0;
    for (let d = 0.01; d <= 2.2; d += 0.01) {
        const cur = contactShadowShape(0, -d, ...sun);
        maxJump = Math.max(maxJump, Math.abs(cur - prev));
        prev = cur;
    }
    assert.ok(maxJump < 0.03, `shadow edge should be smooth, max jump ${maxJump}`);

    // 月亮贴近天顶时不画拉长投影
    const zenith = contactShadowShape(0, -0.58, 0, 0.01);
    assert.ok(zenith < 0.01, `no cast near zenith, got ${zenith}`);
});

test('阴影/夜色实现保持轻量，不新增 varying/纹理/光源，且两处材质都接线', () => {
    const shader = src('core/shaders/characterContact.ts');
    assert.ok(!shader.includes('varying('), 'must not add varyings');
    assert.ok(!shader.includes('texture('), 'must not add texture sampling');
    assert.ok(!/\bsampler\w*\s*\(/.test(shader), 'must not add samplers');
    assert.ok(!shader.includes('setRenderTarget'), 'must not add passes');

    const grass = src('components/grass/core/grassMaterial.ts');
    assert.ok(grass.includes('characterContactFactor(vWorldPos.xz, uSunDir)'), 'grass must use contact shadow');
    assert.ok(grass.includes('regionWeightNode(vWorldPos.xz, REGION_BY_ID.venue)'), 'grass venue-night tint only in venue');

    const terrain = src('components/Terrain.tsx');
    assert.ok(terrain.includes('characterContactFactor(worldPos.xz, uSunDir)'), 'terrain must use contact shadow');
    assert.ok(terrain.includes('syncCharacterContactUniform'), 'terrain frame loop must sync contact uniform');
    assert.ok(terrain.includes('VENUE_NIGHT_SOFT_ROSE'), 'terrain must apply venue night soil tone');

    // 柔灰玫瑰：饱和度温和（非高饱和橙红）
    const hex = VENUE_NIGHT_SOFT_ROSE.replace('#', '');
    const r = parseInt(hex.slice(0, 2), 16) / 255;
    const g = parseInt(hex.slice(2, 4), 16) / 255;
    const b = parseInt(hex.slice(4, 6), 16) / 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    assert.ok(mx - mn < 0.2, 'night rose should be soft / low saturation');
    assert.ok(r >= b && b > g, 'tone should be gray-rose (red >= blue > green)');
});
