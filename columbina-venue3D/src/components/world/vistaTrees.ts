// 远树只存一套枝叶原型。坐标系和近树一致：原点在根部，树高约为 1。
// 根位、转向、胖瘦与蓝/青色号仍来自森林的种子，不使用相机位置或帧号选形。
import type { Tier } from '../../core/quality';
import type { BufferGeometry } from 'three/webgpu';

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
    // 管状断面沿折点逐级收细；主干与侧枝共用同一套断面，低档只裁叶簇不裁枝干。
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
        // 每簇的朝向、纵向拉长与三个面的倾角都独立抽取，避免同一棵树里出现规则重复的菱形牌。
        const angle=rand()*Math.PI*2, depth=r*p.depth*(.86+rand()*.30);
        for(let j=0;j<3;j++){
            const top=j===2;
            const turn=angle+j*2.09+(top?0:(rand()-.5)*.7), dx=Math.cos(turn),dz=Math.sin(turn);
            const tilt=top ? 1.21+rand()*.14 : .24+rand()*.34;
            if(!retain)continue;
            const start=position.length/3;
            for(const [u,v] of [[-1,-1],[1,-1],[1,1],[-1,1]]){
                const h=v*(top?r:depth)*Math.cos(tilt), w=v*r*Math.sin(tilt);
                position.push(x+u*r*dx-w*dz,y+h,z+u*r*dz+w*dx);
                normal.push(.46*(u*dx-v*dz),.84+.25*v,.46*(u*dz+v*dx));
                uv.push((leaf+.5+u*.5)/3,.5+v*.5);
                const l=shade*(1+v*(top?.10:.39));
                color.push(l*(1+.14*v),l,l*(1-.08*v));
            }
            index.push(start,start+2,start+1,start,start+3,start+2);
        }
    }
    // 冠高由树形决定；主干取五个折点，根部外扩、下段先偏出、上段回弯到冠心，不再是一根直杆。
    const topY=.98-p.tuft*p.depth*.77;
    const sway=(.028+rand()*.024)*(p.depth<.7?1.25:1);
    const trunk:Point[]=[
        [0,-.04,0],
        [p.lean*.14+sway*.68,topY*.24,-sway*.34],
        [p.lean*.38-sway*.56,topY*.50,sway*.52],
        [p.lean*.72+sway*.48,topY*.76,-sway*.42],
        [p.lean,topY,0],
    ];
    stem(trunk,[.034,.026,.018,.011,.0045],6);
    // 在主干中心线上按高度取挂点，让侧枝从不同高度长出，而不是集中成一个 Y 形分叉。
    function onTrunk(y:number):Point {
        let i=1;
        while(i<trunk.length-1 && trunk[i][1]<y)i++;
        const a=trunk[i-1], b=trunk[i], f=Math.max(0,Math.min(1,(y-a[1])/((b[1]-a[1])||1)));
        return [a[0]+(b[0]-a[0])*f,y,a[2]+(b[2]-a[2])*f];
    }
    // 不按单张裁：完整三个斜面一起保留，优先外沿主枝与树顶，最后才补内部交叠。
    const tufts=p.count*2+Math.ceil(p.count/2)+2;
    const target=Math.round(tufts*keep);
    const tips=Math.min(p.count,target-1);
    for(let i=0;i<p.count;i++){
        // 枝序仍按黄金角绕干，但挂点高度、枝长和弯曲方向各自带扰动。
        const t=Math.max(0,Math.min(1,(i+.35+(rand()-.5)*.7)/p.count));
        const a=i*2.39996+rand()*.75, dx=Math.cos(a), dz=Math.sin(a);
        const reach=p.reach*(.72+rand()*.46);
        const ay=p.fork*.72+(topY-p.fork*.72)*(.08+.86*t);
        const [ax,,az]=onTrunk(ay);
        const tipY=topY-.02-p.rise*(1-t)*.92+.05*(rand()-.5);
        const bow=(rand()-.5)*.6;
        const elbowY=ay+(tipY-ay)*(.36+rand()*.22);
        const elbow:Point=[ax+reach*.50*dx-reach*.15*bow*dz,elbowY,az+reach*.50*dz+reach*.15*bow*dx];
        const tip:Point=[ax+reach*dx,tipY,az+reach*dz];
        stem([[ax,ay,az],elbow,tip],[.012,.007,.0022],3);
        const tw=a+(rand()<.5?-1:1)*(.5+rand()*.45), sr=reach*(.34+rand()*.16);
        const side:Point=[elbow[0]+sr*Math.cos(tw),elbow[1]+(tipY-elbowY)*(.30+rand()*.25)+.02,elbow[2]+sr*Math.sin(tw)];
        stem([elbow,side],[.006,.0018],3);
        const r=p.tuft*(.86+rand()*.28);
        // 枝序按黄金角绕干分布，从低到高。轻量档少一枝叶，空位留在有树顶遮盖的上层。
        spray(tip,r,.74+t*.44,i<tips);
        spray(side,r*.69,1.06+t*.32,tier==='high'||i<target-tips-2);
        if(i%2===0)spray([ax+reach*.58*dx,tipY+.065,az+reach*.58*dz],r*.81,1.16,tier==='high');
    }
    const crown:Point=[p.lean+(rand()-.5)*.02,topY+.012,(rand()-.5)*.02];
    const lower:Point=[p.lean*.62+(rand()-.5)*.03,topY-.085,-.04+(rand()-.5)*.03];
    spray(crown,p.tuft*1.15,1.32);
    spray(lower,p.tuft*1.18,.79,target>tips+1);
    return {position,normal,color,uv,index,leaf};
}

/** 只在加载森林的叶材质组时运行一次。部分模型同一张叶片在 UV 缝处分裂，
 * 还有的用 1 至 6 个三角形描述一片叶子。按位置连通域整片取舍，不按三角对猜。 */
export function reduceLeafGeometry(g:BufferGeometry,tier:Tier){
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
