import { useEffect, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as T from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CameraMode, useGameStore } from '../../core/store/gameStore';
import { useGameStore2 } from '../../core/game/questStore';
import { interactState, clearNearest } from '../../core/game/interact';
import { input } from '../../core/input/controls';
import { railCurtain, stationMarker, useRailPanel, type RailAction } from '../../core/world/railPanel';
import { bellAt, stops } from '../../core/world/railway';
import { tdiff, tdiffZ } from '../../core/worldWrap';
import { createTrip, DOOR_Z, LIFT_X, type Trip } from '../../core/world/trip';
import { trainDetailIdle } from '../../core/quality';
import { buildLandmarks, buildViaduct, createRailView, mountMoonBoat } from './viaduct';
import { pushRailStructures, skiffFloor } from './buildingCollision';
import { coachCamera, makeBoarding, makeGangway, type View } from './coachView';
import { mountMoonFlight } from './moonFlight';
import { moon } from '../../core/world/moonPanel';

function dispose(root:T.Object3D) {
    root.removeFromParent();
    const materials=new Set<T.Material>(),textures=new Set<T.Texture>();
    const geometries=new Set<T.BufferGeometry>();
    root.traverse((mesh:T.Object3D)=>{
        if(!(mesh instanceof T.Mesh))return;
        geometries.add(mesh.geometry);
        for(const m of [mesh.material].flat())materials.add(m);
    });
    for(const g of geometries)g.dispose();
    for(const m of materials){
        for(const t of Object.values(m) as T.Texture[])if(t?.isTexture)textures.add(t);
        for(const t of [m.userData.woodGrainMap,m.userData.woodSurfaceMap])if(t?.isTexture)textures.add(t);
        m.dispose();
    }
    for(const t of textures){
        t.dispose();
        if(typeof ImageBitmap!=='undefined' && t.image instanceof ImageBitmap)t.image.close();
    }
}

function cars(root:T.Group,detail:boolean){
    const engine=root.getObjectByName('Engine'),coach=root.getObjectByName('Coach');
    const left=root.getObjectByName('DoorNegX'),right=root.getObjectByName('DoorPosX');
    if(!engine||!coach||(detail&&(!left||!right)))throw Error('列车节点不完整');
    const tail=coach.clone();tail.name='Tail';root.add(tail);
    const passage=makeGangway();root.add(passage.mesh);
    engine.matrixAutoUpdate=coach.matrixAutoUpdate=tail.matrixAutoUpdate=false;
    const boarding=detail?makeBoarding():null;
    if(boarding)root.add(boarding.root);
    const seen=new Set<T.Material>();
    root.traverse((o:T.Object3D)=>{
        if(!(o instanceof T.Mesh))return;
        for(const m of [o.material].flat()){
            if(seen.has(m))continue;
            seen.add(m);
            if(m.transparent){m.depthWrite=false;continue;}
            // 烘焙底色保留少量车内灯光，夜间不另加动态点光源。
            if(m instanceof T.MeshStandardMaterial && m.map){
                m.emissiveMap=m.map;m.emissive.set(0xfff1e3);
                m.emissiveIntensity=/Headlight/.test(m.name)?2.1:/Cabin|Props|Trim/.test(m.name)?.46:.22;
            }
        }
    });
    let lastD=NaN,lastX=NaN,lastZ=NaN;
    return {root,update(r:Trip,show:boolean){
        root.visible=show;if(!show)return;
        if(lastD!==r.distance||lastX!==r.threshold.x||lastZ!==r.threshold.z){
            lastD=r.distance;lastX=r.threshold.x;lastZ=r.threshold.z;
            engine.matrix.copy(r.engine);coach.matrix.copy(r.coach);tail.matrix.copy(r.tail);
            coach.matrixWorldNeedsUpdate=engine.matrixWorldNeedsUpdate=tail.matrixWorldNeedsUpdate=true;
            passage.update(r);
        }
        if(boarding&&left&&right)boarding.update(r,left,right);
    }};
}

function mount(scene:T.Scene,canvas:HTMLCanvasElement,renderer:Parameters<typeof mountMoonFlight>[1]) {
    const flight=mountMoonFlight(scene,renderer,canvas);
    const line=buildViaduct(),r=createTrip(line.userData.piers),loader=new GLTFLoader();
    const landmarks=buildLandmarks();
    line.add(landmarks);
    line.userData.solidColliders.push(...landmarks.userData.solidColliders);
    const updateRailView=createRailView(line);
    scene.add(line);
    const ui=useRailPanel,game=useGameStore,quest=useGameStore2;
    const models: Array<ReturnType<typeof cars>|undefined>=[];
    const loading=[false,false],failed=[false,false];
    let disposed=false,owner:T.Group|null=null,cameraMode=CameraMode.Follow;
    let boatView:ReturnType<typeof createRailView>|undefined;
    loader.loadAsync('/rail/moon-boat.glb').then(({scene:asset}:{scene:T.Group})=>{
        if(disposed){dispose(asset);return;}
        try {
            const boat=mountMoonBoat(asset,line.userData.solidColliders);
            boatView=createRailView(boat);
            landmarks.add(boat);
            flight.attach(boat);
        }catch(error){dispose(asset);throw error;}
    }).catch((error:unknown)=>console.warn('弯月舟加载失败',error));
    let dist=36,yaw=0,pitch=0,view:View='cabin',inside:View='cabin';
    let insideYaw=0,insidePitch=0;
    let drag=-1,px=0,py=0,board=false,call=false,wasRiding=false;
    let fade:'cover'|'refresh'|'reveal'|null=null,elapsed=0;
    let requested:typeof stops[number]|undefined;
    const pin=new T.Vector3();
    let showDetail=false,detailIdle=0;
    function load(detail:boolean){
        const i=Number(detail);
        if(loading[i]||models[i]||failed[i])return;
        loading[i]=true;
        loader.loadAsync(detail?'/rail/train.glb':'/rail/train-far.glb').then(({scene:root}:{scene:T.Group})=>{
            if(disposed){dispose(root);return;}
            try {models[i]=cars(root,detail);root.visible=false;scene.add(root);}
            catch(error){dispose(root);throw error;}
        }).catch((err:unknown)=>{failed[i]=true;console.warn('观光列车加载失败',err);}).finally(()=>{loading[i]=false;});
    }
    function setView(value:View){
        if(value==='outside'){insideYaw=yaw;insidePitch=pitch;}
        const back=view==='outside'&&value===inside;
        view=value;if(value!=='outside')inside=value;
        yaw=back?insideYaw:0;pitch=back?insidePitch:0;dist=36;
    }
    function modal(){
        const q=quest.getState(),s=game.getState();
        return !s.isControlEnabled||q.writingIndex>=0||q.albumOpen||q.photo||q.dialog||q.fade||s.pointerHolds.some(h=>h!=='rail');
    }
    function action(key:RailAction){
        const s=game.getState(),p=s.characterRef?.current;
        if(!p||moon.active||modal()||fade)return;
        if(!r.player){
            const m=p.userData.locomotion;
            if(!m?.canInteract||!m.contact||m.pendingTeleport||interactState.id)return;
            if(key==='call' && call && railCurtain.current){
                requested=bellAt(p.position.x,p.position.z);
                if(!requested)return;
                fade='cover';elapsed=0;s.holdPointer('rail-fade');ui.setState({fading:true});
                failed[1]=false;load(true);
            } else if(key==='board' && board && r.board(p)){
                clearNearest();cameraMode=s.cameraMode;s.setCameraMode(CameraMode.Follow);
                s.holdPointer('rail');setView('cabin');wasRiding=true;
            }
            return;
        }
        if(!r.menu)return;
        switch(key){
            case 'drive': {
                const notice=r.stopNotice();
                if(notice)quest.getState().showToast(notice,'每站都会停靠，等你按 G 再发车');
                else r.start();
                break;
            }
            case 'sit':if(r.interactSeat()&&view!=='outside')setView('cabin');break;
            case 'rise':if(r.seated){r.rise();if(view!=='outside')setView('cabin');}break;
            case 'window':setView(view==='window'?'cabin':'window');break;
            case 'outside':setView(view==='outside'?inside:'outside');break;
            case 'leave':if(r.leave())setView('cabin');break;
        }
    }
    const commands:Record<string,RailAction>={KeyG:'drive',KeyC:'outside',Space:'rise',KeyR:'window',KeyF:'sit',KeyX:'leave'};
    const keydown=(e:KeyboardEvent)=>{
        if(e.ctrlKey||e.altKey||e.metaKey||modal()||(e.target as HTMLElement)?.matches?.('input,textarea,[contenteditable=true]'))return;
        const key=r.player?commands[e.code]:e.code==='KeyF'&&!interactState.id?(board?'board':call?'call':null):null;
        if(!key)return;
        e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)action(key);
    };
    const wheel=(e:WheelEvent)=>{
        if(!r.menu||modal()||!e.deltaY||e.ctrlKey)return;
        e.stopImmediatePropagation();e.preventDefault();
        if(view==='outside'){
            dist=Math.min(62,dist+Math.sign(e.deltaY)*4);
            if(dist<34)setView(inside);
        }else if(e.deltaY>0)setView('outside');
        else if(view==='cabin')setView('window');
    };
    const down=(e:PointerEvent)=>{
        if(!r.menu||modal()||e.button!==0)return;
        drag=e.pointerId;px=e.clientX;py=e.clientY;canvas.setPointerCapture(drag);
    };
    const move=(e:PointerEvent)=>{
        if(drag!==e.pointerId||!r.menu)return;
        yaw+=(e.clientX-px)*.006;pitch=T.MathUtils.clamp(pitch+(e.clientY-py)*.005,-.58,.80);
        px=e.clientX;py=e.clientY;
    };
    const up=()=>{drag=-1;};
    window.addEventListener('keydown',keydown,true);
    canvas.addEventListener('wheel',wheel,{capture:true,passive:false});
    canvas.addEventListener('pointerdown',down);canvas.addEventListener('pointermove',move);
    canvas.addEventListener('lostpointercapture',up);
    const localP=new T.Vector3(),localInv=new T.Matrix4();
    function collide(p:T.Vector3,preX:number,preZ:number){
        r.collide(p);
        pushRailStructures(p,line.position,line.userData.solidColliders,preX,preZ);
        let floor=boatView?skiffFloor(p.x-line.position.x,p.z-line.position.z):-Infinity;
        // 任务3：落地后的升降托盘是实体踏板（顶面比石砖高一个托盘厚度）。
        // 从升降梯下来的一刻人物正站在托盘上，必须把托盘顶面算作落脚面，否则会陷进托盘 0.196m。
        if(r.door>.5){
            localP.copy(p).applyMatrix4(localInv.copy(r.coach).invert());
            if(Math.abs(localP.x-r.side*LIFT_X)<=.73 && Math.abs(localP.z-DOOR_Z)<=.575)
                floor=Math.max(floor,r.threshold.y-r.liftDrop*(1-r.lift));
        }
        return floor;
    }
    function nearestBell(bell:T.Vector3){
        if(!owner)return pin.copy(bell);
        const {x,z}=owner.position;
        return pin.set(x-tdiff(x,bell.x),bell.y,z-tdiffZ(z,bell.z));
    }
    // 按键可落在两次渲染之间；脚底与座位必须从同一个模拟时刻采样。
    const probe=()=>({...ui.getState(),action:undefined,seat:r.seated,transfer:r.transfer,lift:r.lift,v:r.v,d:r.travel,door:r.door,exit:r.canLeave,
        x:r.x,z:r.z,y:r.player?.position.y,floor:r.player?.userData.locomotion?.groundY,detail:showDetail,
        train:r.coach.elements.slice(12,15),threshold:r.threshold.toArray(),distance:dist,
        bells:stops.map(({name,bell})=>{const p=nearestBell(bell);return [name,p.x,p.z];})});
    const w=window as unknown as {__rail?:typeof probe};w.__rail=probe;
    ui.setState({action});
    return {
        tick(dt:number){
            const s=game.getState(),p=s.characterRef?.current;
            if(!p||!s.isGameStarted)return;
            if(owner!==p){if(owner)delete owner.userData.railCollide;owner=p;p.userData.railCollide=collide;}
            const {x,z}=p.position;
            r.align(x,z);
            if(fade){
                elapsed+=Math.min(dt,.1);
                const curtain=railCurtain.current;
                const opacity=curtain?Number(getComputedStyle(curtain).opacity):0;
                if(fade==='cover'){
                    if(failed[1]||elapsed>12||!curtain){
                        fade='reveal';ui.setState({fading:false});
                        quest.getState().showToast('列车未能到站','请在站铃旁按 F 重试');
                    }else if(opacity===1 && models[1]){
                        const m=p.userData.locomotion;
                        if(m?.canInteract&&m.contact&&!m.pendingTeleport&&requested===bellAt(x,z))r.summon(x,z);
                        // 本帧末更新新车体和车门。再让全黑遮罩覆盖一次完整渲染才淡回。
                        fade='refresh';elapsed=0;
                    }
                }else if(fade==='refresh'&&elapsed>=.25){
                    fade='reveal';ui.setState({fading:false});
                }else if(fade==='reveal'&&opacity===0){
                    fade=null;requested=undefined;s.releasePointer('rail-fade');
                }
            }
            if(r.player){
                const f=input.getAxis('vertical')||Number(input.isPressed('MoveForward'))-Number(input.isPressed('MoveBackward'));
                const l=-input.getAxis('horizontal')||Number(input.isPressed('RotateLeft'))-Number(input.isPressed('RotateRight'));
                r.step(dt,f,l);
            }
            if(!r.player&&wasRiding){
                wasRiding=false;s.releasePointer('rail');s.setCameraMode(cameraMode);
            }
            const bell=!r.player?bellAt(x,z):undefined;
            const dist2=(x-r.threshold.x)**2+(z-r.threshold.z)**2;
            const inRange=dist2<185**2;
            const detail=!!r.player||dist2<(showDetail?48:40)**2;
            if(detail||(inRange&&failed[0]))load(true);
            if(inRange&&!detail)load(false);
            showDetail=!!models[1]&&(detail||!models[0]);
            models[1]?.update(r,inRange&&showDetail);models[0]?.update(r,inRange&&!showDetail);
            if(models[1]){
                detailIdle=trainDetailIdle(detailIdle,dt,dist2,!!r.player||!!fade||showDetail||failed[0]);
                if(detailIdle>=5){
                    dispose(models[1].root);
                    models[1]=undefined;
                    detailIdle=0;
                }
            }
            const m=p.userData.locomotion;
            const unlocked=!!(!r.player&&!fade&&!modal()&&m?.canInteract&&m.contact&&!m.pendingTeleport);
            flight.tick(dt,p,unlocked);
            const free=unlocked&&!moon.active&&!interactState.id;
            board=!!(free&&models[1]&&r.closeToDoor(x,z));
            call=!!(free&&bell&&!board);
            const prev=ui.getState();
            const state={board,summon:call,riding:!!r.player,menu:r.menu,phase:r.phase,view,seat:r.seated,seatNear:r.seatNear,section:r.section,
                loading:call&&r.station===bell&&!!loading[1],failed:call&&failed[1],speed:Math.round(r.v*3.6),at:r.at,next:r.next,braking:r.braking,
                platform:bell?.name??''};
            for(const k of Object.keys(state) as (keyof typeof state)[])if(prev[k]!==state[k]){ui.setState(state);break;}
        },
        camera(c:T.Camera){
            if(r.player)coachCamera(c,r,view,yaw,pitch,dist);
            flight.camera(c);
            updateRailView(c.position.x,c.position.z);
            if(!moon.active)boatView?.(c.position.x,c.position.z);
            else return;
            if(r.player)return;
            const marker=stationMarker.current;
            if(!marker||!owner)return;
            let closest:typeof stops[number]|undefined,meters=100;
            for(const stop of stops){
                const d=nearestBell(stop.bell).setY(owner.position.y).distanceTo(owner.position);
                if(d<meters){meters=d;closest=stop;}
            }
            if(closest && meters>3 && !fade&&!modal()){
                nearestBell(closest.bell);
                pin.y+=meters>22?9:2;
                pin.project(c);
                if(Math.abs(pin.x)<.87&&Math.abs(pin.y)<.83&&pin.z>0&&pin.z<1){
                    const text=`${closest.name}站 · ${Math.round(meters)} m`;
                    if(marker.textContent!==text)marker.textContent=text;
                    const x=(pin.x+1)*.5*canvas.clientWidth,y=(1-pin.y)*.5*canvas.clientHeight;
                    marker.style.transform=`translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%,-100%)`;
                    marker.hidden=false;return;
                }
            }
            marker.hidden=true;
        },
        dispose(){
            disposed=true;delete w.__rail;window.removeEventListener('keydown',keydown,true);
            canvas.removeEventListener('wheel',wheel,true);canvas.removeEventListener('pointerdown',down);
            canvas.removeEventListener('pointermove',move);canvas.removeEventListener('lostpointercapture',up);
            if(owner)delete owner.userData.railCollide;
            if(r.player){r.release();game.getState().setCameraMode(cameraMode);}
            game.getState().releasePointer('rail');game.getState().releasePointer('rail-fade');ui.setState(ui.getInitialState(),true);
            flight.dispose();dispose(line);for(const m of models)if(m)dispose(m.root);
        },
    };
}

export function RailScene(){
    const {scene,gl}=useThree(),live=useRef<ReturnType<typeof mount>|null>(null);
    useEffect(()=>{const app=mount(scene,gl.domElement,gl as unknown as Parameters<typeof mountMoonFlight>[1]);live.current=app;return ()=>{live.current=null;app.dispose();};},[scene,gl]);
    useFrame((_,dt)=>live.current?.tick(dt),-2);
    // 在 drei 的 -1 相机更新后、草地剔除与后处理之前接管。
    useFrame(({camera})=>live.current?.camera(camera),-.5);
    return null;
}
