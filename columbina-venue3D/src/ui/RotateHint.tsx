/**
 * RotateHint —— 触屏设备竖屏时的横屏提示（任务 11）。
 *
 * Android Chrome/Edge 进入会场时已被 `enterImmersiveLandscape` 全屏并锁定横屏，
 * 这个浮层一般不会出现；它兜底 iOS Safari 等拿不到 orientation.lock 的环境：
 * 提示用户把手机横过来，并给一个可点击的「全屏 · 自动横屏」按钮重试。
 */
import { useEffect, useState } from 'react';
import { enterImmersiveLandscape, isTouchDevice } from '../core/utils/mobileView';

function isPortrait(): boolean {
    return window.innerHeight > window.innerWidth;
}

export function RotateHint() {
    const [portrait, setPortrait] = useState(false);

    useEffect(() => {
        if (!isTouchDevice()) return;
        const update = () => setPortrait(isPortrait());
        update();
        const mq = window.matchMedia?.('(orientation: portrait)');
        mq?.addEventListener?.('change', update);
        window.addEventListener('resize', update);
        window.addEventListener('orientationchange', update);
        return () => {
            mq?.removeEventListener?.('change', update);
            window.removeEventListener('resize', update);
            window.removeEventListener('orientationchange', update);
        };
    }, []);

    if (!portrait) return null;
    return (
        <div className="rotate-hint" role="dialog" aria-label="请横屏游玩">
            <div className="rotate-hint-card">
                <div className="rotate-hint-icon" aria-hidden="true">▭</div>
                <p>请将手机横过来游玩</p>
                <button type="button" onClick={() => enterImmersiveLandscape()}>
                    全屏 · 自动横屏
                </button>
            </div>
        </div>
    );
}
