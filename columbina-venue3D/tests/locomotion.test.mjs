import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const source = new URL('../src/core/world/locomotion.ts', import.meta.url);
const motion = existsSync(source) ? await import(source) : {};
const land = { dt: 1 / 60, groundY: 0, walkY: 0, waterY: 0, depth: 0, speed: 0,
    pressed: false, held: false, teleport: false };
const lake = { groundY: -2.5, walkY: -2.52, waterY: 0, depth: 2.5 };
const shore = { groundY: -0.3, walkY: -0.34, waterY: 0, depth: 0.3 };
function actor() {
    assert.equal(typeof motion.stepLocomotion, 'function', '必须由帧循环实际使用的垂直控制器接管贴地');
    const s = motion.createLocomotion();
    const run = (frame = {}, count = 1) => {
        for (let i = 0; i < count; ++i) motion.stepLocomotion(s, { ...land, ...frame });
        return s;
    };
    run();
    return run;
}

test('保留原步态起伏、浅水沉降和地形，不用水面替代脚下地面', () => {
    const step = actor();
    for (const y of [0.06, 0.16, 0.08, -0.012]) assert.equal(step({ walkY: y }).y, y);
    assert.equal(step(shore).mode, 'wade');
    assert.equal(step(shore).y, -0.34);
    assert.equal(step({ groundY: -3, walkY: -2.9 }).mode, 'ground');
    assert.equal(step({ groundY: -3, walkY: -2.9 }).y, -2.9);
});

test('进出深水有迟滞；水底变深仍浮在水面附近，回到浅水、岸上能重新起跳', () => {
    const step = actor();
    const middle = { depth: 0.8, groundY: -0.8, walkY: -0.8 };
    assert.equal(step(middle).mode, 'wade');
    assert.equal(step(lake).mode, 'swim');
    assert.equal(step(middle).mode, 'swim');
    const s = step({ ...lake, groundY: -12, walkY: -12, depth: 12, speed: 1.3 }, 90);
    assert.ok(s.y > -1.18 && s.y < -0.8);
    assert.ok(s.swimWeight > 0.99);
    assert.equal(step({ ...lake, pressed: true, held: true }).mode, 'swim');
    assert.equal(step(shore).mode, 'wade');
    assert.equal(step({}, 60).mode, 'ground');
    assert.equal(s.swimWeight, 0);
    assert.equal(step({ pressed: true }).mode, 'jump');
});

test('空格切换风之翼：跳起后空中按一下展开并自动维持，再按一下收起自由下落，落地前可再展开', () => {
    const step = actor();
    let s = step({ pressed: true });
    assert.equal(s.mode, 'jump');
    assert.equal(s.glideOn, false, '起跳那一下只负责跳起');
    assert.ok(s.y > 0 && s.vy > 0 && s.airWeight > 0 && s.airWeight < 1);
    step({}, 5);
    s = step({ pressed: true, held: false });
    assert.equal(s.glideOn, true);
    assert.equal(s.mode, 'glide');
    // 不再按任何键，滑翔姿态也应自己维持直到落地。
    let glide = 0;
    for (let i = 0; i < 240 && s.contact === false; ++i) {
        const prev = s.y;
        step({ pressed: false, held: false });
        if (s.mode === 'glide') {
            ++glide;
            assert.ok(s.vy < 0 && s.y <= prev + 0.002);
        }
        if (glide) assert.notEqual(s.mode, 'jump');
    }
    assert.ok(glide > 24);
    assert.equal(s.glideOn, false, '落地收翼');
    assert.equal(s.airWeight, 0);
    // 第二跳：展开 → 收起 → 落地前再展开
    step({ pressed: true });
    step({}, 4);
    s = step({ pressed: true });
    assert.equal(s.mode, 'glide');
    s = step({ pressed: true });
    assert.equal(s.glideOn, false);
    assert.equal(s.mode, 'fall');
    const vy = s.vy;
    step({});
    assert.ok(s.vy < vy && s.mode === 'fall');
    s = step({ pressed: true });
    assert.equal(s.glideOn, true);
    assert.equal(s.mode, 'glide');
    // 空中切换不产生二段跳
    assert.ok(s.vy < 0);
    assert.equal(step({ held: true }, 120).mode, 'ground');
});

test('滑翔展翼、收翼自由落体、再展开和接地缓冲分开计时，传送立即清除', () => {
    for (const hz of [30, 60, 120]) {
        const step = actor(), dt = 1 / hz, hold = { dt, groundY: 10, walkY: 10, waterY: 0, depth: 0 };
        const s = step({ ...hold, pressed: true });
        step(hold, Math.floor(hz * .2));
        step({ ...hold, pressed: true });
        step(hold, Math.max(1, Math.floor(hz * .13) - 1));
        assert.ok(s.glideWeight > .1 && s.glideWeight < .9, `展翼中段 ${s.glideWeight}`);
        step(hold, Math.ceil(hz * .2));
        assert.equal(s.glideWeight, 1);
        step({ ...hold, pressed: true });
        step({dt}, hz / 10);
        assert.ok(s.mode === 'fall' && s.glideWeight < .4 && s.glideTime > 0);
        step({ ...hold, pressed: true });
        step(hold, Math.ceil(hz * .2) + 1);
        assert.equal(s.glideWeight, 1);
        assert.equal(s.mode, 'glide');
        for (let i=0; i<hz && !s.contact; i++) step(hold);
        assert.ok(s.contact && s.glideWeight === 0 && s.landingTime === 0, '接地即收翼');
        step({dt},hz / 10);assert.ok(s.landingTime > 0);
        step({dt},hz / 2);assert.equal(s.landingTime,-1);
        step({...hold,pressed:true});step(hold,4);step({...hold,pressed:true});step(hold,hz*.2);step({dt,teleport:true});
        assert.ok(!s.glideTime && !s.glideWeight && s.landingTime === -1);
    }
});

test('轻点跳跃弧线与刷新率无关，不能穿入迎面上坡', () => {
    const apex = [];
    for (const fps of [15, 30, 60, 144]) {
        const step = actor();
        let h = 0;
        for (let i = 0; i < fps * 2; i++) {
            const s = step({ dt: 1 / fps, pressed: i === 0 });
            h = Math.max(h, s.y);
            assert.notEqual(s.mode, 'glide');
            if (i > fps * 1.5) assert.equal(s.mode, 'ground');
        }
        apex.push(h);
        step({ pressed: true });
        assert.equal(step({ groundY: 1, walkY: 1.1 }).y, 1.1);
    }
    assert.ok(Math.min(...apex) > 0.8);
    assert.ok(Math.max(...apex) - Math.min(...apex) < 0.03);
});

test('空中过水不提前切游泳，落入深水后才接触水且跟随目标不沉入水底', () => {
    const step = actor();
    const s = step({ pressed: true });
    step({}, 4);
    step({ pressed: true });
    step({ ...lake }, 12);
    assert.equal(s.mode, 'glide');
    assert.equal(s.contact, false);
    assert.equal(s.canInteract, false);
    for (let i = 0; i < 200 && s.mode !== 'swim'; i++) step({ ...lake });
    assert.equal(s.mode, 'swim');
    assert.equal(s.contact, true);
    assert.equal(s.canInteract, false);
    assert.ok(motion.followTargetY(s, s.y) > 0.18);
    assert.equal(step(shore).canInteract, true);
    assert.equal(step({}, 90).canInteract, true);
    assert.equal(motion.followTargetY(s, 2), 3);
});

test('传送清除高度、惯性和混合，立即重采目的地；不排队起跳', () => {
    const step = actor();
    step({ pressed: true, held: true });
    step({ held: true }, 39);
    const s = step({ ...lake, teleport: true, held: true, pressed: true, speed: 10 });
    assert.equal(s.mode, 'swim');
    assert.equal(s.speed, 0);
    assert.equal(s.vy, 0);
    assert.equal(s.swimWeight, 1);
    assert.equal(s.airWeight, 0);
    assert.ok(s.y > -1.15 && s.y < -0.8);
    step({ groundY: 3, walkY: 3.01, teleport: true, pressed: true });
    assert.equal(s.mode, 'ground');
    assert.equal(s.swimWeight, 0);
    assert.equal(s.y, 3.01);
    assert.equal(s.vy, 0);
});

test('原地踩水与推进划水的频率、权重不同，混合连续且最终退场', () => {
    const step = actor();
    const s = step(lake, 60);
    const p0 = s.stroke;
    step(lake, 15);
    const p1 = s.stroke;
    step({ ...lake, speed: 1.8 }, 15);
    assert.ok(p1 > p0 && s.stroke - p1 > (p1 - p0) * 1.5);
    assert.ok(s.effort > 0.5);
    step(shore);
    assert.ok(s.swimWeight > 0 && s.swimWeight < 1);
    assert.equal(step({}, 60).swimWeight, 0);
});
