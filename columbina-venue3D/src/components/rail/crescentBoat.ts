import { skiff } from '../../core/world/moonSites';
import { pushRailStructures, skiffDeck, skiffSection, structure, type RailStructureCollider } from './buildingCollision';

// 外挡只有几十个断面，不拿花朵或座面做整船凸包。+X 是平座端，-X 是高花拱。
export function boatCollider() {
    const rings=Array.from({length:49},(_,i)=>{
        const {x,bottom,top,width}=skiffSection(i/24-1);
        return [[0,0],[.45,.22],[.78,.55],[1,1],[-1,1],[-.78,.55],[-.45,.22]].map(([w,h])=>({
            x:skiff.x+x,y:skiff.y+bottom+(top-bottom)*h,z:skiff.z+width*w,
        }));
    });
    return structure('hull',skiff,rings);
}

let moonBoatHull:RailStructureCollider|undefined;

// 三月女神月台（visit）：月亮船停在 landing（yaw≡0，见 moonVoyage.yaw）。
// 人物点在月台坐标系里走，这里把它搬到船本体碰撞坐标系（skiff 处的同一条 hull），
// 推出船体后再搬回来 —— 与地面世界 boatCollider 共用同一套船体断面，不另写近似。
export function pushMoonBoat(p:{x:number;y:number;z:number}, center:{x:number;y:number;z:number}, yaw=0){
    if(!moonBoatHull)moonBoatHull=boatCollider();
    const c=Math.cos(yaw), s=Math.sin(yaw);
    const dx=p.x-center.x, dz=p.z-center.z;
    // 世界 → 船局部（three.js Y 轴旋转的逆）：R^T。
    const lx=dx*c-dz*s, lz=dx*s+dz*c;
    const q={x:skiff.x+lx,y:skiff.y+(p.y-center.y),z:skiff.z+lz};
    if(!pushRailStructures(q,{x:0,z:0},[moonBoatHull],q.x,q.z))return false;
    const rx=q.x-skiff.x, rz=q.z-skiff.z;
    p.x=center.x+rx*c+rz*s;
    p.z=center.z-rx*s+rz*c;
    p.y=center.y+(q.y-skiff.y);
    return true;
}

// The GLB has already been unwrapped into vertex paint. A separate UV channel is
// used solely for the walnut relief, never to multiply in the brown albedo.
type XYZ={count:number;getX(i:number):number;getY(i:number):number;getZ(i:number):number};
export function paintedWood(part:string,position:XYZ,color:XYZ){
    const n=position.count,finish=new Float32Array(n*4),uv=new Float32Array(n*2);
    for(let i=0;i<n;i++){
        const x=position.getX(i),y=position.getY(i),z=position.getZ(i);
        // GLB COLOR_0 uses normalized uint16; raw array values are not linear floats.
        const trim=part==='Hull' && (color.getX(i)>.47 || y>1.5);
        const zone=trim?0:part==='Seat'?3:part==='Lining'?2:1;
        finish[4*i]=trim?.62:0;
        finish[4*i+1]=trim?.52:.79;
        finish[4*i+2]=trim?0:.10;
        finish[4*i+3]=zone;
        uv[i*2]=(zone===3?z:x)*.58;
        uv[i*2+1]=(zone===3?x+y-skiffDeck.seat:zone===2?z:y+Math.abs(z)*.13)*.94;
    }
    return {finish,uv};
}
