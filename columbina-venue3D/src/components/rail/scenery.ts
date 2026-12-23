import { AdditiveBlending, Color, DoubleSide, Group, MeshBasicMaterial, MeshBasicNodeMaterial, MeshStandardNodeMaterial, Vector3, type Material } from 'three/webgpu';
import { texture, uv, vec2, vec3 } from 'three/tsl';
import { worldHeightCPU } from '../../core/worldRegions';
import { nearestRail } from '../../core/world/railway';
import { rockTile } from '../../core/shaders/worldHeight';
import { ROCK_TILE_METRES } from '../../core/textures/rockDetailPixels';
import { Facets } from './sceneryMesh';
import { structure, type RailStructureCollider } from './buildingCollision';
import { addFirFallback, firCollision, firShape, loadFirNeedles, type FirTree } from './firNeedles';

const tau=2*Math.PI;
const basalt=new Color(0x39465f), granite=new Color(0x738299), frost=new Color(0xc1d2df);
const gold=new Color(0xffcd79), tarnish=new Color(0xa27643), pearl=new Color(0xffebbb);
const blue=new Color(0x49d9ff), pink=new Color(0xff83d6), violet=new Color(0x877eff), dark=new Color(0x182d63);
const black=new Color(0);
const ground=(x:number,z:number)=>new Vector3(x,worldHeightCPU(x,z),z);

/** Share the mountain detail map and preserve the original vertex gradient. */
function makeRockMaterial(): MeshStandardNodeMaterial {
    const material=new MeshStandardNodeMaterial({vertexColors:true,roughness:.92,metalness:0});
    material.colorNode=vec3(texture(rockTile,uv()).r.sub(.575).mul(1.55).add(1));
    material.name='碎裂岩面（共用岩层细纹）';
    return material;
}

// Offset, irregular strata: tall weathered spurs, broken stone chips and hanging islands
// use different profiles, rather than rescaling a single low-poly primitive.
function rock(batch:Facets, base:Vector3, r:number, height:number, lean:number, island=false) {
    const seed=base.x+base.z*7;
    const section=(level:number,width:number)=>Array.from({length:7},(_,i)=>{
        const a=tau*i/7+seed, w=r*width*(1+.18*Math.sin(13*a+level));
        return base.clone().add(new Vector3(w*.74*Math.cos(a),height*(level+.064*Math.sin(a*3)),w*Math.sin(a)+lean*level));
    });
    const lo=section(0,island?.12:1), shoulder=section(island?.85:.63,island?1:.72);
    const crown=section(1,island?.8:.23);
    batch.sides(lo,shoulder,basalt,granite); batch.sides(shoulder,crown,granite,frost);
    batch.cap(crown,island?new Color(0x93cded):frost); batch.cap(lo,basalt,false);
    return [lo,shoulder,crown];
}

// A four-point glint with a dim skirt, facing across the railway, not a billboard texture.
function star(light:Facets, center:Vector3, size:number, color:Color) {
    const ring=Array.from({length:8},(_,i)=>{
        const a=tau*i/8, r=i%2?.145:1;
        return center.clone().add(new Vector3(0,Math.sin(a)*size*r,Math.cos(a)*size*r*.58));
    });
    for(let i=0;i<8;i++) light.tri(center,ring[i],ring[(i+1)%8],color.clone().multiplyScalar(2.4),black,black);
}

function moonGate(stone:Facets, outcrops:Facets, light:Facets, solids:RailStructureCollider[]) {
    const center=ground(175,-151); center.y+=19.8;
    // Looking east from the coach, positive screen X is world +Z. The broken upper
    // voussoirs drift away from the arch; the inner and outer gold grooves break with them.
    const polar=(a:number,r:number,depth:number)=>{
        const x=r*Math.cos(a), y=r*Math.sin(a);
        return center.clone().add(new Vector3(.13*x+.08*y-depth,y,x));
    };
    const arc=(from:number,to:number,r:number,width:number,depth:number,offset:number,face:Color,side:Color)=>{
        const n=Math.ceil((to-from)/4);
        const section=(deg:number)=>{
            const a=deg*Math.PI/180;
            return [polar(a,r+width,offset+depth),polar(a,r-width,offset+depth),
                polar(a,r-width,offset-depth),polar(a,r+width,offset-depth)];
        };
        let prev=section(from); stone.cap(prev,side,false);
        for(let i=1;i<=n;i++) {
            const next=section(from+(to-from)*i/n);
            stone.sides(prev,next,face);
            prev=next;
        }
        stone.cap(prev,side);
    };
    for(const [a,b,dr,lift] of [[-94,-46,0,0],[-45,-4,.2,.1],[-2,31,.25,0],[38,52,.96,.45],
        [70,80,2.1,-.5],[110,131,.82,.7],[134,168,0,0],[169,213,.15,.3],[214,264,0,0]]) {
        const r=15.5+dr;
        arc(a,b,r,1.43,1.08,lift,granite,basalt);
        arc(a+.18,b-.18,r,.87,.13,lift+1.1,basalt,granite);
        for(const sign of [-1,1]) arc(a,b,r+sign*1.22,.135,.16,lift+1.08,gold,tarnish);
        for(let deg=a+3;deg<b-1;deg+=5) {
            const long=deg<a+4;
            arc(deg,deg+.65,r,long?.64:.28,.06,lift+1.25,long?gold:frost,tarnish);
        }
    }
    arc(114,329,11.95,.14,.17,.75,gold,tarnish);
    arc(-9,73,12.37,.12,.16,.46,pearl,gold);
    arc(164,283,18.33,.25,.44,-.35,frost,granite);
    // A suspended, hollow compass rose at the focus. Keep the landscape visible through it.
    for(let i=0;i<8;i++) {
        const a=tau*i/8, b=tau*(i+1)/8;
        const radius=(k:number)=>k%2?1.5:k%4?6.2:4.6;
        const l=polar(a,radius(i),1), r=polar(b,radius(i+1),1);
        const inL=polar(a,radius(i)*.76,1.43), inR=polar(b,radius(i+1)*.76,1.43);
        stone.quad(l,r,inR,inL,gold,pearl,gold,tarnish);
        stone.quad(r,l,polar(a,radius(i)*.76,.4),polar(b,radius(i+1)*.76,.4),tarnish);
    }
    star(light,center,2.1,pearl);
    for(const [x,z,r,h,lean] of [[169,-117,5,18,8],[178,-112,7,31,10],[184,-127,4,22,6],
        [174,-141,4,10,3],[173,-157,4,8,-3],[172,-176,5,25,-8],[183,-181,7,33,-13],
        [168,-192,4,13,-4],[175,-199,6,17,-9],[181,-195,3,8,-5]]) {
        const base=ground(x,z); base.y-=2;
        solids.push(structure('rock',base,rock(outcrops,base,r,h,lean)));
    }
    for(let i=0;i<42;i++) {
        const a=i*2.4, radius=18+4.5*Math.sin(i*3.7), p=polar(a,radius,2.6*Math.sin(i));
        const r=.22+Math.sin(i*1.73)**4*1.02;
        if(p.y<worldHeightCPU(p.x,p.z)+1.7) continue;
        rock(outcrops,p,r,r*1.7,r*Math.cos(i));
        if(i%4===0) star(light,p.add(new Vector3(-.3,1,0)),.84,pearl);
    }
}

// Narrow cloudy streaks rather than rock-sized fractures. Preserve the unlit core,
// shell transmission and original vertex hues; additive stars are a separate batch.
function crystalMaterial(shell:boolean) {
    const material=new MeshBasicNodeMaterial({vertexColors:true,transparent:shell,opacity:shell?.53:1,depthWrite:!shell});
    const p=uv();
    const streak=texture(rockTile,vec2(p.x.mul(2.3).add(p.y.mul(.32)),p.y.mul(.55))).r;
    material.colorNode=vec3(streak.sub(.575).mul(shell?.58:.85).add(1));
    return material;
}

// The smaller, opaque inner crystal preserves a saturated silhouette even with bloom off.
// Independent tints on adjacent planes and a translucent outer shell suggest refraction
// without a transmission render pass or per-crystal materials.
function crystal(core:Facets, glass:Facets, base:Vector3, radius:number, height:number, lean:number, hue:number, solids?:RailStructureCollider[]) {
    const tint=blue.clone().lerp(pink,hue), tipColor=tint.clone().lerp(new Color(0xffffff),.68);
    const ring=(h:number,w:number)=>Array.from({length:6},(_,i)=>{
        const a=tau*i/6+hue;
        return base.clone().add(new Vector3(radius*w*Math.cos(a),height*h,radius*w*Math.sin(a)+lean*h));
    });
    for(const shell of [false,true]) {
        const batch=shell?glass:core, scale=shell?1:.62;
        const lo=ring(0,scale), hi=ring(shell?.74:.53,scale*.84);
        const h=shell?1:.81, tip=base.clone().add(new Vector3(0,height*h,lean*h));
        if(shell && solids)solids.push(structure('crystal',base,[lo,hi,[tip]]));
        for(let i=0;i<6;i++) {
            const j=(i+1)%6, face=tint.clone().multiplyScalar([.47,1.18,.8,.56,1.26,.82][i]);
            const foot=shell?violet:dark;
            batch.quad(lo[i],hi[i],hi[j],lo[j],foot,face,face,foot);
            batch.tri(hi[i],tip,hi[j],face,tipColor,face);
        }
    }
}

function crystalValley(floatingRocks:Facets, core:Facets, glass:Facets, light:Facets, solids:RailStructureCollider[]) {
    for(const [x,z,h,lean,hue] of [[-171,-105,18,6,.2],[-179,-119,28,8,.08],[-184,-132,12,3,.7],
        [-186,-147,22,-6,.88],[-179,-158,11,-3,.3],[-181,-173,33,-10,.15],[-175,-183,16,-6,.6],
        [-168,-196,23,8,.12],[-179,-208,20,-7,.7]]) {
        for(let i=0;i<8;i++) {
            const a=i*2.4, r=i?2.2+i*.59:0, height=i?h*(.15+.47*Math.sin(a)**2):h;
            const base=ground(x+r*Math.cos(a)*.53,z+r*Math.sin(a));
            base.y-=Math.max(1,height*.1);
            crystal(core,glass,base,height*.108,height,i?Math.sin(a)*height*.39:lean,i?(hue+.055*i)%1:hue,solids);
        }
    }
    for(const [x,z,r,lift] of [[-179,-103,3,20],[-187,-124,5,28],[-183,-160,3.2,23],[-177,-200,4.2,27]]) {
        const p=ground(x,z); p.y+=lift;
        rock(floatingRocks,p,r,r*1.3,r*.32,true);
        p.add(new Vector3(0,r*1.21,r*.32));
        crystal(core,glass,p,r*.37,r*2,r*.54,.3);
        star(light,p.add(new Vector3(0,r*2,r*.54)),1.4,blue);
    }
    // Each ribbon has a bright spine and a soft, additive falloff. The two layers
    // weave in and out of the spires at different depths instead of a flat sky decal.
    for(let k=0;k<3;k++) {
        const strip=(i:number)=>{
            const t=i/112, a=t*tau, z=-218+t*120;
            const x=-177.8-3*k+2.3*Math.cos(a*1.6+k);
            const y=17+2.6*k+4.2*Math.sin(a*1.5+k*.69)+2.8*Math.sin(a*2.1+.14*k);
            const width=(k===1?1.6:.68)*(.6+.39*Math.sin(a*2+k));
            const tint=blue.clone().lerp(pink,.5+.5*Math.sin(a*1.7+k*2)).multiplyScalar(Math.sin(Math.PI*t)**2);
            const points=[-1,-.11,.11,1].map(s=>new Vector3(x+s*width*.68,y+s*width,z));
            return {points,colors:[black,tint,tint,black]};
        };
        let prev=strip(0);
        for(let i=1;i<=112;i++) {
            const next=strip(i);
            for(let j=0;j<3;j++) light.quad(prev.points[j],next.points[j],next.points[j+1],prev.points[j+1],
                prev.colors[j],next.colors[j],next.colors[j+1],prev.colors[j+1]);
            if(i%4===0) {
                const p=next.points[1].clone().add(new Vector3(0,4*Math.sin(i*k+i),0));
                star(light,p,.24+.48*Math.cos(i)**2,next.colors[1]);
            }
            prev=next;
        }
    }
}

export interface FirGroveTrail { side: -1 | 1; points: [number, number][]; }
export interface FirGrovePlan {
    /** 保留的原树位（种子、树高、顺序与 V18 相同）。 */
    trees: FirTree[];
    /** 局部疏开的树位（同一原树位公式生成，仅从本版渲染与碰撞中移除）。 */
    removed: FirTree[];
    /** 穿过林心、连续可走的小径中心线（世界 XZ）。 */
    trails: FirGroveTrail[];
}

/**
 * 角色在树旁行走时树身可能挡住的最大水平半径：取树身碰撞环在脚位带
 * [地面−0.4 m, 地面+2.0 m] 内的最大水平外延（覆盖坡地脚位和 1.62 m 身高）。
 */
export function firBlockingRadius(t: FirTree, s = firShape(t)): number {
    const rows = firCollision(t, s);
    const lo = t.y - .4, hi = t.y + 2.0;
    let r = 0;
    const add = (x: number, z: number) => { r = Math.max(r, Math.hypot(x - t.x, z - t.z)); };
    for (let i = 0; i < rows.length; i++) {
        const ring = rows[i], next = rows[i + 1];
        for (let k = 0; k < ring.length; k++) {
            const p = ring[k];
            if (p.y >= lo && p.y <= hi) add(p.x, p.z);
            if (!next) continue;
            for (const q of [next[k % next.length], next[(k + 1) % next.length]]) {
                if (p.y === q.y) continue;
                for (const y of [lo, hi]) if ((p.y - y) * (q.y - y) <= 0) {
                    const f = (y - p.y) / (q.y - p.y);
                    add(p.x + (q.x - p.x) * f, p.z + (q.z - p.z) * f);
                }
            }
        }
    }
    return r;
}

// 疏林小径：本地坐标 u>0 朝会场中央开阔区、v 为 Z 偏移，统一按 side 映回世界。
// 主径（deg=0）从内缘穿过林心延伸到外缘；支径自林心放射，长度止于外围树环内。
// 东坡与普通林带重叠更多，多两条斜向支径；西坡保留较完整的外围树环。
const FIR_TRAIL_LENGTH = 20;
const FIR_TRAIL: Record<-1 | 1, { rays: readonly number[]; clear: number }> = {
    [-1]: { rays: [90, -90, 130], clear: .55 },
    [1]: { rays: [90, -90, 130, -130, 35, -35], clear: .6 },
};
function firTrail(side: -1 | 1, deg: number): [number, number][] {
    const toWorld = (u: number, v: number): [number, number] => [side * (45 - u), -106 + v];
    const points: [number, number][] = [];
    const steps = 96;
    if (deg === 0) {
        for (let i = 0; i <= steps; i++) {
            const u = -24 + 48 * i / steps;
            points.push(toWorld(u, -.04 * u + 2.6 * Math.sin(u * .21)));
        }
        return points;
    }
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        // 两端严格回到直线（sin(πt)=0），中段轻微蛇形，采样点间距保持连续。
        const w = Math.sin(Math.PI * t) * Math.sin(t * 4) * 1.8;
        points.push(toWorld(c * FIR_TRAIL_LENGTH * t - s * w, s * FIR_TRAIL_LENGTH * t + c * w));
    }
    return points;
}
function segmentDistance(px: number, pz: number, a: [number, number], b: [number, number]) {
    const ex = b[0] - a[0], ez = b[1] - a[1], len2 = ex * ex + ez * ez;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * ex + (pz - a[1]) * ez) / len2)) : 0;
    return Math.hypot(px - a[0] - t * ex, pz - a[1] - t * ez);
}
function polylineDistance(px: number, pz: number, points: [number, number][]) {
    let best = Infinity;
    for (let i = 0; i < points.length - 1; i++) best = Math.min(best, segmentDistance(px, pz, points[i], points[i + 1]));
    return best;
}

/**
 * 首站两坡局部疏林：保持螺旋树位公式、种子、树高与外围树环，只在林心小径
 * 走廊内移除挡道树——走廊半宽 = 该树自身树身阻挡半径 + 0.6 m 通行余量。
 * 小径相互连通成网，移除随小径成带分布，而非等距砍伐。
 */
export function firGrovePlan(): FirGrovePlan {
    const trees: FirTree[] = [], removed: FirTree[] = [], trails: FirGroveTrail[] = [];
    for (const side of [-1, 1] as const) {
        const { rays, clear } = FIR_TRAIL[side];
        const paths = [0, ...rays].map(deg => firTrail(side, deg));
        for (const points of paths) trails.push({ side, points });
        for (let i = 0; i < 88; i++) {
            const a = i * 2.39996, r = 2.9 * Math.sqrt(i);
            const x = side * (45 + Math.cos(a) * r), z = -106 + Math.sin(a) * r * .72;
            if (Math.hypot(x, z + 196) < 72 || nearestRail(x, z).gap < 15) continue;
            const seed = Math.sin(13.11 * i + side) * .5 + .5;
            const p = ground(x, z), h = 4 + seed * 9.5;
            const t: FirTree = { x: p.x, y: p.y, z: p.z, h, seed, side };
            const limit = firBlockingRadius(t) + clear;
            const onTrail = paths.some(points => polylineDistance(t.x, t.z, points) < limit);
            (onTrail ? removed : trees).push(t);
        }
    }
    return { trees, removed, trails };
}

// 首站两侧的阔叶林：碰撞按可见 firTrunk 树身收成窄轮廓（含板根与弓曲，顶端收进冠内，
// 不含树冠外扩），可见几何改为不对称板根、弓曲渐收粗树干（高低错开的侧枝）与顶点色圆冠。
// 冠层只用蓝青顶点色压出明暗，另加共享 rockTile 纵纹；图集加载成功后替换为更细的 garden-v3 冠卡。
function firs(root:Group, solids:RailStructureCollider[]){
    const hill=new Group();hill.name='霜松林';root.add(hill);
    // 同一份保留树表驱动回退渲染、图集 LOD 替换与碰撞，跨地图邻段共享同一几何。
    const { trees } = firGrovePlan();
    const material=new MeshStandardNodeMaterial({vertexColors:true,roughness:.78,metalness:.09,side:DoubleSide});
    // Shared rock detail: one sample, still the only fragment texture lookup.
    material.colorNode=vec3(texture(rockTile,uv()).r.sub(.575).mul(1.24).add(1));
    for(const side of [-1,1] as const){
        const grove=new Facets();
        for(const t of trees){
            if(t.side!==side)continue;
            // 树身窄碰撞：与可见树干共用同一副环顶点，不含三层锥与树冠外扩。
            const s=firShape(t);
            solids.push(structure('fir',t,firCollision(t,s)));
            // 回退树与图集树共用同一副弓曲树干/侧枝，保证轮廓与树皮哨兵区一致。
            addFirFallback(grove,t,s);
        }
        hill.add(grove.mesh(side<0?'霜林西坡':'霜林东坡',material));
    }
    loadFirNeedles(hill,trees);
}

export function addScenery(root:Group, stoneMat:Material, solids:RailStructureCollider[]) {
    firs(root,solids);
    const glow=new MeshBasicMaterial({vertexColors:true,transparent:true,blending:AdditiveBlending,
        side:DoubleSide,depthWrite:false,fog:false});
    glow.forceSinglePass=true;
    const east=new Group(), west=new Group(); east.name='月门'; west.name='晶谷'; root.add(east,west);
    const rockMat=makeRockMaterial();
    const ruins=new Facets(), outcrops=new Facets(), glints=new Facets();
    moonGate(ruins,outcrops,glints,solids);
    const rockUvRepeat=1/ROCK_TILE_METRES;
    east.add(ruins.mesh('碎月仪与岩脊',stoneMat,1/5),outcrops.mesh('裂纹岩体',rockMat,rockUvRepeat),glints.mesh('金星',glow));
    const floatingRocks=new Facets(), core=new Facets(), shell=new Facets(), ribbons=new Facets();
    crystalValley(floatingRocks,core,shell,ribbons,solids);
    west.add(floatingRocks.mesh('裂纹浮岛',rockMat,rockUvRepeat),core.mesh('晶心',crystalMaterial(false),rockUvRepeat),
        shell.mesh('冰壳',crystalMaterial(true),rockUvRepeat),
        ribbons.mesh('星河',glow));
}
