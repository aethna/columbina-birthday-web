import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { Vector3 } from 'three/webgpu';
const src = new URL('../src/',import.meta.url).href;
registerHooks({ resolve(id,ctx,next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id,ctx);
} });
globalThis.window={location:{search:''}};
const {worldHeightCPU} = await import('../src/core/worldRegions.ts');
const {collectForest} = await import('../src/core/forest.ts');
const routeFile=new URL('../src/core/world/railway.ts',import.meta.url);
const line = existsSync(routeFile) ? await import(routeFile.href) : null;
const approx=(a,b,e=.001)=>assert.ok(Math.abs(a-b)<e,`${a} vs ${b}`);

test('东西两组山脊可步行，地形按 768 × 544 米复现，不抬高会场和月湖',()=>{
    for (const [x,z] of [[213,-159],[-211,-166]]) {
        const h=worldHeightCPU(x,z);
        assert.ok(h>30,`峰顶 ${x},${z} 只有 ${h} 米`);
        approx(worldHeightCPU(x-768,z+544),h,1e-7);
        for (let j=-43;j<43;j++) assert.ok(Math.abs(worldHeightCPU(x+j+.1,z)-worldHeightCPU(x+j,z))<.48);
    }
    assert.ok(worldHeightCPU(0,-196)<-2);
    assert.ok(Math.abs(worldHeightCPU(0,0))<1);
});

test('整圈等距采样：高架不入会场、不穿山树、经过月湖，两节车回站不断轨',()=>{
    assert.ok(line?.railPoint,'缺少可行驶的线路');
    const {railPoint,railLength,railPose,stops}=line;
    const p=new Vector3(),prev=new Vector3(),dir=new Vector3();
    railPoint(0,prev);
    assert.equal(stops[0].d,0);
    let lake=Infinity,steep=0, gap=Infinity, east=0, west=0;
    const n=Math.ceil(railLength);
    for(let k=1;k<=n;k++){
        railPoint(railLength*k/n,p);
        assert.ok(Math.hypot(p.x,p.z)>64.4,'桥面伸入会场');
        approx(p.distanceTo(prev),railLength/n,.007);
        steep=Math.max(steep,Math.abs(p.y-prev.y));
        railPose(railLength*k/n, new Vector3(),dir);
        for (const d of [-2.2,0,2.2]) gap=Math.min(gap,p.y-worldHeightCPU(p.x+dir.z*d,p.z-dir.x*d));
        lake=Math.min(lake, Math.hypot(p.x,p.z+196));
        east=Math.max(east,p.x);west=Math.min(west,p.x);prev.copy(p);
    }
    assert.ok(lake>25 && lake<38 && east>125 && west< -125);
    assert.ok(gap>3.5 && steep<.16,`净空 ${gap}、坡度 ${steep}`);
    for(const d of [0,15.7,-.01]) {
        railPoint(d,p);railPoint(d+railLength,prev);approx(p.distanceTo(prev),0);
    }
    let conflicts=0;
    for(let k=0;k<railLength;k+=35){
        railPoint(k,p);
        collectForest(p.x,p.z,137,t=>{if(t.h>3 && Math.hypot(t.x-p.x,t.z-p.z)<6) conflicts++});
    }
    assert.equal(conflicts,0);
});

const tripFile=new URL('../src/core/world/trip.ts',import.meta.url);
async function board(){
    assert.ok(existsSync(tripFile),'缺少车厢及启停状态');
    const {createTrip}=await import(tripFile.href);
    const {Group}=await import('three/webgpu');
    const {createLocomotion}=await import('../src/core/world/locomotion.ts');
    const g=new Group(), m=g.userData.locomotion=createLocomotion(), r=createTrip();
    g.position.set(20,0,10);
    assert.equal(r.board(g),false,'远处不能隔空上车');
    g.position.copy(r.threshold);m.canInteract=false;
    assert.equal(r.board(g),false);m.canInteract=true;
    assert.equal(r.board(g),true);assert.equal(r.board(g),false);
    assert.equal(m.canInteract,false);assert.equal(r.menu,false);
    assert.equal(r.start(),false,'进门时不可开车');
    for(let i=0;i<215&&!r.menu;i++){assert.ok(!r.v);r.step(1/30);}
    assert.ok(r.menu && r.door===0 && r.v===0);
    return {g,m,r};
}
test('四站闭环逐站等待，30/60/120 FPS 同速，开门前速度严格为 0',async()=>{
    assert.equal(line.stops?.length,4);
    for(const fps of [30,60,120]){
        const {r}=await board();
        for(const [name,d] of [['残月峡',line.stops[1].d],['花海湖',line.stops[2].d],['琉璃谷',line.stops[3].d],['霜月原',line.railLength]]){
            assert.ok(r.start());
            let peak=0,slow=false;
            for(let i=0;i<50*fps;i++){
                const v=r.v;r.step(1/fps);
                assert.ok(Math.abs(r.v-v)<=4/fps+.0001, `不能瞬时启停：${v}→${r.v}`);
                if(r.v>0)assert.equal(r.door,0);
                if(r.v<v)slow=true;
                peak=Math.max(peak,r.v);
            }
            assert.ok(peak>=10 && slow && r.door===1 && r.v===0);
            approx(r.distance,d);assert.equal(r.at,name);assert.ok(r.canLeave&&r.menu);
        }
    }
});
test('反复按停车只返回下一站提示，逐帧与未按组同速同站，等候手动发车',async()=>{
    const {r}=await board(),control=(await board()).r;
    for(const t of [r,control]){t.start();t.step(10);assert.ok(t.v<.4)}
    let braking=false;
    for(let i=0;i<1800;i++){
        if(r.phase==='run'){
            if(i%17===0){assert.match(r.stopNotice(),/下一站.*残月峡/);braking ||= r.braking;}
            assert.equal(r.leave(),false);assert.equal(r.door,0);
        }
        r.step(1/30);control.step(1/30);
        assert.equal(r.v,control.v);assert.equal(r.distance,control.distance);assert.equal(r.phase,control.phase);
    }
    assert.ok(braking && r.canLeave && r.menu);assert.equal(r.at,'残月峡');assert.equal(r.stopNotice(),null);
    assert.ok(r.start());for(let i=0;i<1600;i++)r.step(1/30);
    assert.ok(r.canLeave);assert.equal(r.at,'花海湖');
});
test('真角色沿过道不穿墙或地板，坐下时固定在车椅，返站交还地表移动',async()=>{
    const {g,m,r}=await board();
    for(let i=0;i<40;i++) r.step(1/30,1,1);
    assert.ok(r.z< -4.45 && r.x>.35,'椅背应阻止从门厅直接斜穿');
    for(let i=0;i<9;i++) r.step(1/30,0,-1);
    for(let i=0;i<168;i++) r.step(1/30,1);
    assert.ok(r.z>4 && r.z<=5 && Math.abs(r.x)<.3);
    for(let i=0;i<128;i++) r.step(1/30,-1);
    assert.ok(r.z>=-3 && r.z< -2 && Math.abs(r.x)<.35);
    const local=g.position.clone().applyMatrix4(r.coach.clone().invert());
    approx(local.y,1.436);approx(local.z,r.z);
    assert.ok(r.interactSeat());r.start();for(let i=0;i<370;i++)r.step(1/30,1,1);
    local.copy(g.position).applyMatrix4(r.coach.clone().invert());
    approx(local.x,-1.011);approx(local.y,1.670-r.hipHeight/1.4);
    assert.ok(m.canInteract===false && r.seated && g.position.y-worldHeightCPU(g.position.x,g.position.z)>5);
    r.rise();assert.ok(!r.seated);assert.equal(r.leave(),false);
    for(let i=0;i<900;i++)r.step(1/30);
    assert.ok(r.leave());assert.ok(g.userData.riding && !r.inDoor,'离开要先走回门口');
    let crossed=false;
    for(let i=0;i<242;i++){r.step(1/30);crossed ||= r.inDoor;}
    assert.ok(crossed);
    assert.ok(g.visible && !g.userData.riding && m.pendingTeleport);
    assert.ok(g.position.x>120 && g.position.y>=worldHeightCPU(g.position.x,g.position.z));
});

test('从末节步行至驾驶台：过两段风挡、坡道并随弯道行走，脚底逐帧贴车厢',async()=>{
    const {g,m,r}=await board();
    for(let i=0;i<370;i++)r.step(1/30,-1);
    assert.ok(r.z< -20 && r.z> -21,'后车厢没有联通');
    const pos=new Vector3(),old=g.position.clone();let maxStep=0;
    const here=matrix=>pos.copy(g.position).applyMatrix4(matrix.clone().invert());
    approx(here(r.tail).y,1.436);r.start();
    let n=0;
    for(let i=0;i<1350;i++){
        r.step(1/30,1);maxStep=Math.max(maxStep,g.position.distanceTo(old));old.copy(g.position);
        approx(m.groundY,g.position.y,.003);
        if(r.z>7.4){const p=here(r.engine);approx(p.y,1.448+.592*Math.min(1,Math.max(0,p.z/2.8)));}
        else if(Math.abs(r.z)<6.45)approx(here(r.coach).y,1.436);
        else if(r.z< -7.68)approx(here(r.tail).y,1.436);
        else n++;
    }
    assert.ok(n>=25 && maxStep<.61,`桥接 ${n} 帧，最大单步 ${maxStep}`);
    assert.ok(here(r.engine).z>3.4 && pos.z<=3.651);approx(pos.y,2.04);
    assert.equal(r.interactSeat(),false,'驾驶室不能隔空坐到客车');
    assert.ok(r.leave());
    for(let i=0;i<510;i++)r.step(1/30);
    assert.ok(!r.player,'车头能沿过道走回门口下车');
});

test('互动只落在身旁座位，反复互动不会离座，站起回同节过道',async()=>{
    const {g,r}=await board();
    for(const tail of [false,true]){
        if(tail)for(let i=0;i<258;i++)r.step(1/30,-1);
        else for(let i=0;i<46;i++)r.step(1/30,1);
        assert.ok(typeof r.interactSeat==='function','缺少就近就座');
        assert.ok(r.interactSeat());const before=g.position.clone();
        assert.ok(r.seated);assert.equal(r.interactSeat(),false);assert.equal(r.leave(),false);
        r.step(.1,1,1);approx(g.position.distanceTo(before),0);
        const p=g.position.clone().applyMatrix4((tail?r.tail:r.coach).clone().invert());
        assert.ok(Math.abs(p.x)>.9 && Math.abs(p.z+2.26)<.12);
        r.rise();assert.ok(!r.seated);approx(r.x,0);
        assert.ok(g.position.distanceTo(before)<1.7);
    }
});

test('到站再发车必先关门，关门期间不能下车或重复发车',async()=>{
    const {r}=await board();r.start();
    for(let i=0;i<1500;i++)r.step(.03);
    assert.ok(r.canLeave && r.at==='残月峡');
    assert.ok(r.start());assert.ok(!r.leave());
    assert.equal(r.start(),false);
    for(let i=0;i<20;i++){r.step(.03);assert.equal(r.v,0);assert.ok(r.door>0);}
    for(let i=0;i<200;i++)r.step(.03);
    assert.ok(r.v>10 && !r.door);
});
test('仅站台按铃可召车；轨旁车体挡人但桥下通行，环面副本同样可用',async()=>{
    assert.ok(line.nearestRail,'缺少近轨判定');
    const p=line.railPoint(line.stops[2].d,new Vector3()),between=line.railPoint(536,new Vector3());
    approx(line.nearestRail(p.x+768,p.z).d,line.stops[2].d,.1);
    const {createTrip}=await import(tripFile.href);const r=createTrip();
    assert.equal(r.summon(0,0),false);assert.equal(r.summon(between.x,between.z),false);
    const bell=line.stationBell(line.stops[2].d,new Vector3());
    assert.equal(r.summon(bell.x+768+1,bell.z-544+.5),true);
    assert.equal(r.at,line.stops[2].name);
    const aligned=new Vector3(),dir=new Vector3();line.railPose(line.stops[2].d,aligned,dir,5.6);
    approx(new Vector3().setFromMatrixPosition(r.coach).distanceTo(aligned.add(new Vector3(768,0,-544))),0);
    for(const matrix of [r.coach,r.engine,r.tail]){
        assert.ok(matrix,'末节车体碰撞未接入');
        const pt=new Vector3(1,1.5,0).applyMatrix4(matrix);r.collide(pt);
        assert.ok(pt.applyMatrix4(matrix.clone().invert()).x>1.6);
        const under=new Vector3(0,-3,0).applyMatrix4(matrix);const before=under.clone();
        r.collide(under);approx(before.distanceTo(under),0);
    }
});

test('车内、窗景和车外相机实拍坐标跟随车体，不从车外穿墙看人；停稳才伸出踏板',async()=>{
    const url=new URL('../src/components/rail/coachView.ts',import.meta.url);
    assert.ok(existsSync(url),'没有车厢视角和门变换');
    const {coachCamera,moveDoors}=await import(url.href);
    const {PerspectiveCamera,Group}=await import('three/webgpu');
    const camera=new PerspectiveCamera(),{r,g}=await board();
    const left=new Group(),right=new Group(),bridge=new Group();
    const local=()=>camera.position.clone().applyMatrix4(r.coach.clone().invert());
    for(const a of [0,.12,.33,.75,1]){
        moveDoors(a,left,right,bridge);approx(right.position.x,0);approx(right.position.z,0);
        if(left.position.z>0)approx(left.position.x,-.28);
        if(a===0)assert.ok(!bridge.visible);
    }
    assert.ok(bridge.visible);approx(left.position.z,.85);
    moveDoors(1,left,right,bridge,1);approx(right.position.z,.85);approx(left.position.z,0);
    r.start();for(let k=0;k<250;k++)r.step(1/30,k<47?1:0);
    for(const side of [-1,1]){
        if(r.seated)r.rise();
        r.step(.1,0,side);assert.ok(r.interactSeat());
        coachCamera(camera,r,'window',0,0,22);
        assert.ok(local().x*side>.90 && local().x*side<1.32);
        const aim=camera.getWorldDirection(new Vector3()).transformDirection(r.coach.clone().invert());
        assert.ok(aim.x*side>.65 && aim.z>.25);
        coachCamera(camera,r,'cabin',0,0,22);
        assert.ok(g.visible && Math.abs(local().x)<.6 && local().z>r.z && local().y>2);
        coachCamera(camera,r,'outside',0,0,22);
        assert.ok(local().z< -7 && local().y>5);
    }
});

test('相机跟到末节及驾驶台，联接通道的底板和人物落脚点同高',async()=>{
    const view=await import('../src/components/rail/coachView.ts');
    const {PerspectiveCamera}=await import('three/webgpu');
    const c=new PerspectiveCamera(),{g,r}=await board();
    for(let i=0;i<200;i++)r.step(1/30,-1);
    r.start();for(let i=0;i<470;i++)r.step(1/30);
    view.coachCamera(c,r,'window',0,0,24);
    assert.ok(c.position.distanceTo(g.position)<1.55,'视角留在别的车厢');
    assert.ok(typeof view.makeGangway==='function','没有实体连接板');
    const link=view.makeGangway();link.update(r);
    const {Raycaster}=await import('three/webgpu');
    const ray=new Raycaster();
    for(const z of [-7.57,-7,-6.57,6.6,7.1,7.36]){
        const foot=r.deck(new Vector3(),0,0,z);
        ray.set(foot.clone().add(new Vector3(0,.25,0)),new Vector3(0,-1,0));
        const [hit]=ray.intersectObject(link.mesh);
        assert.ok(hit,'连接处没有桥板');approx(hit.distance,.25,.035);
    }
    for(let i=0;i<720;i++)r.step(1/30,1);
    view.coachCamera(c,r,'window',0,0,24);approx(c.position.distanceTo(g.position),1.44,.08);
});

test('花海湖的站铃和下车落点在岸上，不把玩家送进深水',async()=>{
    const {createTrip}=await import(tripFile.href),r=createTrip();
    const p=line.stationBell(line.stops[2].d,new Vector3());
    assert.ok(r.summon(p.x,p.z));
    const {Group}=await import('three/webgpu');
    const {createLocomotion}=await import('../src/core/world/locomotion.ts');
    const {pondDepthAt}=await import('../src/core/world/waterState.ts');
    const g=new Group(),m=g.userData.locomotion=createLocomotion();
    g.position.copy(p);g.position.y=worldHeightCPU(p.x,p.z);assert.equal(pondDepthAt(p.x,p.z),0);
    assert.ok(r.closeToDoor(g.position.x,g.position.z));
    Object.assign(m,{mode:'swim',swimWeight:1,canInteract:false});assert.equal(r.board(g),false);
    Object.assign(m,createLocomotion());assert.ok(r.board(g));
    for(let i=0;i<220&&!r.menu;i++)r.step(1/30);
    assert.equal(m.swimWeight,0);r.leave();for(let i=0;i<30;i++)r.step(1/30);
    assert.ok(r.canLeave);r.leave();for(let i=0;i<180;i++)r.step(1/30);
    const {x,y,z}=g.position;
    // 任务3：落地时托盘顶面垫高一个托盘厚度（+4mm 离缝），离开升降梯的落点就在托盘顶面上。
    const {TRAY_THICKNESS}=await import(tripFile.href);
    assert.equal(pondDepthAt(x,z),0);approx(y,worldHeightCPU(x,z)+.1+TRAY_THICKNESS*line.SCALE+.004);assert.ok(!g.userData.riding);
    assert.ok(Math.hypot(x,z+196)<75);
});

test('两条轨道、枕木、桥墩、月轮与晶簇有真实几何；按段合批可剔除', async()=>{
    const url=new URL('../src/components/rail/viaduct.ts',import.meta.url);
    assert.ok(existsSync(url),'没有轨道与沿线模型');
    const {buildViaduct}=await import(url.href);
    const model=buildViaduct();
    let triangles=0,draws=0;
    model.traverse(o=>{
        if(!o.isMesh)return;
        draws++;
        const g=o.geometry;g.computeBoundingSphere();
        assert.ok(g.boundingSphere.radius>0 && g.boundingSphere.radius<125);
        triangles+=(g.index?.count??g.attributes.position.count)/3*(o.count??1);
    });
    assert.ok(draws>=6 && draws<45 && triangles>5000 && triangles<85000,`${draws} draws ${triangles} tris`);
    for (const name of ['双轨','月门','晶谷','站台']) assert.ok(model.getObjectByName(name), name);
});

test('远景桥面、轨道、站台和林木使用同一层空气透视，避免车身悬空',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const world=buildViaduct();
    for(const name of ['桥面与枕木 0','钢轨 0','桥墩 0','霜月原']){
        assert.equal(world.getObjectByName(name).material.fog,true,name);
    }
});

test('升降台底下九格砖不能埋进土里，托盘停在石板面上',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const {Raycaster}=await import('three/webgpu'),world=buildViaduct(),ray=new Raycaster();
    const {createTrip}=await import(tripFile.href),r=createTrip();
    for(const {name,bell,paving} of line.stops){
        assert.ok(r.summon(bell.x,bell.z));
        for(let i=0;i<3;i++)for(let j=-1;j<=1;j++){
            const p=paving.center.clone().addScaledVector(paving.right,(i-3)*.75).addScaledVector(paving.along,j*paving.halfLength/4.5);
            p.y=worldHeightCPU(p.x,p.z)+.4;ray.set(p,new Vector3(0,-1,0));
            const [hit]=ray.intersectObject(world.getObjectByName(name));
            assert.ok(hit && hit.distance<.36,`${name} ${i}/${j} 石板埋入地表 ${hit?.distance}`);
        }
        const {TRAY_THICKNESS,LIFT_X}=await import(tripFile.href);
        const tray=new Vector3(-LIFT_X,1.436,-4.89).applyMatrix4(r.coach);
        // 任务3：托盘只踩在石台上，顶面比石砖高一个托盘厚度（+4mm）。
        approx(tray.y-r.liftDrop,worldHeightCPU(tray.x,tray.z)+.1+TRAY_THICKNESS*line.SCALE+.004);
    }
});

test('夜晚保留冷色环境补光，正午不改变原有环境强度',async()=>{
    const {sunStateFor}=await import('../src/core/sky/sunCycle.ts');
    const noon=sunStateFor(12).ambientIntensity,night=sunStateFor(23);
    approx(noon,.85);assert.ok(night.ambientIntensity>0 && night.ambientIntensity<noon);
    assert.ok(night.ambientColor.b>night.ambientColor.r);
});

test('站台禁草矩形与实物地砖四边重合，外侧 5 厘米不挖草',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const {Raycaster}=await import('three/webgpu'),world=buildViaduct();
    const ray=new Raycaster(),down=new Vector3(0,-1,0);
    for(const {name,paving} of line.stops){
        assert.ok(paving,'缺少石板格精确范围');
        for(const sign of [-1,1])for(const margin of [-.05,.05]){
            for(const [u,v] of [[sign*(paving.halfWidth+margin),0],[0,sign*(paving.halfLength+margin)]]){
                const pos=paving.center.clone().addScaledVector(paving.right,u).addScaledVector(paving.along,v);
                pos.y=worldHeightCPU(pos.x,pos.z)+.45;ray.set(pos,down);
                const [hit]=ray.intersectObject(world.getObjectByName(name));
                assert.equal(!!hit,margin<0,`${name} ${u}, ${v}`);
            }
        }
    }
});

test('默认跟拍沿曲线后退，在起点和林区不把相机插进树冠',async()=>{
    const {coachCamera}=await import('../src/components/rail/coachView.ts');
    const {PerspectiveCamera}=await import('three/webgpu');
    const c=new PerspectiveCamera(),{r}=await board();
    r.start();
    for(let i=0;i<150;i++){
        r.step(.1);
        for(const zoom of [36,62]){
            coachCamera(c,r,'outside',0,0,zoom);
            const p=c.position,near=line.nearestRail(p.x,p.z);
            if(near.d<90 || near.d>680)assert.ok(near.gap<9,`跟拍离开无树走廊 ${near.gap} m`);
            assert.ok(p.y-worldHeightCPU(p.x,p.z)>6);
        }
    }
});

test('下车时先走出高架石台边界再下降，落地给出站外的跟随镜头',async()=>{
    const {g,r}=await board();
    r.leave();for(let i=0;i<10;i++)r.step(.1);
    assert.ok(r.leave());let lowering=false;
    while(r.player){
        r.step(.05);
        if(r.phase==='exit' && g.position.y<7.5){
            lowering=true;
            assert.ok(g.position.clone().applyMatrix4(r.coach.clone().invert()).x*line.SCALE< -6.6,'穿过站台向下掉');
        }
    }
    assert.ok(lowering && g.userData.railExitView);
    const offset=g.userData.railExitView;
    assert.ok(offset.dot(new Vector3(-1,0,0).transformDirection(r.coach))>4 && offset.y>=2 && offset.y<6);
});

test('站台召车铃可用；站台范围外不可召车、上下车',async()=>{
    const {createTrip}=await import(tripFile.href),r=createTrip();
    const p=new Vector3();
    for(const stop of line.stops){
        const bell=line.stationBell(stop.d,p);
        assert.ok(r.summon(bell.x,bell.z),`站台 ${stop.name} 铃不能召车`);
        assert.equal(r.at,stop.name);
        assert.ok(r.closeToDoor(r.threshold.x,r.threshold.z),`站台 ${stop.name} 不能上车`);
        assert.ok(r.closeToDoor(bell.x,bell.z),'按铃召到后不用离开站台再找登车点');
        const rail=line.railPoint(stop.d,new Vector3());assert.equal(r.summon(rail.x,rail.z),false);
        for(const x of [0,3.23,-8]){
            const off=new Vector3(x,1.436,-4.89).applyMatrix4(r.coach);
            assert.equal(r.closeToDoor(off.x,off.z),false,'轨下、背侧、站外不登车');
        }
        assert.equal(r.summon(bell.x+2.6,bell.z),false);
    }
    const between=line.railPoint((line.stops[0].d+line.stops[1].d)/2,p);
    assert.equal(r.summon(between.x,between.z),false);
    assert.equal(r.closeToDoor(between.x,between.z),false);
});

test('霜月原首站在草圈外，开场横屏、窄屏都能直接看到车站',async()=>{
    const p=line.railPoint(line.stops[0].d,new Vector3());
    const radius=Math.hypot(p.x,p.z),spawn=new Vector3(0,0,-10);
    assert.ok(radius>66 && radius<79,`首站半径 ${radius.toFixed(1)}m`);
    assert.ok(spawn.distanceTo(p)<86,`首站离出生点 ${spawn.distanceTo(p).toFixed(1)}m`);
    const {openingView}=await import('../src/components/camera/openingView.ts');
    const {PerspectiveCamera}=await import('three/webgpu');
    for(const aspect of [16/9,4/3,9/16]){
        const view=openingView(aspect),c=new PerspectiveCamera(45,aspect,.1,2000);
        c.position.set(view.x,view.y,view.z-10);c.lookAt(view.leadX,1,view.leadZ-10);c.updateMatrixWorld();
        for(const target of [p.clone(),line.stationBell(0)]){
            const ndc=target.project(c);assert.ok(ndc.z<1 && ndc.z>0 && Math.abs(ndc.x)<.9 && Math.abs(ndc.y)<.8,`出画 ${aspect}: ${ndc.toArray()}`);
        }
    }
});

test('列车未停在站点时不可开门下车',async()=>{
    const {g,r}=await board();r.leave();for(let i=0;i<30;i++)r.step(1/30);assert.ok(r.canLeave);
    r.distance=line.stops[0].d+30;
    assert.equal(r.canLeave,false);
    assert.equal(r.leave(),false);
    assert.equal(r.start(),false);r.release();assert.equal(r.board(g),false);
});

test('实际石台柱阻挡入口时沿柱外进入，不能走直线穿柱',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const {createTrip}=await import(tripFile.href), {Group}=await import('three/webgpu');
    const {createLocomotion}=await import('../src/core/world/locomotion.ts');
    const piers=buildViaduct().userData.piers;
    for(const [u,v] of [[-3.64,-10],[-4,-8.6],[-3.65,-3.1],[-5,-6]]){
        const g=new Group(),r=createTrip(piers);g.userData.locomotion=createLocomotion();
        const {x,z}=new Vector3(u/1.4,1.436,v/1.4).applyMatrix4(r.coach);
        g.position.set(x,worldHeightCPU(x,z),z);assert.ok(r.board(g));
        for(let i=0;i<510&&!r.menu;i++){
            r.step(1/60);
            if(g.position.y>6.7)continue;
            for(const p of piers)assert.ok(Math.hypot(g.position.x-p.x,g.position.z-p.z)>p.r+.21,`穿柱 ${p.x} ${p.z}, 帧 ${i}`);
        }
        assert.ok(r.menu);
    }
});

test('客车前端矮柜不可穿入',async()=>{
    const {r}=await board();
    for(let i=0;i<362;i++)r.step(1/60,1);
    for(let i=0;i<40;i++)r.step(1/60,0,1);
    assert.ok(r.x<.58,`穿入窗边矮柜 x=${r.x}`);
});

test('车尾跟拍留出完整头部的距离',async()=>{
    const {coachCamera}=await import('../src/components/rail/coachView.ts');
    const {PerspectiveCamera}=await import('three/webgpu');
    const {g,r}=await board(),c=new PerspectiveCamera();
    for(let i=0;i<510;i++)r.step(1/30,-1);
    assert.ok(r.z< -20);
    coachCamera(c,r,'cabin',0,0,36);
    const head=g.position.clone().add(new Vector3(0,1.5,0));
    assert.ok(c.position.distanceTo(head)>1.5,'镜头穿入发饰');
    const pt=head.project(c);assert.ok(Math.abs(pt.x)<.65&&Math.abs(pt.y)<.8&&Math.abs(pt.z)<1);
});

test('山脚有浅环坑和分层岩色，湖岸和会场中心仍用原地表',async()=>{
    const data=await import('../src/core/world/ranges.ts');
    assert.equal(data.rangeAt(121,-128),0);
    assert.ok(data.rangeAt(133,-128)>=4,'浅环坑没有隆起的边缘');
    assert.ok(data.minerals?.length===data.ranges.length,'无山地矿色纹理');
    for(const [x,z] of [[0,-196],[0,0],[0,-140],[50,-196]]){
        for(const c of [0,1,2])assert.equal(data.rangeAt(x,z,c),0);
    }
    const colors=new Set();
    for(let x=115;x<140;x++)for(let z=-140;z< -115;z++){
        const k=4*(Math.round(x/2)+data.SIDE*(data.ROWS+Math.round(z/2)));
        colors.add(data.minerals[k+2]);
    }
    assert.ok(colors.size>12,'峡谷没有材质明暗层次');
});

test('岩面纹理只进入矿物山体，平地与月湖保持原地表',async()=>{
    const {mountainRockTextureWeight,rangeAt}=await import('../src/core/world/ranges.ts');
    assert.equal(typeof mountainRockTextureWeight,'function','缺少岩面纹理区域权重');
    const weightAt=(x,z)=>mountainRockTextureWeight(rangeAt(x,z,1)/255,rangeAt(x,z,2)/255,rangeAt(x,z,0)*.25);
    assert.equal(weightAt(0,0),0,'会场草地误进岩纹');
    assert.equal(weightAt(0,-196),0,'月湖误进岩纹');
    for(let r=5;r<=60;r+=5)for(let a=0;a<Math.PI*2;a+=Math.PI/4){
        assert.equal(weightAt(Math.cos(a)*r,-196+Math.sin(a)*r),0,`月湖 ${r}m 边界误进岩纹`);
    }
    assert.equal(mountainRockTextureWeight(1,0,30),1,'东侧矿物山脊未使用岩纹');
    assert.equal(mountainRockTextureWeight(0,1,30),1,'西侧矿物山脊未使用岩纹');
    assert.ok(weightAt(-53,-250)>.5,'花海湖北坡脚下矿物覆盖接近 100%，不能因为抬升为零而裸露');
    assert.ok(weightAt(-53,-250)<weightAt(-33,-302),'砂地细纹应比峭壁柔和');
    assert.ok(mountainRockTextureWeight(.8,.1,6)>mountainRockTextureWeight(.8,.1,3));
    for(const [x,z] of [[206,-86],[213,-159],[182,-223],[133,-292],[51,-314],[-33,-302],
        [-140,-296],[-204,-238],[-211,-166],[-215,-81],[-154,-25],[90,-145],[-99,-131]]){
        assert.equal(weightAt(x,z),1,`山峰 ${x},${z} 缺岩纹`);
        assert.equal(weightAt(x+768,z-544),1,'周期副本丢失岩纹');
    }
});

test('程序岩纹纹理固定尺寸、可重复且包含裂纹明暗变化',async()=>{
    const {fillRockDetailAlpha,rockDetailAlphaAt}=await import('../src/core/textures/rockDetailPixels.ts');
    const size=384,a=new Uint8Array(size*272*4),b=new Uint8Array(size*272*4);
    a.fill(127);b.fill(127);fillRockDetailAlpha(a,size,768,544);fillRockDetailAlpha(b,size,768,544);
    assert.deepEqual(a,b,'矿物 alpha 纹理必须可复现');
    const alpha=[];for(let i=3;i<a.length;i+=4)alpha.push(a[i]);
    assert.ok(alpha.reduce((m,v)=>Math.min(m,v),255)<100,'裂纹没有足够暗部');
    assert.ok(alpha.reduce((m,v)=>Math.max(m,v),0)>180,'岩面没有亮部');
    assert.ok(new Set(alpha).size>100,'岩纹细节不足');
    for(let i=0;i<a.length;i+=4)assert.deepEqual([...a.slice(i,i+3)],[127,127,127],'RGB 区域颜色被改写');
    assert.equal(rockDetailAlphaAt(0,123,768,544),rockDetailAlphaAt(768,123,768,544),'X 接缝不连续');
    for(let z=-384;z<160;z+=7)assert.equal(rockDetailAlphaAt(75,z,768,544),rockDetailAlphaAt(75,z+544,768,544),'Z 接缝不连续');
    const {minerals}=await import('../src/core/world/ranges.ts');
    const packedAlpha=[];for(let i=3;i<minerals.length;i+=4)packedAlpha.push(minerals[i]);
    assert.ok(packedAlpha.reduce((m,v)=>Math.min(m,v),255)<100,'矿物 atlas 没写入裂纹 alpha');
    for(const [x,y] of [[0,0],[23,81],[383,192],[13,271]]){
        assert.equal(minerals[(y*384+x)*4+3],rockDetailAlphaAt(x*2,y*2,768,544),'裂纹像素中心没有与矿物 atlas 的世界坐标对齐');
    }
});

test('裂纹岩体单独合批，不污染桥梁与晶体材质',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const root=buildViaduct(),track=root.getObjectByName('桥面与枕木 0');
    const boulders=root.getObjectByName('裂纹岩体'),floating=root.getObjectByName('裂纹浮岛');
    const crystals=root.getObjectByName('晶心');
    assert.ok(track&&boulders&&floating&&crystals,'缺少分离后的岩石批次');
    assert.notEqual(boulders.material,track.material,'桥面被换成岩面材质');
    assert.notEqual(floating.material,crystals.material,'晶体被换成岩面材质');
    assert.ok(boulders.geometry.attributes.color,'岩石失去原有渐变顶点色');
    assert.ok(boulders.geometry.attributes.uv,'岩面材质缺少单采样投影 UV');
    assert.equal(boulders.material,floating.material);
    assert.ok(boulders.material.vertexColors && boulders.material.colorNode);
});

test('岩块和浮岛按索引取三角面，单个面不得跨投影轴拉花',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const root=buildViaduct(),boulders=root.getObjectByName('裂纹岩体'),floating=root.getObjectByName('裂纹浮岛');
    for(const mesh of [boulders,floating]){
        const {index,attributes:{uv,position:p}}=mesh.geometry;
        assert.ok(index?.count>0 && index.count%3===0 && uv.count===p.count);
        for(let i=0;i<index.count;i+=3){
            const ids=[0,1,2].map(k=>index.getX(i+k));
            for(const [k,a] of ids.entries()){
                const b=ids[(k+1)%3];
                const length=new Vector3().fromBufferAttribute(p,a).distanceTo(new Vector3().fromBufferAttribute(p,b));
                const d=Math.hypot(uv.getX(b)-uv.getX(a),uv.getY(b)-uv.getY(a));
                // An orthogonal projection cannot make any 3D edge longer.
                assert.ok(d*8<=length+.0001,`${mesh.name} ${ids}: ${length} m 的边被拉到 ${d} 张纹理`);
            }
        }
        // Both actual first faces are vertical; their first edge rises 11.34 / 3.315 metres.
        const dv=Math.abs(uv.getY(index.getX(1))-uv.getY(index.getX(0)));
        approx(dv*256,mesh===boulders?362.88:106.08,.002);
    }
});

test('岩块与浮岛的四边形共轴后两半都不折叠，不把较小的一半压成窄条',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const root=buildViaduct();
    for(const name of ['裂纹岩体','裂纹浮岛']){
        const {index,attributes:{position,uv}}=root.getObjectByName(name).geometry;
        const faces=new Map();
        for(let i=0;i<index.count;i+=3){
            const ids=[0,1,2].map(k=>index.getX(i+k));
            const [p,q,r]=ids.map(j=>new Vector3().fromBufferAttribute(position,j));
            const normal=q.sub(p).cross(r.sub(p));
            const [a,b,c]=ids.map(j=>new Vector3(8*uv.getX(j),8*uv.getY(j),0));
            const area=b.sub(a).cross(c.sub(a)).z/normal.length();
            if(!faces.has(ids[0]))faces.set(ids[0],[]);
            faces.get(ids[0]).push({normal:normal.normalize().toArray(),area});
        }
        for(const [id,parts] of faces){
            const [a,b=a]=parts;
            assert.ok(a.area*b.area>0,`${name} 首顶点 ${id} 的投影折叠`);
            // For orthographic UVs, retained area is the dropped axis's normal component.
            for(let axis=0;axis<3;axis++){
                const x=a.normal[axis],y=b.normal[axis];
                if(x*y>0)assert.ok(Math.min(Math.abs(a.area),Math.abs(b.area))+.002>=Math.min(Math.abs(x),Math.abs(y)),`${name} ${id} 另有压缩更小的共轴投影`);
            }
        }
    }
});

test('岩块近看有细纹，远看有 mip；林中石板默认不下载两张 1K 图',async t=>{
    const T=await import('three/webgpu');
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const {preloadSlabTextures}=await import('../src/core/forestProc.ts');
    const requests=[];
    t.mock.method(T.TextureLoader.prototype,'loadAsync',async url=>{requests.push(url);return new T.Texture()});
    await preloadSlabTextures();
    assert.deepEqual(requests,[]);
    const maps=m=>{const result=new Set();m.colorNode.traverse(n=>{if(n.value?.isTexture)result.add(n.value)});return [...result]};
    const [rock]=maps(buildViaduct().getObjectByName('裂纹岩体').material);
    assert.equal(rock,(await import('../src/core/shaders/worldHeight.ts')).rockTile);
    assert.equal(rock.format,T.RedFormat);assert.equal(rock.generateMipmaps,true);
    assert.equal(rock.minFilter,T.LinearMipmapLinearFilter);
    assert.equal(rock.wrapS,T.RepeatWrapping);assert.equal(rock.wrapT,T.RepeatWrapping);
    assert.equal(rock.image.data.length,256*256);
    const data=rock.image.data;let seams=0,inside=0;
    for(let y=0;y<256;y++)for(let x=0;x<256;x++){
        const v=data[y*256+x];
        const dx=Math.abs(v-data[y*256+(x+1)%256]),dy=Math.abs(v-data[((y+1)%256)*256+x]);
        if(x===255)seams+=dx;else inside+=dx;
        if(y===255)seams+=dy;else inside+=dy;
    }
    assert.ok(inside>0 && seams*255<inside*1.5,'边缘不应出现明显强于图内的接缝');
});

test('首站和返回段可见成片的远松，林缘不侵入列车走廊或会场',async()=>{
    const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const trees=buildViaduct().getObjectByName('霜松林');
    assert.ok(trees?.children.length>=2);
    for(const t of trees.children){
        const p=t.geometry.attributes.position;assert.ok(p.count>100);
        for(let i=0;i<p.count;i+=3){
            const x=p.getX(i),z=p.getZ(i);
            assert.ok(Math.hypot(x,z)>65 && line.nearestRail(x,z).gap>10);
        }
    }
});

test('四站升降全程脚下有实体，接板平齐门槛，关门收回，铃旁可登车',async()=>{
    const {makeBoarding,coachCamera}=await import('../src/components/rail/coachView.ts');
    const {createTrip}=await import(tripFile.href),{buildViaduct}=await import('../src/components/rail/viaduct.ts');
    const {createLocomotion}=await import('../src/core/world/locomotion.ts');
    const {Group,Raycaster,PerspectiveCamera}=await import('three/webgpu');
    assert.equal(typeof makeBoarding,'function','只有门边短踏板，脚下没有升降托盘');
    const world=buildViaduct(),platform=world.getObjectByName('站台');
    const ray=new Raycaster(),up=new Vector3(0,1,0),camera=new PerspectiveCamera();
    for(const {d,name} of line.stops){
        const g=new Group(),m=g.userData.locomotion=createLocomotion(),r=createTrip(world.userData.piers);
        const doors=makeBoarding(),p=line.stationBell(d);
        const bell=world.getObjectByName(name+'·召车铃');assert.ok(bell?.isMesh);
        ray.set(new Vector3(p.x,worldHeightCPU(p.x,p.z)+2,p.z),up.clone().negate());
        assert.ok(ray.intersectObject(bell)[0]?.distance<1,'实体铃不在站台互动位置');
        p.x+=.85;
        assert.ok(r.summon(p.x,p.z));p.y=worldHeightCPU(p.x,p.z);g.position.copy(p);
        assert.ok(r.board(g));let liftFrames=0,walking=0,descending=0;
        const inspect=()=>{
            doors.update(r);doors.root.updateMatrixWorld(true);
            assert.ok(!r.v && r.door===1 && !r.menu);
            if(r.transfer==='approach')return;
            const pos=g.position,local=pos.clone().applyMatrix4(r.coach.clone().invert());
            approx(m.groundY,pos.y);
            if(Math.abs(local.x)<1.41)return;
            ray.set(pos.clone().addScaledVector(up,.09),up.clone().negate());
            const hits=ray.intersectObjects([doors.root,platform]);
            // 任务3：托盘内沿贴住石台外沿，两者之间露出的 7cm 石台装饰边（rim）比台面低 6~11cm
            // （随站台坡度变化）；走路横跨这条接缝的 1~2 帧内允许脚下是这条装饰边，其余必须与台面/托盘齐平（±4cm）。
            const seam=Math.abs(Math.abs(local.x)-4.68)<.06;
            assert.ok(hits.length&&Math.abs(hits[0].distance-.09)<(seam?.13:.04),`脚下悬空 ${d}, ${r.transfer}, ${local.x}, ${hits[0]?.distance}`);
            if(r.transfer==='lift'){
                if(r.phase==='exit')descending++;else liftFrames++;
                coachCamera(camera,r,'cabin',0,0,36);
                const head=pos.clone().addScaledVector(up,1.45).project(camera);
                assert.ok(Math.abs(head.x)<.8 && Math.abs(head.y)<.8,'升降中人物脱离镜头');
            } else if(r.walk>0)walking++;
        };
        for(let i=0;i<480&&r.inDoor;i++){inspect();r.step(1/60);}
        for(let i=0;i<60;i++)r.step(1/60);
        doors.update(r);assert.ok(r.menu&&!doors.root.visible&&r.door===0);
        assert.ok(r.leave());for(let i=0;i<60;i++)r.step(1/60);
        assert.ok(r.leave());
        for(let i=0;i<480&&r.player;i++){if(r.inDoor)inspect();r.step(1/60);}
        assert.ok(!r.player && liftFrames>55 && walking>50 && descending>55);
    }
});
