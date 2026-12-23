import { BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, Group, MathUtils, Mesh, MeshBasicMaterial, Vector3, type Camera, type Object3D } from 'three/webgpu';
import { DOOR_Z, FLOOR, gangways, LIFT_X, type Trip } from '../../core/world/trip';
import { Facets } from './sceneryMesh';
import { railPoint, railPose, SCALE } from '../../core/world/railway';

export type View='cabin'|'window'|'outside';
const eye=new Vector3(),focus=new Vector3(),track=new Vector3(),heading=new Vector3();
export function makeGangway(){
    // 车体共用一套贴图。两段软风挡和末节封板合为一个网格，只更新位置。
    const vertices:number[][]=[],colors:number[]=[],indices:number[]=[];
    function quad(c:number,...points:number[][]){
        const k=vertices.length;
        indices.push(k,k+1,k+2,k,k+2,k+3);
        for(const point of points){vertices.push(point);colors.push(...new Color(c).toArray());}
    }
    for(const {from,to} of gangways){
        for(let i=0;i<8;i++){
            const a=from+(to-from)*i/8,b=from+(to-from)*(i+1)/8;
            quad(i%2?0x58464a:0x70585a,[-.51,.005,a],[.51,.005,a],[.51,.005,b],[-.51,.005,b]);
            quad(0x2b2530,[-.51,1.82,a],[.51,1.82,a],[.51,1.82,b],[-.51,1.82,b]);
            for(const s of [-1,1]){
                const x=s*.50;
                quad(i%2?0x302937:0x473c47,[x,0,a],[x,0,b],[x,1.82,b],[x,1.82,a]);
                quad(0xbe9564,[s*.48,.73,a],[s*.48,.73,b],[s*.48,.765,b],[s*.48,.765,a]);
            }
        }
    }
    quad(0x593b39,[-.55,0,-20.72],[.55,0,-20.72],[.55,1.9,-20.72],[-.55,1.9,-20.72]);
    const g=new BufferGeometry(),pos=new Float32BufferAttribute(new Float32Array(vertices.length*3),3);
    g.setAttribute('position',pos.setUsage(DynamicDrawUsage));g.setAttribute('color',new Float32BufferAttribute(colors,3));g.setIndex(indices);
    const mesh=new Mesh(g,new MeshBasicMaterial({vertexColors:true,side:DoubleSide})),v=new Vector3();
    mesh.name='联通风挡';
    return {mesh,update(r:Trip){
        for(let j=0;j<vertices.length;j++){
            const [x,y,z]=vertices[j];r.deck(v,x,y,z);pos.setXYZ(j,v.x,v.y,v.z);
        }
        pos.needsUpdate=true;g.computeBoundingSphere();
    }};
}
export function moveDoors(open:number,left:Object3D,right:Object3D,bridge:Object3D,side=-1) {
    // 仅开启接客的一侧；另一侧始终闭合。先将门外送再平移，避开两侧扶手。
    const push=.28*MathUtils.smoothstep(open,0,.28), slide=.85*MathUtils.smoothstep(open,.28,1);
    left.position.set(side<0?-push:0,0,side<0?slide:0);right.position.set(side>0?push:0,0,side>0?slide:0);
    bridge.visible=open>.5;
    // 站台台面内沿在本地 x=2.621（世界 3.67）：接板最多伸到 3.66 m，留 1 cm 净空，避免与石台共面穿模。
    const width=(3.66/SCALE-1.35)*MathUtils.smoothstep(open,.5,1);
    bridge.scale.x=width;bridge.position.set(side*(1.35+width/2),FLOOR,DOOR_Z);
}

// 仅在站台伸出短接板，跨上石台后由托盘升降。
export function makeBoarding(){
    const root=new Group(),base=new Group(),mat=new MeshBasicMaterial({vertexColors:true});
    root.name='门侧升降台';base.matrixAutoUpdate=false;root.add(base);
    const brass=new Color(0xe0b272),blue=new Color(0x31476a),ink=new Color(0x172841),ice=new Color(0xa3e5ff);
    function box(batch:Facets,x:number,y:number,z:number,w:number,h:number,d:number,c:Color){
        const ring=(yy:number)=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>new Vector3(x+a*w/2,yy,z+b*d/2));
        const lo=ring(y-h),hi=ring(y);batch.sides(lo,hi,ink,c);batch.cap(hi,c);batch.cap(lo,ink,false);
    }
    const board=new Facets(),step=new Facets(),cord=new Facets();
    box(board,0,0,0,1,.105,.86,blue);box(step,0,0,0,1.46,.14,1.15,blue);
    for(const sign of [-1,1]){
        box(board,0,.006,sign*.397,1,.023,.05,brass);
        box(board,0,.008,sign*.336,1,.012,.012,ice);
        box(step,sign*.568,.005,0,.045,.028,1.13,brass);
        box(step,0,.008,sign*.53,1.22,.027,.06,brass);
        box(step,0,.68,sign*.54,1.17,.045,.048,brass);
        for(const a of [-1,1]){
            box(step,a*.51,.67,sign*.54,.043,.67,.044,blue);
            box(step,a*.51,.715,sign*.54,.062,.075,.065,ice);
        }
        box(cord,0,0,sign*.54,.029,1,.029,ice);
    }
    for(let i=-3;i<=3;i++)box(step,.13*i,.008,0,.025,.011,.78,i===0?ice:brass);
    const bridge=board.mesh('平层接板',mat),tray=step.mesh('升降踏板',mat),guides=cord.mesh('升降导光索',mat);
    base.add(bridge,tray,guides);
    const dummy=new Group(),vertical=new Vector3(),inverse=base.matrix.clone();
    return {root,update(r:Trip,left:Object3D=dummy,right:Object3D=dummy){
        moveDoors(r.station?r.door:0,left,right,bridge,r.side);
        root.visible=bridge.visible;
        if(!root.visible)return;
        base.matrix.copy(r.coach);base.matrixWorldNeedsUpdate=true;
        const extend=MathUtils.smoothstep(r.door,.5,1),x=r.side*LIFT_X;
        const drop=(1-r.lift)*r.liftDrop*extend/SCALE;
        vertical.set(0,-1,0).transformDirection(inverse.copy(r.coach).invert());
        tray.position.set(x,FLOOR,DOOR_Z).addScaledVector(vertical,drop);
        tray.scale.setScalar(extend);
        guides.visible=drop>.05;guides.position.set(x,FLOOR,DOOR_Z);
        guides.quaternion.setFromUnitVectors(down,vertical);guides.scale.y=drop;
    }};
}
const down=new Vector3(0,-1,0);

/** 仅使用同一台相机。镜头切换不插值穿过车皮；绕车/俯仰由乘客拖动。 */
export function coachCamera(camera:Camera,r:Trip,view:View,yaw:number,pitch:number,distance:number) {
    if(!r.player)return;
    const side=r.seated || 1;
    r.player.visible=view!=='window';
    if(r.inDoor){
        const t=MathUtils.clamp(Math.abs(r.x)/LIFT_X,0,1);
        eye.set(r.side*(6+t*3.4),3.33,DOOR_Z-3.65).applyMatrix4(r.coach);
        focus.copy(r.player.position);focus.y+=.92;
        track.set(r.x,FLOOR,DOOR_Z).applyMatrix4(r.coach);
        eye.add(r.player.position).sub(track);
    } else if(view==='outside') {
        // 轨道上方才是净空走廊。沿弧长后退，弯处不走切线闯入树林；拖动才绕车。
        const h=MathUtils.clamp(.39+pitch,.19,1.24), span=distance*Math.cos(h);
        const az=yaw+Math.asin(7.2/distance), behind=span*Math.cos(az);
        railPose(r.distance,track,heading,4*SCALE);
        focus.setFromMatrixPosition(r.coach).sub(track); // 当前周期副本
        railPoint(r.distance-behind,eye).add(focus);
        railPose(r.distance-behind,track,heading);
        const width=span*Math.sin(az);
        eye.x+=heading.z*width;eye.z-=heading.x*width;
        eye.y+=3.4+distance*Math.sin(h);
        focus.set(0,3.9,3.3).applyMatrix4(r.coach);
    } else if(view==='window' || !r.seated) {
        // 站立时在实际过道中行走；贴近端墙时回望，避免相机卡到隔板外。
        const rear=view==='cabin'&&r.z< -19.03;
        const base=view==='window' ? (r.seated?side*(r.face===1?.97:Math.PI-.97):0) : rear?Math.PI:0;
        const a=base+yaw;
        if(view==='window')eye.set(r.x,r.seated?2.30:2.46,r.z+.035);
        else eye.set(MathUtils.clamp(r.x*.6+.12,-.36,.36),2.66,rear?r.z+1.78:Math.max(-20.48,r.z-1.78));
        focus.set(eye.x+Math.sin(a),eye.y+Math.tan(pitch-(view==='window'?.08:.24)),eye.z+Math.cos(a));
    } else {
        eye.set(-side*.24,2.33,r.z+r.face*1.14);
        focus.set(side*1.04+Math.sin(yaw),2.075+Math.sin(pitch),r.z+.10);
    }
    if(!r.inDoor && view!=='outside') {
        r.deck(eye,eye.x,eye.y-FLOOR,eye.z);
        r.deck(focus,focus.x,focus.y-FLOOR,focus.z);
    }
    camera.position.copy(eye);camera.lookAt(focus);
    camera.updateMatrixWorld();
}
