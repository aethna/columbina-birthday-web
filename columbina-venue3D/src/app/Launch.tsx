import { Component, useRef, useState, type ReactNode, type ComponentType } from 'react';
import { prepareStartup, type StartupGPU } from '../core/startupBench';
import { enterImmersiveLandscape } from '../core/utils/mobileView';

const params = new URLSearchParams(location.search);
const choices = [['auto','自动推荐'],['high','高画质'],['balanced','平衡'],['low','轻量 · 核显']];
const rates = [['auto','随画质'],['30','30 帧'],['60','60 帧'],['0','跟随屏幕']];
function option(key:string, items:string[][]) {
    const param=params.get(key);
    return items.find(([value])=>value===param)?.[0] ?? 'auto';
}

class SceneBoundary extends Component<{children:ReactNode; fail:(code:string)=>void}> {
    state={failed:false};
    static getDerivedStateFromError() { return {failed:true}; }
    componentDidCatch(error:Error) { console.error(error); this.props.fail('RESOURCE'); }
    render() { return this.state.failed ? null : this.props.children; }
}

const errors:Record<string,string>={
    WEBGPU:'没有可用的 WebGPU。请用新版 Chrome 或 Edge 打开，确认已开启硬件加速，并使用 HTTPS 或本机地址。',
    INIT:'无法启动原生 WebGPU，请检查浏览器硬件加速和显卡驱动。',
    LOST:'显卡连接已中断。请关闭其他占用显卡的窗口后重试。',
    OOM:'图形内存不足，已停止加载。请关闭其他大型应用后重试。',
    PLAYER_FAILED:'角色未能加载，请检查网络和本地资源。',
    RESOURCE:'场景资源未能加载，请检查网络连接后重试。',
};

/** 入口不静态导入 App（会触发模块级预载），也不在挂载时申请 GPU。 */
export function Launch() {
    const [tier,setTier]=useState(option('quality',choices));
    const [fps,setFps]=useState(option('fps',rates));
    const [Game,setGame]=useState<ComponentType|null>(null);
    const [busy,setBusy]=useState(false);
    const [opening,setOpening]=useState('');
    const [error,setError]=useState('');
    const [photo,setPhoto]=useState(params.get('lite')==='1');
    const started=useRef(false);
    function fail(code:string) {
        setError(code); setBusy(false); setGame(null);
        document.exitPointerLock?.();
        document.body.style.cursor='default';
        try { sessionStorage.setItem('venue:lastFailure',code); } catch { /* 无存储权限也能显示 */ }
    }
    async function start() {
        if (started.current) return;
        /* 手机端沉浸式横屏（任务11）：必须在点击手势里同步发起，
           不能等下面的 await 之后（浏览器会因失去用户手势而拒绝全屏）。 */
        enterImmersiveLandscape();
        started.current=true; setBusy(true);
        try {
            const gpu=(navigator as Navigator & {gpu?:StartupGPU}).gpu;
            const result=await prepareStartup(gpu,tier,fps,matchMedia('(pointer: coarse)').matches);
            (window as Window & {__startupBench?:typeof result}).__startupBench=result;
            if (result.status==='unavailable') return fail(result.reason);
            const name=choices.find(([value])=>value===result.tier)?.[1];
            setOpening(result.status==='manual' ? '正在打开会场…' : `${name} · 正在打开会场…`);
        } catch { return fail('INIT'); }
        try {
            const [{default:App},{useGameStore}] = await Promise.all([import('./App'),import('../core/store/gameStore')]);
            const stop=useGameStore.subscribe(s=>{ if(s.gpuError) { stop(); fail(s.gpuError); } });
            setGame(()=>App);
        } catch(e) { console.error(e); fail('RESOURCE'); }
    }
    if (Game) return <SceneBoundary fail={fail}><Game /></SceneBoundary>;
    if (photo) return <main className="arrival"><section>
        <h1>霜月留影</h1><img src="/venue/game/photo_feast.jpg" alt="生日宴会合影" style={{display:'block',width:'100%',maxHeight:'64vh',objectFit:'contain',objectPosition:'center'}} />
        <p>轻量相册 · 无需 3D 加速</p>
        <button onClick={()=>setPhoto(false)}>返回</button>
    </section></main>;
    function retry() {
        const url=new URL(location.href);
        url.searchParams.set('quality','low'); url.searchParams.set('fps','30');
        for(const name of ['dpr','pple','rays','bloom','msaa','lite']) url.searchParams.delete(name);
        location.assign(url.href);
    }
    return <main className="arrival"><section>
        <div className="moon-seal" aria-hidden="true">☾</div>
        <h1>哥伦比娅生日会</h1>
        {error ? <><p role="alert">{errors[error] ?? errors.INIT}</p>
            {error!=='WEBGPU' && <button onClick={retry}>以轻量档重新打开</button>}</> : <>
            <p>霜月之下，赴一场生日之约。</p>
            <div className="entry-options">
                <label>画质<select value={tier} disabled={busy} onChange={e=>setTier(e.target.value)}>
                    {choices.map(([k,v])=><option key={k} value={k}>{v}</option>)}
                </select></label>
                <label>帧率<select value={fps} disabled={busy} onChange={e=>setFps(e.target.value)}>
                    {rates.map(([k,v])=><option key={k} value={k}>{v}</option>)}
                </select></label>
            </div>
            <button className="enter" onClick={start} disabled={busy}>{busy ? opening || (tier==='auto'?'正在测试画质…':'正在打开会场…') : '进入会场  ·  START'}</button>
            <p className="entry-keys">WASD 移动　F 互动　M 地图<br/>空格：地面跳起 · 空中再按展开/收起风之翼（不必按住）<br/>进入深水自动游泳<br/>霜月原站在会场草地外　·　站台按 F 叫车或登车</p>
        </>}
        {!busy && <button className="no-gpu" onClick={()=>setPhoto(true)}>只看宴会合影</button>}
        {!busy && <p style={{fontSize:11,opacity:.7,margin:'8px 0 0'}}>月夜花海：白枝Siraeda　·　列车：miHoYo / paierer　·　轨道：Kenney</p>}
    </section></main>;
}
