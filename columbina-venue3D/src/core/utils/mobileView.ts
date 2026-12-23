/**
 * 手机端沉浸式横屏（任务 11，2026-12-22）。
 *
 * 目标：触屏设备进入会场时自动全屏并锁定横屏；Android Chrome / Edge 支持
 * `requestFullscreen` + `screen.orientation.lock('landscape')`，iOS Safari 两者
 * 都拿不到，此时由 `RotateHint` 提示用户手动横屏（不篡改指针坐标，避免摇杆/拖拽错位）。
 *
 * ⚠️ `requestFullscreen()` 必须消费用户手势（点击「进入会场」），
 * 所以只能在 `Launch.start()` 一开头同步调用，不能等 `await prepareStartup(...)` 之后。
 */

/** 是否为触屏设备（竖屏小窗/桌面窄窗口不算，避免桌面被强制全屏）。 */
export function isTouchDevice(): boolean {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    const noHover = window.matchMedia?.('(hover: none)').matches ?? false;
    return coarse || (noHover && (navigator.maxTouchPoints ?? 0) > 0);
}

type LockableOrientation = ScreenOrientation & { lock?: (orientation: string) => Promise<void> };

/** 尝试把屏幕方向锁到横屏；不支持或被拒绝时返回 false（调用方降级提示）。 */
export async function lockLandscape(): Promise<boolean> {
    try {
        const so = screen.orientation as LockableOrientation | undefined;
        if (!so || typeof so.lock !== 'function') return false;
        await so.lock('landscape');
        return true;
    } catch {
        return false;
    }
}

/**
 * 触屏设备：进入全屏并锁定横屏。必须在点击回调里**同步**调用第一行。
 * requestFullscreen 的 promise 在成功（或无需全屏）时再锁方向（Chrome 要求全屏态）。
 */
export function enterImmersiveLandscape(): void {
    if (!isTouchDevice()) return;
    const root = document.documentElement;
    const active: Element | null = root;
    try {
        if (!document.fullscreenElement && typeof active.requestFullscreen === 'function') {
            const req = active.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
            if (req && typeof req.then === 'function') {
                req.then(() => { void lockLandscape(); }).catch(() => { void lockLandscape(); });
            } else {
                void lockLandscape();
            }
        } else {
            void lockLandscape();
        }
    } catch {
        void lockLandscape();
    }
}

/**
 * 安装监听：全屏状态变化 / 回到前台 / 方向变化时重试横屏锁（浏览器可能退出全屏时重置锁定）。
 * 返回清理函数；不设模块级单例，StrictMode 双挂载也能正确卸载。
 */
export function installAutoLandscape(): () => void {
    const relock = () => {
        if (!isTouchDevice()) return;
        if (document.fullscreenElement) void lockLandscape();
    };
    const onVisible = () => {
        if (!document.hidden) relock();
    };
    document.addEventListener('fullscreenchange', relock);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('orientationchange', relock);
    return () => {
        document.removeEventListener('fullscreenchange', relock);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('orientationchange', relock);
    };
}
