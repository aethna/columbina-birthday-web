import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createFollowBlendState,
    resetFollowBlendState,
    hardResetFollowBlend,
    stepFollowBlend,
    smoothStep01,
    OPENING_LEAD_RELEASE_SECONDS,
    VENUE_LOOK_RELEASE_SECONDS,
    VENUE_LOOK_EXTRA,
} from '../src/components/camera/followBlend.ts';
import {
    venueView,
    VENUE_AZIMUTH,
    VENUE_DISTANCE,
    VENUE_CAMERA_HEIGHT,
    VENUE_LOOK_HEIGHT,
} from '../src/components/camera/venueView.ts';
import { followTargetY } from '../src/core/world/locomotion.ts';

const approx = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

/** 模拟 hook 传给 stepFollowBlend 的输入；standDx/standDz 按蛋糕台 (0,-10) 计算。 */
function frame(x, z, over = {}) {
    return {
        dt: 1 / 60,
        x,
        z,
        phase: 'quest',
        standDx: x,
        standDz: z + 10,
        teleport: false,
        airborne: false,
        freezeLook: false,
        openingLead: { x: 0, y: 0, z: 0 },
        ...over,
    };
}

/** 把状态机推进到「已经站在蛋糕台且在 feast 阶段、尚未取景」。 */
function atVenueBeforeFeast() {
    const s = createFollowBlendState();
    stepFollowBlend(s, frame(0, -10, { phase: 'quest' }));
    stepFollowBlend(s, frame(0, -10, { phase: 'quest' }));
    return s;
}

test('开场构图：出生点保持原构图，首次走动按真实秒平滑归零而非当帧清空', () => {
    const lead = { x: 0.24, y: 0.59, z: -0.31 };
    const s = createFollowBlendState();

    // 站在出生点：lead 原样生效，不触发宴会取景。
    for (let i = 0; i < 5; i++) {
        const p = stepFollowBlend(s, frame(0, -10, { phase: 'quest', openingLead: lead }));
        assert.equal(p.leadX, lead.x);
        assert.equal(p.leadY, lead.y);
        assert.equal(p.leadZ, lead.z);
        assert.equal(p.venueLook, 0);
        assert.equal(p.venue, 'none');
    }

    // 首次走动：第一帧只走 smoothstep 的一小步，绝不能像旧实现那样瞬间为 0。
    const first = stepFollowBlend(s, frame(0.02, -10.02, { dt: 1 / 60, openingLead: lead }));
    const keep1 = 1 - smoothStep01((1 / 60) / OPENING_LEAD_RELEASE_SECONDS);
    approx(first.leadX, lead.x * keep1);
    approx(first.leadY, lead.y * keep1);
    approx(first.leadZ, lead.z * keep1);
    assert.ok(first.leadX > lead.x * 0.99, '首帧就几乎清空 lead，仍是硬切');

    // 单调递减 + 经过固定秒数后精确落在 0（稳定落点）。
    let prev = first.leadX;
    let t = 1 / 60;
    while (t < OPENING_LEAD_RELEASE_SECONDS - 1e-9) {
        const p = stepFollowBlend(s, frame(0.02 + t, -10.02 - t, { dt: 1 / 60, openingLead: lead }));
        assert.ok(p.leadX <= prev + 1e-12, 'lead 应单调回落');
        prev = p.leadX;
        t += 1 / 60;
    }
    const done = stepFollowBlend(s, frame(0.5, -10.5, { dt: 1 / 60, openingLead: lead }));
    assert.equal(done.leadX, 0);
    assert.equal(done.leadY, 0);
    assert.equal(done.leadZ, 0);
    const after = stepFollowBlend(s, frame(0.6, -10.6, { dt: 1 / 60, openingLead: lead }));
    assert.equal(after.leadX, 0);
    assert.equal(after.leadY, 0);
    assert.equal(after.leadZ, 0);
    assert.equal(after.venue, 'none');

    // 帧率无关：同样的总时长，不同 dt 切分得到同一个 lead 值。
    const leadAt = (dts) => {
        const st = createFollowBlendState();
        const l = { x: 0.24, y: 0.59, z: -0.31 };
        stepFollowBlend(st, frame(0, -10, { openingLead: l })); // 同步 ref
        let p;
        for (const dt of dts) p = stepFollowBlend(st, frame(0.02, -10.02, { dt, openingLead: l }));
        return p;
    };
    const a = leadAt(Array(30).fill(1 / 60));            // 0.5 s
    const b = leadAt(Array(15).fill(1 / 30));            // 0.5 s
    const c = leadAt([0.05, 0.15, 0.2, 0.1]);            // 0.5 s
    approx(a.leadX, b.leadX, 1e-9);
    approx(a.leadY, b.leadY, 1e-9);
    approx(a.leadZ, b.leadZ, 1e-9);
    approx(a.leadX, c.leadX, 1e-9);
    approx(a.leadY, c.leadY, 1e-9);
    approx(a.leadZ, c.leadZ, 1e-9);

    // 过渡途中（未结束）lead 大于 0，说明过程确实可观测。
    assert.ok(a.leadX > 0 && a.leadX < lead.x);
});

test('开场构图：传送/手动清零/重新装填构图立即到位，不与手动操作过渡打架', () => {
    const lead = { x: 0.24, y: 0.59, z: -0.31 };

    // 传送：lead 立刻清零（不扫过地图）。
    const tele = createFollowBlendState();
    stepFollowBlend(tele, frame(0, -10, { openingLead: lead }));
    const tp = stepFollowBlend(tele, frame(5, 5, { openingLead: lead, teleport: true }));
    assert.equal(tp.leadX, 0);
    assert.equal(tp.leadY, 0);
    assert.equal(tp.leadZ, 0);
    assert.equal(tp.venue, 'none');

    // 手动旋转把 openingLead 清零：当帧立刻跟随清零，不残留过渡。
    const manual = createFollowBlendState();
    stepFollowBlend(manual, frame(0, -10, { openingLead: lead }));
    stepFollowBlend(manual, frame(0.02, -10, { openingLead: lead })); // 开始释放
    const cleared = stepFollowBlend(manual, frame(0.02, -10, { openingLead: { x: 0, y: 0, z: 0 } }));
    assert.equal(cleared.leadX, 0);
    assert.equal(cleared.leadY, 0);
    assert.equal(cleared.leadZ, 0);

    // resetCamera 重新装填开场构图：直接采用新值。
    const reload = createFollowBlendState();
    stepFollowBlend(reload, frame(0, -10, { openingLead: lead }));
    stepFollowBlend(reload, frame(0.02, -10.02, { openingLead: lead }));
    const next = { x: -0.1, y: 0.4, z: 0.2 };
    const reloaded = stepFollowBlend(reload, frame(0.02, -10.02, { openingLead: next }));
    assert.equal(reloaded.leadX, next.x);
    assert.equal(reloaded.leadY, next.y);
    assert.equal(reloaded.leadZ, next.z);

    // 轨道出口硬切：调用方已 setLookAt(false)，状态同步清空且下一帧按新采样处理。
    const rail = createFollowBlendState();
    stepFollowBlend(rail, frame(0, -10, { openingLead: lead }));
    stepFollowBlend(rail, frame(0.02, -10.02, { openingLead: lead }));
    hardResetFollowBlend(rail, lead);
    const afterRail = stepFollowBlend(rail, frame(0.02, -10.02, { openingLead: lead }));
    assert.equal(afterRail.leadX, 0);
    assert.equal(afterRail.leadY, 0);
    assert.equal(afterRail.leadZ, 0);
});

test('宴会取景判定：步行走进来走 glide；出生/切阶段/传送/界面关闭后/原本在台前走 snap', () => {
    // 正常步行：上一帧在 0.9 m 外，这一帧走进 0.9 m 内 → glide。
    const walk = createFollowBlendState();
    const far = stepFollowBlend(walk, frame(0, -11.2, { phase: 'feast' }));
    assert.equal(far.venue, 'none');
    assert.equal(walk.venueFramed.framed, false);
    const enter = stepFollowBlend(walk, frame(0, -10.5, { phase: 'feast' }));
    assert.equal(enter.venue, 'glide');
    assert.equal(walk.venueFramed.framed, true);
    assert.equal(enter.venueLook, VENUE_LOOK_EXTRA);
    assert.equal(enter.leadX, 0);
    // 已经取景后不再重复触发。
    const again = stepFollowBlend(walk, frame(0, -10.2, { phase: 'feast' }));
    assert.equal(again.venue, 'none');
    assert.equal(again.venueLook, VENUE_LOOK_EXTRA);
    const still = stepFollowBlend(walk, frame(0, -10.1, { phase: 'done' }));
    assert.equal(still.venue, 'none');
    assert.equal(still.venueLook, VENUE_LOOK_EXTRA);

    // 出生/加载即在蛋糕台：第一帧 snap。
    const spawn = createFollowBlendState();
    const born = stepFollowBlend(spawn, frame(0, -10, { phase: 'feast' }));
    assert.equal(born.venue, 'snap');
    assert.equal(born.venueLook, VENUE_LOOK_EXTRA);

    // 切阶段：原本站在台前，quest → feast → snap（不能从旧机位缓慢飞过去）。
    const phase = atVenueBeforeFeast();
    const cut = stepFollowBlend(phase, frame(0, -10, { phase: 'feast' }));
    assert.equal(cut.venue, 'snap');

    // 传送落到蛋糕台：哪怕上一帧在远处（不是走进来）也 snap。
    const tp = createFollowBlendState();
    stepFollowBlend(tp, frame(6, -10, { phase: 'feast' }));
    const tped = stepFollowBlend(tp, frame(0, -10, { phase: 'feast', teleport: true }));
    assert.equal(tped.venue, 'snap');

    // 全屏界面（合影/对话/写信/相册/ALT）期间不抢镜；关闭后立即取景（prevInside → snap）。
    const frozen = createFollowBlendState();
    const f1 = stepFollowBlend(frozen, frame(0, -10, { phase: 'feast', freezeLook: true }));
    const f2 = stepFollowBlend(frozen, frame(0, -10, { phase: 'feast', freezeLook: true }));
    assert.equal(f1.venue, 'none');
    assert.equal(f2.venue, 'none');
    assert.equal(frozen.venueFramed.framed, false);
    const opened = stepFollowBlend(frozen, frame(0, -10, { phase: 'feast', freezeLook: false }));
    assert.equal(opened.venue, 'snap');

    // 走远超过 REARM 半径重新武装，再走回来（prevInside=false）又是 glide。
    const re = createFollowBlendState();
    stepFollowBlend(re, frame(0, -11.2, { phase: 'feast' }));
    stepFollowBlend(re, frame(0, -10.5, { phase: 'feast' }));
    assert.equal(re.venueFramed.framed, true);
    const leave = stepFollowBlend(re, frame(0, -12.2, { phase: 'feast' }));
    assert.equal(leave.venue, 'none');
    assert.equal(re.venueFramed.framed, false);
    const back = stepFollowBlend(re, frame(0, -10.5, { phase: 'feast' }));
    assert.equal(back.venue, 'glide');
    assert.equal(back.venueLook, VENUE_LOOK_EXTRA);
});

test('离开会场：注视高度 1.12 → 1.00 按真实秒回落，不跳变、帧率无关', () => {
    // 先步行取景。
    const enterState = () => {
        const s = createFollowBlendState();
        stepFollowBlend(s, frame(0, -11.2, { phase: 'feast' }));
        stepFollowBlend(s, frame(0, -10.5, { phase: 'feast' }));
        assert.equal(s.venueFramed.framed, true);
        assert.equal(s.venueLook, VENUE_LOOK_EXTRA);
        return s;
    };
    const s = enterState();

    // 小范围走动（0.9 m 外、2.0 m 内）保持取景与 1.12 m 注视高度。
    const near = stepFollowBlend(s, frame(0, -11.5, { phase: 'feast', dt: 0.1 }));
    assert.equal(near.venue, 'none');
    assert.equal(near.venueLook, VENUE_LOOK_EXTRA);

    // 走出 REARM 半径：开始回落，首帧只走 smoothstep 的一小步（不再跳变）。
    const dt = 1 / 60;
    const exit = stepFollowBlend(s, frame(0, -12.2, { phase: 'feast', dt }));
    assert.equal(exit.venue, 'none');
    assert.equal(s.venueFramed.framed, false);
    const keep1 = 1 - smoothStep01(dt / VENUE_LOOK_RELEASE_SECONDS);
    approx(exit.venueLook, VENUE_LOOK_EXTRA * keep1);
    assert.ok(exit.venueLook > VENUE_LOOK_EXTRA * 0.99, '离场首帧就跳回 0，仍是跳变');

    // 单调回落，经过固定秒数后精确为 0。
    let prev = exit.venueLook;
    let t = dt;
    while (t < VENUE_LOOK_RELEASE_SECONDS - 1e-9) {
        const p = stepFollowBlend(s, frame(0, -12.2, { phase: 'feast', dt }));
        assert.ok(p.venueLook <= prev + 1e-12, 'venueLook 应单调回落');
        prev = p.venueLook;
        t += dt;
    }
    const done = stepFollowBlend(s, frame(0, -12.2, { phase: 'feast', dt }));
    assert.equal(done.venueLook, 0);
    assert.equal(done.venue, 'none');
    const after = stepFollowBlend(s, frame(0, -12.3, { phase: 'feast', dt }));
    assert.equal(after.venueLook, 0);

    // 帧率无关：相同离场总时长、不同 dt 切分得到同一 venueLook。
    const lookAt = (dts) => {
        const st = enterState();
        let p;
        for (const d of dts) p = stepFollowBlend(st, frame(0, -12.2, { phase: 'feast', dt: d }));
        return p.venueLook;
    };
    const a = lookAt(Array(21).fill(1 / 60));          // 0.35 s
    const b = lookAt(Array(7).fill(0.05));             // 0.35 s
    const c = lookAt([0.1, 0.1, 0.15]);                // 0.35 s
    approx(a, b, 1e-9);
    approx(a, c, 1e-9);
    assert.ok(a > 0 && a < VENUE_LOOK_EXTRA);

    // 传送离场：立刻回落到 0（不拖尾）。
    const tp = enterState();
    const jump = stepFollowBlend(tp, frame(0, -14, { phase: 'feast', teleport: true, dt }));
    assert.equal(jump.venueLook, 0);
    assert.equal(tp.venueFramed.framed, false);
});

test('取景最终构图保持 20°/3.4/1.8/1.12；目标高度落点一致', () => {
    assert.ok(Math.abs(VENUE_AZIMUTH - 20 * Math.PI / 180) < 1e-12);
    assert.equal(VENUE_DISTANCE, 3.4);
    assert.equal(VENUE_CAMERA_HEIGHT, 1.8);
    assert.equal(VENUE_LOOK_HEIGHT, 1.12);
    approx(VENUE_LOOK_EXTRA, 0.12);

    const y = 0.34;
    const v = venueView(0, y, -10);
    const h = Math.hypot(v.x - v.lookX, v.z - v.lookZ);
    approx(h, 3.4);
    approx(v.y - y, 1.8);
    approx(v.lookY - y, 1.12);
    approx(Math.atan2(-(v.x - v.lookX), -(v.z - v.lookZ)), Math.PI / 9);

    // glide 帧的规划：lead 清零，venueLook = 0.12，目标高度 = followTargetY + 0.12 = y + 1.12。
    const s = createFollowBlendState();
    stepFollowBlend(s, frame(0, -11.2, { phase: 'feast' }));
    const enter = stepFollowBlend(s, frame(0, -10.5, { phase: 'feast' }));
    assert.equal(enter.venue, 'glide');
    assert.equal(enter.leadX, 0);
    assert.equal(enter.leadY, 0);
    assert.equal(enter.leadZ, 0);
    approx(followTargetY(undefined, y) + enter.leadY + enter.venueLook, y + 1.12);
    // 取景保持帧同样落在 1.12 m。
    const held = stepFollowBlend(s, frame(0, -10.5, { phase: 'feast', dt: 1 / 60 }));
    approx(followTargetY(undefined, y) + held.leadY + held.venueLook, y + 1.12);
});

test('退出跟随模式重置状态：重新启用时按出生点/新 ref 重新对齐', () => {
    const lead = { x: 0.2, y: 0.5, z: -0.2 };
    const s = createFollowBlendState();
    stepFollowBlend(s, frame(0, -11.2, { phase: 'feast', openingLead: lead }));
    stepFollowBlend(s, frame(0, -10.5, { phase: 'feast', openingLead: lead }));
    assert.equal(s.venueFramed.framed, true);
    assert.equal(s.venueLook, VENUE_LOOK_EXTRA);
    resetFollowBlendState(s);
    assert.equal(s.venueFramed.framed, false);
    assert.equal(s.venueLook, 0);
    // 重新进入：第一帧读 ref 并原样生效（等下一帧再决定是否释放）。
    const re = stepFollowBlend(s, frame(0, -10, { phase: 'quest', openingLead: lead }));
    assert.equal(re.leadX, lead.x);
    assert.equal(re.leadY, lead.y);
    assert.equal(re.leadZ, lead.z);
    assert.equal(re.venue, 'none');
    // 不在出生点时，新装填的构图先保持一帧，再从下一帧开始释放。
    const fresh = createFollowBlendState();
    const held = stepFollowBlend(fresh, frame(0.5, -10.5, { phase: 'quest', openingLead: lead }));
    assert.equal(held.leadX, lead.x);
    const releasing = stepFollowBlend(fresh, frame(0.5, -10.5, { phase: 'quest', openingLead: lead, dt: 1 / 60 }));
    assert.ok(releasing.leadX < lead.x && releasing.leadX > 0);
});
