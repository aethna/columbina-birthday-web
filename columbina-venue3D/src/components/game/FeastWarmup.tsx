/**
 * FeastWarmup —— V21 生日宴加载门的**场景侧执行器**（只挂订阅与 useFrame，返回 null）。
 *
 * 职责（纯展示组件 FeastLoading 由另一份任务提供，这里不碰它）：
 *   1. 进入宴会加载门（questStore.feastLoad.active）后，在**黑幕之下**让真实会场继续
 *      正常 R3F 渲染：Banquet / FeastDecor / VenueNpcCrowd 仍由 GameLayer 按 phase 挂载，
 *      本组件不隐藏、不替换它们，也不碰相机，所以不会出现「切镜头」的可见跳变；
 *   2. 低频率（200 ms 一次）浅扫 `scene.children` 的**直接子节点**，只认真实挂载的
 *      桌子 / 蛋糕 / 椅子 / 布景 / 坐姿 NpcHolder（不逐帧遍历场景，扫描只到内容齐全
 *      为止）。坐姿角色额外要求 holder 子树里确实已有 SkinnedMesh，避免把空 holder
 *      当成「坐好了」；
 *   3. **真实参与渲染（第 2 轮修正）**：Banquet / FeastDecor 自己的 useFrame 在离相机
 *      > 120 m 时会把整组 `visible=false` —— 只改 `frustumCulled` 什么也画不出来。
 *      所以本组件在**内容齐全后的开头几帧**（`venueWarmFrames`，默认 4 个真实帧：
 *      覆盖 minRendered + GPU 请求发起前后的绘制）——且仅在 gate active、未 settled、
 *      DOM 里确实有 `[data-feast-phase="loading"]` 不透明黑幕时——在本组件的 useFrame
 *      （Banquet/FeastDecor 的 useFrame 之后、PostFX priority 1 之前）把两个根组临时
 *      `visible=true` 并让子树 Mesh `frustumCulled=false`，让主渲染管线真实走一遍
 *      （材质/贴图/管线就位）。预热帧数一到或一旦 ready/degraded/卸载，立即停止强制并
 *      恢复 `frustumCulled`；Banquet/FeastDecor 下一帧自己的 useFrame 会按距离恢复
 *      正常显隐 —— 此时黑幕仍在，release 延后到真实稳定复核之后，不会闪现；
 *      也不会一直把远处全场开着。NpcCrowd 的坐姿材质依赖它自己的 `?npcseatwarm`
 *      在委托阶段零图元预热，这里不改 NpcCrowd 的显隐/LOD，只验证它真实就绪；
 *   4. 仅以渲染器的真实累计渲染调用数（`gl.info.render.calls`）前进判定「出了帧」，
 *      不靠 useFrame 次数自证；内容齐了之后请求一次非阻塞的
 *      `device.queue.onSubmittedWorkDone()`（WebGPU 设备/队列不存在时标记 unavailable，
 *      不阻塞）；稳定帧只在真实出帧时累计、按两次实际渲染间隔判定（30 fps 阈值放宽）；
 *   5. 进度/就绪/降级/释放由 `core/game/feastLoading.ts` 的纯逻辑门驱动；本组件把结果
 *      同步进 questStore（BlackFade 的 FeastLoading 读它），并在 released 后清 active。
 *
 * 生命周期：StrictMode 的 mount→cleanup→mount、重开（reset）、切到 done、卸载，都由
 * `active` + layout effect 的 cleanup 取消门、清定时器、恢复 frustumCulled；旧 GPU
 * Promise 通过 generation + token 作废。
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { qualityProfile } from '../../core/quality';
import { QNUM } from '../../core/utils/query';
import { useGameStore2 } from '../../core/game/questStore';
import {
    createFeastLoadGate,
    inspectFeastScene,
    publishFeastLoadSnapshot,
    type FeastExpect,
    type FeastLoadGate,
    type FeastSceneNode,
    type FeastSceneRoots,
} from '../../core/game/feastLoading';
import { BANQUET_ON, seatSpots } from '../venue/Banquet';
import { NPC_ON, NPC_ROSTER } from '../npc/NpcCrowd';

/** 场景浅扫节流（ms）。只在内容还没挂齐时扫；齐全后不再扫。 */
const SCAN_MS = 200;
/** 墙钟检查间隔（ms）：超时、GPU 回执、hold 释放。 */
const TICK_MS = 100;

function stableFrameMsForQuality(): number {
    const cap = qualityProfile.maxFrameRate > 0 ? qualityProfile.maxFrameRate : 60;
    return Math.ceil((1000 / cap) * 2.2 + 8);
}

function readExpectations(): FeastExpect {
    const banquet = BANQUET_ON;
    const npcTotal = NPC_ROSTER.length;
    const npcn = QNUM('npcn', npcTotal);
    return {
        banquet,
        chairs: banquet && QNUM('bchair', 1)! > 0,
        decor: QNUM('fdecor', 1)! > 0,
        npc: NPC_ON,
        npcCount: Math.min(npcTotal, Math.max(1, Math.round(npcn ?? npcTotal))),
        chairCount: banquet ? seatSpots().length : 0,
    };
}

/** DOM 里确实有 FeastLoading 的不透明黑幕在展示（loading 阶段）才允许强制预热绘制。 */
function blackMaskPresent(): boolean {
    if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return false;
    const el = document.querySelector('[data-feast-phase]');
    return !!el && el.getAttribute('data-feast-phase') === 'loading';
}

/** 预热窗口内让这些 Mesh 无视视锥剔除（一次 traverse；原本就 false 的不记）。 */
function forceFrustumSubtree(root: FeastSceneNode, forced: Map<FeastSceneNode, true>): void {
    if (!root || typeof root.traverse !== 'function') return;
    root.traverse((o) => {
        if (!o || o.isMesh !== true) return;
        if (o.frustumCulled === false || forced.has(o)) return;
        forced.set(o, true);
        o.frustumCulled = false;
    });
}

export function FeastWarmup() {
    const active = useGameStore2((s) => s.feastLoad.active);
    const scene = useThree((s) => s.scene);
    const gl = useThree((s) => s.gl);

    const gateRef = useRef<FeastLoadGate | null>(null);
    const forcedRef = useRef(new Map<FeastSceneNode, true>());
    const currentRootsRef = useRef<FeastSceneRoots>({ banquet: null, decor: null });
    const warmForcingRef = useRef(false);
    const seatedValidatedRef = useRef(new WeakSet<object>());
    const lastScanRef = useRef(0);
    const submittedRef = useRef(0);
    const releaseTimerRef = useRef(0);
    const syncRef = useRef<(gate: FeastLoadGate, force?: boolean) => void>(() => {});

    const now = useCallback((): number => (
        typeof performance !== 'undefined' && typeof performance.now === 'function'
            ? performance.now()
            : Date.now()
    ), []);

    const restoreFrustum = useCallback((): void => {
        for (const node of forcedRef.current.keys()) node.frustumCulled = true;
        forcedRef.current.clear();
    }, []);

    /** 立即收口预热：恢复裁剪；显隐交回 Banquet/FeastDecor 自己的 useFrame。 */
    const releaseVenueWarm = useCallback((): void => {
        warmForcingRef.current = false;
        restoreFrustum();
    }, [restoreFrustum]);

    const sync = useCallback((gate: FeastLoadGate, force = false): void => {
        const snap = gate.snapshot();
        if (!force && !snap.active) return;
        publishFeastLoadSnapshot(snap);
        if (!snap.active) return;
        const st = useGameStore2.getState();
        if (snap.released) {
            if (st.feastLoad.active) st.finishFeastLoad();
            return;
        }
        const cur = st.feastLoad;
        if (cur.active && (cur.progress !== snap.progress || cur.ready !== snap.ready
            || cur.degraded !== snap.degraded || cur.reason !== snap.reason)) {
            st.updateFeastLoad({
                progress: snap.progress,
                ready: snap.ready,
                degraded: snap.degraded,
                reason: snap.reason,
            });
        }
        /* 真实帧可能停（例如渲染器错误）—— 用墙钟再保一次 1700 ms 释放。 */
        if (snap.settledAt !== null && snap.releaseAt !== null && !snap.released) {
            const delay = Math.max(0, snap.releaseAt - now()) + 2;
            if (releaseTimerRef.current) window.clearTimeout(releaseTimerRef.current);
            releaseTimerRef.current = window.setTimeout(() => {
                releaseTimerRef.current = 0;
                const g = gateRef.current;
                if (g !== gate || !g.snapshot().active) return;
                g.tick(now());
                syncRef.current(g, true);
            }, delay);
        }
    }, [now]);
    syncRef.current = sync;

    const scan = useCallback((gate: FeastLoadGate, t: number): boolean => {
        try {
            const found = inspectFeastScene(scene as unknown as FeastSceneNode, seatedValidatedRef.current);
            currentRootsRef.current = { banquet: found.banquet, decor: found.decor };
            return gate.observe(found.counts, t);
        } catch {
            /* 场景读取异常也不能让加载门永远等下去：诚实降级并走释放。 */
            return gate.fail('scan-failed', t);
        }
    }, [scene]);

    const driveGpu = useCallback((gate: FeastLoadGate): boolean => {
        const token = gate.pendingGpuToken();
        if (!token || submittedRef.current === token) return false;
        submittedRef.current = token;
        const gen = gate.generation();
        const backend = (gl as unknown as {
            backend?: {
                isWebGPUBackend?: boolean;
                device?: { queue?: { onSubmittedWorkDone?: () => Promise<unknown> } };
            };
        }).backend;
        const queue = backend?.isWebGPUBackend === true ? backend.device?.queue : undefined;
        const submit = queue && typeof queue.onSubmittedWorkDone === 'function'
            ? queue.onSubmittedWorkDone : undefined;
        if (!submit) {
            gate.gpuSettled(gen, token, 'unavailable', now());
            return true;
        }
        try {
            const result = submit.call(queue);
            if (result && typeof (result as Promise<unknown>).then === 'function') {
                (result as Promise<unknown>).then(
                    () => {
                        if (gate.gpuSettled(gen, token, 'done', now())) syncRef.current(gate);
                    },
                    () => {
                        if (gate.gpuSettled(gen, token, 'failed', now())) syncRef.current(gate);
                    },
                );
            } else {
                gate.gpuSettled(gen, token, 'unavailable', now());
            }
        } catch {
            gate.gpuSettled(gen, token, 'failed', now());
        }
        return true;
    }, [gl, now]);

    useLayoutEffect(() => {
        if (!active) return;
        const gate = createFeastLoadGate(readExpectations(), {
            stableFrameMs: stableFrameMsForQuality(),
        });
        gateRef.current = gate;
        const t0 = now();
        gate.start(t0);
        submittedRef.current = 0;
        lastScanRef.current = t0;
        currentRootsRef.current = { banquet: null, decor: null };
        warmForcingRef.current = false;
        restoreFrustum();
        scan(gate, t0);
        publishFeastLoadSnapshot(gate.snapshot());
        sync(gate, true);
        return () => {
            if (releaseTimerRef.current) {
                window.clearTimeout(releaseTimerRef.current);
                releaseTimerRef.current = 0;
            }
            gate.cancel();
            publishFeastLoadSnapshot(gate.snapshot());
            warmForcingRef.current = false;
            restoreFrustum();
            currentRootsRef.current = { banquet: null, decor: null };
            if (gateRef.current === gate) gateRef.current = null;
            /* Canvas 因 GPU 错误被卸载、或组件真卸载时，门不会再有帧/定时器来推进：
               下一微任务确认没有同一次提交里的 StrictMode 重挂后，诚实降级并释放黑幕，
               否则 UI 会被永远压在 FeastLoading 下面。正常释放 / 重开时 active 已为假，
               这里不做任何事。 */
            queueMicrotask(() => {
                if (gateRef.current === gate) return;
                const st = useGameStore2.getState();
                if (!st.feastLoad.active) return;
                st.updateFeastLoad({ degraded: true, reason: 'gate-unmounted' });
                st.finishFeastLoad();
            });
        };
    }, [active, scene, now, restoreFrustum, scan, sync]);

    /* 墙钟驱动：帧停 / 标签页节流 / GPU 提交回调晚到，也能推进超时与释放。 */
    useEffect(() => {
        if (!active) return;
        const id = window.setInterval(() => {
            const gate = gateRef.current;
            if (!gate) return;
            const t = now();
            let changed = gate.tick(t);
            if (!gate.isSettled() && !gate.isContentReady()
                && t - lastScanRef.current >= SCAN_MS) {
                lastScanRef.current = t;
                changed = scan(gate, t) || changed;
            }
            if (driveGpu(gate)) changed = true;
            publishFeastLoadSnapshot(gate.snapshot());
            if (changed) sync(gate, true);
        }, TICK_MS);
        return () => window.clearInterval(id);
    }, [active, now, scan, driveGpu, sync]);

    useFrame(() => {
        const gate = gateRef.current;
        if (!gate || !gate.isActive()) return;
        const t = now();

        /* 就绪/降级后的 hold 期：不再采样，只保留很轻的释放检查（定时器/interval 也在跑）。 */
        if (gate.isSettled()) {
            if (warmForcingRef.current) releaseVenueWarm();
            if (gate.tick(t)) sync(gate, true);
            return;
        }

        const info = (gl as unknown as { info?: { render?: { calls?: number } } }).info;
        const calls = typeof info?.render?.calls === 'number' ? info.render.calls : -1;
        let changed = gate.frame(t, calls);
        if (!gate.isContentReady() && t - lastScanRef.current >= SCAN_MS) {
            lastScanRef.current = t;
            changed = scan(gate, t) || changed;
        }
        if (driveGpu(gate)) changed = true;

        if (gate.isSettled()) {
            /* 失败/超时/就绪：立刻停止强制（黑幕还在，无闪现）。 */
            if (warmForcingRef.current) releaseVenueWarm();
            if (changed) sync(gate, true);
            return;
        }

        /* 预热窗口：内容齐后前 venueWarmFrames 个真实帧，让远处被 visible=false 的
           宴会根组也在主渲染里真实走一遍（位于 Banquet/FeastDecor 的 useFrame 之后，
           PostFX priority 1 之前）。只在确认黑幕存在时开启；帧数一到/释放即恢复。 */
        if (gate.needsVenueWarmFrames()) {
            if (!warmForcingRef.current && blackMaskPresent()) {
                const roots = currentRootsRef.current;
                if (roots.banquet) forceFrustumSubtree(roots.banquet, forcedRef.current);
                if (roots.decor) forceFrustumSubtree(roots.decor, forcedRef.current);
                warmForcingRef.current = true;
            }
            if (warmForcingRef.current) {
                const roots = currentRootsRef.current;
                /* 不做缓存：如果本轮没被置真，下一帧继续；显隐会在停止强制后由组件自己的
                   useFrame 按相机距离恢复（它们每帧都会重写 visible）。 */
                if (roots.banquet && roots.banquet.visible !== true) roots.banquet.visible = true;
                if (roots.decor && roots.decor.visible !== true) roots.decor.visible = true;
            }
        } else if (warmForcingRef.current) {
            releaseVenueWarm();
        }

        if (changed) sync(gate, true);
    });

    return null;
}
