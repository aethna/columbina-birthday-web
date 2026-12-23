/**
 * V21 生日宴加载小剧场 —— 文案、时间轴与进度语义（纯逻辑，不依赖 React / DOM）。
 *
 * 这里只做「给定阶段与时间，应该显示什么」的计算；组件 FeastLoading 只负责
 * 把结果画出来。放在独立模块里是为了让 node 测试能直接 import 断言：
 *   · 四句主文案的顺序与逐字节奏（1.5 s/句，逐字在 0.7 s 内打完，留 0.8 s 读完）；
 *   · 第 5 句起按委托内容续编，长时间等待循环播放、永不空场；
 *   · progress 只被展示、不被改写：0~1 截断后向下取整，只有「正常就绪」
 *     （ready && !degraded）才允许显示 100%；degraded / 加载中最多 99%。
 */

/** 每句（含逐字与读完时间）的停留时长，单位 ms。四句 = 6 s。 */
export const FEAST_LINE_MS = 1500;

/** 一句开始后到第一个字出现前的缓冲。 */
export const FEAST_TYPE_START_MS = 80;
/** 从第一个字到最后一个字的总时长（与字数无关，保证长句同样 0.7 s 内打完）。 */
export const FEAST_TYPE_SPAN_MS = 600;
/** 单字最大步进；短句不至于太散。 */
export const FEAST_TYPE_MAX_STEP_MS = 70;
/** 一句逐字打完的时刻。FEAST_LINE_MS - 该值 = 至少可读完时间。 */
export const FEAST_TYPE_DONE_MS = FEAST_TYPE_START_MS + FEAST_TYPE_SPAN_MS;

/** 固定四句：顺序由需求指定，不可重排。 */
export const FEAST_CORE_LINES = [
    '伊涅芙正在帮忙摆桌子',
    '派蒙正在偷吃蛋糕',
    '荧正在拦住派蒙',
    '芙宁娜正在架设机位',
] as const;

/** 加载更久时按委托内容续编的几句（林尼的礼物、菲米尼的水下灯等）。 */
export const FEAST_EXTRA_LINES = [
    '琳妮特正在沏红茶',
    '菲林斯正在摆野花',
    '林尼正在藏生日礼物',
    '菲米尼正在点亮水灯',
] as const;

/** 完整循环序列：先四句主文案，再续编句；之后整体循环。 */
export const FEAST_LINES: readonly string[] = [...FEAST_CORE_LINES, ...FEAST_EXTRA_LINES];

/** ready 之后的最终句。 */
export const FEAST_FINAL_TEXT = '会场已经就绪，大家都在等你';

/** degraded 时的诚实简短提示（不渲染最终句、不声称 100%）。 */
export const FEAST_DEGRADED_TEXT = '部分内容未就绪，先带你入场';

export type FeastPhase = 'loading' | 'ready' | 'degraded';

/** 阶段判定：degraded 优先于 ready，避免两者同时为真时谎报「就绪」。 */
export function feastPhase(ready: boolean, degraded: boolean): FeastPhase {
    if (degraded) return 'degraded';
    if (ready) return 'ready';
    return 'loading';
}

/** 把调用方的 progress 截断到 0~1；NaN 按 0 处理（±Infinity 分别按 1 / 0）。 */
export function clampProgress(progress: number): number {
    if (Number.isNaN(progress)) return 0;
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    return progress;
}

/**
 * 展示用百分比（0~100 整数）与进度条宽度共用同一口径。
 * 不改写调用方进度：只向下取整展示；只有正常就绪（ready && !degraded）
 * 才不做 99% 封顶，因此加载中 / degraded 即使传入 1 也不会渲染 100%。
 */
export function progressPercent(progress: number, ready: boolean, degraded: boolean): number {
    const percent = Math.floor(clampProgress(progress) * 100 + 1e-6);
    return feastPhase(ready, degraded) === 'ready' ? percent : Math.min(99, percent);
}

/** 当前句在循环序列中的下标（负数 / NaN 归零；到末尾后回到第 0 句）。 */
export function lineIndexAt(elapsedMs: number): number {
    const elapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
    return Math.floor(elapsed / FEAST_LINE_MS) % FEAST_LINES.length;
}

/** 给定挂载以来经过的 ms，当前应播放的加载句。 */
export function lineAt(elapsedMs: number): string {
    return FEAST_LINES[lineIndexAt(elapsedMs)];
}

/** 阶段决定句子：加载中循环读秒；ready 固定最终句；degraded 固定提示句。 */
export function feastTextAt(phase: FeastPhase, elapsedMs: number): string {
    if (phase === 'ready') return FEAST_FINAL_TEXT;
    if (phase === 'degraded') return FEAST_DEGRADED_TEXT;
    return lineAt(elapsedMs);
}

/** 当前句的逐字步进（ms/字）。整句总时长固定为 FEAST_TYPE_SPAN_MS。 */
export function charStepMs(charCount: number): number {
    if (charCount <= 1) return 0;
    return Math.min(FEAST_TYPE_MAX_STEP_MS, FEAST_TYPE_SPAN_MS / (charCount - 1));
}

/**
 * 逐字显示的字数（按 Unicode 码点计，中文与标点各算一字）。
 * reducedMotion 为 true 时直接整句显示（减少动效，不闪烁）。
 */
export function revealedChars(text: string, elapsedMs: number, reducedMotion: boolean): number {
    const count = Array.from(text).length;
    if (count === 0) return 0;
    if (reducedMotion) return count;
    const elapsed = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
    if (elapsed < FEAST_TYPE_START_MS) return 0;
    const step = charStepMs(count);
    if (step <= 0) return count;
    const shown = 1 + Math.floor((elapsed - FEAST_TYPE_START_MS + 1e-6) / step);
    return Math.min(count, shown);
}
