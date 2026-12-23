import * as T from 'three/webgpu';
import { CameraMode, useGameStore } from '../../core/store/gameStore';
import { useGameStore2 } from '../../core/game/questStore';
import { clearNearest, registerInteractable } from '../../core/game/interact';
import { markTeleport } from '../../core/world/locomotion';
import { skiff } from '../../core/world/moonSites';
import { landing, nearMoonBoat, sisters } from '../../core/world/moonVoyage';
import { moon, moonCurtain, MOON_LAYER, useMoonPanel } from '../../core/world/moonPanel';
import { SkyClock } from '../../core/sky/sunCycle';
import { skiffDeck } from './buildingCollision';
import { makeMoonRibbon } from './moonRibbon';
import { loadMoonSisters } from './moonSisters';

export function mountMoonFlight(scene:T.Scene, renderer:Parameters<typeof loadMoonSisters>[0], canvas:HTMLCanvasElement) {
    const root=new T.Group(), island=new T.Group();
    // 仅保留角色落脚面与圆形边界；不画地板，也不向星空写入深度。
    island.position.y=landing.y;island.visible=false;
    island.name='月台 · 三月女神';root.name='月亮船 · 星路';root.add(island);scene.add(root);
    const ribbons=moon.routes.map(path=>makeMoonRibbon(path));
    for(const r of ribbons){r.root.visible=false;root.add(r.root);}
    const ride={walk:0,seated:false,hipHeight:.806};
    let boat:T.Group|null=null, passenger:T.Group|null=null;
    const actors:Awaited<ReturnType<typeof loadMoonSisters>>[]=[];
    const present=(name:string)=>actors.some(a=>a.root.getObjectByName(name));
    let disposed=false,loading=false;
    let originalHour=0,running=false,originalMode=CameraMode.Follow;
    let angle=0,pitch=.29,distance=6.6,touch=-1,px=0,py=0;
    const enabled=new Set<T.Object3D>();
    function allow(o:T.Object3D){
        // Never enable MMD self-shadow proxies (layer 1 only).
        if(o.layers.isEnabled(0)&&!o.layers.isEnabled(MOON_LAYER)){o.layers.enable(MOON_LAYER);enabled.add(o);}
    }
    function prepare(){
        if(loading)return;
        const missing=sisters.filter(s=>!present(s.name));
        if(!missing.length)return;
        loading=true;
        loadMoonSisters(renderer,missing).then(group=>{
            if(disposed||!group.root.children.length){group.dispose();return;}
            actors.push(group);island.add(group.root);group.root.traverse(allow);
        }).catch((err:unknown)=>console.warn('三月女神加载异常',err)).finally(()=>{loading=false;});
    }
    const unregister=sisters.map(({name,x,z,lines})=>registerInteractable({
        id:'sky:'+name,zone:'sky',x,z,label:name,hint:()=> '对话',radius:2.55,
        enabled:()=>moon.phase==='visit'&&present(name),
        onUse:()=>useGameStore2.getState().openDialog(name,lines),
    }));
    // 月亮船本体也可用互动键（F）上船/返回，与面板按钮共用 board()。
    let dockNear=false;
    const uiFree=()=>{
        const s=useGameStore.getState(),q=useGameStore2.getState();
        return s.isControlEnabled&&!q.dialog&&!q.fade&&!q.albumOpen&&!q.photo&&q.writingIndex<0;
    };
    unregister.push(registerInteractable({
        id:'moon:boat',x:skiff.x,z:skiff.z,label:'月亮船',hint:()=> '上船启航',radius:3.75,
        enabled:()=>uiFree()&&moon.phase==='dock'&&dockNear,
        onUse:()=>board(),
    }));
    unregister.push(registerInteractable({
        id:'moon:boat:return',zone:'sky',x:landing.x,z:landing.z,label:'月亮船',hint:()=> '上船返回',radius:6.5,
        enabled:()=>uiFree()&&moon.phase==='visit'&&moon.wait<=0,
        onUse:()=>board(),
    }));
    const pos=new T.Vector3(),eye=new T.Vector3(),focus=new T.Vector3();
    const dock=new T.Vector3(skiff.x,skiff.y,skiff.z);
    function restoreBoat(){if(boat){boat.position.set(0,0,0);boat.rotation.set(0,0,0);}}
    function stopClockOverride(){
        SkyClock.set(originalHour);SkyClock._lastStamp=-1;SkyClock.running=running;
        for(const o of enabled)o.layers.disable(MOON_LAYER);
        enabled.clear();restoreBoat();root.position.set(0,0,0);
    }
    function release(){
        if(passenger?.userData.riding===ride){
            delete passenger.userData.riding;
            markTeleport(passenger.userData.locomotion);
            passenger.userData.railExitView=moon.active?{x:0,y:2.6,z:4.7}:{x:-2,y:2.55,z:4};
        }
        passenger=null;ride.seated=false;touch=-1;
    }
    function board(){
        const state=useGameStore.getState(),p=state.characterRef?.current,m=p?.userData.locomotion;
        const returning=moon.phase==='visit',q=useGameStore2.getState();
        if(!p||!boat||p.userData.riding||!state.isControlEnabled||q.dialog||q.fade||q.albumOpen||q.photo||q.writingIndex>=0)return;
        if(returning){if(!moon.back())return;}
        else {
            if(!useMoonPanel.getState().near||!m?.contact||!m.canInteract||m.pendingTeleport||!moon.start(p.position))return;
            originalHour=SkyClock.current;running=SkyClock.running;SkyClock.running=false;
            originalMode=state.cameraMode;
            prepare();
            scene.traverse((o:T.Object3D)=>{if(o instanceof T.Light||o.name==='月航星幕')allow(o);});
            root.traverse(allow);boat.traverse(allow);p.traverse(allow);
            root.position.set(moon.offset.x,0,moon.offset.z);
            // createRailView has already baked the dock into vertex coordinates.
            boat.traverse((o:T.Object3D)=>{if(o instanceof T.Mesh){o.position.set(0,0,0);o.visible=true;}});
        }
        clearNearest();passenger=p;p.userData.riding=ride;
        Object.assign(m,{mode:'ground',canInteract:false,contact:true,vy:0,depth:0,glideTime:0,glideWeight:0,glideOn:false,airWeight:0,swimWeight:0,landingTime:-1,pendingTeleport:false,speed:0});
        state.setCameraMode(CameraMode.Follow);angle=0;pitch=.29;distance=6.6;
        sync(false);
    }
    function sync(near:boolean){
        const ui=useMoonPanel.getState();
        if(ui.near!==near||ui.phase!==moon.phase||ui.wait!==moon.wait)useMoonPanel.setState({near,phase:moon.phase,wait:moon.wait});
        if(moonCurtain.current)moonCurtain.current.style.opacity=String(moon.cover);
    }
    useMoonPanel.setState({board});
    function orbit(dx:number,dy:number){angle-=dx*.0035;pitch=T.MathUtils.clamp(pitch+dy*.0035,-.05,1.3);}
    function mouse(e:MouseEvent){if(moon.locked&&!useGameStore.getState().isCursorFree)orbit(e.movementX,e.movementY);}
    function down(e:PointerEvent){if(moon.locked&&e.pointerType!=='mouse'){touch=e.pointerId;px=e.clientX;py=e.clientY;canvas.setPointerCapture(touch);}}
    function move(e:PointerEvent){if(touch===e.pointerId){orbit(e.clientX-px,e.clientY-py);px=e.clientX;py=e.clientY;}}
    function up(){touch=-1;}
    function wheel(e:WheelEvent){if(moon.locked&&!e.ctrlKey){e.preventDefault();e.stopImmediatePropagation();distance=T.MathUtils.clamp(distance+Math.sign(e.deltaY)*.45,3.8,11);}}
    document.addEventListener('mousemove',mouse);
    canvas.addEventListener('pointerdown',down);canvas.addEventListener('pointermove',move);canvas.addEventListener('lostpointercapture',up);
    canvas.addEventListener('wheel',wheel,{capture:true,passive:false});
    const probe=()=>({phase:moon.phase,elapsed:moon.elapsed,wait:moon.wait,angle,light:moon.light,dark:moon.dark,
        platform:island.visible,hour:SkyClock.current,seated:ride.seated,locked:moon.locked,boat:moon.point,yaw:moon.yaw,
        home:!!boat&&!moon.active&&boat.position.lengthSq()===0&&boat.rotation.y===0,names:sisters.filter(s=>present(s.name)).map(s=>s.name)});
    const w=window as unknown as {__moon?:typeof probe};w.__moon=probe;
    return {
        attach(b:T.Group){boat=b;},
        tick(dt:number,p:T.Group,free:boolean){
            if(!boat)return;
            if(!moon.active){
                const near=free&&nearMoonBoat(p.position);
                dockNear=near;
                if(near!==useMoonPanel.getState().near){if(near)prepare();sync(near);}
                return;
            }
            dockNear=false;
            const prev=moon.phase;
            moon.step(dt);
            if(prev!==moon.phase){
                if(moon.phase==='visit'||moon.phase==='dock')release();
                if(!moon.active){stopClockOverride();useGameStore.getState().setCameraMode(originalMode);}
            }
            if(moon.active){
                const delta=(23-originalHour+36)%24-12;
                SkyClock.set(originalHour+delta*moon.dark);
                const pt=moon.point;
                pos.set(pt.x+moon.offset.x,pt.y,pt.z+moon.offset.z);
                boat.rotation.set(0,moon.yaw,0);
                boat.position.copy(dock).applyQuaternion(boat.quaternion).negate().add(pos);
            }
            island.visible=moon.platform;
            if(island.visible)for(const group of actors)group.prepareRender(scene);
            for(let i=0;i<2;i++){
                const r=ribbons[i];
                if(moon.light>0&&moon.path===moon.routes[i])r.update(moon.progress,moon.light,moon.elapsed);
                else r.root.visible=false;
            }
            if(moon.locked){
                ride.seated=moon.seated;
                if(ride.seated){
                    p.position.set(skiffDeck.seatX,skiffDeck.seat-ride.hipHeight,0).applyQuaternion(boat.quaternion).add(pos);
                    p.rotation.set(0,moon.yaw+Math.PI/2,0);
                }else if(moon.phase==='land'||moon.phase==='leave'){
                    p.position.copy(pos);p.position.z+=moon.phase==='land'?-1.95:2.55;
                    p.rotation.set(0,Math.PI,0);
                }
                Object.assign(p.userData.locomotion,{y:p.position.y,groundY:p.position.y,canInteract:false});
            }
            sync(false);
        },
        camera(c:T.Camera){
            if(!moon.locked||!passenger)return;
            if(ride.seated){
                const a=moon.yaw+angle-.92;
                focus.copy(pos);focus.y+=1.02;
                eye.set(Math.sin(a)*Math.cos(pitch),Math.sin(pitch),Math.cos(a)*Math.cos(pitch)).multiplyScalar(distance).add(focus);
            }else if(moon.phase==='land'||moon.phase==='leave'){
                focus.copy(passenger.position);focus.y+=1;
                eye.copy(passenger.position);eye.x+=moon.phase==='land'?0:-2;eye.y+=2.6;eye.z+=moon.phase==='land'?4.7:4;
            }else return;
            c.position.copy(eye);c.lookAt(focus);c.updateMatrixWorld(true);
        },
        dispose(){
            disposed=true;delete w.__moon;
            document.removeEventListener('mousemove',mouse);
            canvas.removeEventListener('pointerdown',down);canvas.removeEventListener('pointermove',move);
            canvas.removeEventListener('lostpointercapture',up);canvas.removeEventListener('wheel',wheel,true);
            if(moon.active){stopClockOverride();moon.reset();release();useGameStore.getState().setCameraMode(originalMode);}
            unregister.forEach(fn=>fn());root.removeFromParent();for(const group of actors)group.dispose();
            ribbons.forEach(r=>r.dispose());sync(false);useMoonPanel.setState(useMoonPanel.getInitialState(),true);
        },
    };
}
