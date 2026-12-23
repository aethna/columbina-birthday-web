import { Matrix4, Quaternion, Vector3, MathUtils, type Group } from 'three/webgpu';
import { bellAt, COUPLING, pavingHeight, railLength, railPose, SCALE, stops } from './railway';
export { pavingHeight } from './railway';
import { worldHeightCPU } from '../worldRegions';
import { WORLD_SIZE, WORLD_DEPTH } from '../worldWrap';
import { markTeleport } from './locomotion';
import { pondDepthAt, waterYAt } from './waterState';

export const FLOOR=1.436, DOOR_Z=-4.89;
// 托盘半宽 0.73（coachView 的 1.46/2，单位同 coach 本地坐标）。站台外沿在站台本地 x=-6.6，
// 中心经 SCALE 缩放后托盘内沿必须正好贴住 -6.6，不能再插进石台（5.35 时会重叠 0.13 m）。
export const LIFT_X=5.445;
// 托盘厚度（本地）：落地时顶面要比石砖高出一个托盘厚度，避免托盘整体埋进地面石砖。
export const TRAY_THICKNESS=0.14;
const CROSS_SECONDS=2.12;
const ENGINE=COUPLING/SCALE, TAIL=-14.19;
export const gangways=[{from:TAIL+6.49,to:-6.49},{from:6.49,to:ENGINE-8.327}];
const seats=[{x:-1.011,z:-2.29,face:1},{x:.995,z:-2.26,face:1},
    {x:-1.01,z:-3.84,face:1},{x:.995,z:-3.73,face:1},
    {x:-1.01,z:-1.25,face:-1},{x:.995,z:-1.25,face:-1}];
const {clamp,smoothstep}=MathUtils;
const CRUISE=11.5, RAMP=5.5;
const up=new Vector3(0,1,0), scale=new Vector3(SCALE,SCALE,SCALE);
const ease=(t:number)=>smoothstep(t,0,1);
const integrated=(t:number)=>t*t*t*(1-t*.5); // ∫ smoothstep(0,1,t) dt
const wrap=(d:number)=>d-railLength*Math.floor(d/railLength);

type Pier={x:number;z:number;r:number};

// 只在按 F 的一刻规划地面通路。大多数入口可以直走，遇柱才构造局部可见图。
function approach(start:Vector3,end:Vector3,piers:Pier[],ox:number,oz:number){
    const nearby=piers.filter(p=>Math.hypot(p.x+ox-end.x,p.z+oz-end.z)<28);
    function clear(a:Vector3,b:Vector3){
        const dx=b.x-a.x,dz=b.z-a.z,d2=dx*dx+dz*dz;
        for(const p of nearby){
            const x=p.x+ox-a.x,z=p.z+oz-a.z;
            const u=d2?clamp((x*dx+z*dz)/d2,0,1):0;
            if((x-u*dx)**2+(z-u*dz)**2<(p.r+.25)**2)return false;
        }
        return true;
    }
    const points=[start,end];
    if(!clear(start,end))for(const p of nearby)for(let i=0;i<12;i++){
        const a=i*Math.PI/6;
        points.push(new Vector3(p.x+ox+Math.sin(a)*(p.r+.41),0,p.z+oz+Math.cos(a)*(p.r+.41)));
    }
    const cost=points.map(()=>Infinity),prev=points.map(()=>-1),done=new Set<number>();cost[0]=0;
    for(;;){
        let i=-1;
        for(let j=0;j<points.length;j++)if(!done.has(j)&&cost[j]<(i<0?Infinity:cost[i]))i=j;
        if(i<0)return null;
        if(i===1)break;
        done.add(i);
        for(let j=1;j<points.length;j++)if(!done.has(j)){
            const a=points[i],b=points[j],d=cost[i]+Math.hypot(a.x-b.x,a.z-b.z);
            if(d<cost[j]&&clear(a,b)){cost[j]=d;prev[j]=i;}
        }
    }
    function sample(out:Vector3,u:number){
        const s=u*cost[1];let i=1;
        while(prev[i]>0&&cost[prev[i]]>s)i=prev[i];
        const j=prev[i];
        out.lerpVectors(points[j],points[i],(s-cost[j])/Math.max(.00001,cost[i]-cost[j]));
        out.y=landingHeight(out.x,out.z);
    }
    return {sample,distance:cost[1]};
}
function landingHeight(x:number,z:number){
    const y=worldHeightCPU(x,z)+pavingHeight(x,z);
    return pondDepthAt(x,z)>.95?Math.max(y,waterYAt(x,z)-1.02):y;
}

export function createTrip(piers:Pier[]=[]){
    const tmp=new Vector3(),dir=new Vector3(),center=new Vector3(),q=new Quaternion(),basis=new Matrix4();
    const inverseCoach=new Matrix4(),inverseEngine=new Matrix4(),inverseTail=new Matrix4();
    const entry=new Vector3(),exit=new Vector3(),other=new Vector3(),axis=new Vector3();
    let approachAt:ReturnType<typeof approach>=null;
    let approachSeconds=0,liftSeconds=0;
    function landing(){
        exit.set(r.side*LIFT_X,FLOOR,DOOR_Z).applyMatrix4(r.coach);
        const top=exit.y;
        // 落地时托盘顶面 = 石砖顶面 + 托盘厚度（+4mm 离缝），托盘只“踩”在石台上，不与其共面。
        exit.y=landingHeight(exit.x,exit.z)+TRAY_THICKNESS*SCALE+.004;
        r.liftDrop=Math.max(0,top-exit.y);
        liftSeconds=1.05+r.liftDrop/14;
    }
    let ox=0,oz=0,wasVisible=true, clock=0, origin=0, ramp=0, duration=0, peak=0, target=0;
    function setCar(matrix:Matrix4,inverse:Matrix4,d:number,axle:number) {
        railPose(d,center,dir,axle*SCALE);
        center.x+=ox;center.z+=oz;
        q.setFromRotationMatrix(basis.lookAt(dir,tmp.set(0,0,0),up));
        matrix.compose(center,q,scale);inverse.copy(matrix).invert();
    }
    function positionCars() {
        setCar(r.coach,inverseCoach,r.distance,4);
        setCar(r.tail,inverseTail,r.distance+TAIL*SCALE,4);
        setCar(r.engine,inverseEngine,r.distance+COUPLING,5.6);
        r.threshold.set(-3.23,FLOOR,DOOR_Z).applyMatrix4(r.coach);
        if(r.v===0)landing();
    }
    // 纵向坐标连续。镜头、碰撞地板和风挡网格共用同一映射，包括坡道及弯道接头。
    function deck(out:Vector3,x:number,y:number,z:number){
        const rear=gangways[0],front=gangways[1];
        if(z<=rear.from)return out.set(x,FLOOR+y,z-TAIL).applyMatrix4(r.tail);
        if(z<rear.to)return out.set(x,FLOOR+y,rear.from-TAIL).applyMatrix4(r.tail)
            .lerp(other.set(x,FLOOR+y,rear.to).applyMatrix4(r.coach),(z-rear.from)/(rear.to-rear.from));
        if(z<=front.from)return out.set(x,FLOOR+y,z).applyMatrix4(r.coach);
        if(z<front.to)return out.set(x,FLOOR+y,front.from).applyMatrix4(r.coach)
            .lerp(other.set(x,1.448+y,front.to-ENGINE).applyMatrix4(r.engine),(z-front.from)/(front.to-front.from));
        return out.set(x,1.448+y+.592*clamp((z-ENGINE)/2.8,0,1),z-ENGINE).applyMatrix4(r.engine);
    }
    function closestSeat(){
        const z=r.z< -7?r.z-TAIL:r.z;
        let found:typeof seats[number]|undefined,score=2.35;
        for(const seat of seats){
            const d=(seat.x-r.x)**2+(seat.z-z)**2;
            if(d<score){score=d;found=seat;}
        }
        return found;
    }
    function sit(seat:typeof seats[number]){
        r.seated=Math.sign(seat.x);r.walk=0;r.face=seat.face;r.yaw=r.face>0?0:Math.PI;
        r.x=seat.x;r.z=(r.z< -7?TAIL:0)+seat.z+r.face*.04/SCALE;
        passenger();
    }
    function passenger() {
        const g=r.player;
        if(!g)return;
        const crossing=r.phase==='enter'||r.phase==='exit';
        let yaw=r.yaw;
        if(crossing){
            // 同一时钟反向下车。升降高度沿世界 Y，斜坡站台不能沿倾斜的局部 Y 滑移。
            const enter=r.phase==='enter',t=enter?clock-approachSeconds:CROSS_SECONDS+liftSeconds-clock;
            const across=clamp((t-liftSeconds)/CROSS_SECONDS,0,1);
            r.lift=ease(t/liftSeconds);
            r.transfer=t<0?'approach':t<liftSeconds?'lift':'walk';
            r.x=r.side*LIFT_X*(1-across);r.z=DOOR_Z;
            g.position.set(r.x,FLOOR,r.z).applyMatrix4(r.coach);
            g.position.y-=r.liftDrop*(1-r.lift);
            yaw=(enter?-r.side:r.side)*Math.PI/2;
            if(t<0&&approachAt){
                const u=clock/approachSeconds;
                approachAt.sample(g.position,u);
                // 走到托盘前最后一段平滑抬到托盘顶面（否则跨上托盘会瞬跳一个托盘厚度）。
                if(u>.86) g.position.y+=(exit.y-landingHeight(exit.x,exit.z))*Math.min(1,(u-.86)/.14);
                approachAt.sample(tmp,Math.min(1,u+.01));
                tmp.sub(g.position).transformDirection(inverseCoach);
                yaw=Math.atan2(tmp.x,tmp.z);
                r.walk=approachAt.distance/approachSeconds;
            }else r.walk=across>0?LIFT_X*SCALE/CROSS_SECONDS:0;
        } else {
            // 车厢局部坐标才是约束空间。列车在坡上、转弯或跨水时也不再读月球高度。
            deck(g.position,r.x,r.seated ? 1.670-FLOOR-r.hipHeight/SCALE : 0,r.z);
        }
        deck(axis,0,0,r.z+.15).sub(deck(tmp,0,0,r.z-.15));
        q.setFromRotationMatrix(basis.lookAt(axis,tmp.set(0,0,0),up));
        g.quaternion.copy(q).multiply(r.facing.setFromAxisAngle(up,yaw));
        const m=g.userData.locomotion;
        if(m){m.canInteract=false;m.y=g.position.y;m.groundY=crossing?g.position.y:deck(tmp,r.x,0,r.z).y;m.speed=r.walk;}
    }
    function beginRun() {
        const station=r.station!;
        const next=stops[(stops.indexOf(station)+1)%stops.length];
        const length=next.d>station.d?next.d-station.d:railLength-station.d;
        r.next=next.name;
        target=r.distance+length;origin=r.distance;clock=0;
        // 短距离重新起步时降低峰速；两段 S 形速度曲线的总面积恰好 peak*ramp。
        ramp=Math.min(RAMP,Math.sqrt(length*RAMP/CRUISE));
        peak=CRUISE*ramp/RAMP;duration=length/peak+ramp;
        r.phase='run';
    }
    function stop() {
        r.v=0;r.distance=target;r.phase='opening';clock=0;
        r.side=-1;
    }
    function run() {
        if(clock>=duration){stop();return;}
        if(clock<ramp) {
            const t=clock/ramp;
            r.v=peak*ease(t);r.distance=origin+peak*ramp*integrated(t);
        } else if(clock>duration-ramp) {
            const t=(duration-clock)/ramp;
            r.v=peak*ease(t);r.distance=target-peak*ramp*integrated(t);
        } else {
            r.v=peak;r.distance=origin+peak*(clock-ramp*.5);
        }
    }
    function slide(p:Vector3,frame:Matrix4,inv:Matrix4,width:number,length:number,roof:number){
        tmp.copy(p).applyMatrix4(inv);
        if(tmp.y< -1.17 || tmp.y>roof || Math.abs(tmp.x)>=width || Math.abs(tmp.z)>=length)return;
        // 以车体为定向包围盒，沿穿入较浅的轴推出，地面玩家仍能从桥下通过。
        if(width-Math.abs(tmp.x)<length-Math.abs(tmp.z)) tmp.x=tmp.x<0?-width:width;
        else tmp.z=tmp.z<0?-length:length;
        tmp.applyMatrix4(frame);p.x=tmp.x;p.z=tmp.z;
    }
    const r={
        phase:'open' as 'open'|'enter'|'closing'|'ready'|'run'|'opening'|'return'|'exit',
        distance:0, v:0, door:1, next:stops[1].name, x:0, z:DOOR_Z, yaw:0, walk:0,
        transfer:'idle' as 'idle'|'approach'|'lift'|'walk',lift:0,liftDrop:0,
        seated:0, side:-1, hipHeight:.806, player:null as Group|null, menu:false,
        coach:new Matrix4(),engine:new Matrix4(),tail:new Matrix4(),threshold:new Vector3(),facing:new Quaternion(),deck,face:1,
        get section(){return this.z< -7?'二号车厢':this.z>7?'驾驶室':'一号车厢';},
        get seatNear(){return this.menu&&!this.seated?Math.sign(closestSeat()?.x??0):0;},
        get station(){
            if(this.phase==='run'||this.v!==0)return undefined;
            const d=wrap(this.distance);
            return stops.find(s=>Math.abs(d-s.d)<.002 || (s.d===0 && railLength-d<.002));
        },
        get at(){return this.station?.name??'';},
        get braking(){return this.phase==='run'&&clock>=duration-ramp;},
        get inDoor(){return this.phase==='enter'||this.phase==='exit';},
        get travel(){return wrap(this.distance);},
        get canLeave(){return !!this.player && this.phase==='open' && this.door===1 && !!this.station;},
        align(x:number,z:number){
            if(this.player)return;
            // 停靠时只保留离玩家最近的一列；载客后锁定这份，不能随相机换轨。
            const a=WORLD_SIZE*Math.round((x-this.threshold.x+ox)/WORLD_SIZE);
            const b=WORLD_DEPTH*Math.round((z-this.threshold.z+oz)/WORLD_DEPTH);
            if(ox!==a||oz!==b){ox=a;oz=b;positionCars();}
        },
        summon(x:number,z:number){
            if(this.player||this.v||this.phase!=='open')return false;
            const station=bellAt(x,z);
            if(!station)return false;
            // 只取整张地图的周期偏移，不能把玩家相对铃的站位加给列车。
            ox=WORLD_SIZE*Math.round((x-station.bell.x)/WORLD_SIZE);
            oz=WORLD_DEPTH*Math.round((z-station.bell.z)/WORLD_DEPTH);
            this.distance=station.d;this.door=1;this.lift=0;this.side=-1;
            this.next=stops[(stops.indexOf(station)+1)%stops.length].name;
            positionCars();
            return true;
        },
        closeToDoor(x:number,z:number){
            if(this.phase!=='open'||this.door!==1||!this.station)return false;
            tmp.set(x,this.threshold.y,z).applyMatrix4(inverseCoach);
            // 地面入口与托盘在负 X 侧，不能从正对面、铁轨正下方或车厢两端隔空登车。
            const u=tmp.x*SCALE,v=tmp.z*SCALE;
            return u>=-9.55 && u<=-3.55 && v>=-10.1 && v<=-2.75;
        },
        board(g:Group){
            const m=g.userData.locomotion;
            if(this.player||!m?.canInteract||!m.contact||m.pendingTeleport||!this.closeToDoor(g.position.x,g.position.z))return false;
            entry.copy(g.position);
            landing();
            approachAt=approach(entry,exit,piers,ox,oz);
            if(!approachAt)return false;
            approachSeconds=approachAt.distance/4.25;
            this.player=g;wasVisible=g.visible;
            Object.assign(m,{mode:'ground',contact:true,swimWeight:0,airWeight:0,glideWeight:0,glideTime:0,landingTime:-1,glideOn:false,depth:0,teleport:false,vy:0});
            g.userData.riding=this;g.userData.locomotion.canInteract=false;
            this.phase='enter';this.menu=false;this.seated=0;this.yaw=0;this.walk=0;clock=0;
            passenger();return true;
        },
        start(){
            if(!this.player||!this.menu||!this.station)return false;
            if(this.phase==='ready')beginRun();
            else if(this.canLeave){this.phase='closing';clock=0;}
            else return false;
            return true;
        },
        stopNotice(){
            return this.phase==='run'?`下一站「${this.next}」自动停车`:null;
        },
        interactSeat(){
            if(!this.seatNear)return false;
            sit(closestSeat()!);return true;
        },
        rise(){
            if(!this.seated||!this.menu)return;
            this.seated=0;this.walk=0;this.yaw=0;this.face=1;this.x=0;passenger();
        },
        leave(){
            if(!this.player||this.seated||!this.menu||!this.station)return false;
            if(this.phase==='ready'){this.phase='opening';clock=0;return true;}
            if(!this.canLeave)return false;
            this.menu=false;this.phase='return';clock=0;
            landing();
            passenger();return true;
        },
        release(){
            const g=this.player;if(!g)return;
            if(this.phase==='exit'){
                const normal=new Vector3(this.side,0,0).transformDirection(this.coach);
                g.userData.railExitView=normal.multiplyScalar(4.2).setY(2.7);
            }
            g.visible=wasVisible;delete g.userData.riding;
            tmp.set(0,0,1).applyQuaternion(g.quaternion);g.rotation.set(0,Math.atan2(tmp.x,tmp.z),0);
            markTeleport(g.userData.locomotion);
            this.transfer='idle';this.lift=0;
            this.player=null;this.seated=0;this.menu=false;this.door=1;this.v=0;this.phase='open';
        },
        collide(p:Vector3){
            if(this.player)return;
            slide(p,this.coach,inverseCoach,1.78,6.83,4.78);
            slide(p,this.tail,inverseTail,1.78,6.83,4.78);
            slide(p,this.engine,inverseEngine,2.31,8.67,5.54);
        },
        step(dt:number,forward=0,strafe=0){
            if(!this.player)return;
            dt=clamp(dt,0,.1);clock+=dt;
            switch(this.phase){
                case 'enter':if(clock>=approachSeconds+liftSeconds+CROSS_SECONDS){
                    approachAt=null;this.x=0;this.lift=1;this.transfer='idle';this.phase='closing';clock=0;
                }break;
                case 'closing':
                    this.door=1-ease(clock/.72);
                    if(!this.door){if(this.menu) beginRun();else {this.menu=true;this.phase='ready';}}break;
                case 'run':run();positionCars();break;
                case 'opening':this.door=ease(clock/.72);if(this.door===1){this.phase='open';this.menu=true;}break;
                case 'return':{
                    const step=dt*2.35,dx=clamp(-this.x,-step,step);
                    const dz=dx?0:clamp(DOOR_Z-this.z,-step,step);
                    this.x+=dx;this.z+=dz;this.yaw=Math.atan2(dx,dz);this.walk=2.35*SCALE;
                    if(!dx&&!dz){this.phase='exit';clock=0;this.walk=0;}
                    passenger();return;
                }
                case 'exit':if(clock>=CROSS_SECONDS+liftSeconds){this.player.position.copy(exit);this.release();return;}break;
            }
            this.walk=0;
            if(this.menu&&!this.seated){
                const z0=this.z,x0=this.x,amount=dt*1.65/Math.max(1,Math.hypot(forward,strafe));
                this.z=clamp(z0+forward*amount,TAIL-6.19,ENGINE+3.60);
                // 背靠背座椅与矮桌夹着过道。门口和前部的空地可横移到窗前，不能穿座位或门板。
                const local=this.z< -7?this.z-TAIL:this.z;
                const lobby=local< -4.46 && local> -5.16;
                const narrow=Math.abs(local)>5.16;
                const radius=narrow?.23:.30;
                const min=lobby?-1:-radius,max=lobby||(local>.18 && local<4.69)?1:radius;
                // 离开门厅前必须先退回过道，不横穿椅背或瞬间挤进窄门。
                if((x0<min || x0>max) && forward)this.z=z0;
                this.x=clamp(x0+strafe*amount,Math.min(min,x0),Math.max(max,x0));
                const dx=this.x-x0,dz=this.z-z0;
                if(Math.abs(dx)+Math.abs(dz)>.0001){this.walk=Math.hypot(dx,dz)*SCALE/dt;this.yaw=Math.atan2(dx,dz);}
            }
            passenger();
        },
    };
    positionCars();return r;
}
export type Trip=ReturnType<typeof createTrip>;
