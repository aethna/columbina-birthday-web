import { tdiff, wrapZ, WORLD_SIZE } from '../worldWrap';
import { hash01, worldHeightCPU } from '../worldRegions';
import { southWeight } from './south';
import { rangeAt } from './ranges';
import { skiff } from './moonSites';
import { NPC_STAND_XZ, POINT_SPOTS, pointXZ } from '../game/layout';

const phase=2*Math.PI/WORLD_SIZE;
export const FLOWER_STEP=.4;
type Blossom={x:number;y:number;z:number;scale:number;yaw:number};
const spots=[...Object.values(NPC_STAND_XZ),...Object.keys(POINT_SPOTS).flatMap(pointXZ)];

// 全坡连续的弯曲花带。两种尺度的曲线错开，时而并流、时而散开；
// 用较慢的包络让花带断续，边缘概率渐稀，不是每个地格各画一个椭圆。
function cover(x:number,z:number) {
    const a=x*phase;
    const bend=5*Math.sin(17*a+z*.065)+2.2*Math.cos(39*a-z*.09)+.55*Math.sin(97*a+z*.54);
    const main=Math.sin((z+bend)*.32+4*a);
    const branch=Math.cos(.24*z-16*a+1.7*Math.sin(11*a+.12*z));
    const mass=.5+.28*Math.cos(23*a+.16*z)+.22*Math.sin(9*a-.33*z);
    const ribbon=Math.max(main,branch*.86);
    return Math.max(0,Math.min(1,(ribbon+.82*mass-1.02)*3.3));
}

export function flowersInTile(i:number,j:number) {
    const left=tdiff(i*32,0),top=wrapZ(j*32);
    const flowers:Blossom[]=[];
    if(top<32||top>=160)return flowers;
    // 按块先筛一次。绕开人脚和蘑菇；边缘随机多留半米，避免整齐的圆洞。
    const gaps=spots.filter(([x,z])=>Math.abs(tdiff(x,left+16))<18 && Math.abs(z-top-16)<18);
    const side=32/FLOWER_STEP;
    const nearBoat=Math.abs(left+16-skiff.x)<21 && Math.abs(top+16-skiff.z)<20;
    for(let u=0;u<side;u++)for(let v=0;v<side;v++){
        const id=(u*side+v)*3;
        const x=left+(u+.09+.82*hash01(left,top,id))*FLOWER_STEP;
        const z=top+(v+.09+.82*hash01(left,top,id+1))*FLOWER_STEP;
        let wreath=false;
        if(nearBoat){
            // 仍每格一根，不挤占南坡实例池。椭圆随船身，内外缘各有少量起伏。
            const d=Math.hypot((x-skiff.x)/3.26,(z-skiff.z)/2.10);
            if(d<.74)continue;
            wreath=d<1.18+.15*hash01(left,top,id+2);
        }
        if(southWeight(x,z)<.72||(!wreath && hash01(left,top,id+2)>=cover(x,z)))continue;
        if(rangeAt(x,z,1)>60||rangeAt(x,z,3)>8)continue;
        if(gaps.some(([px,pz])=>tdiff(x,px)**2+(z-pz)**2<(1.5+.5*hash01(x,z,11))**2))continue;
        // 同一株月坑花抬高到长草冠层，仍以根部贴坡，保留高矮变化。
        flowers.push({x:x+(i*32-left),y:worldHeightCPU(x,z),z:z+(j*32-top),
            scale:1.72+hash01(x,z,7)*.96,yaw:Math.PI*2*hash01(x,z,10)});
    }
    return flowers;
}
