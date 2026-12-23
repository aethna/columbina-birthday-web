import { Color, DoubleSide, Float32BufferAttribute, Group, Mesh, MeshBasicMaterial, MeshStandardNodeMaterial, RepeatWrapping, SRGBColorSpace, Texture, TextureLoader, TSL, Vector3, type Object3D } from 'three/webgpu';
import { rockTile } from '../../core/shaders/worldHeight';
import { railLength, railPoint, railPose, SCALE, stops, TILE } from '../../core/world/railway';
import { CRATERS, worldHeightCPU } from '../../core/worldRegions';
import { WORLD_DEPTH, WORLD_SIZE } from '../../core/worldWrap';
import { VISTA_CLIP } from '../../core/world/visRadius';
import { sleeper, steel } from './kenneyTrack';
import { Facets } from './sceneryMesh';
import { addScenery } from './scenery';
import { court, stele } from './monuments';
import { boatCollider, paintedWood } from './crescentBoat';
import { skiff } from '../../core/world/moonSites';
import { structure, type RailStructureCollider as RailSolid } from './buildingCollision';
import { addStationInlay } from './stationInlay';

type Pier = {x: number; z: number; r: number};
type Point = (x:number,y:number,z:number)=>Vector3;
const slate=new Color(0x425168), stone=new Color(0x77869b), edge=new Color(0xbac6ce);
const gold=new Color(0xe7bb71), bronze=new Color(0x9c7951), recess=new Color(0x263446);
const iron=new Color(0x536074), silver=new Color(0xe3eff9);
const timber=[0x643f37,0x503631,0x765244,0x503939,0x624237].map(c=>new Color(c));

// +Z follows the rail. No banking: the car, platforms and both rails share one horizontal X axis.
function frame(d:number, station=false): Point {
    const center=new Vector3(), forward=new Vector3();
    railPose(d,center,forward,station?4*SCALE:.08);
    if (!station) railPoint(d,center);
    const right=new Vector3(forward.z,0,-forward.x).normalize();
    const up=forward.clone().cross(right);
    return (x,y,z)=>center.clone().addScaledVector(right,x).addScaledVector(up,y).addScaledVector(forward,z);
}

// Sweep one original Kenney spline-track tile between three cross sections. The rail head
// is 0.28 m wide; only its centre distance is scaled to the train, not its whole section.
function rails(batch:Facets, sections:Point[], tile:number, repeats:number) {
    const vertices=steel.points.map(([x,y,z])=>sections[2*z+1](Math.sign(x)*1.33+(x-Math.sign(x)*.3)*2.8,(y-.1)*2.35,0));
    for(const [a,b,c] of steel.faces) {
        const top=steel.points[a][1]+steel.points[b][1]+steel.points[c][1]>.29;
        batch.tri(vertices[a],vertices[b],vertices[c],top?silver:iron);
        // Brushed grain follows the curve. Across the head use width; on the web use height.
        const flat=steel.points[a][1]===steel.points[b][1] && steel.points[a][1]===steel.points[c][1];
        for(const j of [a,b,c]) {
            const [x,y,z]=steel.points[j];
            batch.coords.push((tile+z+.5)*repeats,flat?x*2.8:y*2.35);
        }
    }
}

function tie(batch:Facets, point:Point, i:number) {
    const vertices=sleeper.points.map(([x,y,z])=>point(x*1.33/.3,(y-.05)*3.4-.235,z*1.85));
    // The segment's first two islands are the two outer steel rail fasteners.
    for(const [a,b,c] of sleeper.faces) {
        const tint=a<16 ? bronze : timber[i%timber.length];
        batch.tri(vertices[a],vertices[b],vertices[c],tint);
        // Local X is always the long axis of the timber. Offset successive sleepers
        // within the tile, so their grain isn't stamped in the same place every time.
        const flat=sleeper.points[a][1]===sleeper.points[b][1] && sleeper.points[a][1]===sleeper.points[c][1];
        const end=sleeper.points[a][0]===sleeper.points[b][0] && sleeper.points[a][0]===sleeper.points[c][0];
        for(const j of [a,b,c]) {
            const [x,y,z]=sleeper.points[j];
            batch.coords.push((end?z*1.85:x*.74)+i*.137,(flat?z*1.85:y*3.4)+i*.379);
        }
    }
}

// Counterclockwise cross section: stone cornice, brass inlay and recessed steel box girder.
// No deep trusses over the moon lake: the continuous box passes from bank to bank.
const girder: [number,number,Color][]=[
    [2.29,-.395,recess], [-2.29,-.395,edge], [-2.4,-.485,stone], [-2.4,-.59,gold],
    [-2.4,-.65,slate], [-2.21,-.76,iron], [-2.21,-1.01,slate], [-2.03,-1.12,recess],
    [2.03,-1.12,slate], [2.21,-1.01,iron], [2.21,-.76,slate], [2.4,-.65,gold],
    [2.4,-.59,stone], [2.4,-.485,edge],
];
// Arc length around the girder: the broad underside and narrow returns must both
// retain detail. Close on three whole tiles; U also closes at the end of the line.
const rimUV=[0];
for(const [i,[x,y]] of girder.entries()) {
    const [tx,ty]=girder[(i+1)%girder.length];
    rimUV.push(rimUV[i]+Math.hypot(tx-x,ty-y));
}
const rimScale=3/rimUV[girder.length];
function span(batch:Facets, a:Point, b:Point, u0:number, u1:number) {
    const near=girder.map(([x,y])=>a(x,y,0)), far=girder.map(([x,y])=>b(x,y,0));
    for(let i=0;i<girder.length;i++) {
        const j=(i+1)%girder.length;
        batch.quad(near[i],near[j],far[j],far[i],girder[i][2]);
        const v0=rimUV[i]*rimScale,v1=rimUV[i+1]*rimScale;
        batch.coords.push(u0,v0, u0,v1, u1,v1, u1,v0);
    }
}

// The shaft tapers: unwrap its eight faces by ring order, not per-vertex normals.
// U closes at one turn; V is height in metres from the stone facing's lower edge.
type PierBatch={faces:Facets; shaft:number[]};

function pierMaterial() {
    const {abs,attribute,floor,fract,fwidth,mix,smoothstep,texture,uv,vec2,vec3}=TSL;
    const mat=new MeshStandardNodeMaterial({vertexColors:true,roughness:.86,metalness:.09});
    mat.name='高架 · 错缝青石';
    const p=uv(), facing=attribute('pierFacing','float');
    // Two repeats of the existing R8 tile per turn. A broad, slightly recessed
    // stone course stays visible after the grain has filtered down to coarse mips.
    const grain=texture(rockTile,p.mul(vec2(2,.43))).r.sub(.575);
    const course=p.y.div(1.15), height=fract(course);
    const stagger=fract(floor(course).mul(.5));
    const along=p.x.mul(4), across=fract(along.add(stagger));
    // Take derivatives before wrapping or staggering, so a seam can't widen itself.
    const hAA=fwidth(course).mul(.5).max(.002), vAA=fwidth(along).mul(.5).max(.002);
    const bed=smoothstep(hAA.negate().add(.038),hAA.add(.038),abs(height.sub(.5)).negate().add(.5));
    const joint=smoothstep(vAA.negate().add(.019),vAA.add(.019),abs(across.sub(.5)).negate().add(.5));
    const lip=smoothstep(.05,.13,height).sub(smoothstep(.13,.24,height));
    const contrast=smoothstep(.10,.40,hAA.max(vAA)).oneMinus();
    const ashlar=bed.mul(joint).sub(1).mul(.65).add(lip.mul(.30)).add(stagger.sub(.25).mul(.46));
    const shade=ashlar.mul(contrast).add(grain.mul(1.35)).add(1).max(.22);
    // The cap and foot use the same filtered grain, not the shaft's masonry joints.
    mat.colorNode=vec3(mix(grain.mul(.92).add(1),shade,facing));
    return mat;
}

// Vertical octagonal shafts on real ground, including where the top follows a grade.
function pillar(batch:PierBatch, piers:Pier[], solids:RailSolid[], point:Point, x:number, y:number, z:number, small=false) {
    const top=point(x,y,z), lake=CRATERS[0];
    if(Math.hypot(top.x-lake.x,top.z-lake.z)<62) return;
    const u=point(x+1,y,z).sub(top), v=new Vector3(-u.z,0,u.x);
    const ring=(sx:number,sz:number,level:number)=>Array.from({length:8},(_,i)=>{
        const theta=Math.PI*(i+.5)/4;
        return top.clone().addScaledVector(u,sx*Math.cos(theta)).addScaledVector(v,sz*Math.sin(theta)).setY(level);
    });
    const r=small?.48:1.24;
    const footing=ring(r,r,0).map(p=>worldHeightCPU(p.x,p.z));
    const ground=worldHeightCPU(top.x,top.z);
    let prev=ring(r,r,Math.min(ground,...footing)-.25);
    const profile=[prev];
    const band=(sx:number,sz:number,h:number,color:Color,highlight=color,facing=0)=>{
        const next=ring(sx,sz,h);
        batch.faces.sides(prev,next,color,highlight);
        for(let i=0;i<8;i++) {
            const a=i/8,b=(i+1)/8, rise=h-prev[i].y;
            batch.faces.coords.push(a,0, a,rise, b,rise, b,0);
            batch.shaft.push(facing,facing,facing,facing);
        }
        profile.push(next); prev=next;
    };
    const base=ground+r*.58, shaft=r*.68, collar=top.y-r*.92;
    band(r,r,base,slate,stone);
    band(r*.83,r*.83,base+.15,edge);
    band(shaft,shaft,base+.22,bronze);
    band(shaft*.83,shaft*.83,collar,stone,slate,1);
    band(shaft,shaft,collar+.09,gold);
    band(r*1.76,r*.84,top.y-.18,slate,stone);
    band(r*1.76,r*.84,top.y+.12,edge);
    batch.faces.cap(prev,stone);
    for(let i=2;i<prev.length;i++) {
        // Match cap()'s upward triangle fan, compensating for the wall's UV scale.
        for(const p of [prev[0],prev[i],prev[i-1]])batch.faces.coords.push(p.x/6,p.z/(3*.43));
        batch.shaft.push(0,0,0);
    }
    piers.push({x:top.x,z:top.z,r});
    solids.push(structure('pier',top,profile));
}

function station(batch:Facets, columns:PierBatch, piers:Pier[], solids:RailSolid[], d:number, theme:number) {
    const point=frame(d,true);
    // The engine is wider than the coach. Leave the inner edge at -3.60 and let the train
    // extend its boarding plate across that gap only while the coach door is aligned.
    const outline=(inset:number,y:number)=>{
        const dx=1.5-inset, dz=3.4-inset, cut=.23;
        return [[-dx+cut,-dz],[dx-cut,-dz],[dx,-dz+cut],[dx,dz-cut],[dx-cut,dz],
            [-dx+cut,dz],[-dx,dz-cut],[-dx,-dz+cut]].map(([x,z])=>point(x-5.1,y,z-6.6));
    };
    const bottom=outline(.22,1.41), plinth=outline(.05,1.57), rim=outline(0,1.83);
    const trim=outline(0,1.9), surface=outline(.07,2.01);
    batch.cap(bottom,slate,false);
    batch.sides(bottom,plinth,slate,stone); batch.sides(plinth,rim,stone);
    batch.sides(rim,trim,gold); batch.sides(trim,surface,edge); batch.cap(surface,stone);
    for(const z of [-9.45,-3.75]) pillar(columns,piers,solids,point,-4.25,1.44,z,true);

    // Match the entrance stones to the terrain instead of placing a single floating slab
    // over the slope. The central path and the entire door side remain clear.
    const ground=(x:number,z:number,offset:number)=>{
        const p=point(x,2.01,z);
        return p.setY(worldHeightCPU(p.x,p.z)+offset);
    };
    // Hidden joint walls traded for the ground inlay. The east-facing walls are
    // always duplicates; the south cut is ordered from the platform side inward,
    // keeping the joints beside the call bell fully modelled longest.
    const southCut=[43,36,40,33][Math.max(0,Math.min(3,theme))];
    for(let i=0;i<TILE.cols;i++) for(let j=0;j<TILE.rows;j++) {
        const x=TILE.x+TILE.width*i, z=TILE.z+TILE.length*j;
        const tile=(h:number)=>[[.012,.012],[.738,.012],[.738,.743],[.012,.743]].map(([dx,dz])=>ground(x+dx,z+dz,h));
        const lo=tile(-.18), top=tile(TILE.height);
        // Every tile keeps its four exposed edges. The east and south walls that
        // face the 24 mm joints are hidden duplicates of the neighbouring wall.
        for(let k=0;k<4;k++) {
            if(k===1 && i<TILE.cols-1) continue;
            if(k===0 && j>0 && (TILE.cols-1-i)*(TILE.rows-1)+(j-1)<southCut) continue;
            const n=(k+1)%4;
            batch.quad(lo[k],top[k],top[n],lo[n],slate);
        }
        batch.cap(top,(i+j)%3?stone:edge);
    }
    // Paired gold inlays guide the eye across the approach to the open side of the coach.
    for(const x of [-6.28,-3.92]) {
        batch.quad(point(x,2.016,-9.64),point(x,2.016,-3.56),point(x+.05,2.016,-3.56),point(x+.05,2.016,-9.64),gold);
    }
    for(const z of [-9.64,-3.56]) {
        batch.quad(point(-6.28,2.016,z-.025),point(-6.28,2.016,z+.025),point(-3.87,2.016,z+.025),point(-3.87,2.016,z-.025),gold);
    }
    addStationInlay(batch,point,ground,theme);
}

// 地面候车区的黄铜按铃。钟裙、按钮、灯环共用一批顶点色，不增加动态光源。
function callBell(stop:typeof stops[number],piers:Pier[],solids:RailSolid[],material:MeshBasicMaterial){
    const batch=new Facets(),{x,z}=stop.bell,y=worldHeightCPU(x,z)+TILE.height;
    const sky=new Color(0x9beaff).multiplyScalar(1.7),light=new Color(0xffe49a).multiplyScalar(1.35);
    const ring=(r:number,h:number)=>Array.from({length:16},(_,i)=>{
        const a=i*Math.PI/8;return new Vector3(x+r*Math.cos(a),y+h,z+r*Math.sin(a));
    });
    let prev=ring(.43,-.2);
    const band=(r:number,h:number,c:Color,top=c)=>{
        const next=ring(r,h);batch.sides(prev,next,c,top);prev=next;
    };
    band(.43,.08,slate);band(.35,.13,gold);band(.24,.16,recess);band(.17,.84,recess,slate);
    band(.19,.88,sky);band(.39,.96,bronze,gold);band(.39,1.02,recess);band(.35,1.04,sky);
    band(.31,1.07,bronze);band(.36,1.11,light);band(.27,1.15,gold,bronze);
    band(.245,1.29,bronze,gold);band(.19,1.37,gold,light);band(.05,1.41,gold);
    band(.05,1.48,bronze);band(.115,1.49,light);band(.115,1.54,gold);batch.cap(prev,sky);
    const r=.42;
    piers.push({x,z,r});
    solids.push({kind:'bell',x,z,yMin:y-.2,yMax:y+1.54,radius:r,reach:r});
    return batch.mesh(stop.name+'·召车铃',material);
}

export function buildViaduct(): Group {
    const root=new Group(), track=new Group(), platforms=new Group();
    root.name='环湖高架'; track.name='双轨'; platforms.name='站台'; root.add(track,platforms);
    const piers:Pier[]=[],solids:RailSolid[]=[]; root.userData.piers=piers;root.userData.solidColliders=solids;
    const stoneMat=new MeshStandardNodeMaterial({vertexColors:true,roughness:.78,metalness:.09});
    // The shared R8 tile averages .575 in linear space; modulate, don't tint the vertex paint.
    stoneMat.colorNode=TSL.vec3(TSL.texture(rockTile,TSL.uv()).r.sub(.575).mul(1.18).add(1));
    // The railway, scenery and train now share the same distance response.
    const railMat=new MeshStandardNodeMaterial({vertexColors:true,roughness:.34,metalness:.55});
    railMat.colorNode=TSL.vec3(TSL.texture(rockTile,TSL.uv()).r.sub(.575).mul(.40).add(1));
    const chunks=10, tiles=24, step=railLength/(chunks*tiles);
    const repeats=Math.round(railLength/4)/(chunks*tiles);
    for(let i=0;i<chunks;i++) {
        const bed=new Facets(), tracks=new Facets();
        for(let j=0;j<tiles;j++) {
            const k=i*tiles+j;
            const a=frame(k*step), m=frame((k+.5)*step), b=frame((k+1)*step);
            rails(tracks,[a,m,b],k,repeats);
            span(bed,a,m,k*repeats,(k+.5)*repeats); span(bed,m,b,(k+.5)*repeats,(k+1)*repeats);
            for(let t=0;t<3;t++) tie(bed,frame((k+(t+.5)/3)*step),k*3+t);
        }
        track.add(bed.mesh(`桥面与枕木 ${i}`,stoneMat), tracks.mesh(`钢轨 ${i}`,railMat));
    }
    // Group columns geographically; do not force the whole loop into a single bounding sphere.
    const pierMat=pierMaterial();
    const batches=Array.from({length:6},():PierBatch=>({faces:new Facets(),shaft:[]}));
    for(let i=0;i<36;i++) pillar(batches[Math.floor(i/6)],piers,solids,frame((i+.5)*railLength/36),0,-1.08,0);
    const bellMat=new MeshBasicMaterial({vertexColors:true});
    for(const [i,stop] of stops.entries()) {
        const slab=new Facets(); station(slab,batches[Math.floor(stop.d*6/railLength)],piers,solids,stop.d,i);
        platforms.add(slab.mesh(stop.name,stoneMat,1/3),callBell(stop,piers,solids,bellMat));
    }
    batches.forEach(({faces,shaft},i)=>{
        const mesh=faces.mesh(`桥墩 ${i}`,pierMat);
        mesh.geometry.setAttribute('pierFacing',new Float32BufferAttribute(shaft,1));
        track.add(mesh);
    });
    addScenery(root,stoneMat,solids);
    return root;
}

// Both wood and stone use model-local UVs on every wrapped copy.
function landmarkMaterial(boat:boolean) {
    const {attribute,uv,vec2,vec3,texture,mix,smoothstep,positionLocal,bumpMap}=TSL;
    const mat=new MeshStandardNodeMaterial({vertexColors:true,side:DoubleSide});
    mat.name=boat?'弯月舟 · 蓝紫漆木与银饰':'月坛 · 风化石与嵌铜';
    const f=attribute('finish','vec4'), p=uv();
    const metal=f.x,baseRough=f.y,relief=f.z;
    mat.metalnessNode=metal;
    if(boat){
        // Use real walnut grain for value/height/roughness only; vertex color remains blue-violet.
        const diffuse=typeof document==='undefined'?new Texture():new TextureLoader().load('/rail/walnut.webp');
        diffuse.name='walnut';diffuse.colorSpace=SRGBColorSpace;diffuse.wrapS=diffuse.wrapT=RepeatWrapping;diffuse.anisotropy=4;
        const surfaceMap=typeof document==='undefined'?new Texture():new TextureLoader().load('/rail/walnut-surface.webp');
        surfaceMap.name='walnut-surface';surfaceMap.wrapS=surfaceMap.wrapT=RepeatWrapping;surfaceMap.anisotropy=4;
        mat.userData.woodGrainMap=diffuse;mat.userData.woodSurfaceMap=surfaceMap;
        const grain=texture(diffuse,p),surface=texture(surfaceMap,p),wood=TSL.step(.5,f.w);
        const luminance=grain.r.mul(.2126).add(grain.g.mul(.7152)).add(grain.b.mul(.0722));
        mat.colorNode=vec3(luminance.sub(.5).mul(.78).mul(wood).add(1));
        mat.normalNode=bumpMap(surface.r,relief.mul(wood));
        mat.roughnessNode=baseRough.add(surface.g.sub(.5).mul(.7).mul(wood)).clamp(.24,.96);
    }else{
        const grain=texture(rockTile,p.mul(3.8)).r;
        const grit=grain.sub(.575);
        mat.roughnessNode=baseRough.add(grit.mul(-.35)).clamp(.13,.96);
        mat.normalNode=bumpMap(grain,relief);
        const vein=texture(rockTile,vec2(p.x.mul(.47).add(p.y.mul(.18)),p.y.mul(.72))).r.sub(.575);
        const chips=texture(rockTile,p).r.sub(.575);
        const wear=chips.mul(.98).add(vein.mul(1.34)).add(grit.mul(.52));
        const foot=smoothstep(1.4,7,positionLocal.y).mul(.20).add(.8);
        const mineral=vec3(1.18,1,.83).mul(wear).add(1).max(.23).mul(foot);
        const brass=vec3(1.45,1.19,.96).mul(grit.mul(.62).add(1));
        mat.colorNode=mix(mineral,brass,metal);
    }
    return mat;
}

/** Fixed stone batches. The asynchronously loaded boat gets its own periodic view. */
export function buildLandmarks() {
    const root=new Group(),solids:RailSolid[]=[];
    root.name='双坛与弯月舟';root.userData.solidColliders=solids;
    const stone=landmarkMaterial(false);
    for(const i of [0,1])root.add(court(i).mesh(i?'天衡·环坛':'月晷·圆坛',stone,.17),
        stele(i,solids).mesh(i?'天衡·悬碑':'月晷·折碑',stone,.15));
    return root;
}

export function mountMoonBoat(root:Group,solids:RailSolid[]) {
    const parts=['Hull','Lining','Seat','Meadow','Leaves'].map(name=>{
        const mesh=root.getObjectByName(name) as Mesh | undefined;
        if(!mesh?.isMesh || !mesh.geometry.attributes.color)throw Error('弯月舟缺少部件或顶点漆色');
        return mesh;
    });
    const wood=landmarkMaterial(true);
    const flowers=new MeshBasicMaterial({vertexColors:true,side:DoubleSide});
    flowers.name='月夜花海 V4 · 白枝Siraeda';
    for(const m of parts){
        const geo=m.geometry,{position,color}=geo.attributes;
        if(Array.isArray(m.material))m.material.forEach(material=>material.dispose());
        else m.material.dispose();
        if(m.name==='Meadow'||m.name==='Leaves')m.material=flowers;
        else {
            const {finish,uv}=paintedWood(m.name,position,color);
            geo.setAttribute('finish',new Float32BufferAttribute(finish,4));
            geo.setAttribute('uv',new Float32BufferAttribute(uv,2));
            m.material=wood;
        }
        geo.translate(skiff.x,skiff.y,skiff.z);
        m.userData.clip=84;
    }
    parts[0].name='弯月舟';parts[0].userData.flowerCount=parts[3].userData.flowerCount;
    root.name='月亮船 · 右船';
    solids.push(boatCollider());
    return root;
}

/** 雾距已超过半个 Z 周期。每个静态批次按包围盒显示视域内的副本，不能在
 *  z=122 把整条桥从玩家面前搬走。只复用 Mesh 外壳，共用几何、材质和一套碰撞体。 */
export function createRailView(line: Group) {
    const extras = new Group();
    extras.name = '高架邻段';
    type RailViewBatch = {
        views: Mesh[]; geometry: Mesh['geometry']; material: Mesh['material'];
        minX:number; minZ:number; maxX:number; maxZ:number; clip:number;
    };
    const batches: RailViewBatch[] = [];
    line.traverse((mesh:Object3D)=>{
        if (!(mesh instanceof Mesh)) return;
        const g=mesh.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        const {min,max}=g.boundingBox!;
        batches.push({views:[mesh],geometry:g,material:mesh.material,
            minX:min.x,minZ:min.z,maxX:max.x,maxZ:max.z,clip:mesh.userData.clip??VISTA_CLIP});
    });
    line.add(extras);
    // 图集与树皮异步落地时只替换母本 Mesh 的引用；邻段（包括暂时隐藏的副本）
    // 必须在同一帧更新到同一几何/材质，且按新几何重算包围盒供视距剔除使用。
    // 仅比较引用，不遍历场景、不新建几何或材质。
    const sync=(batch:RailViewBatch)=>{
        const source=batch.views[0];
        if(source.geometry!==batch.geometry) {
            const g=source.geometry;
            g.computeBoundingBox();
            const {min,max}=g.boundingBox!;
            batch.geometry=g;
            batch.minX=min.x;batch.minZ=min.z;batch.maxX=max.x;batch.maxZ=max.z;
            for(const view of batch.views)view.geometry=g;
        }
        if(source.material!==batch.material) {
            batch.material=source.material;
            for(const view of batch.views)view.material=source.material;
        }
    };
    return (x:number,z:number)=>{
        // 先区间求交，再剔除视距圆外的角部，视锥仍由 Three 负责。
        for(const batch of batches) {
            sync(batch);
            const {views,minX,minZ,maxX,maxZ,clip}=batch;
            const x0=Math.ceil((x-clip-maxX)/WORLD_SIZE), x1=Math.floor((x+clip-minX)/WORLD_SIZE);
            const z0=Math.ceil((z-clip-maxZ)/WORLD_DEPTH), z1=Math.floor((z+clip-minZ)/WORLD_DEPTH);
            let count=0;
            for(let i=x0;i<=x1;i++) for(let j=z0;j<=z1;j++) {
                const ox=i*WORLD_SIZE,oz=j*WORLD_DEPTH;
                const dx=Math.max(minX+ox-x,x-maxX-ox,0), dz=Math.max(minZ+oz-z,z-maxZ-oz,0);
                if(dx*dx+dz*dz>clip*clip)continue;
                if(count===views.length) {
                    const view=views[0].clone(false);
                    view.name+=' · 邻段';
                    extras.add(view);
                    views.push(view);
                }
                const view=views[count++];
                view.position.set(ox,0,oz);
                view.visible=true;
            }
            for(let i=count;i<views.length;i++) views[i].visible=false;
        }
    };
}
