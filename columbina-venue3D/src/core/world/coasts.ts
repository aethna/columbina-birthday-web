import { tdiff, tdiffZ } from '../worldWrap';

// 两个独立的海盆。以游戏整图的中心为原点，X 向右、Z 向下；不复用月坑半径或水位。
export const COASTS = [
    { cx: -280, cz: -300, name: '绯砂环礁', deep: '#1545bc', shoal: '#50dfff' },
    { cx:  280, cz: -300, name: '流光浅海', deep: '#048bf0', shoal: '#64fff8' },
] as const;
export type Coast = typeof COASTS[number];
export const SEA_Y = 0;
export const HALF = 80;
export const SIDE = 2*HALF+1;
export const STRIDE = SIDE*COASTS.length;
export const ZERO = 64;
export const STEPS = 20;
// 两片一起约 203 KiB。R: 高度(5cm)，G: 替换原地形的权重，B: 岩层/沙纹，A: 海区色板。
// 和 GPU 一样在整数米处取 texel 中心，物理与地图不另算一套解析岸线。
export const coastField = new Uint8Array(STRIDE*SIDE*4);
const clamp = (t:number) => Math.max(0, Math.min(1,t));
function ease(a:number,b:number,v:number) {
    const t=clamp((v-a)/(b-a));
    return t*t*(3-2*t);
}
const {sin,cos,hypot,abs,max} = Math;
function bake(c:Coast, index:number) {
    const west=c===COASTS[0];
    for(let z=-HALF;z<=HALF;z++) for(let x=-HALF;x<=HALF;x++) {
        const k=4*((z+HALF)*STRIDE+index*SIDE+x+HALF);
        const r=hypot(x,z);
        if(r>=HALF-1) continue;
        const u=x+1.9*sin(z*.21)+1.6*sin(.13*x+.07*z);
        const v=z+2.3*sin(x*.14)+1.1*cos(.27*z-.05*x);
        const stria=sin(.65*v+.14*u)+cos(.19*v-.31*u)+.45*sin(x*1.6+z*.92);
        const edge=hypot(.94*u,1.11*v)+1.5*sin(.19*u+.12*v)+.52*stria;
        let h=-2.5+3.55*ease(38,61,edge);
        if(west) {
            // 粉白色环礁，中间保留能游泳的蓝洞；东西两侧为不对称、向外抬起的岩脊。
            const ring=hypot(x+.9*sin(v*.3),v*1.18)+.65*sin(.5*u);
            h=max(h,1.05-3.35*ease(1,11,abs(ring-16.4)));
            h+=ease(10,15,ring)*(1-ease(15,20,ring))*ease(-4,13,-v)*1.42;
            const spine=max(0,1-abs(edge-57)/10);
            h+=spine*spine*ease(31,51,abs(u))*(3.7+1.8*sin(v*.29)+.8*stria);
        } else {
            // 狭长浅洲与水下沙脊交错，避免第二片也长成圆环。
            const bar=hypot(x/36,(z+17+1.8*sin(x*.12))/6.8);
            const shoal=hypot((x+24)/26,(v-18-.21*u)/7.4);
            h=max(h,.94-3.35*ease(.12,1.65,bar),.72-3.2*ease(.12,1.48,shoal));
            h+=.35*sin(v*.34-u*.048)*ease(19,44,edge);
        }
        h+=stria*.049;
        coastField[k]=Math.round(ZERO+STEPS*h);
        coastField[k+1]=Math.round(255*(1-ease(66,79,r)));
        coastField[k+2]=Math.round(255*clamp(.48+.15*stria+.18*sin(.21*u+.2*v)));
        coastField[k+3]=west?0:255;
    }
}
COASTS.forEach(bake);

export function coastAt(x:number,z:number,radius=66):Coast|undefined {
    const dz=tdiffZ(z,COASTS[0].cz);
    if(abs(dz)>radius)return;
    for(const c of COASTS) if(tdiff(x,c.cx)**2+dz*dz<=radius*radius)return c;
}
export function coastChannel(c:Coast,x:number,z:number,ch:number) {
    const u=tdiff(x,c.cx)+HALF,v=tdiffZ(z,c.cz)+HALF;
    const i=Math.floor(u), j=Math.floor(v), a=u-i,b=v-j;
    const k=4*(j*STRIDE+i+(c===COASTS[0]?0:SIDE))+ch,l=k+4*STRIDE;
    return (coastField[k]*(1-a)+coastField[k+4]*a)*(1-b)+(coastField[l]*(1-a)+coastField[l+4]*a)*b;
}
export function seaBed(c:Coast,x:number,z:number) {
    return (coastChannel(c,x,z,0)-ZERO)/STEPS;
}
export function coastalHeight(x:number,z:number,land:number) {
    const c=coastAt(x,z,HALF-1);
    if(!c)return land;
    return land+(seaBed(c,x,z)-land)*(coastChannel(c,x,z,1)/255);
}
export function coastClearance(x:number,z:number) {
    const c=coastAt(x,z,HALF-1);
    return c ? 1-coastChannel(c,x,z,1)/255 : 1;
}
