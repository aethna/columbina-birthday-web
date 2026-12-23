/**
 * HudOrnament —— 月夜 HUD 的手工 SVG 饰纹（全局边角 + 面板局部）。
 *
 * 只用 currentColor + 极细描边，颜色由 moonHud.css 的香槟金/银青变量统一控制。
 * 全部 aria-hidden + pointer-events:none：纯装饰，不占点击、不读屏。
 */
import type { CSSProperties } from 'react';

interface MarkProps {
    size?: number;
    className?: string;
    style?: CSSProperties;
}

/** 月牙 + 小星：标题/名牌/图标上的「月夜」母题。 */
export function MoonCrest({ size = 22, className, style }: MarkProps) {
    return (
        <svg
            className={className}
            style={style}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            focusable="false"
        >
            <path
                d="M14.6 3.4a8 8 0 1 0 5.8 13.2A8.9 8.9 0 0 1 14.6 3.4Z"
                fill="currentColor"
                opacity="0.9"
            />
            <path
                d="M18.4 4.3l.75 1.9 1.9.75-1.9.75-.75 1.9-.75-1.9-1.9-.75 1.9-.75.75-1.9Z"
                fill="currentColor"
            />
            <circle cx="20.6" cy="11.6" r="0.7" fill="currentColor" opacity="0.7" />
        </svg>
    );
}

/** 四角星芒：章节/按钮之间的小分隔符。 */
export function StarSpark({ size = 10, className, style }: MarkProps) {
    return (
        <svg
            className={className}
            style={style}
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            focusable="false"
        >
            <path
                d="M12 2.4l2 7.6 7.6 2-7.6 2-2 7.6-2-7.6-7.6-2 7.6-2 2-7.6Z"
                fill="currentColor"
            />
            <circle cx="19.6" cy="4.4" r="0.9" fill="currentColor" opacity="0.7" />
        </svg>
    );
}

const CORNER_ROT: Record<CornerPos, number> = { tl: 0, tr: 90, br: 180, bl: 270 };

export type CornerPos = 'tl' | 'tr' | 'br' | 'bl';

interface CornerProps extends MarkProps {
    pos?: CornerPos;
    /** 贴边内缩（px）。 */
    inset?: number;
    /** SVG 尺寸（px），会同时覆盖 CSS 宽高。 */
    px?: number;
}

/**
 * 边角饰纹：两道香槟金细弧 + 一颗小星 + 一粒玫瑰红点。
 * 默认 34px，CSS 里可用 --hud-k 再按屏幕缩放。
 */
export function CornerFiligree({ pos = 'tl', inset = 4, px, className, style }: CornerProps) {
    const place: CSSProperties =
        pos === 'tl' ? { left: inset, top: inset }
        : pos === 'tr' ? { right: inset, top: inset }
        : pos === 'br' ? { right: inset, bottom: inset }
        : { left: inset, bottom: inset };
    return (
        <svg
            className={`hud-corner${className ? ` ${className}` : ''}`}
            width={px}
            height={px}
            viewBox="0 0 44 44"
            fill="none"
            aria-hidden="true"
            focusable="false"
            style={{ ...style, ...place, transform: `rotate(${CORNER_ROT[pos]}deg)` }}
        >
            <path d="M2 18C2 9.2 9.2 2 18 2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            <path d="M2 27C2 13.2 13.2 2 27 2" stroke="currentColor" strokeWidth="0.8" opacity="0.45" strokeLinecap="round" />
            <path
                d="M9.6 5.8l1.1 2.7 2.7 1.1-2.7 1.1-1.1 2.7-1.1-2.7L5.8 9.6l2.7-1.1 1.1-2.7Z"
                fill="currentColor"
            />
            <circle cx="31" cy="4.6" r="1.15" fill="#e08aa2" opacity="0.8" />
            <circle cx="4.6" cy="31" r="0.95" stroke="currentColor" strokeWidth="0.8" opacity="0.6" />
        </svg>
    );
}

/** 全屏四角星月饰层：贴在最小安全边距内，低透明度，不挡场景与任何 HUD。 */
export function HudOrnaments() {
    return (
        <div className="hud-ornaments" aria-hidden="true">
            <CornerFiligree pos="tl" inset={8} className="hud-ornament-corner" />
            <CornerFiligree pos="tr" inset={8} className="hud-ornament-corner" />
            <CornerFiligree pos="bl" inset={8} className="hud-ornament-corner" />
            <CornerFiligree pos="br" inset={8} className="hud-ornament-corner" />
            <div className="hud-ornament-crown">
                <StarSpark size={8} className="hud-ornament-spark" />
                <MoonCrest size={17} className="hud-ornament-moon" />
                <StarSpark size={8} className="hud-ornament-spark" />
            </div>
        </div>
    );
}
