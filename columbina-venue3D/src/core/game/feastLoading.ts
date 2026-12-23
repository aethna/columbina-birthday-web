/**
 * V21 生日宴加载门（纯逻辑，不依赖 React / three / DOM）。
 *
 * 目标：在「最后一个委托对话自然结束 / 跳过 / pendingFeast 兜底」切进 `phase: 'feast'`
 * 后，黑幕与交互锁一直保持到**真实**的会场内容挂好、真的出过帧、GPU 提交完成、
 * 且四句短剧情自然播到末段后连续稳定帧复核通过；任何一步失败或等太久则诚实降级
 * （`degraded`），绝不报假就绪。
 *
 * 进度只由里程碑驱动：
 *   banquet（桌+蛋糕）→ chairs（椅子）→ decor（布景+树冠）→ npcs（坐姿角色）
 *   → frames（内容挂好后的真实渲染帧）→ gpu（提交完成/设备不可用）
 *   → stable（末段稳定区间；按真实稳定渲染时间平滑累加，最多到 99% 展示）
 * 每个里程碑只在真实条件第一次满足时计入一次，`progress` 只增不减；
 * 只有 `ready && !degraded` 才允许到 1（展示组件另有 99% 上限）。
 *
 * 「真实出帧」口径（第 2 轮修正）：
 *   · `frame(now, renderCalls)` 只有 `gl.info.render.calls` 相比上一次回调真的前进，
 *     才算一次实际渲染；同值重复回调不计数；
 *   · 两次实际渲染的时间差 = 本次观察到的渲染对应回调时刻 − 上一次实际渲染的回调时刻
 *     （PostFX 在 useFrame 之后渲染，所以上一回调时刻就是那次渲染的时刻）；
 *   · 间隔超过 `stableFrameMs` 清零连续计数；未完成前（包括等待末段复核期间）再次
 *     卡顿会重新收敛，不会用旧稳定结果放行。
 *
 * 四句剧情节奏（第 3 轮修正）：
 *   · `minShowMs`（约 5.8 s）之前不置 ready：快载也不在第一句就结束，四句主文案
 *     能顺次播到末段；稳定采样覆盖整个打字期间，`stable` 按真实稳定渲染时间
 *     平滑贡献进度，不在 1 s 处就停 99%；
 *   · 末段复核：`minShowMs` 之后必须有一次**实际渲染**完成，且当前连续稳定帧仍满足
 *     要求，才允许显示最终句 / 100%；
 *   · 完成后 `holdMs`（1700 ms）留给最终句逐字（0.7 s 打完）+ 阅读，然后释放黑幕。
 *
 * 关闭的功能（?banquet=0 / ?fdecor=0 / ?npc=0 / ?bchair=0）不进入分母，也不会
 * 让门永远等一个不存在的对象。
 *
 * 本文件被 `tests/feast-loading.test.mjs` 直接用 node:test 驱动，所以这里一切时间
 * 都由调用方传入，不读 `Date.now()` / 定时器。
 */

/** ready/degraded 置真后保留黑幕与锁的时长（最终句 0.7 s 打完 + 约 1 s 读完）。 */
export const FEAST_HOLD_MS = 1700;
/** 快载时四句短剧情的最低展示时长（约 5.8 s，落在第四句末段）。 */
export const FEAST_MIN_SHOW_MS = 5800;
/** 任一步骤迟迟不满足时的总超时：到点诚实降级，并释放黑幕与锁。 */
export const FEAST_TIMEOUT_MS = 12000;
/** 内容挂好之后至少要有这么多真实渲染帧，才允许请求 GPU 提交。 */
export const FEAST_MIN_RENDERED = 3;
/** 会场组在黑幕下强制参与绘制的真实帧数（minRendered + 1：覆盖提交发起前后的画）。 */
export const FEAST_VENUE_WARM_FRAMES = 4;
/** 到达末段后需要连续满足的真实渲染间隔数。 */
export const FEAST_STABLE_FRAMES = 6;
/** 未就绪 / 降级时进度封顶：绝不在 ready=false 时显示 100%。 */
export const FEAST_PRE_READY_MAX = 0.99;
/** 稳定帧间隔上限的兜底值（30 fps 友好；调用方会按质量档位覆盖）。 */
export const FEAST_STABLE_FRAME_MS = 80;

export interface FeastExpect {
    /** ?banquet=0 时 false：桌、蛋糕、椅子都不等。 */
    banquet: boolean;
    /** ?bchair=0 或宴会关闭时 false。 */
    chairs: boolean;
    /** ?fdecor=0 时 false。 */
    decor: boolean;
    /** ?npc=0 时 false。 */
    npc: boolean;
    /** 坐姿角色应挂载数量（?npcn= 可调）。 */
    npcCount: number;
    /** 椅子应挂载数量（Banquet.seatSpots().length，含主位空椅）。 */
    chairCount: number;
}

export interface FeastGateConfig {
    timeoutMs: number;
    holdMs: number;
    /** 快载时最低展示时长；0 = 只按真实加载/末段复核收敛（测试用）。 */
    minShowMs: number;
    minRenderedFrames: number;
    /** FeastWarmup 在黑幕下强制会场组真实参与绘制的帧数（用于预热窗口收口）。 */
    venueWarmFrames: number;
    stableFrames: number;
    /** 相邻两次**实际渲染**的间隔不超过它才算「稳定」；按质量档位帧率上限换算。 */
    stableFrameMs: number;
}

/** 场景里真实挂载到的会场件数（由 FeastWarmup 低频率扫描场景得到）。 */
export interface FeastMounted {
    banquetRoot: boolean;
    /** 名字为 banquet_table_0 的桌子。 */
    table: number;
    /** 名字为 banquet_cake 的蛋糕组。 */
    cake: number;
    /** `banquet_chair_*` 的椅子。 */
    chairs: number;
    decorRoot: boolean;
    /** FeastDecor 的异步图集树冠组 `venue-ring-canopies`。 */
    decorCanopy: boolean;
    /** FeastDecor 记录的 ringTrees 数量；>0 时树冠是布景的一部分。 */
    decorTrees: number;
    /** 已就绪的坐姿 NpcHolder（带 npcId 且子树里确实有 SkinnedMesh）数量。 */
    seatedNpcs: number;
}

export const EMPTY_FEAST_MOUNTED: FeastMounted = {
    banquetRoot: false,
    table: 0,
    cake: 0,
    chairs: 0,
    decorRoot: false,
    decorCanopy: false,
    decorTrees: 0,
    seatedNpcs: 0,
};

/** 场景浅扫用的最小结构类型（不依赖 three；FeastWarmup 与 node 测试共用）。 */
export interface FeastSceneNode {
    name?: string;
    visible?: boolean;
    children?: FeastSceneNode[];
    userData?: Record<string, unknown>;
    isMesh?: boolean;
    isSkinnedMesh?: boolean;
    frustumCulled?: boolean;
    traverse?: (cb: (o: FeastSceneNode) => void) => void;
    npcId?: unknown;
}

export interface FeastSceneRoots {
    banquet: FeastSceneNode | null;
    decor: FeastSceneNode | null;
}

function holderHasSkinnedMesh(holder: FeastSceneNode, validated: WeakSet<object>): boolean {
    if (validated.has(holder)) return true;
    let skinned = holder.isSkinnedMesh === true;
    if (!skinned && typeof holder.traverse === 'function') {
        try {
            holder.traverse((o) => {
                if (o && o.isSkinnedMesh === true) skinned = true;
            });
        } catch {
            /* 读不到的子树按未就绪处理，交给超时降级。 */
        }
    }
    if (skinned) validated.add(holder);
    return skinned;
}

/**
 * 浅扫：只看 scene 直接子节点，以及会场根的直接子节点；不递归全场景。
 * 坐姿角色必须「holder 带 npcId」且「子树里确实已有 SkinnedMesh」（模型加载并烘焙后
 * 才挂 holder），空壳占位不会被当成已就绪。
 */
export function inspectFeastScene(
    scene: FeastSceneNode,
    validated: WeakSet<object> = new WeakSet(),
): { counts: FeastMounted; banquet: FeastSceneNode | null; decor: FeastSceneNode | null } {
    let banquet: FeastSceneNode | null = null;
    let decor: FeastSceneNode | null = null;
    const holders = new Set<FeastSceneNode>();

    for (const child of scene.children ?? []) {
        if (!child) continue;
        if (child.name === 'banquet' && !banquet) banquet = child;
        else if (child.name === 'feast_decor' && !decor) decor = child;
        /* NpcCrowd 的 holder 是 group 的直接子节点（NpcHolder instanceof Group，带 npcId）。 */
        for (const grand of child.children ?? []) {
            if (grand && typeof grand.npcId === 'string') holders.add(grand);
        }
    }

    let seatedNpcs = 0;
    for (const holder of holders) {
        if (holderHasSkinnedMesh(holder, validated)) seatedNpcs += 1;
    }

    let table = 0;
    let cake = 0;
    let chairs = 0;
    if (banquet) {
        for (const c of banquet.children ?? []) {
            if (!c) continue;
            if (c.name === 'banquet_table_0') table += 1;
            else if (c.name === 'banquet_cake') cake += 1;
            else if (typeof c.name === 'string' && c.name.startsWith('banquet_chair_')) chairs += 1;
        }
    }

    let decorRoot = false;
    let decorCanopy = false;
    let decorTrees = 0;
    if (decor) {
        decorRoot = true;
        const trees = decor.userData?.ringTrees;
        if (Array.isArray(trees)) decorTrees = trees.length;
        for (const c of decor.children ?? []) {
            if (c && c.name === 'venue-ring-canopies') decorCanopy = true;
        }
    }

    return {
        counts: {
            banquetRoot: !!banquet,
            table,
            cake,
            chairs,
            decorRoot,
            decorCanopy,
            decorTrees,
            seatedNpcs,
        },
        banquet,
        decor,
    };
}

export type FeastGpuState = 'idle' | 'requested' | 'done' | 'unavailable' | 'failed';

export interface FeastMilestones {
    banquet: boolean;
    chairs: boolean;
    decor: boolean;
    npcs: boolean;
    frames: boolean;
    gpu: boolean;
    stable: boolean;
}

export interface FeastLoadSnapshot {
    active: boolean;
    startedAt: number;
    now: number;
    elapsedMs: number;
    progress: number;
    ready: boolean;
    degraded: boolean;
    reason: string | null;
    released: boolean;
    settledAt: number | null;
    releaseAt: number | null;
    gpu: FeastGpuState;
    gpuToken: number;
    /** 内容全部挂好之后真实走过的渲染帧数。 */
    renderedFrames: number;
    /** 整个加载期间观察到的真实渲染帧数（诊断用）。 */
    totalRenderedFrames: number;
    /** 当前连续稳定的真实渲染间隔数。 */
    stableFrames: number;
    /** GPU 提交完成后累计的真实稳定渲染时间（ms，按实际渲染间隔累加）。 */
    stableCreditMs: number;
    /** 最近一次真实渲染发生的回调时刻（QA 用；未出过帧为 null）。 */
    lastRenderAt: number | null;
    milestones: FeastMilestones;
    mounted: FeastMounted;
    expect: FeastExpect;
    config: FeastGateConfig;
}

/** 每个里程碑的权重（只对启用的里程碑求和后归一化）。 */
const WEIGHTS: Record<keyof FeastMilestones, number> = {
    banquet: 0.28,
    chairs: 0.10,
    decor: 0.18,
    npcs: 0.24,
    frames: 0.08,
    gpu: 0.05,
    stable: 0.07,
};

const MILESTONE_KEYS: readonly (keyof FeastMilestones)[] = [
    'banquet', 'chairs', 'decor', 'npcs', 'frames', 'gpu', 'stable',
];

function finiteNonNegative(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function countOf(value: number): number {
    return Math.max(0, Math.floor(finiteNonNegative(value)));
}

export function createFeastLoadGate(expect: FeastExpect, overrides: Partial<FeastGateConfig> = {}) {
    const config: FeastGateConfig = {
        timeoutMs: FEAST_TIMEOUT_MS,
        holdMs: FEAST_HOLD_MS,
        minShowMs: FEAST_MIN_SHOW_MS,
        minRenderedFrames: FEAST_MIN_RENDERED,
        venueWarmFrames: FEAST_VENUE_WARM_FRAMES,
        stableFrames: FEAST_STABLE_FRAMES,
        stableFrameMs: FEAST_STABLE_FRAME_MS,
        ...overrides,
    };
    const exp: FeastExpect = {
        banquet: expect.banquet === true,
        chairs: expect.chairs === true,
        decor: expect.decor === true,
        npc: expect.npc === true,
        npcCount: countOf(expect.npcCount),
        chairCount: countOf(expect.chairCount),
    };

    let active = false;
    let generation = 0;
    let startedAt = 0;
    let nowAt = 0;
    let progress = 0;
    let ready = false;
    let degraded = false;
    let reason: string | null = null;
    let released = false;
    let settledAt: number | null = null;
    let releaseAt: number | null = null;
    let gpu: FeastGpuState = 'idle';
    let gpuToken = 0;
    let gpuSettledAt: number | null = null;
    let contentAt: number | null = null;
    let renderedSinceContent = 0;
    let totalRendered = 0;
    /** 上一次回调看到的累计渲染调用数（用于判断本次回调前是否真的出过帧）。 */
    let lastCallCount: number | null = null;
    /** 上一次 `frame()` 回调的时刻 = 该帧 PostFX 渲染发生前最近的回调时刻。 */
    let lastCallbackNow: number | null = null;
    /** 最近一次真实渲染（按上一回调时刻估计）的时间。 */
    let lastActualRenderAt: number | null = null;
    /** 最近一次参与稳定检查的真实渲染时间（基线）。 */
    let lastStableRenderAt: number | null = null;
    /** 连续满足 `stableFrameMs` 的真实渲染间隔数。 */
    let stableFrames = 0;
    /** 真实稳定渲染时间累计（ms），用于平滑贡献进度。 */
    let stableCreditMs = 0;
    let mounted: FeastMounted = { ...EMPTY_FEAST_MOUNTED };

    const enabled = (key: keyof FeastMilestones): boolean => {
        if (key === 'banquet') return exp.banquet;
        if (key === 'chairs') return exp.chairs;
        if (key === 'decor') return exp.decor;
        if (key === 'npcs') return exp.npc;
        return true;
    };

    const contentSatisfied = (): boolean => {
        const banquet = !exp.banquet
            || (mounted.banquetRoot && mounted.table > 0 && mounted.cake > 0);
        const chairs = !exp.chairs
            || (mounted.banquetRoot && mounted.chairs >= exp.chairCount);
        const decor = !exp.decor
            || (mounted.decorRoot && (mounted.decorTrees <= 0 || mounted.decorCanopy));
        const npcs = !exp.npc || mounted.seatedNpcs >= exp.npcCount;
        return banquet && chairs && decor && npcs;
    };

    const computeMilestones = (): FeastMilestones => {
        const content = contentSatisfied();
        const banquet = !exp.banquet
            || (mounted.banquetRoot && mounted.table > 0 && mounted.cake > 0);
        const chairs = !exp.chairs
            || (mounted.banquetRoot && mounted.chairs >= exp.chairCount);
        const decor = !exp.decor
            || (mounted.decorRoot && (mounted.decorTrees <= 0 || mounted.decorCanopy));
        const npcs = !exp.npc || mounted.seatedNpcs >= exp.npcCount;
        const gpuOk = content && (gpu === 'done' || gpu === 'unavailable');
        const storyAt = startedAt + config.minShowMs;
        /* 末段复核：必须有一次发生在 minShow 之后的真实渲染，且当前连续稳定帧仍达标。 */
        const fresh = content && contentAt !== null
            && lastActualRenderAt !== null && lastActualRenderAt >= storyAt;
        return {
            banquet,
            chairs,
            decor,
            npcs,
            frames: content && contentAt !== null && renderedSinceContent >= config.minRenderedFrames,
            gpu: gpuOk,
            stable: gpuOk && fresh && stableFrames >= config.stableFrames,
        };
    };

    const allSatisfied = (ms: FeastMilestones): boolean =>
        MILESTONE_KEYS.every((key) => !enabled(key) || ms[key]);

    /** 内容根已经完整挂出来却缺关键件 —— 是素材失败，不是还没加载完。 */
    const detectAssetFailure = (): string | null => {
        if (exp.banquet && mounted.banquetRoot && (mounted.table <= 0 || mounted.cake <= 0)) {
            return 'asset-missing:banquet';
        }
        if (exp.chairs && mounted.banquetRoot && mounted.chairs < exp.chairCount) {
            return 'asset-missing:chairs';
        }
        return null;
    };

    const updateProgress = (ms: FeastMilestones): void => {
        let total = 0;
        let done = 0;
        for (const key of MILESTONE_KEYS) {
            if (!enabled(key)) continue;
            total += WEIGHTS[key];
            if (key === 'npcs' && exp.npcCount > 0) {
                /* 坐姿角色是一个个真实挂上来的：按已挂人数给部分进度（单调），
                   但「npcs 里程碑」本身仍要全员才算齐。 */
                done += WEIGHTS.npcs * Math.min(1, mounted.seatedNpcs / exp.npcCount);
            } else if (key === 'stable') {
                /* 稳定项按真实稳定渲染时间平滑推进（1% 粒度，避免逐帧刷 store），
                   不靠墙钟；卡顿期间没有真实间隔累加，进度自然停住。 */
                let frac = 0;
                if (config.minShowMs <= 0) {
                    frac = ms.stable ? 1 : 0;
                } else {
                    frac = Math.min(1, stableCreditMs / config.minShowMs);
                    frac = Math.floor(frac * 100) / 100;
                }
                done += WEIGHTS.stable * frac;
            } else if (ms[key]) {
                done += WEIGHTS[key];
            }
        }
        let next = total > 0 ? done / total : 0;
        if (!ready) next = Math.min(next, FEAST_PRE_READY_MAX);
        progress = Math.max(progress, next);
    };

    const degrade = (why: string, now: number): void => {
        if (!active || ready || degraded || released) return;
        degraded = true;
        reason = why;
        progress = Math.min(progress, FEAST_PRE_READY_MAX);
        settledAt = now;
        releaseAt = now + config.holdMs;
    };

    const markReady = (now: number): void => {
        if (!active || ready || degraded || released) return;
        ready = true;
        reason = null;
        progress = 1;
        settledAt = now;
        releaseAt = now + config.holdMs;
    };

    const recompute = (now: number): void => {
        if (!active) return;
        nowAt = now;
        if (settledAt !== null) {
            if (!released && releaseAt !== null && now >= releaseAt) released = true;
            return;
        }
        if (ready || degraded) return;
        const failure = detectAssetFailure();
        if (failure) {
            degrade(failure, now);
            return;
        }
        const ms = computeMilestones();
        updateProgress(ms);
        if (allSatisfied(ms)) {
            markReady(now);
        } else if (now - startedAt >= config.timeoutMs) {
            degrade('timeout', now);
        }
    };

    /** 只包含「会驱动 store / QA 订阅者」的字段，避免每帧都通知。 */
    const signature = (): string => {
        const ms = computeMilestones();
        return [
            active, progress, ready, degraded, reason ?? '', released,
            settledAt ?? '', gpu, ms.banquet, ms.chairs, ms.decor, ms.npcs,
            ms.frames, ms.gpu, ms.stable,
        ].join('|');
    };

    const start = (now: number): void => {
        generation++;
        active = true;
        startedAt = now;
        nowAt = now;
        progress = 0;
        ready = false;
        degraded = false;
        reason = null;
        released = false;
        settledAt = null;
        releaseAt = null;
        gpu = 'idle';
        gpuToken = 0;
        gpuSettledAt = null;
        contentAt = null;
        renderedSinceContent = 0;
        totalRendered = 0;
        lastCallCount = null;
        lastCallbackNow = null;
        lastActualRenderAt = null;
        lastStableRenderAt = null;
        stableFrames = 0;
        stableCreditMs = 0;
        mounted = { ...EMPTY_FEAST_MOUNTED };
    };

    const cancel = (): boolean => {
        const wasActive = active;
        active = false;
        released = true;
        generation++;
        return wasActive;
    };

    const observe = (next: FeastMounted, now: number): boolean => {
        if (!active || released) return false;
        const before = signature();
        nowAt = now;
        mounted = {
            banquetRoot: next.banquetRoot === true,
            table: countOf(next.table),
            cake: countOf(next.cake),
            chairs: countOf(next.chairs),
            decorRoot: next.decorRoot === true,
            decorCanopy: next.decorCanopy === true,
            decorTrees: countOf(next.decorTrees),
            seatedNpcs: countOf(next.seatedNpcs),
        };
        recompute(now);
        return signature() !== before;
    };

    /**
     * 每个 R3F 帧回调调用一次（在 PostFX 渲染之前）。`renderCalls` 传
     * `gl.info.render.calls`（累计渲染调用数）：
     *   · 只有它相对上一次回调前进，才认为「上一次回调之后真的渲染过一帧」；
     *   · 用相邻两次真实渲染对应的回调时刻差作为实际渲染间隔（PostFX 在回调后渲染）。
     *   同一 `renderCalls` 反复传入不会累计任何帧数/稳定帧。
     */
    const frame = (now: number, renderCalls: number): boolean => {
        if (!active || released) return false;
        const before = signature();
        nowAt = now;
        const calls = Number.isFinite(renderCalls) && renderCalls >= 0 ? renderCalls : null;
        const prevCallback = lastCallbackNow;
        lastCallbackNow = now;

        let renderedNow = false;
        let renderTime = now;
        if (calls !== null) {
            if (lastCallCount === null) {
                lastCallCount = calls;
            } else if (calls > lastCallCount) {
                renderedNow = true;
                totalRendered += 1;
                lastCallCount = calls;
                /* PostFX 在上一回调之后渲染 ⇒ 上一回调时刻就是这次真实渲染的时刻。 */
                renderTime = prevCallback !== null ? prevCallback : now;
                lastActualRenderAt = renderTime;
            } else if (calls < lastCallCount) {
                /* 渲染器被重建：重新建立基线，不把跳变当帧。 */
                lastCallCount = calls;
            }
        }

        if (!ready && !degraded) {
            if (contentSatisfied()) {
                if (contentAt === null) {
                    contentAt = now;
                    renderedSinceContent = 0;
                    stableFrames = 0;
                    lastStableRenderAt = null;
                }
                if (renderedNow && renderTime >= contentAt) {
                    renderedSinceContent += 1;
                    if ((gpu === 'done' || gpu === 'unavailable')
                        && gpuSettledAt !== null && renderTime >= gpuSettledAt) {
                        if (lastStableRenderAt === null) {
                            /* GPU 提交完成后的第一次真实渲染只作为间隔基线。 */
                            lastStableRenderAt = renderTime;
                            stableFrames = 0;
                        } else {
                            const interval = renderTime - lastStableRenderAt;
                            lastStableRenderAt = renderTime;
                            if (Number.isFinite(interval) && interval > 0
                                && interval <= config.stableFrameMs) {
                                stableFrames += 1;
                                stableCreditMs += interval;
                            } else {
                                stableFrames = 0;
                            }
                        }
                    }
                }
                if (gpu === 'idle' && renderedSinceContent >= config.minRenderedFrames) {
                    gpu = 'requested';
                    gpuToken += 1;
                }
            } else {
                contentAt = null;
                renderedSinceContent = 0;
                stableFrames = 0;
                lastStableRenderAt = null;
            }
        }
        recompute(now);
        return signature() !== before;
    };

    /** 与帧无关的墙钟推进：超时降级、hold 后释放都靠它收敛（不再自行判 ready）。 */
    const tick = (now: number): boolean => {
        if (!active || released) return false;
        const before = signature();
        nowAt = now;
        if (!ready && !degraded && gpu === 'idle'
            && contentAt !== null && renderedSinceContent >= config.minRenderedFrames) {
            gpu = 'requested';
            gpuToken += 1;
        }
        recompute(now);
        return signature() !== before;
    };

    /** GPU 提交回调：必须带 generation + token，重开/StrictMode 的旧 Promise 自动作废。 */
    const gpuSettled = (
        gen: number,
        token: number,
        result: 'done' | 'unavailable' | 'failed',
        now: number,
    ): boolean => {
        if (!active || released || ready || degraded) return false;
        if (gen !== generation || gpu !== 'requested' || token !== gpuToken) return false;
        const before = signature();
        nowAt = now;
        if (result === 'failed') {
            gpu = 'failed';
            degrade('gpu-failed', now);
        } else {
            gpu = result;
            gpuSettledAt = now;
            /* 提交完成前画出的帧不算稳定采样；从这里重新起算连续真实间隔。 */
            stableFrames = 0;
            stableCreditMs = 0;
            lastStableRenderAt = null;
            recompute(now);
        }
        return signature() !== before;
    };

    const fail = (why: string, now: number): boolean => {
        if (!active || released || ready || degraded) return false;
        const before = signature();
        nowAt = now;
        degrade(why, now);
        return signature() !== before;
    };

    const snapshot = (): FeastLoadSnapshot => ({
        active,
        startedAt,
        now: nowAt,
        elapsedMs: Math.max(0, nowAt - startedAt),
        progress,
        ready,
        degraded,
        reason,
        released,
        settledAt,
        releaseAt,
        gpu,
        gpuToken,
        renderedFrames: renderedSinceContent,
        totalRenderedFrames: totalRendered,
        stableFrames,
        stableCreditMs: Math.round(stableCreditMs),
        lastRenderAt: lastActualRenderAt,
        milestones: computeMilestones(),
        mounted: { ...mounted },
        expect: { ...exp },
        config: { ...config },
    });

    return {
        start,
        cancel,
        observe,
        frame,
        tick,
        gpuSettled,
        fail,
        snapshot,
        /** 非 0 = 需要组件发起一次 `queue.onSubmittedWorkDone()`（每个 token 只发一次）。 */
        pendingGpuToken: (): number => (active && !ready && !degraded && !released && gpu === 'requested'
            ? gpuToken : 0),
        generation: (): number => generation,
        isActive: (): boolean => active,
        isContentReady: (): boolean => contentSatisfied(),
        isSettled: (): boolean => ready || degraded,
        /** 内容已齐但真实渲染帧还没覆盖预热窗口：FeastWarmup 仅此时在黑幕下强制会场组绘制。 */
        needsVenueWarmFrames: (): boolean => active && !ready && !degraded && !released
            && contentSatisfied() && contentAt !== null
            && renderedSinceContent < config.venueWarmFrames,
    };
}

export type FeastLoadGate = ReturnType<typeof createFeastLoadGate>;

/* ── 只读 QA 快照（window.__game.feastLoad() 用；不参与逻辑）────────────── */
let LAST_SNAPSHOT: FeastLoadSnapshot | null = null;

export function publishFeastLoadSnapshot(snapshot: FeastLoadSnapshot): void {
    LAST_SNAPSHOT = snapshot;
}

export function lastFeastLoadSnapshot(): FeastLoadSnapshot | null {
    return LAST_SNAPSHOT;
}

export function clearFeastLoadSnapshot(): void {
    LAST_SNAPSHOT = null;
}
