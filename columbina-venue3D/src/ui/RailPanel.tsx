import { railCurtain, stationMarker, useRailPanel, type RailAction } from '../core/world/railPanel';
import { useGameStore2 } from '../core/game/questStore';
import './rail.css';

export function RailPanel(){
    const s=useRailPanel(),hidden=useGameStore2(q=>!!(q.albumOpen||q.photo||q.dialog||q.fade));
    const run=s.phase==='run',stop=!!s.at&&(s.phase==='open'||s.phase==='ready');
    const status=s.braking?'减速中':run?'行驶中':s.phase==='opening'?'开门中':s.phase==='closing'?'关门中':s.phase==='ready'?'待发车':'已停稳';
    const button=(key:RailAction,hotkey:string,text:string,disabled=false)=>(
        <button type="button" data-rail={key} disabled={disabled} onClick={e=>{e.currentTarget.blur();s.action(key);}}>
            <kbd>{hotkey}</kbd>{text}
        </button>);
    return <>
        <div ref={railCurtain} className={`rail-fade${s.fading?' dark':''}`}/>
        {!hidden&&!s.riding&&<div className="rail-marker" ref={stationMarker} hidden/>}
        {!hidden && (s.board||s.summon) && <div className="rail-dock">
            {s.board?button('board','F',`${s.at}站 · 登上列车`):button('call','F',s.failed?'重试加载列车':s.loading?'列车准备中…':`${s.platform}站 · 按铃召车`,s.loading)}
        </div>}
        {!hidden && s.riding && !s.menu && <div className="rail-dock rail-transit">{s.phase==='return'?'正在走向车门':s.phase==='exit'?'正在下车':s.phase==='enter'?'正在上车':'正在关门'}</div>}
        {!hidden && s.menu && <section className="rail-dock rail-panel" aria-label="霜月环线">
            <header><strong>☾　霜月环线</strong><span>{s.section}</span>
                <b>{run?'前往 '+s.next:s.at}</b><span>{status}</span><output>{s.speed} km/h</output>
            </header>
            <div className="rail-controls">
                {button('drive','G',run?'停车':'发车',!run&&!stop)}
                {s.seat?button('rise','空格','起身'):s.seatNear?button('sit','F',s.seatNear>0?'左侧坐下':'右侧坐下'):<span>WASD 靠近座椅</span>}
                {button('window','R',s.view==='window'?'车厢':'近看')}
                {button('outside','C',s.view==='outside'?'回车内':'车外')}
                {button('leave','X',s.phase==='ready'?'开门':'下车',!stop||!!s.seat)}
            </div>
            <small>{s.seat?'空格起身后可下车':'W 向车头 · S 向车尾'}　/　拖动环顾 · 滚轮切换远近　/　每站自动停车，等你发车</small>
        </section>}
    </>;
}
