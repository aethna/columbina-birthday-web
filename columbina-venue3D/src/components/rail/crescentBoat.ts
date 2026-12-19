import { skiff } from '../../core/world/moonSites';
import { skiffDeck, skiffSection, structure } from './buildingCollision';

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
