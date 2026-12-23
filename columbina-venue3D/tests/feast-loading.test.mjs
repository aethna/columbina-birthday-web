import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const src = new URL('../src/', import.meta.url);
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(src.href) && id.startsWith('.') && !/\.\w+$/.test(id)) {
            id += '.ts';
        }
        return next(id, ctx);
    },
});

globalThis.window = { location: { search: '' }, setTimeout, clearTimeout };

const feast = await import(new URL('core/game/feastLoading.ts', src));
const quest = await import(new URL('core/game/questStore.ts', src));
const { LETTERS, QUESTS } = await import(new URL('core/game/copy.ts', src));

const EXPECT_ALL = {
    banquet: true,
    chairs: true,
    decor: true,
    npc: true,
    npcCount: 14,
    chairCount: 15,
};

const EMPTY = {
    banquetRoot: false,
    table: 0,
    cake: 0,
    chairs: 0,
    decorRoot: false,
    decorCanopy: false,
    decorTrees: 0,
    seatedNpcs: 0,
};

/** 会场内容齐全的真实挂载读数（桌子/蛋糕/15 椅/布景+树冠/14 坐姿角色）。 */
const FULL = {
    banquetRoot: true,
    table: 1,
    cake: 1,
    chairs: 15,
    decorRoot: true,
    decorCanopy: true,
    decorTrees: 26,
    seatedNpcs: 14,
};

/** 每次推进一帧：时间 +dt，累计渲染调用数 +1（即这一帧真的出过渲染）。 */
function pump(gate, ctx, count, dt = 33) {
    let { t, calls } = ctx;
    for (let i = 0; i < count; i++) {
        t += dt;
        calls += 1;
        gate.frame(t, calls);
    }
    return { t, calls };
}

/** 一次卡顿：gap ms 内回调没有新渲染；下一次真实渲染与上次实际渲染间隔 = gap。 */
function hitch(gate, ctx, gap = 250) {
    let { t, calls } = ctx;
    t += gap;
    gate.frame(t, calls);       // renderCalls 未前进：这一回调没有实际出帧
    t += 33;
    calls += 1;
    gate.frame(t, calls);       // 实际出帧，但两次实际渲染间隔 = gap → 清零
    return { t, calls };
}

/** 驱动到「内容齐 + 3 个真实渲染帧 + GPU 提交完成」，返回稳定采样上下文。 */
function settleContent(gate, startAt = 0, callBase = 100) {
    gate.start(startAt);
    gate.frame(startAt + 10, callBase);        // 基线
    gate.observe(FULL, startAt + 20);
    let t = startAt + 20;
    let calls = callBase;
    /* 第 1 次回调设置 contentAt（不把之前那次渲染算进来）；之后 3 次真实渲染 → GPU 请求。 */
    for (let i = 0; i < 4; i++) {
        t += 33;
        calls += 1;
        gate.frame(t, calls);
    }
    const token = gate.pendingGpuToken();
    assert.ok(token > 0, '内容齐并真实出帧后应请求一次 GPU 提交');
    gate.gpuSettled(gate.generation(), token, 'done', t + 5);
    return { t: t + 5, calls, token };
}

/**
 * GPU 提交完成后的稳定采样：
 *  · 第 1 次真实渲染发生在 GPU 完成之前 → 跳过；
 *  · 第 2 次真实渲染建立稳定间隔基线；
 *  · 之后 count 次真实渲染 = count 个连续稳定间隔。
 */
function stableAfterGpu(gate, ctx, count, dt = 33) {
    let c = pump(gate, ctx, 2, dt);
    c = pump(gate, c, count, dt);
    return c;
}

test('V21 门：进度单调且只由真实里程碑推进（时间流逝不涨进度）', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, { minShowMs: 0, timeoutMs: 60000 });
    gate.start(0);
    assert.equal(gate.snapshot().progress, 0);

    gate.tick(400);
    gate.frame(500, 10);
    gate.tick(900);
    assert.equal(gate.snapshot().progress, 0, '没有真实挂载/渲染里程碑时不能靠时间涨进度');

    const banq = { ...EMPTY, banquetRoot: true, table: 1, cake: 1, chairs: 15 };
    gate.observe(banq, 1000);
    const p1 = gate.snapshot().progress;
    assert.ok(p1 > 0 && p1 < 1, `首次挂载后应只推进一部分：${p1}`);
    assert.ok(gate.snapshot().milestones.banquet);
    assert.ok(gate.snapshot().milestones.chairs);

    gate.observe(banq, 2000);
    gate.tick(5000);
    assert.equal(gate.snapshot().progress, p1, '重复里程碑与纯时间流逝不得改变进度');

    gate.observe({ ...banq, decorRoot: true, decorTrees: 2, decorCanopy: true }, 5100);
    const p2 = gate.snapshot().progress;
    assert.ok(p2 > p1);
    gate.observe({ ...banq, decorRoot: true, decorTrees: 2, decorCanopy: true, seatedNpcs: 7 }, 5200);
    const pPartial = gate.snapshot().progress;
    assert.ok(pPartial > p2 && pPartial < 1, '坐姿角色逐个挂载应按真实人数给部分进度');
    assert.equal(gate.snapshot().milestones.npcs, false);
    gate.observe({ ...banq, decorRoot: true, decorTrees: 2, decorCanopy: true, seatedNpcs: 14 }, 5300);
    const p3 = gate.snapshot().progress;
    assert.ok(p3 > p2 && p3 < 1);
    assert.equal(gate.snapshot().ready, false);
    assert.equal(gate.snapshot().degraded, false);
});

test('慢载入：内容/帧/GPU 未齐前不提前 ready，齐了并在末段真实稳定帧后才就绪', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, {
        minShowMs: 0, timeoutMs: 60000, stableFrames: 6, stableFrameMs: 82, minRenderedFrames: 3,
    });
    gate.start(0);
    gate.frame(100, 1);
    gate.tick(1500);
    assert.equal(gate.snapshot().ready, false);
    assert.equal(gate.snapshot().progress, 0);

    gate.observe(FULL, 2000);
    assert.equal(gate.snapshot().ready, false, '仅有挂载计数还不能 ready');
    let c = { t: 2000, calls: 1 };
    c = pump(gate, c, 1); // contentAt，不计数
    assert.equal(gate.snapshot().renderedFrames, 0);
    c = pump(gate, c, 2);
    assert.equal(gate.snapshot().renderedFrames, 2);
    assert.equal(gate.snapshot().ready, false);
    c = pump(gate, c, 1); // 第 3 个真实帧 → 请求 GPU
    assert.equal(gate.snapshot().renderedFrames, 3);
    const token = gate.pendingGpuToken();
    assert.ok(token > 0);
    assert.equal(gate.snapshot().ready, false, 'GPU 提交尚未完成不能 ready');
    assert.equal(gate.snapshot().milestones.gpu, false);
    /* 真实预热窗口：内容齐后前 4 个真实渲染帧内 needsVenueWarmFrames=true。 */
    assert.equal(gate.snapshot().config.venueWarmFrames, 4);
    assert.equal(gate.needsVenueWarmFrames(), true);

    gate.gpuSettled(gate.generation(), token, 'done', c.t + 5);
    assert.equal(gate.snapshot().milestones.gpu, true);
    let s = { t: c.t + 5, calls: c.calls };
    s = pump(gate, s, 1); // 这一帧的渲染发生在 GPU 完成之前，只计入 renderedFrames
    assert.equal(gate.snapshot().renderedFrames, 4);
    assert.equal(gate.needsVenueWarmFrames(), false, '预热帧数到齐后必须停止强制会场绘制');
    assert.equal(gate.snapshot().stableFrames, 0);
    s = stableAfterGpuFromBaseline(gate, s, 5);
    assert.equal(gate.snapshot().stableFrames, 5);
    assert.equal(gate.snapshot().ready, false, '稳定帧不足不能 ready');
    s = pump(gate, s, 1);
    const snap = gate.snapshot();
    assert.equal(snap.ready, true);
    assert.equal(snap.progress, 1);
    assert.equal(snap.degraded, false);
    assert.equal(snap.stableFrames, 6);
    assert.equal(snap.settledAt, s.t);
    assert.equal(snap.releaseAt, snap.settledAt + feast.FEAST_HOLD_MS);
});

/** 已过 GPU 完成后的第一个真实帧后：再 1 帧建基线 + count 帧稳定间隔。 */
function stableAfterGpuFromBaseline(gate, ctx, count, dt = 33) {
    let c = pump(gate, ctx, 1, dt);
    c = pump(gate, c, count, dt);
    return c;
}

test('延迟稳定：长间隔会打断连续稳定计数；30 fps 的 34 ms 间隔可收敛', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, {
        minShowMs: 0, timeoutMs: 60000, stableFrames: 6, stableFrameMs: 82, minRenderedFrames: 3,
    });
    const ctx = settleContent(gate);
    let c = stableAfterGpu(gate, ctx, 3, 33);
    assert.equal(gate.snapshot().stableFrames, 3);
    c = hitch(gate, c, 250);
    assert.equal(gate.snapshot().stableFrames, 0, '一次长间隔必须清零稳定计数');
    c = pump(gate, c, 5, 34);
    assert.equal(gate.snapshot().stableFrames, 5);
    assert.equal(gate.snapshot().ready, false);
    c = pump(gate, c, 1, 34);
    assert.equal(gate.snapshot().stableFrames, 6);
    assert.equal(gate.snapshot().ready, true, '30 fps 量级 (34 ms) 的稳定间隔能被接受');
});

test('真实渲染帧：renderCalls 不前进时 useFrame 次数不累积帧/稳定（第 2 轮 bug 回归）', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, {
        minShowMs: 0, timeoutMs: 60000, stableFrames: 6, stableFrameMs: 45, minRenderedFrames: 3,
    });
    gate.start(0);
    gate.frame(10, 50);
    gate.observe(FULL, 20);
    let c = { t: 10, calls: 50 };
    /* 连续 12 次用同一个 renderCalls：一个真实帧都不算。 */
    for (let i = 0; i < 12; i++) {
        c.t += 16;
        gate.frame(c.t, c.calls);
    }
    assert.equal(gate.snapshot().renderedFrames, 0);
    assert.equal(gate.snapshot().totalRenderedFrames, 0);
    assert.equal(gate.snapshot().milestones.frames, false);
    assert.equal(gate.snapshot().stableFrames, 0);
    assert.equal(gate.pendingGpuToken(), 0);

    /* 3 个真实渲染 → 请求 GPU（同值回调期间已设 contentAt，不把更早渲染算进来）。 */
    c = pump(gate, c, 3);
    assert.equal(gate.snapshot().renderedFrames, 3);
    assert.equal(gate.snapshot().milestones.frames, true);
    const token = gate.pendingGpuToken();
    assert.ok(token > 0);
    assert.equal(gate.snapshot().ready, false);

    gate.gpuSettled(gate.generation(), token, 'done', c.t + 5);
    c = { t: c.t + 5, calls: c.calls };
    /* GPU 完成后又连续 12 次同值回调：稳定帧必须保持 0（旧实现会在这里攒到 6）。 */
    for (let i = 0; i < 12; i++) {
        c.t += 16;
        gate.frame(c.t, c.calls);
    }
    assert.equal(gate.snapshot().stableFrames, 0);
    assert.equal(gate.snapshot().ready, false);
    assert.ok(gate.snapshot().stableCreditMs === 0, '没有实际出帧不能累计稳定时间');

    /* 真实出帧才开始：第 1 帧建基线，之后 6 个真实间隔才 ready。 */
    c = pump(gate, c, 6, 33);
    assert.equal(gate.snapshot().stableFrames, 5);
    assert.equal(gate.snapshot().ready, false);
    c = pump(gate, c, 1, 33);
    assert.equal(gate.snapshot().stableFrames, 6);
    assert.equal(gate.snapshot().ready, true);
});

test('四句剧情节奏：快载也不在第一句就结束；进度平滑推进到末段，约 5.8 s 复核后就绪', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, {
        minShowMs: 5800, timeoutMs: 60000, stableFrames: 6, stableFrameMs: 45, minRenderedFrames: 3,
    });
    gate.start(0);
    gate.frame(10, 100);
    gate.observe(FULL, 20);
    let t = 10;
    let calls = 100;
    let tokenSettled = false;
    let lastProgress = 0;
    let progressAt3s = null;
    let readyAt = null;
    for (let i = 0; i < 600 && !gate.snapshot().ready; i++) {
        t += 16;
        calls += 1;
        gate.frame(t, calls);
        const token = gate.pendingGpuToken();
        if (token && !tokenSettled) {
            gate.gpuSettled(gate.generation(), token, 'done', t + 1);
            tokenSettled = true;
        }
        const s = gate.snapshot();
        assert.ok(s.progress >= lastProgress, '进度不得回退');
        lastProgress = s.progress;
        if (t < 5800) {
            assert.equal(s.ready, false, `minShow 之前不得 ready（t=${t}）`);
            assert.ok(s.progress <= 0.99, '未 ready 时不能显示 100%');
        }
        if (t >= 3000 && progressAt3s === null) progressAt3s = s.progress;
        if (s.ready) readyAt = t;
    }
    const snap = gate.snapshot();
    assert.equal(snap.ready, true);
    assert.ok(readyAt !== null && readyAt >= 5800 && readyAt <= 5860,
        `快载应在约 5.8 s 后首个真实帧复核就绪，实际 ${readyAt}`);
    assert.equal(snap.settledAt, readyAt);
    assert.equal(snap.progress, 1);
    assert.equal(snap.degraded, false);
    assert.ok(progressAt3s !== null && progressAt3s < 0.99,
        `打字期间不应早已停在 99%，3s 进度=${progressAt3s}`);
    assert.ok(snap.stableCreditMs > 4000, '稳定检查必须覆盖整个打字期间');
    assert.ok(snap.stableFrames >= 6);
    assert.equal(snap.releaseAt, snap.settledAt + feast.FEAST_HOLD_MS);
    gate.tick(snap.releaseAt - 1);
    assert.equal(gate.snapshot().released, false, 'hold 未满不得释放');
    gate.tick(snap.releaseAt);
    assert.equal(gate.snapshot().released, true);
});

test('末段卡顿：minShow 等待期间/候选复核期间遇卡顿必须清零并重新收敛后才 ready', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, {
        minShowMs: 5800, timeoutMs: 60000, stableFrames: 6, stableFrameMs: 45, minRenderedFrames: 3,
    });
    gate.start(0);
    gate.frame(10, 100);
    gate.observe(FULL, 20);
    let t = 10;
    let calls = 100;
    let tokenSettled = false;
    let hitchDone = false;
    let readyAt = null;
    let sawZeroAfterHitch = false;
    for (let i = 0; i < 600 && !gate.snapshot().ready; i++) {
        if (!hitchDone && t >= 5600) {
            /* 末段（第四句期间）模拟一次 200 ms 无渲染卡顿。 */
            t += 200;
            gate.frame(t, calls);
            t += 16;
            calls += 1;
            gate.frame(t, calls);
            hitchDone = true;
            sawZeroAfterHitch = gate.snapshot().stableFrames === 0;
            assert.equal(gate.snapshot().ready, false, '卡顿后即便过了 minShow 也不得立刻 ready');
            continue;
        }
        t += 16;
        calls += 1;
        gate.frame(t, calls);
        const token = gate.pendingGpuToken();
        if (token && !tokenSettled) {
            gate.gpuSettled(gate.generation(), token, 'done', t + 1);
            tokenSettled = true;
        }
        if (gate.snapshot().ready) readyAt = t;
    }
    const snap = gate.snapshot();
    assert.ok(hitchDone, '测试应实际制造一次末段卡顿');
    assert.equal(sawZeroAfterHitch, true, '卡顿必须清零稳定计数');
    assert.equal(snap.ready, true, '卡顿后必须能够重新收敛，不能卡死');
    assert.ok(readyAt !== null && readyAt > 5900,
        `卡顿后应等连续稳定重新攒满再 ready，实际 ${readyAt}`);
    assert.ok(readyAt !== null && readyAt < 6200, '重新收敛不应长时间死等');
    assert.ok(snap.stableFrames >= 6);
    assert.equal(snap.progress, 1);
    assert.ok(snap.degraded === false);
});

test('失败与超时：超时降级、素材缺件立即降级、GPU 失败降级，均不报完全就绪', () => {
    // 总超时
    const slow = feast.createFeastLoadGate(EXPECT_ALL, { minShowMs: 0, timeoutMs: 1000 });
    slow.start(0);
    slow.frame(10, 1);
    slow.observe({ ...EMPTY, banquetRoot: true, table: 1, cake: 1, chairs: 15 }, 20);
    slow.tick(999);
    assert.equal(slow.snapshot().degraded, false);
    slow.tick(1000);
    let snap = slow.snapshot();
    assert.equal(snap.degraded, true);
    assert.equal(snap.ready, false);
    assert.equal(snap.reason, 'timeout');
    assert.ok(snap.progress <= 0.99, '降级时不能显示 100%');
    slow.tick(1000 + feast.FEAST_HOLD_MS - 1);
    assert.equal(slow.snapshot().released, false);
    slow.tick(1000 + feast.FEAST_HOLD_MS);
    assert.equal(slow.snapshot().released, true, '超时降级后仍必须释放黑幕，不能卡死');

    // 素材缺件：宴会根已经挂出但蛋糕没建出来（Banquet 对素材失败会吞掉并继续）
    const missing = feast.createFeastLoadGate(EXPECT_ALL, { minShowMs: 0 });
    missing.start(0);
    missing.observe({ ...FULL, cake: 0 }, 10);
    snap = missing.snapshot();
    assert.equal(snap.degraded, true);
    assert.equal(snap.reason, 'asset-missing:banquet');
    assert.equal(snap.ready, false);
    assert.ok(snap.progress <= 0.99);

    // 椅子缺失
    const noChairs = feast.createFeastLoadGate(EXPECT_ALL, { minShowMs: 0 });
    noChairs.start(0);
    noChairs.observe({ ...FULL, chairs: 3 }, 10);
    assert.equal(noChairs.snapshot().reason, 'asset-missing:chairs');
    assert.equal(noChairs.snapshot().degraded, true);

    // GPU 提交失败
    const gate = feast.createFeastLoadGate(EXPECT_ALL, { minShowMs: 0, timeoutMs: 60000 });
    gate.start(0);
    gate.frame(10, 100);
    gate.observe(FULL, 20);
    const c = pump(gate, { t: 10, calls: 100 }, 4);
    const token = gate.pendingGpuToken();
    assert.ok(token > 0);
    gate.gpuSettled(gate.generation(), token, 'failed', c.t + 5);
    snap = gate.snapshot();
    assert.equal(snap.degraded, true);
    assert.equal(snap.reason, 'gpu-failed');
    assert.equal(snap.ready, false);
    assert.ok(snap.progress <= 0.99);
});

test('重开/StrictMode 清理：旧实例的 GPU 回调作废，新一次加载从 0 重来', () => {
    const gate = feast.createFeastLoadGate(EXPECT_ALL, { minShowMs: 0, timeoutMs: 60000 });
    gate.start(0);
    gate.frame(10, 100);
    gate.observe(FULL, 20);
    let c = pump(gate, { t: 10, calls: 100 }, 4);
    const oldGen = gate.generation();
    const oldToken = gate.pendingGpuToken();
    assert.ok(oldToken > 0);
    assert.equal(gate.gpuSettled(oldGen, oldToken, 'done', c.t + 5), true);
    const progressBeforeRestart = gate.snapshot().progress;

    assert.equal(gate.cancel(), true);
    assert.equal(gate.snapshot().active, false);
    assert.equal(gate.pendingGpuToken(), 0);

    gate.start(1000);
    let snap = gate.snapshot();
    assert.equal(snap.active, true);
    assert.equal(snap.progress, 0);
    assert.equal(snap.ready, false);
    assert.equal(snap.degraded, false);
    assert.equal(snap.gpu, 'idle');
    assert.equal(snap.stableFrames, 0);
    assert.equal(snap.stableCreditMs, 0);
    assert.equal(snap.settledAt, null);
    assert.equal(snap.released, false);
    assert.ok(progressBeforeRestart > 0, '上一轮确实推进过进度，才能证明重开清零');

    // 旧 generation / 旧 token 的回调必须被忽略
    assert.equal(gate.gpuSettled(oldGen, oldToken, 'failed', 1100), false);
    snap = gate.snapshot();
    assert.equal(snap.degraded, false);
    assert.equal(snap.ready, false);

    // 新一次仍要重新走完真实里程碑
    gate.frame(1100, 200);
    gate.observe(FULL, 1120);
    let c2 = pump(gate, { t: 1120, calls: 200 }, 4);
    assert.equal(gate.snapshot().ready, false, '重开后不能沿用上一轮的帧/稳定状态');
    const token2 = gate.pendingGpuToken();
    assert.ok(token2 > 0);
    gate.gpuSettled(gate.generation(), token2, 'unavailable', c2.t + 5);
    c2 = { t: c2.t + 5, calls: c2.calls };
    c2 = stableAfterGpu(gate, c2, 6, 33);
    assert.equal(gate.snapshot().ready, true);
    assert.equal(gate.snapshot().progress, 1);
    gate.tick(c2.t + feast.FEAST_HOLD_MS);
    assert.equal(gate.snapshot().released, true);

    // 释放后再 start 仍能从零开始（重开逻辑）
    gate.start(9999);
    assert.equal(gate.snapshot().progress, 0);
    assert.equal(gate.snapshot().ready, false);
});

test('关闭效果兼容：?banquet/?fdecor/?npc/?bchair 关闭时不进分母、不等不存在的对象', () => {
    const none = feast.createFeastLoadGate(
        { banquet: false, chairs: false, decor: false, npc: false, npcCount: 14, chairCount: 15 },
        { minShowMs: 0, timeoutMs: 60000 },
    );
    none.start(0);
    assert.equal(none.isContentReady(), true);
    none.frame(10, 1);
    let c = pump(none, { t: 10, calls: 1 }, 3);
    const token = none.pendingGpuToken();
    assert.ok(token > 0);
    none.gpuSettled(none.generation(), token, 'unavailable', c.t + 5);
    c = { t: c.t + 5, calls: c.calls };
    c = stableAfterGpu(none, c, 6, 33);
    assert.equal(none.snapshot().ready, true, '设备不可用 + 全部关闭时也必须能收敛');
    assert.equal(none.snapshot().progress, 1);
    assert.equal(none.snapshot().mounted.banquetRoot, false);

    // 只开 banquet + chairs（其他关闭）：挂上宴会根即可，不等布景/NPC
    const banquetOnly = feast.createFeastLoadGate(
        { banquet: true, chairs: true, decor: false, npc: false, npcCount: 14, chairCount: 15 },
        { minShowMs: 0, timeoutMs: 60000 },
    );
    banquetOnly.start(0);
    banquetOnly.frame(10, 1);
    banquetOnly.observe({ ...EMPTY, banquetRoot: true, table: 1, cake: 1, chairs: 15 }, 20);
    assert.equal(banquetOnly.isContentReady(), true);
    assert.equal(banquetOnly.snapshot().milestones.decor, true);
    assert.equal(banquetOnly.snapshot().milestones.npcs, true);
});

test('场景浅扫：桌椅/蛋糕/布景/树冠按真实挂载计数，坐姿角色需有 SkinnedMesh 才算就绪', () => {
    const skinned = { isSkinnedMesh: true };
    const makeHolder = (id, children = []) => {
        const holder = { npcId: id, children };
        holder.traverse = (cb) => {
            cb(holder);
            for (const c of holder.children) cb(c);
        };
        return holder;
    };
    const banquet = {
        name: 'banquet',
        children: [
            { name: 'banquet_table_0' },
            { name: 'banquet_cake' },
            { name: 'banquet_chair_0' },
            { name: 'banquet_chair_1' },
        ],
    };
    const decor = {
        name: 'feast_decor',
        userData: { ringTrees: [{}, {}] },
        children: [{ name: 'venue-ring-canopies' }],
    };
    const host = { children: [makeHolder('furina', [skinned]), makeHolder('paimon', [])] };
    const scene = { children: [banquet, decor, host] };
    const validated = new WeakSet();

    let found = feast.inspectFeastScene(scene, validated);
    assert.equal(found.counts.banquetRoot, true);
    assert.equal(found.counts.table, 1);
    assert.equal(found.counts.cake, 1);
    assert.equal(found.counts.chairs, 2);
    assert.equal(found.counts.decorRoot, true);
    assert.equal(found.counts.decorCanopy, true);
    assert.equal(found.counts.decorTrees, 2);
    assert.equal(found.counts.seatedNpcs, 1, '没有 SkinnedMesh 的空 holder 不能算坐姿就绪');
    assert.equal(found.banquet, banquet);
    assert.equal(found.decor, decor);

    /* 模型稍后挂上 SkinnedMesh：同一缓存 WeakSet 下应重新识别为就绪。 */
    host.children[1].children.push(skinned);
    found = feast.inspectFeastScene(scene, validated);
    assert.equal(found.counts.seatedNpcs, 2);

    /* 树冠还没到时不能虚报布景齐全。 */
    decor.children = [];
    found = feast.inspectFeastScene({ children: [decor] }, validated);
    assert.equal(found.counts.decorCanopy, false);
});

test('FeastWarmup：远处 visible=false 的宴会组只在有效黑幕下真实绘制 4 帧，随后恢复显隐与裁剪', () => {
    const source = readFileSync(new URL('../src/components/game/FeastWarmup.tsx', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX,
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.CommonJS,
        },
    });
    const jsx = createRequire(import.meta.url)('react/jsx-runtime');
    const win = globalThis.window;
    const savedInterval = win.setInterval;
    const savedClearInterval = win.clearInterval;
    const savedDocument = globalThis.document;

    function run(maskPresent) {
        const frames = [];
        const cleanups = [];
        let storeState = {
            feastLoad: { active: true, progress: 0, ready: false, degraded: false, reason: null },
        };
        const store = Object.assign((sel) => sel(storeState), { getState: () => storeState });
        storeState.updateFeastLoad = (patch) => {
            storeState.feastLoad = { ...storeState.feastLoad, ...patch };
        };
        storeState.finishFeastLoad = () => {
            storeState.feastLoad = { ...storeState.feastLoad, active: false };
        };

        const tableMesh = { isMesh: true, frustumCulled: true };
        const decorMesh = { isMesh: true, frustumCulled: true };
        const holder = (id) => {
            const h = { npcId: id, children: [{ isSkinnedMesh: true }] };
            h.traverse = (cb) => { cb(h); cb(h.children[0]); };
            return h;
        };
        const banquet = {
            name: 'banquet',
            visible: false,
            children: [
                tableMesh,
                { name: 'banquet_table_0' },
                { name: 'banquet_cake' },
                ...Array.from({ length: 15 }, (_, i) => ({ name: `banquet_chair_${i}` })),
            ],
            traverse: (cb) => { cb(banquet); cb(tableMesh); },
        };
        const decor = {
            name: 'feast_decor',
            visible: false,
            userData: { ringTrees: [{}, {}, {}, {}] },
            children: [decorMesh, { name: 'venue-ring-canopies' }],
            traverse: (cb) => { cb(decor); cb(decorMesh); },
        };
        const scene = {
            children: [
                banquet,
                decor,
                { children: Array.from({ length: 14 }, (_, i) => holder(`npc${i}`)) },
            ],
        };
        const gl = { info: { render: { calls: 0 } }, backend: { isWebGPUBackend: false } };
        const react = {
            useRef: (init) => ({ current: init }),
            useCallback: (fn) => fn,
            useLayoutEffect: (fn) => {
                const cleanup = fn();
                if (typeof cleanup === 'function') cleanups.push(cleanup);
            },
            useEffect: (fn) => {
                const cleanup = fn();
                if (typeof cleanup === 'function') cleanups.push(cleanup);
            },
        };
        const imports = {
            react,
            'react/jsx-runtime': jsx,
            '@react-three/fiber': {
                useFrame: (fn) => { frames.push(fn); },
                useThree: (sel) => sel({ scene, gl }),
            },
            '../../core/quality': { qualityProfile: { maxFrameRate: 60 } },
            '../../core/utils/query': { QNUM: (_k, d) => d },
            '../../core/game/questStore': { useGameStore2: store },
            '../../core/game/feastLoading': feast,
            '../venue/Banquet': { BANQUET_ON: true, seatSpots: () => Array.from({ length: 15 }) },
            '../npc/NpcCrowd': {
                NPC_ON: true,
                NPC_ROSTER: Array.from({ length: 14 }, (_, i) => ({ id: `npc${i}` })),
            },
        };
        const exports = {};
        new Function('require', 'exports', outputText)(
            (id) => {
                if (!(id in imports)) throw new Error(`missing mock ${id}`);
                return imports[id];
            },
            exports,
            win,
        );
        globalThis.document = maskPresent
            ? { querySelector: () => ({ getAttribute: () => 'loading' }) }
            : { querySelector: () => null };
        exports.FeastWarmup();
        assert.equal(frames.length, 1, '应注册一个 useFrame 回调');
        const frame = frames[0];
        const log = [];
        for (let i = 0; i < 5; i++) {
            /* 模拟 Banquet/FeastDecor 的 useFrame：相机 >120 m，整组先写 visible=false。 */
            banquet.visible = false;
            decor.visible = false;
            frame();
            log.push({
                banquet: banquet.visible,
                decor: decor.visible,
                culled: [tableMesh.frustumCulled, decorMesh.frustumCulled],
            });
            gl.info.render.calls += 1; // 回调之后 PostFX priority 1 真实渲染
        }
        return { log, cleanups, banquet, decor, tableMesh, decorMesh, storeState };
    }

    win.setInterval = () => 1;
    win.clearInterval = () => {};
    try {
        const forced = run(true);
        try {
            for (let i = 0; i < 4; i++) {
                assert.equal(forced.log[i].banquet, true, `第 ${i} 个真实预热帧应强制显示宴会组`);
                assert.equal(forced.log[i].decor, true, `第 ${i} 个真实预热帧应强制显示布景`);
                assert.deepEqual(forced.log[i].culled, [false, false], '预热帧必须无视视锥剔除');
            }
            assert.equal(forced.log[4].banquet, false, '4 帧预热结束后交回 Banquet 自己的显隐（远处=false）');
            assert.equal(forced.log[4].decor, false, '4 帧预热结束后交回 FeastDecor 自己的显隐（远处=false）');
            assert.deepEqual(forced.log[4].culled, [true, true], '预热结束必须恢复裁剪');
            assert.ok(forced.storeState.feastLoad.progress > 0, '真实挂载 + 帧应推进进度');
        } finally {
            forced.cleanups.forEach((fn) => fn());
        }

        const hidden = run(false);
        try {
            for (const row of hidden.log) {
                assert.equal(row.banquet, false, '没有有效黑幕时绝不能强制显示宴会组');
                assert.equal(row.decor, false, '没有有效黑幕时绝不能强制显示布景');
                assert.deepEqual(row.culled, [true, true], '没有有效黑幕时不能改裁剪');
            }
        } finally {
            hidden.cleanups.forEach((fn) => fn());
        }
    } finally {
        win.setInterval = savedInterval;
        win.clearInterval = savedClearInterval;
        globalThis.document = savedDocument;
    }
});

/* ── questStore 集成：三条进入宴会的路径都原子拉起加载门 ─────────────── */

function enterQuestWithDeps() {
    const st = quest.useGameStore2;
    st.getState().reset();
    for (let i = 0; i < LETTERS.length; i++) st.getState().finishLetter();
    st.getState().setLettersReady();
    st.getState().sendLetters();
    assert.equal(st.getState().phase, 'quest');
    return st;
}

function deliverAllQuests(st) {
    for (let i = 0; i < QUESTS.length; i++) {
        const q = QUESTS[i];
        st.getState().acceptQuest(q.id);
        st.getState().deliverQuest(q.id);
    }
    assert.equal(st.getState().pendingFeast, true);
    return st;
}

test('questStore：对话自然读完 / 跳过 / pendingFeast 兜底三条路径都在进 feast 同一次 set 拉起加载门', () => {
    const st = quest.useGameStore2;

    // ① 最后一句自然读完
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().openDialog('npc', ['第一句', '最后一句']);
    st.getState().nextDialogLine();
    assert.equal(st.getState().phase, 'quest');
    assert.equal(st.getState().feastLoad.active, false, '对话没读完不能提前拉起门');
    st.getState().nextDialogLine();
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().pendingFeast, false);
    assert.deepEqual(st.getState().feastLoad, {
        active: true, progress: 0, ready: false, degraded: false, reason: null,
    });

    // ② 跳过 / 关掉对话
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().openDialog('npc', ['一句']);
    st.getState().closeDialog();
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().feastLoad.active, true);

    // ③ 没有对话时的兜底兑现
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().commitPendingFeast();
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().feastLoad.active, true);

    // 不恢复任何跳阶段入口
    assert.equal('setPhase' in st.getState(), false);
    assert.equal('finishAcceptedQuests' in st.getState(), false);
});

test('questStore：进度单调封顶、ready 才 100%、降级优先且保留结果、reset 清理', () => {
    const st = quest.useGameStore2;
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().commitPendingFeast();

    st.getState().updateFeastLoad({ progress: 0.5 });
    assert.equal(st.getState().feastLoad.progress, 0.5);
    st.getState().updateFeastLoad({ progress: 0.3 });
    assert.equal(st.getState().feastLoad.progress, 0.5, '进度不得回退');
    st.getState().updateFeastLoad({ progress: 1, ready: false });
    assert.equal(st.getState().feastLoad.progress, 0.99, '未 ready 时封顶 99%');
    assert.equal(st.getState().feastLoad.ready, false);

    // ready / degraded 同时给：降级优先，不得同时 ready
    st.getState().updateFeastLoad({ progress: 0.6, ready: true, degraded: true, reason: 'timeout' });
    assert.equal(st.getState().feastLoad.degraded, true);
    assert.equal(st.getState().feastLoad.ready, false);
    assert.equal(st.getState().feastLoad.reason, 'timeout');
    assert.ok(st.getState().feastLoad.progress <= 0.99);

    st.getState().finishFeastLoad();
    assert.equal(st.getState().feastLoad.active, false);
    assert.equal(st.getState().feastLoad.degraded, true, '释放后保留最后结果给 QA');
    st.getState().updateFeastLoad({ progress: 1, ready: true });
    assert.equal(st.getState().feastLoad.progress <= 0.99, true, '释放后的迟到更新被忽略');

    // 正常就绪路径
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().commitPendingFeast();
    st.getState().updateFeastLoad({ progress: 0.98 });
    st.getState().updateFeastLoad({ progress: 1, ready: true, degraded: false, reason: null });
    assert.equal(st.getState().feastLoad.ready, true);
    assert.equal(st.getState().feastLoad.progress, 1);
    st.getState().finishFeastLoad();
    assert.equal(st.getState().feastLoad.active, false);
    assert.equal(st.getState().feastLoad.ready, true);

    // reset：加载门彻底清掉
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().commitPendingFeast();
    st.getState().updateFeastLoad({ progress: 0.7 });
    assert.equal(st.getState().feastLoad.active, true);
    st.getState().reset();
    assert.equal(st.getState().phase, 'letter');
    assert.deepEqual(st.getState().feastLoad, {
        active: false, progress: 0, ready: false, degraded: false, reason: null,
    });
});

test('questStore：加载中切到 done 不提前解锁；重复进入会重置进度', () => {
    const st = quest.useGameStore2;
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().commitPendingFeast();
    st.getState().updateFeastLoad({ progress: 0.6 });
    st.getState().cutCake();
    st.getState().openPhoto('/venue/game/photo_feast.png', '生日宴合影');
    st.getState().closePhoto();
    assert.equal(st.getState().phase, 'done');
    assert.equal(st.getState().feastLoad.active, true, '切 done 不得私自释放加载门');
    assert.equal(st.getState().feastLoad.progress, 0.6);
    st.getState().finishFeastLoad();

    // 新一轮进入（reset 后重跑）不应沿用上一轮进度
    enterQuestWithDeps();
    deliverAllQuests(st);
    st.getState().commitPendingFeast();
    assert.equal(st.getState().feastLoad.progress, 0);
    assert.equal(st.getState().feastLoad.active, true);
});
