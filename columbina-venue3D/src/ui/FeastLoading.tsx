/**
 * FeastLoading —— V21 生日宴加载小剧场（纯展示组件）。
 *
 * ── 契约（调用方负责）────────────────────────────────────────────────
 *   <FeastLoading progress={0~1} ready={boolean} degraded={boolean} />
 *   · progress：调用方按真实加载阶段给的 0~1，本组件只展示、不改写、不自增；
 *   · ready=true：开始逐字打最终句「会场已经就绪，大家都在等你」；
 *   · degraded=true：收尾改用诚实简短提示（优先级高于 ready），不显示最终句；
 *   · 100% 只在正常就绪（ready && !degraded）时允许出现；进度条与数字同一口径；
 *   · ready / degraded 变真后由父组件约 1700 ms 再卸载，本组件不延迟退出、不主动卸载。
 *
 * ── 时间轴 ───────────────────────────────────────────────────────────
 *   加载中每 FEAST_LINE_MS（1.5 s）轮换一句：四句主文案 6 s 顺次播完，之后接续编句循环。
 *   每句前 0.7 s 逐字打完（首句读完 < 1.2 s），剩下 0.8 s 完整可读。ready/degraded 时
 *   子阶段按 key 重挂载，从 0 开始逐字打最终句/提示句，0.7 s 打完，父组件的 1.7 s 足够读完。
 *
 * ── 为什么用 50 ms 定时器 + 逐字显隐，而不是 CSS 动画 / 光标闪烁 ────────
 *   · 逐字逻辑在 feastText.ts 里可单测；组件只按 revealedChars 把未出现的字设
 *     visibility:hidden（保留占位，不抖动、不重排），不透明动画、不闪烁、无光标闪烁；
 *   · 减少动效（prefers-reduced-motion: reduce）时整句直出 + 进度条去掉过渡；
 *   · 所有定时器与 matchMedia 监听都在 effect 内创建并在清理函数里释放：仅挂载期间运行。
 *
 * ── 防误触 ───────────────────────────────────────────────────────────
 *   全屏 fixed 黑底 + pointerEvents:'auto' + 最高层级，挂载时把焦点收到底层容器
 *   （unmount 时还给之前的焦点元素），压住身后全部控件，避免盲点触发场景互动。
 *   全部装饰为内联样式与内联 SVG，不引入任何外部资源。
 */
import { useEffect, useRef, useState } from 'react';
import {
    FEAST_LINE_MS,
    feastPhase,
    feastTextAt,
    progressPercent,
    revealedChars,
} from './feastText';
import type { FeastPhase } from './feastText';

/** 逐字刷新间隔（ms）。短句步进 ≥66 ms、长句 50 ms，每个 tick 最多多出 1 个字。 */
const TICK_MS = 50;

function clock(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
}

/** 跟随系统「减少动效」偏好；监听仅在组件挂载期间存在。 */
function useReducedMotion(): boolean {
    const [reduced, setReduced] = useState<boolean>(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    });

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const query = window.matchMedia('(prefers-reduced-motion: reduce)');
        const onChange = () => setReduced(query.matches);
        onChange();
        query.addEventListener('change', onChange);
        return () => query.removeEventListener('change', onChange);
    }, []);

    return reduced;
}

/**
 * 外围星光：少量、不对称、只落在画面外围（百分比定位，随横竖屏自适应），
 * 中央文字/进度条区域保持干净——不再使用平铺图样，避免重复墙纸感。
 */
const FEAST_STARS: ReadonlyArray<{ x: number; y: number; r: number; o: number }> = [
    { x: 7, y: 15, r: 1.1, o: 0.4 },
    { x: 13, y: 8, r: 0.8, o: 0.26 },
    { x: 93, y: 12, r: 1.2, o: 0.34 },
    { x: 88, y: 22, r: 0.7, o: 0.22 },
    { x: 4, y: 38, r: 0.8, o: 0.28 },
    { x: 96, y: 63, r: 0.9, o: 0.26 },
    { x: 9, y: 85, r: 1.2, o: 0.36 },
    { x: 17, y: 91, r: 0.7, o: 0.2 },
    { x: 91, y: 89, r: 1.0, o: 0.32 },
    { x: 97, y: 79, r: 0.7, o: 0.18 },
];

/** 全屏底：深黑近纯色 + 中央上方微金月辉 + 四周暗角 + 外围少量星点。内联样式，无外部资源。 */
function Backdrop() {
    return (
        <div
            aria-hidden="true"
            style={{
                position: 'absolute',
                inset: 0,
                overflow: 'hidden',
                pointerEvents: 'none',
                background:
                    'radial-gradient(58% 42% at 50% 40%, rgba(236,216,168,0.055), rgba(3,4,7,0) 68%), radial-gradient(120% 92% at 50% 50%, rgba(3,4,7,0) 46%, rgba(3,4,7,0.92) 100%), #030407',
            }}
        >
            {FEAST_STARS.map((s, i) => (
                <span
                    key={i}
                    style={{
                        position: 'absolute',
                        left: `${s.x}%`,
                        top: `${s.y}%`,
                        width: s.r * 2,
                        height: s.r * 2,
                        borderRadius: '50%',
                        background: '#ecd8a8',
                        opacity: s.o,
                        boxShadow: '0 0 6px rgba(236,216,168,0.42)',
                    }}
                />
            ))}
        </div>
    );
}

/** 中央顶部的月牙 + 两端渐隐金线饰纹（文案上方，竖屏按 68vw 收缩不截断）。 */
function Ornament() {
    return (
        <svg
            aria-hidden="true"
            focusable="false"
            viewBox="0 0 300 40"
            style={{
                width: 'min(300px, 68vw)',
                height: 'auto',
                marginBottom: 20,
                opacity: 0.92,
                pointerEvents: 'none',
                flexShrink: 0,
            }}
        >
            <defs>
                <linearGradient id="feast-orn-line-left" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#ecd8a8" stopOpacity="0" />
                    <stop offset="100%" stopColor="#ecd8a8" stopOpacity="0.5" />
                </linearGradient>
                <linearGradient id="feast-orn-line-right" x1="1" y1="0" x2="0" y2="0">
                    <stop offset="0%" stopColor="#ecd8a8" stopOpacity="0" />
                    <stop offset="100%" stopColor="#ecd8a8" stopOpacity="0.5" />
                </linearGradient>
            </defs>
            <g fill="none" strokeLinecap="round">
                <path d="M8 20 H124" stroke="url(#feast-orn-line-left)" strokeWidth="0.7" />
                <path d="M176 20 H292" stroke="url(#feast-orn-line-right)" strokeWidth="0.7" />
                <path
                    d="M152 7 A 10.5 10.5 0 1 0 162 25.5 A 9 9 0 1 1 152 7 Z"
                    stroke="#ecd8a8"
                    strokeWidth="0.8"
                    fill="rgba(236,216,168,0.12)"
                />
                <path
                    d="M124 20 l3 -3 M124 20 l3 3 M176 20 l-3 -3 M176 20 l-3 3"
                    stroke="#ecd8a8"
                    strokeWidth="0.7"
                    opacity="0.4"
                />
            </g>
            <path
                d="M138 11 l0.9 2.8 2.8 0.9 -2.8 0.9 -0.9 2.8 -0.9 -2.8 -2.8 -0.9 2.8 -0.9 Z"
                fill="#ecd8a8"
                opacity="0.75"
            />
            <circle cx="130" cy="20" r="0.9" fill="#ecd8a8" opacity="0.5" />
            <circle cx="170" cy="20" r="0.9" fill="#ecd8a8" opacity="0.5" />
        </svg>
    );
}

/**
 * 当前阶段的内容层：逐字文案 + 进度条。
 * 以 phase 作为 key 挂载 ⇒ loading → ready/degraded 时计时从 0 重新开始，
 * 旧阶段的定时器/监听随卸载清理。
 */
function FeastStage({ phase, progress }: { phase: FeastPhase; progress: number }) {
    const reducedMotion = useReducedMotion();
    const [start] = useState<number>(clock);
    const [now, setNow] = useState<number>(clock);

    useEffect(() => {
        const id = setInterval(() => setNow(clock()), TICK_MS);
        return () => clearInterval(id);
    }, []);

    const elapsed = Math.max(0, now - start);
    const text = feastTextAt(phase, elapsed);
    const chars = Array.from(text);
    // 加载中每句重新逐字；最终句/提示句不按句长回绕，打完后一直保持整句。
    const typingElapsed = phase === 'loading' ? elapsed % FEAST_LINE_MS : elapsed;
    const shown = revealedChars(text, typingElapsed, reducedMotion);
    const percent = progressPercent(progress, phase === 'ready', phase === 'degraded');

    return (
        <>
            <div
                data-feast-line="true"
                style={{
                    width: '100%',
                    minHeight: '3.4em',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 'clamp(17px, calc(2.6vmin + 8px), 26px)',
                    lineHeight: 1.7,
                    letterSpacing: '0.08em',
                    textAlign: 'center',
                    overflowWrap: 'break-word',
                    color: phase === 'degraded' ? 'rgba(226,218,200,0.84)' : '#eee4cc',
                    textShadow: '0 2px 16px rgba(0,0,0,0.85)',
                }}
            >
                <span>
                    {chars.map((ch, i) => (
                        <span
                            key={i}
                            style={{ visibility: i < shown ? 'visible' : 'hidden' }}
                        >
                            {ch}
                        </span>
                    ))}
                </span>
            </div>

            <div
                style={{
                    marginTop: 26,
                    width: 'min(360px, 78vw)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                }}
            >
                <div
                    role="progressbar"
                    aria-label="会场加载进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                    style={{
                        width: '100%',
                        height: 3,
                        borderRadius: 999,
                        background: 'rgba(236,216,168,0.10)',
                        boxShadow: 'inset 0 0 0 1px rgba(236,216,168,0.07)',
                        overflow: 'hidden',
                    }}
                >
                    <div
                        style={{
                            width: `${percent}%`,
                            height: '100%',
                            borderRadius: 999,
                            background:
                                'linear-gradient(90deg, rgba(236,216,168,0.35), rgba(248,236,200,0.95))',
                            boxShadow: '0 0 10px rgba(236,216,168,0.45)',
                            transition: reducedMotion ? 'none' : 'width 280ms linear',
                        }}
                    />
                </div>
                <div
                    style={{
                        marginTop: 12,
                        fontSize: 12,
                        letterSpacing: '0.16em',
                        color: 'rgba(236,216,168,0.62)',
                        fontVariantNumeric: 'tabular-nums',
                    }}
                >
                    {percent}%
                </div>
            </div>
        </>
    );
}

export function FeastLoading({ progress, ready, degraded }: { progress: number; ready: boolean; degraded: boolean }) {
    const phase = feastPhase(ready, degraded);
    const rootRef = useRef<HTMLDivElement>(null);

    // 挂载时收走焦点（挡住底层已聚焦控件的键盘激活），卸载时把焦点还回去。
    useEffect(() => {
        if (typeof document === 'undefined') return;
        const previous = document.activeElement as HTMLElement | null;
        rootRef.current?.focus({ preventScroll: true });
        return () => {
            if (previous && typeof previous.focus === 'function') {
                previous.focus({ preventScroll: true });
            }
        };
    }, []);

    return (
        <div
            ref={rootRef}
            role="dialog"
            aria-modal="true"
            aria-label="生日宴会场加载"
            tabIndex={-1}
            data-feast-phase={phase}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
                position: 'fixed',
                inset: 0,
                zIndex: 10000,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                boxSizing: 'border-box',
                padding:
                    'max(24px, env(safe-area-inset-top)) max(20px, env(safe-area-inset-right)) max(24px, env(safe-area-inset-bottom)) max(20px, env(safe-area-inset-left))',
                overflow: 'hidden',
                overscrollBehavior: 'contain',
                background: '#030407',
                color: '#e9dfc6',
                fontFamily: '"Songti SC", "Noto Serif SC", "Source Han Serif SC", SimSun, serif',
                pointerEvents: 'auto',
                touchAction: 'none',
                userSelect: 'none',
                cursor: 'default',
                outline: 'none',
            }}
        >
            <Backdrop />
            <div
                style={{
                    position: 'relative',
                    zIndex: 1,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    width: '100%',
                    maxWidth: 640,
                }}
            >
                <Ornament />
                <FeastStage key={phase} phase={phase} progress={progress} />
            </div>
        </div>
    );
}
