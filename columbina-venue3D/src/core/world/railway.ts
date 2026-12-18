import { CatmullRomCurve3, Vector3 } from 'three/webgpu';
import { QNUM } from '../utils/query';
import { courtStep } from './moonSites';
import { tdiff, tdiffZ, WORLD_DEPTH, WORLD_SIZE } from '../worldWrap';

export const RAIL_ON = QNUM('rail',1) !== 0;
export const SCALE = 1.4;
export const COUPLING = 15.74*SCALE;
export const BELL_RADIUS=1.8;

// 首站在出生镜头和书桌后方的草圈外；沿东侧绕开会场，再由东向西跨过月湖。
const path = new CatmullRomCurve3([
    [-47,6,52], [-20,6,68], [20,6,69], [57,7,51], [81,8,15], [94,10,-42],
    [123,13,-94], [146,16,-146], [135,17,-197], [94,15,-229], [48,13,-233],
    [0,12,-227], [-57,14,-236], [-110,15,-222], [-146,15,-183], [-153,14,-128],
    [-126,13,-81], [-94,10,-41], [-81,8,4], [-68,6,34],
].map(([x,y,z])=>new Vector3(x,y,z)), true);
path.arcLengthDivisions=4096;
export const railLength=path.getLength();

export function railPoint(distance:number, out:Vector3) {
    const u=distance/railLength;
    return path.getPointAt(u-Math.floor(u),out);
}

// 用前后转向架的弦作为车体朝向，而非把两节车刚性绑在一起。
const back=new Vector3();
export function railPose(distance:number, center:Vector3, forward:Vector3, axle=4) {
    railPoint(distance-axle,back);
    railPoint(distance+axle,forward);
    center.lerpVectors(back,forward,.5);
    forward.sub(back).normalize();
}

// 里程按客车中心。用与客车相同的轴距取朝向，铃在地面候车区，避开升降托盘和两根柱子。
export function stationBell(distance:number,out=new Vector3()){
    const forward=new Vector3();
    railPose(distance,out,forward,4*SCALE);
    const right=new Vector3(forward.z,0,-forward.x).normalize();
    return out.addScaledVector(right,-7.65).addScaledVector(forward,-4.7);
}
// 地面铺装的实际投影。站台坡度只缩短纵向投影；草根按同一矩形裁剪，不扩边。
export const TILE={x:-8.85,z:-10,cols:7,rows:9,width:.75,length:6.8/9,height:.1};
function pavingAt(d:number){
    const center=new Vector3(),f=new Vector3();
    railPose(d,center,f,4*SCALE);
    const right=new Vector3(f.z,0,-f.x).normalize(),along=new Vector3(f.x,0,f.z);
    const halfWidth=TILE.cols*TILE.width/2,length=TILE.rows*TILE.length/2;
    center.addScaledVector(right,TILE.x+halfWidth).addScaledVector(f,TILE.z+length)
        .addScaledVector(f.clone().cross(right),2.01);
    const halfLength=length*along.length();
    return {center,right,along:along.normalize(),halfWidth,halfLength};
}
export const stops = [
    {name:'霜月原',d:0}, {name:'残月峡',d:325}, {name:'花海湖',d:590}, {name:'琉璃谷',d:745},
].map(stop=>({...stop,bell:stationBell(stop.d),paving:pavingAt(stop.d)}));

export function bellAt(x:number,z:number){
    return stops.find(({bell})=>tdiff(x,bell.x)**2+tdiffZ(z,bell.z)**2<=BELL_RADIUS**2);
}

export function pavingHeight(x:number,z:number){
    if(RAIL_ON)for(const {paving:p} of stops){
        const dx=tdiff(x,p.center.x),dz=tdiffZ(z,p.center.z);
        if(Math.abs(dx*p.right.x+dz*p.right.z)<p.halfWidth && Math.abs(dx*p.along.x+dz*p.along.z)<p.halfLength)return TILE.height;
    }
    return RAIL_ON?courtStep(x,z):0;
}

// 先查 4 米折线的最近投影；不对每一帧做数百次样条求值。
const n=Math.ceil(railLength/4);
export const railSamples=path.getSpacedPoints(n);
export function nearestRail(x:number,z:number) {
    // 环线纵向跨度大于半个 Z 周期：最近的是哪一份，必须按小段而非全线中心判定。
    let d=0,dist2=Infinity,ox=0,oz=0;
    for(let i=0;i<n;i++) {
        const a=railSamples[i],b=railSamples[i+1],dx=b.x-a.x,dz=b.z-a.z;
        const sx=WORLD_SIZE*Math.round((x-a.x-dx*.5)/WORLD_SIZE);
        const sz=WORLD_DEPTH*Math.round((z-a.z-dz*.5)/WORLD_DEPTH);
        const px=x-sx-a.x,pz=z-sz-a.z;
        const u=Math.max(0,Math.min(1,(px*dx+pz*dz)/(dx*dx+dz*dz)));
        const r=(px-u*dx)**2+(pz-u*dz)**2;
        if(r<dist2){dist2=r;d=(i+u)*railLength/n;ox=sx;oz=sz;}
    }
    return { d, gap:Math.sqrt(dist2), ox, oz };
}
