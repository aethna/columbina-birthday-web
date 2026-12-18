import { WORLD_SIZE, wrapZ, tdiff } from '../worldWrap';

function smooth(a:number,b:number,x:number) {
    const t=Math.min(1,Math.max(0,(x-a)/(b-a)));
    return t*t*(3-2*t);
}
const phase = 2*Math.PI/WORLD_SIZE;

// Broken escarpments with saddles between them. Near the station the bridge
// replaces the rock face; its approaches must stay at their original grade.
function rim(x:number) {
    const a=phase*x;
    const centre=63+10*Math.sin(5*a)+5*Math.sin(13*a+1.6)+2.1*Math.sin(31*a+.8);
    const cliff=smooth(.1,.74,Math.sin(6*a+.25)+.47*Math.cos(17*a))*smooth(77,101,Math.abs(tdiff(x,0)));
    return {centre,cliff};
}

export function southWeight(x:number,z:number) {
    z=wrapZ(z);
    if(z<=39) return 0;
    const {centre,cliff}=rim(x);
    const width=7-5.2*cliff;
    const edge=134+4*Math.cos(phase*9*x)+3*Math.sin(phase*19*x);
    return smooth(centre-width,centre+width,z)*(1-smooth(edge,159.9,z));
}

export function southTone(x:number,z:number) {
    z=wrapZ(z);
    const a=phase*x;
    return Math.max(0,Math.min(1,.5+.21*Math.sin(6*a+.09*z)+.16*Math.cos(15*a-.16*z)
        +.095*Math.cos(39*a+.31*z)+.06*Math.sin(83*a-.47*z)));
}

// x,z, radii, rise. Stagger skylines behind the two quest trails; low
// grassy shoulders, broken mineral faces nearer the summits.
const ridges=[[-323,86,54,41,15],[-239,121,59,38,20],[-200,87,33,33,10],
    [-153,121,41,35,17],[-114,134,33,24,8],[-43,127,32,29,10],
    [6,119,47,39,18],[41,135,33,23,10],[109,126,44,32,13],
    [169,102,36,52,19],[230,74,52,42,13],[281,125,64,35,22],[352,101,45,44,11]];

export function southLand(x:number,z:number) {
    const w=southWeight(x,z), tone=southTone(x,z);
    const u=x+2.7*Math.sin(z*.26)+1.6*Math.sin(x*phase*22+.13*z);
    const v=z+2.4*Math.sin(phase*18*x)+1.25*Math.cos(z*.27-phase*26*x);
    let hill=0;
    for(const [cx,cz,rx,rz,rise] of ridges){
        const d=(tdiff(u,cx)/rx)**2+((v-cz)/rz)**2;
        if(d<1) hill=Math.max(hill,rise*(1-d)**2);
    }
    const {centre,cliff}=rim(x);
    const lip=z-centre;
    const shelf=cliff*(4+4*tone)*smooth(-2.7,2.3,lip)*(1-smooth(11,43,lip));
    const face=cliff*(1-smooth(1.9,4.6,Math.abs(lip)));
    const cut=smooth(7,14,hill+tone*3)*smooth(.12,.51,1-tone);
    const height=w*(1.1+tone*3+hill)+shelf;
    return {height, rock:Math.max(cut*w,face), tone};
}

// Flatten the added relief only, retaining the pre-existing terrain and
// original actor coordinates. Four metres of footing, then a soft shoulder.
const clearings=[[30.26,109.26],[215.73,67.07],[48,107.8],[-116,92],
    [137,89],[72,96],[-87,96],[-69,117],[-72.24,74.81],[61.71,73.54],[82,82],[105.71,88.7]]
    .map(([x,z])=>({x,z,h:Math.round(southLand(x,z).height*4)/4}));
export function levelClearing(x:number,z:number,land:ReturnType<typeof southLand>) {
    for(const p of clearings){
        if(Math.abs(x-p.x)>13||Math.abs(z-p.z)>13)continue;
        const t=smooth(4,13,Math.hypot(x-p.x,z-p.z));
        land.height=p.h+(land.height-p.h)*t;
        land.rock*=t;
    }
}
