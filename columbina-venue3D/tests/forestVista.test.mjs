import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
const src = new URL('../src/', import.meta.url).href;
registerHooks({resolve(id,ctx,next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id,ctx);
}});
globalThis.window = {location:{search:''}};
const f = await import('../src/core/forest.ts');
const m = await import('../src/core/worldMapBake.ts');
const trees=await import('../src/components/world/vistaTrees.ts');

test('先访问东北角不应把西南密林画成东北的林窗',()=>{
    f.resetForestDensityCache();
    assert.ok(f.forestDensity(184,-116)<.75);
    assert.ok(f.forestDensity(-184,116)>.94);
});

test('世界图南部逐行逆序重烘与整幅烘焙同色，不读较早写入的粗格缓存',()=>{
    const n=m.MAP_WIDTH, h=m.MAP_HEIGHT, heights=m.bakeHeights();
    const first=Math.floor(h*2/3);
    const blank=()=>({data:new Uint8ClampedArray(n*h*4)});
    const whole=blank(), south=blank();
    f.resetForestDensityCache();
    m.paintRows(heights,whole,0,h);
    f.resetForestDensityCache();
    for(let j=h-1;j>=first;j--)m.paintRows(heights,south,j,j+1);
    const start=n*first*4;
    const diff=whole.data.subarray(start).reduce((sum,v,i)=>sum+Number(v!==south.data[start+i]),0);
    assert.equal(diff,0,'同一张地图因先画哪一行而改变颜色');
    const offset=(Math.floor(m.toMapPx(115,'z'))*n+Math.floor(m.toMapPx(-183,'x')))*4;
    assert.ok(whole.data[offset]<125,'(-183,115) 的深色树带丢失');
});

function flatColor(x,z,step) {
    const img={data:new Uint8ClampedArray(4)};
    m.paintRowsAt(1,new Float32Array(1),img,0,1,x-step/2,z-step/2,step);
    return [...img.data];
}

test('同一点的两档地图都逐点采样，不退回林下物件的格心色；南部草原变绿、北侧仍是红褐林地',()=>{
    for (const step of [m.MAP_M_PER_PX,.25]) {
        // 北部红色草地，逐点密度 0.81300 与格心 0.82178 能区分。
        assert.deepEqual(flatColor(30,-137.2,step),[173,77,56,255]);
        for (const [x,z] of [[30,137.2],[-183,115],[137,89],[-69,117]]) {
            const [r,g,b] = flatColor(x,z,step);
            assert.ok(g>r && g>b,`南侧 ${x},${z} 缺失草绿`);
            assert.deepEqual(flatColor(x,z,step),flatColor(x+768,z-544,m.MAP_M_PER_PX));
        }
    }
});

test('修复棋盘格不抹掉南部原来的石板路和局部路面',()=>{
    for(const [x,z,off] of [[-41,115,12],[-55,135,5],[-57,151,1],[-26,69,4]]){
        assert.ok(f.onPath(x,z));
        assert.ok(!f.onPath(x+off,z));
        for(const step of [m.MAP_M_PER_PX,.25]){
            // onPath 只决定候选带。与相同位置的近景实体核对，避免把空隙连成道路。
            const slabs=[];
            f.collectForest(x,z,f.ACTIVE_FOREST_SEED,p=>{
                if(p.key==='f_slab' && Math.hypot(x-p.x,z-p.z)<2) slabs.push(p);
            });
            if(x===-55 || x===-26){
                assert.equal(slabs.length,0);
                const [r,g]=flatColor(x,z,step);
                assert.ok(g>r,'没有石板实体的草地不应画路');
                continue;
            }
            assert.ok(slabs.length>0);
            const [r,g]=flatColor(slabs[0].x,slabs[0].z,step), [r0]=flatColor(x+off,z,step);
            // 实体石板应比同一带的非路面更亮，呈暖金色。
            assert.ok(r > r0 && r > g,`丢失石板路 ${x},${z}`);
        }
    }
});

test('远林原型有接地的主干、侧枝和错层叶簇，重建不改变树种和造型',()=>{
    const forms=new Set();
    for(const [key,def] of Object.entries(f.FOREST_ASSETS))if(def.leafy){
        for(const rot of [.2,1.6,4.2])forms.add(trees.treeForm(key,rot));
    }
    assert.equal(forms.size,8);
    const signatures=new Set();
    for(const form of forms){
        const a=trees.treePrototype(form);
        assert.deepEqual(a,trees.treePrototype(form));
        const n=a.position.length/3;
        assert.equal(a.normal.length,3*n);assert.equal(a.color.length,3*n);assert.equal(a.uv.length,2*n);
        assert.ok(a.index.every(i=>Number.isInteger(i)&&i>=0&&i<n));
        assert.ok(a.index.length<=330*3,'单棵不要超过原来的四球树预算');
        const wood=[],foliage=[];
        for(let i=0;i<n;i++)(a.uv[2*i]<0?wood:foliage).push(a.position.slice(i*3,i*3+3));
        assert.ok(wood.some(([x,y,z])=>y<=0 && Math.hypot(x,z)<.04));
        assert.ok(wood.some(([x,y,z])=>y>.4 && Math.hypot(x,z)>.1),'树干只剩直杆');
        assert.ok(foliage.some(([,y])=>y>.9));
        assert.ok(foliage.some(([,y])=>y<.76));
        signatures.add(JSON.stringify(wood));
    }
    assert.equal(signatures.size,forms.size);
});

test('阔冠、细长和下垂树不共享同一种叶形',()=>{
    for(const [slot,name] of ['f_oak','f_tall','f_weeping'].entries()){
        const u=trees.treePrototype(name).uv.filter((v,i)=>i%2===0 && v>=0);
        assert.deepEqual([Math.min(...u),Math.max(...u)],[slot/3,(slot+1)/3]);
    }
});

// 把远树原型拆成木质与叶簇。主干断面写在最前（5 个节点 × 6 边），其后是逐枝的木质与叶簇。
function inspect(form,tier='high'){
    const g=trees.treePrototype(form,tier), n=g.position.length/3;
    const at=i=>g.position.slice(i*3,i*3+3);
    const wood=[],cards=[];
    for(let i=0;i<n;){
        if(g.uv[2*i]<0){wood.push(at(i));i++;continue;}
        const a=at(i),b=at(i+1),c=at(i+2);
        const center=a.map((v,k)=>(v+c[k])/2), width=Math.hypot(...a.map((v,k)=>v-b[k]));
        cards.push({center,width,top:Math.abs(c[1]-b[1])<width*.4,ratio:Math.abs(c[1]-b[1])/width});
        i+=4;
    }
    return {g,wood,cards};
}
function trunkNodes(wood){
    const nodes=[];
    for(let j=0;j<5;j++){
        const c=[0,0,0];
        for(let k=0;k<6;k++){const p=wood[j*6+k];for(let d=0;d<3;d++)c[d]+=p[d]/6;}
        nodes.push(c);
    }
    const axisAt=y=>{
        for(let j=1;j<nodes.length;j++)if(y<=nodes[j][1]){
            const a=nodes[j-1],b=nodes[j],u=(y-a[1])/((b[1]-a[1])||1);
            return [a[0]+(b[0]-a[0])*u,a[2]+(b[2]-a[2])*u];
        }
        return [nodes[4][0],nodes[4][2]];
    };
    return {nodes,axisAt};
}

test('远树主干弯曲收细、侧枝错层多向，树冠疏密轮廓不靠规则模板',()=>{
    const signatures=new Set();
    for(const form of trees.treeForms){
        const {wood,cards}=inspect(form);
        const {nodes,axisAt}=trunkNodes(wood), a=nodes[0], b=nodes[4];
        let bend=0;
        for(const c of nodes.slice(1,-1)){
            const u=(c[1]-a[1])/(b[1]-a[1]);
            bend=Math.max(bend,Math.hypot(c[0]-(a[0]+(b[0]-a[0])*u),c[2]-(a[2]+(b[2]-a[2])*u)));
        }
        assert.ok(bend>.02,`${form} 主干仍接近直杆：${bend.toFixed(3)}`);
        const ring=(j,d)=>{let r=0;for(let k=0;k<6;k++)r+=Math.hypot(wood[j*6+k][0]-nodes[j][0],wood[j*6+k][2]-nodes[j][2]);return r/6;};
        assert.ok(ring(0)>ring(4)*2,`${form} 主干没有向下收细`);
        // 侧枝木质：从主干中心线向外伸出的折点分布在多个高度、四个方位都有。
        const quad=[0,0,0,0];let lo=Infinity,hi=-Infinity;
        for(const [x,y,z] of wood.slice(30)){
            if(y<.15||y>.92)continue;
            const [cx,cz]=axisAt(y), dx=x-cx, dz=z-cz;
            if(Math.hypot(dx,dz)>.06){lo=Math.min(lo,y);hi=Math.max(hi,y);}
            if(dx>.04)quad[0]++;if(dx<-.04)quad[1]++;if(dz>.04)quad[2]++;if(dz<-.04)quad[3]++;
        }
        assert.ok(hi-lo>.18,`${form} 侧枝挂点挤在同一高度：${lo.toFixed(2)}-${hi.toFixed(2)}`);
        assert.ok(quad.every(v=>v>=8),`${form} 侧枝只朝单侧：${quad.join('/')}`);
        // 叶簇：逐簇尺寸不同、高度离散、方位有疏有密；侧面与顶面倾角也不是固定值。
        const tufts=cards.filter((_,i)=>i%3===0);
        const widths=new Set(tufts.map(c=>c.width.toFixed(3)));
        assert.ok(widths.size>=Math.ceil(tufts.length*.75),`${form} 叶簇大小重复：${widths.size}/${tufts.length}`);
        const ys=tufts.map(c=>c.center[1]);
        const mean=ys.reduce((s,v)=>s+v,0)/ys.length;
        const sd=Math.sqrt(ys.reduce((s,v)=>s+(v-mean)**2,0)/ys.length);
        assert.ok(sd>.035,`${form} 叶簇高度过于均匀：${sd.toFixed(3)}`);
        const sectors=new Array(8).fill(0);
        for(const c of tufts){
            const ang=Math.atan2(c.center[2],c.center[0]);
            sectors[Math.floor(((ang+Math.PI)/(2*Math.PI))*8)%8]++;
        }
        assert.ok(Math.max(...sectors)-Math.min(...sectors)>=2,`${form} 叶簇方位过于均匀：${sectors.join(',')}`);
        const sideRatios=new Set(),topRatios=new Set();
        for(const c of cards)(c.top?topRatios:sideRatios).add(c.ratio.toFixed(2));
        assert.ok(sideRatios.size>=5,`${form} 侧面叶倾角种类过少：${sideRatios.size}`);
        assert.ok(topRatios.size>=5,`${form} 顶面叶倾角种类过少：${topRatios.size}`);
        signatures.add(JSON.stringify(cards.map(c=>c.center.map(v=>+v.toFixed(4)))));
    }
    assert.equal(signatures.size,trees.treeForms.length,'不同树形仍共用同一份叶簇模板');
});

const V16_INDEX = {
    f_oak:      {high:[810,336],balanced:[648,228],low:[594,192]},
    oakFork:    {high:[708,294],balanced:[564,198],low:[528,174]},
    f_tall:     {high:[708,294],balanced:[564,198],low:[528,174]},
    tallLean:   {high:[810,336],balanced:[648,228],low:[594,192]},
    f_umbrella: {high:[930,390],balanced:[732,258],low:[678,222]},
    f_weeping:  {high:[930,390],balanced:[732,258],low:[678,222]},
    f_bushy:    {high:[810,336],balanced:[648,228],low:[594,192]},
    f_blob:     {high:[708,294],balanced:[564,198],low:[528,174]},
};

test('远树原型逐档不超过 V16 索引与顶点数，单棵仍守住 330 三角预算',()=>{
    for(const form of trees.treeForms){
        let previous=Infinity;
        for(const tier of ['high','balanced','low']){
            const g=trees.treePrototype(form,tier), n=g.position.length/3;
            const [oldIndex,oldVerts]=V16_INDEX[form][tier];
            assert.ok(g.index.length<=oldIndex,`${form} ${tier} 索引 ${g.index.length} 超过 V16 ${oldIndex}`);
            assert.ok(n<=oldVerts,`${form} ${tier} 顶点 ${n} 超过 V16 ${oldVerts}`);
            assert.equal(g.index.length%3,0);
            assert.ok(g.index.length<=330*3,`${form} ${tier} 超过 330 三角预算`);
            assert.ok(g.index.length<=previous,`${form} ${tier} 低档反而更重`);
            previous=g.index.length;
        }
    }
});

test('远树原型数值稳定、索引合法，且不受生成顺序与档位顺序影响',()=>{
    const before=trees.treeForms.map(form=>trees.treePrototype(form,'high'));
    for(const form of trees.treeForms)for(const tier of ['low','balanced','high']){
        const g=trees.treePrototype(form,tier), n=g.position.length/3;
        for(const v of [...g.position,...g.normal,...g.color,...g.uv])assert.ok(Number.isFinite(v),`${form} ${tier} 出现非有限值`);
        assert.equal(g.normal.length,3*n);assert.equal(g.color.length,3*n);assert.equal(g.uv.length,2*n);
        for(let i=0;i<g.normal.length;i+=3){
            const l=Math.hypot(g.normal[i],g.normal[i+1],g.normal[i+2]);
            assert.ok(l>.4&&l<1.3,`${form} ${tier} 法线长度异常：${l}`);
        }
        for(let i=0;i<n;i++){
            if(g.uv[2*i]<0)assert.deepEqual([g.uv[2*i],g.uv[2*i+1]],[-1,0],'木质负 U 标记丢失');
            else assert.ok(g.uv[2*i]>=0&&g.uv[2*i]<=1,`${form} 叶片 UV 越界`);
        }
        assert.ok(g.index.every(k=>Number.isInteger(k)&&k>=0&&k<n),`${form} ${tier} 索引越界`);
        assert.deepEqual(g,trees.treePrototype(form,tier),`${form} ${tier} 重建不稳定`);
    }
    trees.treeForms.forEach((form,i)=>{
        assert.deepEqual(trees.treePrototype(form,'high'),before[i],`${form} 受到其他树形或档位生成顺序影响`);
    });
    assert.equal(trees.treeForm('f_oak',0),'f_oak');
    assert.equal(trees.treeForm('f_tall',0),'f_tall');
    assert.equal(trees.treeForm('f_oak',Math.PI/14),'oakFork');
    assert.equal(trees.treeForm('f_tall',Math.PI/14),'tallLean');
    assert.equal(trees.treeForm('f_umbrella',Math.PI/14),'f_umbrella');
    assert.equal(trees.treeForm('f_oak',-Math.PI/14),'f_oak');
    assert.equal(trees.treeForm('unknown',Math.PI/14),'f_oak');
});
