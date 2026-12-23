'use client';

import { useEffect } from 'react';
import { useGameStore } from '../core/store/gameStore';
import { Bgm } from '@core';
import { useShortcut } from '@core/hooks/useShortcut';

const tracks = [
    { id: 'grass_field', url: '/audio/grass_field.mp3', volume: 1.5 },
    { id: 'noise', url: '/audio/noise.m4a', volume: 0.1}
]
export function Soundtrack() {
    const listener = useGameStore(s => s.audioListener);
    const active = useGameStore(s => s.isSoundOn);
    return <Bgm listener={listener} active={active} tracks={tracks} />;
}

export default function AudioButton() {
    const isGameStarted = useGameStore((state) => state.isGameStarted);
    const isSoundOn = useGameStore((state) => state.isSoundOn);
    const setIsSoundOn = useGameStore((state) => state.setIsSoundOn);

    useEffect(() => {
        if (isGameStarted) {
            setIsSoundOn(true);
        }
    }, [isGameStarted]);

    /* ⚠️ 键位冲突修复（2026-10-17）：这里原本是 `useShortcut('m', …)`，
       而 `ui/WorldMap.tsx:38-47` 也监听 window keydown 的 `m` 用来开合大地图。
       两边都是 window 级监听、都不 `stopPropagation`（也拦不住 —— 同一元素上的
       多个监听器互不影响），于是**按一次 M 会同时切 BGM 和弹地图**。
       现在 M 留给大地图（M = Map，且地图更常用），BGM 改 **B**（BGM）。
       `ui/LoadingScreen.tsx:244-248` 的按键说明只列了 WASD / SHIFT / C / 鼠标，
       没有列 M，所以不需要同步改文档。 */
    useShortcut('b', () => {
        setIsSoundOn(!isSoundOn);
    });

    return (
        <button type="button" className={`ui-audio${isSoundOn ? '' : ' is-off'}`}
            aria-label="背景音乐" aria-pressed={isSoundOn} title="背景音乐 · B"
            onClick={e=>{setIsSoundOn(!isSoundOn); e.currentTarget.blur();}}
        >
            {/* 手绘感音符（细线 + 实心符头），静音时加一道斜线；外观统一在 moonHud.css 的 .ui-audio */}
            <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
                <path d="M9.4 16.6V5.8l8-1.6v10.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                <ellipse cx="7.2" cy="16.9" rx="2.3" ry="1.9" fill="currentColor" />
                <ellipse cx="15.2" cy="15" rx="2.3" ry="1.9" fill="currentColor" />
                {!isSoundOn && (
                    <path d="M4.2 3.6l15.6 16.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                )}
            </svg>
        </button>
    );
}
