import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
const api = existsSync('src/core/quality.ts') ? await import('../src/core/quality.ts') : {};
test('4× MSAA 只采样几何体，保留直出与旧链的抗锯齿，轻量档不重复分配',()=>{
    const plan=(tier,flags={})=>api.samplePlan(api.makeProfile(tier,'60'),(key,d)=>flags[key]??d);
    assert.deepEqual(plan('balanced'),{canvas:false,scene:4});
    assert.deepEqual(plan('high'),{canvas:false,scene:4});
    for(const flags of [{pp:0},{pple:1},{bloom:0,rays:0},{bloomstr:0,raysstr:0}])
        assert.deepEqual(plan('balanced',flags),{canvas:true,scene:0});
    assert.deepEqual(plan('balanced',{msaa:0}),{canvas:false,scene:0});
    assert.deepEqual(plan('low'),{canvas:false,scene:0});
    assert.deepEqual(plan('low',{msaa:1}),{canvas:true,scene:0});
});
test('列车近模有回头余量；乘坐、换车和远景失效时不卸载',()=>{
    const next=api.trainDetailIdle;
    let idle=0;
    for(let i=0;i<240;i++)idle=next(idle,1/60,80**2,false);
    assert.ok(idle>0&&idle<5);
    assert.equal(next(idle,1/60,55**2,false),0);
    assert.equal(next(idle,1/60,140**2,true),0);
    for(let i=0;i<120;i++)idle=next(idle,1/60,80**2,false);
    assert.ok(idle>=5);
});
test('设备只影响建议值，显式选择优先，异常配置不能突破预算', () => {
    assert.equal(typeof api.suggestTier, 'function');
    assert.equal(api.suggestTier({vendor:'intel', architecture:'gen-12lp'}), 'low');
    assert.equal(api.suggestTier({}), 'balanced');
    const low = api.makeProfile('low', 'auto'), balanced = api.makeProfile('balanced', '60');
    assert.ok(low.grassAxis**2*76 <= 20*1024*1024);
    assert.ok(low.uploadBudgetMiB < balanced.uploadBudgetMiB && low.npcTextureMax < balanced.npcTextureMax);
    assert.equal(low.maxFrameRate, 30);
    assert.equal(api.makeProfile('low','0').maxFrameRate,0);
    assert.equal(api.makeProfile('high','30').maxFrameRate,30);
    assert.equal(api.makeProfile('__proto__','120').maxFrameRate,60);
    assert.ok(api.initialScale(low,3840,2160,null) < api.initialScale(balanced,3840,2160,null));
    assert.equal(api.initialScale(low,3840,2160,1),1);
});
test('高刷新率下限帧不累计漂移，恢复前台不补跑后台时间', () => {
    assert.equal(typeof api.FramePacer, 'function');
    for (const hz of [60,90,120,144,165]) for (const cap of [0,30,60]) {
        const p = new api.FramePacer(cap);
        let count=0;
        for(let i=0;i<hz*10;i++) if(p.tick(i*1000/hz) !== null) count++;
        assert.ok(Math.abs(count-10*(cap||hz))<=1, `${hz}/${cap}: ${count}`);
        p.pause();
        const resumed=p.tick(90000);
        assert.ok(resumed>0 && resumed<=0.034);
    }
});
test('慢帧持续才降画质，30帧节能不误降，恢复有迟滞，固定DPR保持', () => {
    assert.equal(typeof api.RenderScale, 'function');
    for(const cap of [30,60]) {
        const s = new api.RenderScale(1,cap,false);
        const feed=(n,ms)=>{for(let i=0;i<n;i++)s.observe(ms)};
        feed(250,1000/cap); feed(1,250); feed(15,50);
        assert.equal(s.value,1);
        feed(135,50); const down=s.value;
        assert.ok(down<1 && down>=.75);
        feed(35,1000/cap); assert.equal(s.value,down);
        feed(1500,1000/cap); assert.equal(s.value,1);
        feed(500,60); assert.equal(s.value,.75);
    }
    const locked=new api.RenderScale(1,60,true);
    for(let i=0;i<300;i++) locked.observe(55);
    assert.equal(locked.value,1);
});
test('越过预取边界后滞留，远离才卸载，强制调试模式保持可用',()=>{
    assert.equal(typeof api.regionActive,'function');
    assert.equal(api.regionActive(false,196,100),false);
    assert.equal(api.regionActive(false,99,100),true);
    assert.equal(api.regionActive(true,105,100),true);
    assert.equal(api.regionActive(true,150,100),false);
    assert.equal(api.regionActive(false,200,100,true),true);
});
test('车上和滑翔途中只保留已加载的会场，不强拉远处资源，结束后按原阈值释放',()=>{
    assert.equal(api.regionActive(true,97,72,false,true),true);
    assert.equal(api.regionActive(false,97,72,false,true),false);
    assert.equal(api.regionActive(false,71,72,false,true),true);
    assert.equal(api.regionActive(true,97,72,false,false),false);
});
test('平衡和高档回场不重新加载树环，轻量档仍可释放，远处出生不预载',()=>{
    const retain=api.retainVenueRing;
    for(const tier of ['balanced','high','low']){
        let active=false,loads=0;
        for(const d of [218,135,12,218,135,12]){
            const next=api.regionActive(active,d,152,false,retain(tier,false));
            if(!active&&next)loads++;
            if(d<=152)assert.ok(next);
            active=next;
        }
        assert.equal(loads,tier==='low'?2:1,tier);
        assert.ok(api.regionActive(true,300,152,false,retain(tier,true)));
        assert.ok(!api.regionActive(false,300,152,false,retain(tier,false)));
    }
});
test('轻量高分屏起始不超过 900p，过载仍可再降一级，固定机位例外',()=>{
    for(const width of [2560,3840,5120]) {
        const height=width*9/16, profile=api.makeProfile('low','auto');
        const start=api.initialScale(profile,width,height,null);
        assert.ok(start*height<=900.01);
        const s=new api.RenderScale(start,30,false);
        for(let i=0;i<600;i++) s.observe(55);
        assert.ok(s.value<start && s.value*height>=719.99);
        assert.equal(api.initialScale(profile,width,height,1),1);
    }
});
