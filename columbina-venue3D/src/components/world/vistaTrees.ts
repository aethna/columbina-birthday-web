// 远树只存一套枝叶原型。坐标系和近树一致：原点在根部，树高约为 1。
// 根位、转向、胖瘦与蓝/青色号仍来自森林的种子，不使用相机位置或帧号选形。
import type { Tier } from '../../core/quality';

const foliage = {
    high:     {keep:1,   scale:1},
    balanced: {keep:.45, scale:1.3},
    low:      {keep:.30, scale:1.5},
};

type Point = [number,number,number];
type Habit = {fork:number; reach:number; rise:number; tuft:number; count:number; lean:number; depth:number};
const habits:Record<string,Habit> = {
    f_oak:      {fork:.40,reach:.23,rise:.19,tuft:.145,count:6,lean:.026,depth:.86},
    oakFork:    {fork:.32,reach:.25,rise:.28,tuft:.135,count:5,lean:-.07,depth:1},
    f_tall:     {fork:.52,reach:.15,rise:.16,tuft:.116,count:5,lean:-.02,depth:1.12},
    tallLean:   {fork:.45,reach:.18,rise:.28,tuft:.11,count:6,lean:.078,depth:1.04},
    f_umbrella: {fork:.50,reach:.34,rise:.12,tuft:.173,count:7,lean:-.05,depth:.62},
    f_weeping:  {fork:.30,reach:.23,rise:.14,tuft:.155,count:7,lean:.03,depth:1.44},
    f_bushy:    {fork:.12,reach:.37,rise:.36,tuft:.24,count:6,lean:.05,depth:.98},
    f_blob:     {fork:.23,reach:.26,rise:.21,tuft:.205,count:5,lean:-.06,depth:1.05},
};
export const treeForms = Object.keys(habits);
export function treeForm(key:string, rot:number) {
    if (Math.sin(rot*7) > 0) {
        if (key==='f_oak') return 'oakFork';
        if (key==='f_tall') return 'tallLean';
    }
    return habits[key] ? key : 'f_oak';
}

function randomStream(seed:number) {
    let state=seed;
    return ()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296};
}

// 共用图集：圆阔叶、斜尖叶和垂叶。中心压实，外沿留透光小孔。
// 亮度同时充当笔触，缩小时交给 mip 过滤，不依赖屏幕坐标噪声。
export function leafSpray() {
    const canvas=document.createElement('canvas');
    canvas.width=3*192;canvas.height=192;
    const c=canvas.getContext('2d')!;
    const rand=randomStream(917);
    for(let kind=0;kind<3;kind++){
        c.setTransform(1,0,0,1,96+kind*192,96);
        for(let k=0;k<40;k++){
            const a=2.4*k, reach=k<12 ? 32*rand() : 36+rand()*29;
            const x=reach*Math.cos(a),y=reach*Math.sin(a);
            for(let j=0;j<23;j++){
                const t=rand()*Math.PI*2, r=Math.sqrt(rand())*(k<12?29:16);
                const px=x+r*Math.cos(t),py=y+r*Math.sin(t);
                const l=Math.round(114+rand()*116-py*.40);
                c.fillStyle=`rgb(${l},${l},${l})`;
                c.beginPath();
                const turn=kind===2 ? Math.PI/2+.32*Math.sin(t) : kind===1 ? -.9+.6*Math.cos(a) : t;
                c.ellipse(px,py,(kind===0?5:8)+rand()*5,kind===0 ? 5 : 2.8,turn,0,2*Math.PI);
                c.fill();
            }
        }
    }
    return canvas;
}

export function treePrototype(form:string,tier:Tier='high') {
    const p=habits[form], rand=randomStream(3403+treeForms.indexOf(form)*193);
    const {keep,scale}=foliage[tier];
    const leaf=form==='f_weeping'?2:(form==='f_tall'||form==='tallLean'||form==='f_umbrella'?1:0);
    const position:number[]=[], normal:number[]=[], uv:number[]=[], color:number[]=[], index:number[]=[];
    // 断面沿高度逐级收细；每个分枝的起点就在主干折点上。
    function stem(nodes:Point[],radii:number[],sides:number){
        let prev=-1;
        for(let j=0;j<nodes.length;j++){
            const [x,y,z]=nodes[j], start=position.length/3;
            for(let k=0;k<sides;k++){
                const angle=k*Math.PI*2/sides, dx=Math.cos(angle),dz=Math.sin(angle);
                position.push(x+radii[j]*dx,y,z+radii[j]*dz);
                normal.push(dx,.07,dz);uv.push(-1,0);
                const light=.64+.22*dx+.12*y;
                color.push(light*.22,light*.155,light*.155);
                if(prev>=0){
                    const next=(k+1)%sides;
                    index.push(prev+k,start+k,prev+next,prev+next,start+k,start+next);
                }
            }
            prev=start;
        }
    }
    // 三个不同斜面的叶丛：两个侧面加一个偏斜顶面，俯拍也不会只剩十字线。
    function spray([x,y,z]:Point,r:number,shade:number,retain=true){
        // 各档消耗相同的随机序列；抽掉叶簇不会改变下一根树枝的朝向和长度。
        r*=scale;
        const angle=rand()*Math.PI, depth=r*p.depth;
        for(let j=0;j<3;j++){
            const turn=angle+j*1.49, dx=Math.cos(turn),dz=Math.sin(turn);
            const tilt=j===2 ? 1.28 : .26+rand()*.35;
            if(!retain)continue;
            const start=position.length/3;
            for(const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,1]]){
                const h=v*(j===2?r:depth)*Math.cos(tilt), w=v*r*Math.sin(tilt);
                position.push(x+u*r*dx-w*dz,y+h,z+u*r*dz+w*dx);
                normal.push(.46*(u*dx-v*dz),.84+.25*v,.46*(u*dz+v*dx));
                uv.push((leaf+.5+u*.5)/3,.5+v*.5);
                const l=shade*(1+v*(j===2?.10:.39));
                color.push(l*(1+.14*v),l,l*(1-.08*v));
            }
            index.push(start,start+2,start+1,start,start+3,start+2);
        }
    }
    const joint:Point=[p.lean*.36,p.fork,.018], crown:Point=[p.lean,.98-p.tuft*p.depth*.77,0];
    stem([[0,-.04,0],[-.009,p.fork*.53,0],joint,crown],[.022,.016,.014,.004],6);
    // 不按单张裁：完整三个斜面一起保留，优先外沿主枝与树顶，最后才补内部交叠。
    const tufts=p.count*2+Math.ceil(p.count/2)+2;
    const target=Math.round(tufts*keep);
    const tips=Math.min(p.count,target-1);
    for(let i=0;i<p.count;i++){
        const a=i*2.4+rand()*.45,dx=Math.cos(a),dz=Math.sin(a);
        const reach=p.reach*(.74+rand()*.39),t=i/(p.count-1);
        const tip:Point=[p.lean+reach*dx,crown[1]-.055-p.rise*(1-t)+.046*(rand()-.5),reach*dz];
        const elbow:Point=[joint[0]+reach*(.59*dx+.15*dz),p.fork+(tip[1]-p.fork)*(.31+.25*t),reach*(.48*dz-.15*dx)];
        const side:Point=[tip[0]-.17*reach*dx+.38*reach*dz,tip[1]+.047,tip[2]-.17*reach*dz-.38*reach*dx];
        stem([joint,elbow,tip],[.010,.006,.002],4);
        stem([elbow,side],[.006,.002],3);
        const r=p.tuft*(.91+rand()*.21);
        // 枝序按黄金角绕干分布，从低到高。轻量档少一枝叶，空位留在有树顶遮盖的上层。
        spray(tip,r,.74+t*.44,i<tips);
        spray(side,r*.69,1.06+t*.32,tier==='high'||i<target-tips-2);
        if(i%2===0)spray([tip[0]*.62,tip[1]+.07,tip[2]*.6],r*.81,1.16,tier==='high');
    }
    spray(crown,p.tuft*1.15,1.32);
    spray([p.lean*.6,crown[1]-.096,-.05],p.tuft*1.18,.79,target>tips+1);
    return {position,normal,color,uv,index,leaf};
}

type LeafGeometry = {
    attributes:{position:{array:Float32Array;count:number}};
    index:{array:Uint16Array|Uint32Array}|null;
    setIndex(indices:number[]):unknown;
};

/** 只在加载森林的叶材质组时运行一次。部分模型同一张叶片在 UV 缝处分裂，
 * 还有的用 1 至 6 个三角形描述一片叶子。按位置连通域整片取舍，不按三角对猜。 */
export function reduceLeafGeometry(g:LeafGeometry,tier:Tier){
    if(tier==='high'||!g.index)return;
    const {keep,scale}=foliage[tier];
    const {array:xyz,count}=g.attributes.position, indices=g.index.array;
    const parent=new Int32Array(count);
    const root=(i:number)=>{
        while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i];}
        return i;
    };
    // 仅为判连通性临时合并重合点，不焊接实际顶点；保留法线、颜色和纹理缝。
    const seen=new Map<number,number>();
    for(let i=0;i<count;i++){
        const k=3*i, hash=xyz[k]+xyz[k+1]*37+xyz[k+2]*137;
        const prev=seen.get(hash);
        if(prev!==undefined&&xyz[3*prev]===xyz[k]&&xyz[3*prev+1]===xyz[k+1]&&xyz[3*prev+2]===xyz[k+2]){
            parent[i]=prev;
        }else{
            parent[i]=i;
            seen.set(hash,i);
        }
    }
    for(let k=0;k<indices.length;k+=3){
        const a=root(indices[k]);
        parent[root(indices[k+1])]=a;
        parent[root(indices[k+2])]=a;
    }
    const min=new Float32Array(count*3).fill(Infinity),max=new Float32Array(count*3).fill(-Infinity);
    const selected=new Uint8Array(count),rand=randomStream(1729);
    for(let i=0;i<count;i++){
        const id=root(i);
        if(i===id&&rand()<keep)selected[id]=1;
        for(let d=0;d<3;d++){
            const k=3*id+d,v=xyz[3*i+d];
            min[k]=Math.min(min[k],v);max[k]=Math.max(max[k],v);
        }
    }
    const reduced:number[]=[];
    for(let i=0;i<count;i++){
        const id=root(i);
        if(!selected[id])continue;
        for(let d=0;d<3;d++){
            const center=(min[3*id+d]+max[3*id+d])*.5;
            xyz[3*i+d]=center+(xyz[3*i+d]-center)*scale;
        }
    }
    for(let k=0;k<indices.length;k+=3){
        if(selected[root(indices[k])])reduced.push(indices[k],indices[k+1],indices[k+2]);
    }
    g.setIndex(reduced);
}
