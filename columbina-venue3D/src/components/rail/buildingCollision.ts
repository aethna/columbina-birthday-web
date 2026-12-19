import { QNUM } from '../../core/utils/query';
import { tdiff, tdiffZ } from '../../core/worldWrap';
import { skiff } from '../../core/world/moonSites';

type XZ = { x:number; z:number };
type Point = XZ & { y:number };
type Edge = [Point, Point];
type Bounds = XZ & { yMin:number; yMax:number; reach:number };
type ProfileKind='pier'|'rock'|'crystal'|'fir'|'monument'|'skiff'|'hull';
export type RailStructureCollider = Bounds & (
    {kind:'bell'; radius:number} |
    {kind:ProfileKind; edges:Edge[]}
);
const characterRadius = QNUM('charr', .30)!;
const characterHeight = QNUM('charh', 1.62)!;

// 右船只有座端一张宽座。断面单位为米，按 GLB 非花卉网格测量；舱底到座面 30 cm。
export const skiffDeck={floor:.295,seat:.595,seatX:.70,halfSeat:.233,length:2.17};
// 长向 x、龙骨、舷顶、半宽、内底高度、平底半宽。花端和座端并不对称。
const stations=[
    [-2.17,1.74,2.57,.04,2.57,0],[-2,1.31,2.22,.31,1.42,.05],
    [-1.90,1.12,1.61,.37,1.234,.17],[-1.8,.93,1.41,.43,1.126,.21],[-1.6,.65,1.22,.51,.907,.26],
    [-1.4,.46,1.1,.57,.666,.26],[-1.2,.30,1.01,.62,.459,.214],
    [-1,.205,.90,.67,.330,.208],[-.8,.115,.845,.71,.295,.255],
    [-.6,.055,.797,.735,.295,.32],[-.4,.01,.758,.76,.295,.37],
    [0,-.04,.726,.78,.295,.395],[.4,-.03,.744,.77,.295,.38],
    [.6,.003,.79,.745,.295,.35],[.8,.044,.816,.71,.295,.30],
    [1,.116,.89,.66,.295,.24],[1.2,.20,.93,.61,.418,.25],
    [1.4,.30,.99,.56,.673,.31],[1.6,.46,1.08,.486,.905,.27],
    [1.8,.675,1.17,.39,1.044,.21],[2,.96,1.36,.25,1.20,.08],[2.17,1.5,1.72,.02,1.72,0],
];
export function skiffSection(t:number){
    const x=Math.max(-1,Math.min(1,t))*skiffDeck.length;
    let i=1;
    while(i<stations.length-1 && stations[i][0]<x)i++;
    const a=stations[i-1],b=stations[i],f=(x-a[0])/(b[0]-a[0]);
    const lerp=(k:number)=>a[k]+f*(b[k]-a[k]);
    return {x,bottom:lerp(1),top:lerp(2),width:lerp(3),floor:lerp(4),flat:lerp(5)};
}

// 只有脚掌覆盖舷、座板或舱底才提供支撑；不能把船外的角色吸上甲板。
export function skiffFloor(x:number,z:number){
    const signedX=tdiff(x,skiff.x),dx=Math.abs(signedX),dz=Math.abs(tdiffZ(z,skiff.z));
    if(dx>skiffDeck.length||dz>.84)return -Infinity;
    const {width,top,floor,flat}=skiffSection(signedX/skiffDeck.length);
    if(dz>width*1.04+.055)return -Infinity;
    const board=Math.abs(signedX-skiffDeck.seatX)<=skiffDeck.halfSeat && dz<=.54 ?skiffDeck.seat:floor;
    if(dz<=flat)return skiff.y+board;
    const f=Math.min(1,(dz-flat)/(.895*width-flat));
    const rise=floor+(top-floor)*f*(.76+.24*f);
    return skiff.y+Math.max(board,rise);
}

// Keep the edges of one solid, not a bounding box around a whole mesh batch.
// A section ending in a single vertex is a cone. Each fir has three such sections.
export function structure(kind:ProfileKind, center:XZ, ...sections:Point[][][]):RailStructureCollider {
    const {x,z}=center, edges:Edge[]=[];
    let yMin=Infinity,yMax=-Infinity,reach=0;
    for(const rings of sections) for(let i=0;i<rings.length;i++) {
        const ring=rings[i], next=rings[i+1];
        for(let j=0;j<ring.length;j++) {
            const a=ring[j], b=ring[(j+1)%ring.length];
            yMin=Math.min(yMin,a.y); yMax=Math.max(yMax,a.y);
            reach=Math.max(reach,Math.abs(a.x-x),Math.abs(a.z-z));
            if(a!==b)edges.push([a,b]);
            if(next) {
                edges.push([a,next[j%next.length]]);
                // Facets.quad splits its face along lo[j] -> hi[j+1].
                if(next.length>1)edges.push([a,next[(j+1)%next.length]]);
            }
        }
    }
    return {kind,x,z,yMin,yMax,reach,edges};
}

const turn=(a:XZ,b:XZ,c:XZ)=>(b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);

// Clip to the character's height BEFORE projecting: a leaning spire or flared cap
// overhead must not block the ground below it. Only nearby solids get this narrow phase.
function footprint(edges:Edge[], feet:number, head:number) {
    const points:XZ[]=[];
    for(const [a,b] of edges) {
        if(a.y>=feet && a.y<=head)points.push(a);
        const lo=Math.min(a.y,b.y), hi=Math.max(a.y,b.y);
        if(lo<feet && hi>feet)points.push(atHeight(a,b,feet));
        if(lo<head && hi>head)points.push(atHeight(a,b,head));
        if(b.y>=feet && b.y<=head)points.push(b);
    }
    points.sort((a,b)=>a.x-b.x || a.z-b.z);
    const hull:XZ[]=[];
    for(let pass=0;pass<2;pass++) {
        const start=hull.length;
        for(let i=0;i<points.length;i++) {
            const p=points[pass?points.length-1-i:i];
            while(hull.length>=start+2 && turn(hull[hull.length-2],hull[hull.length-1],p)<=0)hull.pop();
            hull.push(p);
        }
        hull.pop();
    }
    return hull;
}
function atHeight(a:Point,b:Point,y:number) {
    const t=(y-a.y)/(b.y-a.y);
    return {x:a.x+t*(b.x-a.x),z:a.z+t*(b.z-a.z)};
}

// Nearest point on the convex boundary. An outside contact keeps the tangential
// displacement, an inside spawn is moved to the closest free side, not through the map.
function pushHull(p:XZ, local:XZ, hull:XZ[], radius:number) {
    let inside=true, nearest=Infinity, nx=0,nz=0, dx=0,dz=0;
    for(let i=0;i<hull.length;i++) {
        const a=hull[i], b=hull[(i+1)%hull.length];
        const ex=b.x-a.x, ez=b.z-a.z, len2=ex*ex+ez*ez;
        if(len2<1e-16)continue;
        if(turn(a,b,local)<0)inside=false;
        const t=Math.max(0,Math.min(1,((local.x-a.x)*ex+(local.z-a.z)*ez)/len2));
        const x=local.x-a.x-t*ex, z=local.z-a.z-t*ez, d2=x*x+z*z;
        if(d2>=nearest)continue;
        nearest=d2; dx=x; dz=z;
        const inv=1/Math.sqrt(len2); nx=ez*inv; nz=-ex*inv;
    }
    if(!Number.isFinite(nearest) || (!inside && nearest>=radius*radius))return false;
    if(!inside && nearest>1e-16) {
        const inv=1/Math.sqrt(nearest); nx=dx*inv; nz=dz*inv;
    }
    p.x+=nx*(radius+1e-6)-dx;
    p.z+=nz*(radius+1e-6)-dz;
    return true;
}

function project(p:Point, offset:XZ, solids:readonly RailStructureCollider[], radius:number, testOnly=false) {
    let moved=false;
    for(const s of solids) {
        if(p.y>=s.yMax || p.y+characterHeight<=s.yMin)continue;
        const dx=tdiff(p.x-offset.x,s.x), dz=tdiffZ(p.z-offset.z,s.z);
        if(Math.abs(dx)>=s.reach+radius || Math.abs(dz)>=s.reach+radius)continue;
        if(s.kind==='hull'){
            // 整船的凸包会把落进舱里的人弹出去。仅低于舱底或从外侧靠近时用它；
            // 跨舷时用脚下局部高度，不能拿翘起的船头和船尾连成一堵高墙。
            const x=Math.abs(dx),z=Math.abs(dz),feet=p.y-skiff.y;
            const {top,width}=skiffSection(dx/skiffDeck.length);
            if(x<=skiffDeck.length && feet>=top-1e-5)continue;
            if(feet>=skiffDeck.floor-.04 && x<1.35 && z<width*.89){
                // 从船沿走下来时允许沿实物斜面下降，不能在下一帧整段推到舱底。
                const floor=skiffFloor(s.x+dx,s.z+dz)-skiff.y;
                if(x<=1 && floor>skiffDeck.floor+.005 && feet>=floor-.002 && z>width*.65)continue;
                const limit=Math.max(0,width*.84-radius);
                if(x<=1.0 && z<=limit+1e-6)continue;
                p.x-=Math.sign(dx)*Math.max(0,x-1.0);
                p.z-=Math.sign(dz)*Math.max(0,z-limit);
            }else if(!pushHull(p,{x:s.x+dx,z:s.z+dz},footprint(s.edges,p.y,p.y+characterHeight),radius))continue;
        }else if(s.kind==='bell') {
            const d=Math.hypot(dx,dz), limit=s.radius+radius;
            if(d>=limit)continue;
            p.x+=(d>1e-8?dx/d:1)*(limit+1e-6-d);
            p.z+=(d>1e-8?dz/d:0)*(limit+1e-6-d);
        } else {
            const hull=footprint(s.edges,p.y,p.y+characterHeight);
            if(!pushHull(p,{x:s.x+dx,z:s.z+dz},hull,radius))continue;
        }
        if(testOnly)return true;
        moved=true;
    }
    return moved;
}

export function pushRailStructures(p:Point, offset:XZ, solids:readonly RailStructureCollider[], preX=p.x, preZ=p.z) {
    const radius=characterRadius, x=p.x, z=p.z;
    for(let pass=0;pass<4;pass++)if(!project(p,offset,solids,radius))return pass!==0;

    // In a narrowing gap two opposing normals may never converge. Keep a valid
    // previous step instead of oscillating. A teleport starts inside, not here.
    const q={x:p.x,y:p.y,z:p.z};
    if(!project(q,offset,solids,radius,true))return true;
    q.x=preX; q.z=preZ;
    if(Math.hypot(preX-x,preZ-z)<2*radius && !project(q,offset,solids,radius,true)) {
        p.x=preX; p.z=preZ;
        return true;
    }

    // Spawned inside a cluster. Probe around the original point rather than a
    // potentially far-off projection. Refine a free exit to the contact surface.
    for(let d=.001;d<10;d*=2) {
        let best=Infinity;
        for(let i=0;i<24;i++) {
            const a=i*Math.PI/12, dx=Math.cos(a), dz=Math.sin(a);
            q.x=x+d*dx; q.z=z+d*dz;
            if(project(q,offset,solids,radius,true))continue;
            let lo=0,hi=d;
            while(hi-lo>.001) {
                const mid=(lo+hi)/2;
                q.x=x+mid*dx; q.z=z+mid*dz;
                if(project(q,offset,solids,radius,true))lo=mid;else hi=mid;
            }
            if(hi<best) {best=hi; p.x=x+hi*dx; p.z=z+hi*dz;}
        }
        if(Number.isFinite(best))break;
    }
    return true;
}
