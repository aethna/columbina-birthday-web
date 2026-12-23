/**
 * BlackFade —— 全黑过渡幕（换阶段用）+ V21 生日宴加载小剧场。
 *
 * ── 为什么这一层**必须**吃点击（pointerEvents:'auto'）────────────────
 * 它出现的时候正是场景在换阶段（切蛋糕 → 合影 → 会场重排），玩家看不见画面。
 * 如果点击能穿透，玩家盲点就会触发身后 NPC 的互动、甚至拖转相机，
 * 等黑幕散去会发现视角已经被自己搅乱了。宁可短暂「无响应」，也不要误操作。
 *
 * ── 为什么只做淡入，退场交给 store ──────────────────────────────────
 * 退场要等动画播完才能卸载，那就得在组件里留一个「正在退场」的临时态，
 * 于是出现两处真值（store 的 fade 和本地的 fadingOut），迟早不同步。
 * 约定：调用方把 `fade` 设回 null，本组件立刻 return null —— 一步到位。
 *
 * ── 宴会（feast）分支：交给 FeastLoading（V21）───────────────────────
 * 进宴会不再用本文件的 1.1 s 假进度条：questStore 在 `phase` 变 `feast` 的同一次
 * set 里原子置 `feastLoad.active`，本组件立刻挂载 FeastLoading（它自带不透明黑底、
 * 最高层级、焦点与指针拦截），**不经过 200 ms 淡入**，所以宴会场景不会先露一帧。
 * 真实加载进度、ready/degraded 与约 1.7 s 收尾由 core/game/feastLoading.ts +
 * FeastWarmup 驱动；FeastLoading 只是纯展示（progress / ready / degraded）。
 * 只有寄信（letter → quest）这类过渡还走下面原来的 1.1 s 黑幕。
 *
 * ── 为什么进度条用 transition 而不是自己跑动画帧 ────────────────────
 * 进度条是**装饰**：真正在加载的是场景资源，它不会回报百分比。
 * 用 CSS transition 让浏览器在合成线程上补间，即使主线程正忙着编译着色器也不会卡顿。
 * 自己写 rAF 反而会在主线程卡住时一起僵死 —— 那正是最需要它动的时候。
 *
 * ── 为什么重置和淡入都等两帧 ────────────────────────────────────────
 * 同 `Toast.tsx`：React 会把「置 0」和「置 1」合并成一次提交，浏览器只看到最终值，
 * transition 不触发。第一帧负责把 0 画上屏，第二帧才改成终值。
 */
import { useEffect, useState } from 'react';
import { useGameStore2 } from '../core/game/questStore';
import { FeastLoading } from './FeastLoading';

/** 进度条补间时长。 */
const BAR_MS = 1100;
/** 整块黑幕的淡入时长，和下面 transition 里的数字必须一致。 */
const FADE_MS = 200;

export function BlackFade() {
    const fade = useGameStore2((s) => s.fade);
    const feastLoad = useGameStore2((s) => s.feastLoad);

    /** 黑幕不透明度：0 → 1 淡入。 */
    const [opacity, setOpacity] = useState(0);
    /** 进度条是否已经推到 100%。 */
    const [filled, setFilled] = useState(false);

    useEffect(() => {
        // 没有过渡就不起动画（组件此时 return null，画不出来）
        if (!fade) return;

        setOpacity(0);
        setFilled(false);

        let raf2 = 0;
        // 第一帧：把 opacity:0 / width:0% 真正画上屏
        const raf1 = requestAnimationFrame(() => {
            // 第二帧：改成终值，两条 transition 这才会跑起来
            raf2 = requestAnimationFrame(() => {
                setOpacity(1);
                setFilled(true);
            });
        });

        return () => {
            cancelAnimationFrame(raf1);
            cancelAnimationFrame(raf2);
        };
        // 依赖整个 fade 对象：引用一变（换阶段）就重播淡入 + 重跑进度条
    }, [fade]);

    /* V21：宴会加载门优先级最高——黑底由 FeastLoading 自带的 fixed 全屏层盖住，
       没有淡入，也没有旧进度条；`active` 变假的那次提交直接卸载它。 */
    if (feastLoad && feastLoad.active) {
        return (
            <FeastLoading
                progress={feastLoad.progress}
                ready={feastLoad.ready}
                degraded={feastLoad.degraded}
            />
        );
    }

    if (!fade) return null;

    return (
        <div
            style={{
                position: 'fixed',
                inset: 0,
                background: '#05060a',
                zIndex: 90, // 全场最高：过渡期间压住相册(70)/Toast(65)/所有 UI
                pointerEvents: 'auto', // 见文件头：过渡期间就是要挡住误操作
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                userSelect: 'none',
                opacity,
                transition: `opacity ${FADE_MS}ms ease-out`,
            }}
        >
            <div
                style={{
                    fontSize: 22,
                    lineHeight: 1.5,
                    color: '#e8e2d4',
                    letterSpacing: 2,
                    textAlign: 'center',
                    textShadow: '0 2px 14px rgba(0,0,0,0.9)',
                }}
            >
                {fade.title}
            </div>

            <div
                style={{
                    marginTop: 10,
                    fontSize: 14,
                    lineHeight: 1.5,
                    color: 'rgba(200,210,230,0.7)',
                    letterSpacing: 1,
                    textAlign: 'center',
                }}
            >
                {fade.sub}
            </div>

            {/* 进度条 */}
            <div
                style={{
                    marginTop: 26,
                    width: 'min(360px, 60vw)',
                    height: 4,
                    borderRadius: 2,
                    background: 'rgba(255,255,255,0.12)',
                    overflow: 'hidden',
                }}
            >
                <div
                    style={{
                        width: filled ? '100%' : '0%',
                        height: '100%',
                        borderRadius: 2,
                        background: '#e8d8a8',
                        boxShadow: '0 0 12px rgba(232,216,168,0.5)',
                        transition: `width ${BAR_MS}ms ease-out`,
                    }}
                />
            </div>

            <div
                style={{
                    marginTop: 12,
                    fontSize: 12,
                    letterSpacing: 1,
                    color: 'rgba(200,210,230,0.5)',
                }}
            >
                载入中…
            </div>
        </div>
    );
}
