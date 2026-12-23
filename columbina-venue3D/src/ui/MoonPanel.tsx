import { useGameStore2 } from '../core/game/questStore';
import { moonCurtain, useMoonPanel } from '../core/world/moonPanel';
import './moonPanel.css';

export function MoonPanel() {
    const { near, phase, wait, board } = useMoonPanel();
    const dialog = useGameStore2(s => !!s.dialog);
    const returning = phase === 'visit';
    return <>
        {(near || returning) && !dialog && <div className="moon-actions">
            <button type="button" className="moon-embark" disabled={wait > 0} onClick={board}>
                <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
                    <path d="M2 12Q12 17 22 12Q19 19 12 19T2 12ZM6 21H18M12 2Q5 8 12 11Q16 12 18 8Q11 10 12 2Z" strokeLinejoin="round"/>
                </svg>
                {returning ? '上船返回' : '上船'}
                {wait > 0 && <span aria-live="polite">{wait} 秒</span>}
            </button>
            <small>按 <kbd>F</kbd> 或点击按钮</small>
        </div>}
        <div ref={moonCurtain} style={{position:'fixed',inset:0,background:'#040512',opacity:0,pointerEvents:'none',zIndex:95}} />
    </>;
}
