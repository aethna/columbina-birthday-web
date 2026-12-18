import { WORLD_SIZE, WORLD_DEPTH } from '../worldWrap';
import { RAIL_ON, railLength, railPoint } from './railway';
import { Vector3 } from 'three/webgpu';
import { fillRockDetailAlpha } from '../textures/rockDetailPixels';
import { levelClearing, southLand, southWeight } from './south';

// 408 KiB 周期高度/分区图，地形、草、森林和地图共用。R=抬升(0.25m)，
// G=冷灰岩，B=蓝粉砂海，A=轨道净空。像素中心对应偶数米世界坐标。
export const SIDE=WORLD_SIZE/2;
export const ROWS=WORLD_DEPTH/2;
export const ranges=new Uint8Array(SIDE*ROWS*4);
// 预烘岩层：RGB 为顺坡明暗/岩沙色，A 复用为裂纹；近盘与远岸共享一张图。
export const minerals=new Uint8Array(ranges.length);
// Valley floors are mineral sand even where they have zero geometric elevation.
export const VALLEY_RELIEF = .72;
export function mountainRockTextureWeight(rock: number, sand: number, height: number): number {
    // Bilinear filtering sees fractional coverage from the next 2 m cell at
    // the edge of the lake. Fade the mask before it reaches the waterline.
    const coverage = clamp((rock + sand - .1) / .9);
    const t = clamp((height - 3) / 6);
    return coverage * (VALLEY_RELIEF + (1 - VALLEY_RELIEF) * t * t * (3 - 2 * t));
}
const peaks=[
    [206,-86,45,63,28], [213,-159,52,75,49], [182,-223,43,60,34],
    [133,-292,56,42,37], [51,-314,76,48,28], [-33,-302,69,48,24],
    [-140,-296,59,61,43], [-204,-238,49,68,30], [-211,-166,49,78,47],
    [-215,-81,62,66,31], [-154,-25,61,42,26], [90,-145,36,46,18],
    [-99,-131,33,43,20],
];
const clamp=(v:number)=>Math.max(0,Math.min(1,v));
const basins=[ [121,-128,12,2.4], [158,-193,10,1.8], [87,-256,21,3.8], [113,-222,6,1.55],
    [-113,-188,15,2.9],[-147,-98,10,2.2],[-65,-278,18,3.5],[-124,-153,6,1.4] ];
function index(i:number,j:number) {
    return 4*(((j%ROWS+ROWS)%ROWS)*SIDE+(i%SIDE+SIDE)%SIDE);
}
if (RAIL_ON) {
    for(let j=-180;j<23;j++) for(let i=-146;i<=146;i++) {
        const x=i*2,z=j*2,k=index(i,j);
        const dx=x+4*Math.sin(z*.093)+2*Math.sin((x-z)*.23);
        const dz=z+4*Math.sin(x*.13)+Math.cos(z*.28);
        let h=0;
        for (const [cx,cz,rx,rz,top] of peaks) {
            const d=((dx-cx)/rx)**2+((dz-cz)/rz)**2;
            if (d<1) h=Math.max(h,top*(1-Math.sqrt(.018+d))**2*1.16);
        }
        const vein=Math.sin(.107*dx+.079*dz+Math.sin(dz*.13))+Math.cos(.23*dz-.07*dx);
        let rim=0;
        for(const [cx,cz,rise,depth] of basins){
            const r2=((x-cx)**2+(z-cz)**2)/(rise*rise);
            if(r2>2.5)continue;
            const lip=clamp(1-Math.abs(Math.sqrt(r2)-1+.039*vein)*3.2);
            rim+=lip*lip*depth;
        }
        h+=rim;
        const rock=clamp((Math.abs(dx)-52)/36)*clamp((-dz-51)/40)*clamp((330+dz)/36)*clamp((280-Math.abs(dx))/55);
        const shore=clamp((-dz-202)/46)*clamp((327+dz)/35)*clamp((126-Math.abs(x))/42);
        const belt=Math.max(rock,shore,clamp(h/8))*clamp((Math.hypot(x,z+196)-61)/14);
        ranges[k]=Math.round(h*4);
        const east=clamp(.5+(dx+vein*4)/64);
        ranges[k+1]=Math.round(255*belt*east);
        ranges[k+2]=Math.round(255*belt*(1-east));
        const stratum=vein*.57+Math.sin(dz*.24+dx*.12+h*.5)*.42;
        minerals[k+1]=Math.round(255*clamp(.48+stratum*.32+rim*.16));
        minerals[k+2]=Math.round(255*clamp(.36+vein*.12+.1*Math.cos(dx*2-dz*3)+.27*rim));
    }
    for(let j=-180;j<23;j++)for(let i=-146;i<=146;i++){
        const k=index(i,j);
        const slope=(ranges[index(i-1,j)]-ranges[index(i+1,j)])*.066+(ranges[index(i,j+1)]-ranges[index(i,j-1)])*.038;
        minerals[k]=Math.round(255*clamp(.5+slope*.52));
    }
    // The mineral atlas already has an unused alpha channel. Reuse it for one
    // seamless fissure field rather than loading an additional GPU texture.
    fillRockDetailAlpha(minerals,SIDE,WORLD_SIZE,WORLD_DEPTH);
    const p=new Vector3();
    for(let s=0;s<railLength;s++) {
        railPoint(s,p);
        const i=Math.round(p.x/2), j=Math.round(p.z/2);
        for(let x=i-6;x<=i+6;x++) for(let z=j-6;z<=j+6;z++) {
            const k=index(x,z)+3;
            const clear=clamp((12-Math.hypot(2*x-p.x,2*z-p.z))/4);
            ranges[k]=Math.max(ranges[k],Math.round(clear*255));
        }
    }
    // Same 2 m height field for GPU, player, props, minimap and terrain. Keep
    // a gentle apron outside the 12 m railway easement, including the bells.
    for(let j=21;j<80;j++)for(let i=-SIDE/2;i<SIDE/2;i++){
        const x=2*i, z=2*j, k=index(i,j);
        const land=southLand(x,z);
        levelClearing(x,z,land);
        const s=clamp((z-84+Math.max(0,Math.abs(x)-40)*.60)/13);
        const weight=ranges[k+3] ? 0 : s*s*(3-2*s);
        ranges[k]=Math.round(4*weight*land.height);
        ranges[k+1]=Math.round(255*weight*land.rock);
        minerals[k]=Math.round(95+land.tone*89);
        minerals[k+1]=Math.round(255*southWeight(x,z));
        minerals[k+2]=Math.round(112+land.tone*120);
    }
}

export function rangeAt(x:number,z:number,channel=0) {
    if (!RAIL_ON) return 0;
    const i=Math.floor(x*.5),j=Math.floor(z*.5),a=x*.5-i,b=z*.5-j;
    const k=index(i,j)+channel,l=index(i,j+1)+channel;
    const right=i%SIDE===SIDE-1 || i%SIDE===-1 ? 4-4*SIDE : 4;
    return (ranges[k]*(1-a)+ranges[k+right]*a)*(1-b)+(ranges[l]*(1-a)+ranges[l+right]*a)*b;
}
