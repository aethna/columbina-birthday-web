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

// 放样、侧挡、落脚共用同一断面。舱底与座板之间是可跨的 30 cm 台阶。
export const skiffDeck={floor:.295,seat:.595,seatX:.70,halfSeat:.16,length:1.84};
// 内舷自下而上的 [断面相对高度, 半宽比例]，与可见船壳共用。
export const innerHull=[[.20,0],[.23,.43],[.45,.69],[.93,.875],[1,.89]];
export function skiffSection(t:number){
    const u=Math.abs(t),x=t*skiffDeck.length;
    const bottom=-.075+.26*u*u+.83*u**4;
    const top=.82+.39*u*u+.32*u**5;
    const width=.74*(1-.94*u**1.86);
    return {x,bottom,top,width};
}

// 只有脚掌覆盖舷、座板或舱底才提供支撑；不能把船外的角色吸上甲板。
export function skiffFloor(x:number,z:number){
    const dx=Math.abs(tdiff(x,skiff.x)),dz=Math.abs(tdiffZ(z,skiff.z));
    if(dx>skiffDeck.length||dz>.84)return -Infinity;
    const {width,top,bottom}=skiffSection(dx/skiffDeck.length);
    if(dz>width*1.04+.055)return -Infinity;
    const ratio=dz/width;
    if(ratio>=.89)return skiff.y+top;
    const board=Math.abs(dx-skiffDeck.seatX)<=skiffDeck.halfSeat+.065?skiffDeck.seat:skiffDeck.floor;
    let i=1;
    while(i<innerHull.length-1 && ratio>innerHull[i][1])i++;
    const [h,w]=innerHull[i-1],[H,W]=innerHull[i];
    const shell=bottom+(top-bottom)*(h+(H-h)*(ratio-w)/(W-w));
    return skiff.y+Math.max(board,shell);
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
            const {top,width}=skiffSection(x/skiffDeck.length);
            if(x<=skiffDeck.length && feet>=top-1e-5)continue;
            if(feet>=skiffDeck.floor-.04 && x<1.35 && z<width*.89){
                // 从船沿走下来时允许沿实物斜面下降，不能在下一帧整段推到舱底。
                const floor=skiffFloor(s.x+dx,s.z+dz)-skiff.y;
                if(x<=1 && floor>skiffDeck.floor+.005 && feet>=floor-.002 && z>width*.65)continue;
                const limit=Math.max(0,width*.83-radius);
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
