import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const root = new URL('../', import.meta.url);
const asset = (name) => readFileSync(new URL(`public/rail/meadow${name}`, root));
const source = new URL('src/', root).href;
registerHooks({ resolve(name, ctx, next) {
    if (!ctx.parentURL?.startsWith(source) || !name.startsWith('.')) return next(name,ctx);
    const url = new URL(name, ctx.parentURL);
    if (!/\.\w+$/.test(url.pathname)) url.pathname += '.ts';
    url.search = new URL(ctx.parentURL).search;
    return next(url.href,ctx);
} });
const load = async (search='') => {
    globalThis.window = {location:{search}};
    const mod = (name) => import(`${source}${name}.ts${search}`);
    const plan = await mod('components/flower/meadow');
    return { ...plan, wr:await mod('core/worldRegions'), water:await mod('core/world/waterState') };
};

test('月夜花海 V4 署名、使用条件、实际低模与线性自发光烘焙', () => {
    const raw=asset('.json'), data=JSON.parse(raw);
    assert.match(data.source,/月夜花海场景V4/);
    assert.match(data.license,/白枝Siraeda/);
    assert.match(data.license,/非商用/);
    assert.match(data.license,/修改后的版本需遵循原版的配布规则/);
    assert.deepEqual(data.objects,['花瓣','枝干','草','花海地面']);
    assert.deepEqual(data.originalTriangles,[826,284,568]);
    assert.ok(raw.length<120000);
    for (const [key, max] of Object.entries({flower:210,flowerFar:50,grass:40,grassFar:12})) {
        const {position,color,index}=data[key];
        assert.ok(index.length>0 && index.length%3===0 && index.length<=max*3,`${key} ${index.length/3}`);
        assert.equal(position.length,color.length);
        assert.ok(index.every(i=>Number.isInteger(i) && i>=0 && i*3<position.length));
        assert.ok(position.every(Number.isFinite));
        assert.ok(color.every(c=>c>=0 && c<6));
        const y=position.filter((_,i)=>i%3===1);
        assert.ok(Math.min(...y)<.025 && Math.max(...y)>(key.startsWith('flower')?.24:.14));
        if(key.startsWith('flower')) assert.ok(Math.max(...color)>1 && Math.min(...color)<.1);
    }
    const floor=asset('-floor.png');
    assert.equal(floor.readUInt32BE(16),512);
    assert.equal(floor.readUInt32BE(20),512);
    assert.ok(floor.length>10000 && floor.length<500000);
});

test('月夜草花只在船外的干岛上扎根，周期副本同高；切回旧版或关闭花海不分配实例', async()=>{
    const {planMeadow,wr,water}=await load();
    const {x:cx,z:cz}=wr.CRATERS[0];
    const patches=planMeadow('balanced',20261018);
    assert.ok(patches.length>8 && patches.length<80);
    const sectors=new Set();
    for (const {flowers,grass} of patches) for(const p of [...flowers,...grass]) {
        const x=cx+p.x,z=cz+p.z;
        assert.ok(!wr.shipHullKeepOut(x,z) && !wr.isPondZone(x,z,.3) && water.pondDepthAt(x,z)===0);
        assert.ok(wr.craterFloorWeight(x,z)>0);
        assert.ok(Math.abs(wr.worldHeightCPU(x+768,z-544)-p.y)<.09);
        assert.ok(p.scale>.65 && p.scale<=1.4);
        sectors.add(Math.floor((Math.atan2(p.x,p.z)/Math.PI+1)*4));
    }
    assert.equal(sectors.size,8);
    assert.deepEqual(planMeadow('balanced',20261018),patches);
    // 水岸可以外移，船与花海的候选散点不应随水域重摇。Y 由地表三角插值得出，单独验收。
    const xz = patchList => patchList.flatMap(p=>p.flowers.map(f=>[f.x,f.z]));
    const old = (await load('?lake=0')).planMeadow('balanced',20261018);
    assert.equal(xz(patches).length,xz(old).length);
    assert.deepEqual(xz(patches),xz(old));
    assert.notDeepEqual(planMeadow('balanced',42)[0],patches[0]);
    for(const q of ['?meadow=0','?craterflora=0','?flower=0','?craterfloor=0'])
        assert.deepEqual((await load(q)).planMeadow('high',42),[]);
});

test('远近网格互斥、周期机位与原点同档，低档 / 平衡 / 高档分配递增且有三角上限',async()=>{
    const {planMeadow,meadowLod}=await load();
    const assetData=JSON.parse(asset('.json'));
    const cost=key=>assetData[key].index.length/3;
    let previous=0;
    for (const [tier,cap] of [['low',390000],['balanced',800000],['high',1350000]]) {
        const patches=planMeadow(tier,20261018);
        const blooms=patches.reduce((sum,p)=>sum+p.flowers.length,0);
        assert.ok(blooms>previous && blooms>3500);
        previous=blooms;
        let peak=0;
        for(let x=-20;x<=20;x+=4)for(let z=-20;z<=20;z+=4){
            let count=0;
            for(const p of patches){
                const lod=meadowLod(p,x,z,tier,40);
                assert.equal(lod,meadowLod(p,x+768,z-544,tier,40));
                assert.equal(meadowLod(p,x+200,z,tier,40),'hidden');
                if(lod==='hidden')continue;
                const suffix=lod==='near'?'':'Far';
                count+=cost(`flower${suffix}`)*p.flowers.length+cost(`grass${suffix}`)*p.grass.length;
            }
            peak=Math.max(peak,count+2*blooms);
        }
        console.log(tier, {blooms,grass:patches.reduce((n,p)=>n+p.grass.length,0),patches:patches.length,peak});
        assert.ok(peak<cap && peak>100000);
    }
});

test('两区共用一次资源加载，临时中断只补一次，404 不循环请求',async t=>{
    await load();
    const {meadowAsset}=await import(`${source}components/flower/meadowField.ts`);
    const codes=[404,503,503,0,200];
    t.mock.method(globalThis,'fetch',async url=>{
        assert.equal(url,'/rail/meadow.json');
        const status=codes.shift();
        if(status===0)throw new TypeError('network');
        return new Response(asset('.json'),{status});
    });
    await assert.rejects(meadowAsset(),/404/);
    assert.equal(codes.length,4);
    await assert.rejects(meadowAsset(),/503/);
    assert.equal(codes.length,2);
    const [a,b]=await Promise.all([meadowAsset(),meadowAsset()]);
    assert.equal(a,b);assert.equal(a,await meadowAsset());assert.equal(codes.length,0);
});

test('月坑两档花瓣都降到蓝色微光，保留明暗，草丛不随花降亮度',async()=>{
    await load();
    const {buildField}=await import(`${source}components/flower/meadowField.ts`);
    const data=JSON.parse(asset('.json')), field=buildField(data,'balanced',20261018);
    for(const name of ['flower','flowerFar','grass','grassFar']){
        const m=field.getObjectByName(name), c=m.geometry.getAttribute('color');
        const scale=m.material.color.toArray();
        const channels=Array.from(c.array,(v,i)=>v*scale[i%3]);
        if(name.startsWith('grass')){
            channels.forEach((v,i)=>assert.ok(Math.abs(v-data[name].color[i])<1e-6));
            continue;
        }
        const peak=[0,1,2].map(i=>Math.max(...channels.filter((v,j)=>j%3===i)));
        assert.ok(peak[0]<peak[1] && peak[1]<peak[2] && peak[1]<1 && peak[2]>.55,`${name} RGB峰值 ${peak}`);
        assert.ok(channels.some((v,i)=>i%3===2&&v<peak[2]*.25));
        // 原烘焙花心的 10 / 5 个顶点。仅缩减发光会把中间一圈变成黑点。
        const core=data[name].color.flatMap((v,i)=>i%3===0&&v===.142961?[channels[i+1]]:[]);
        assert.equal(core.length,name==='flower'?10:5);
        assert.ok(core.every(v=>v>peak[1]*.5 && v<peak[1]));
    }
});

test('绿地沿用月坑近远花模和色彩；切换地块同一朵只画一次，离区不留花',async()=>{
    await load();
    const {buildField,buildSlope}=await import(`${source}components/flower/meadowField.ts`);
    assert.equal(typeof buildSlope,'function','尚未使用月夜花海模型');
    const data=JSON.parse(asset('.json')), moon=buildField(data,'balanced',20261018);
    const slope=buildSlope(data,'balanced');
    assert.equal(slope.userData.license,data.license);
    const sample=(x,z)=>{
        slope.userData.update(x,z);
        const roots=new Set();
        for(const m of slope.children){
            assert.ok(m.count<=m.instanceMatrix.count);
            if(!m.visible)continue;
            const other=moon.getObjectByName(m.geometry.index.count===data.flower.index.length?'flower':'flowerFar');
            for(const key of ['position','color'])assert.deepEqual(m.geometry.getAttribute(key).array,other.geometry.getAttribute(key).array);
            assert.deepEqual(m.geometry.index.array,other.geometry.index.array);
            assert.deepEqual(m.material.color.toArray(),other.material.color.toArray());
            for(let i=0;i<m.count;i++){
                const a=m.instanceMatrix.array, j=i*16;
                assert.ok(Math.hypot(a[j+12]-x,a[j+14]-z)<90);
                const key=`${a[j+12]},${a[j+14]}`;
                assert.ok(!roots.has(key),'同一朵花被两档重复提交');roots.add(key);
            }
        }
        return roots.size;
    };
    const n=sample(-82,98);assert.ok(n>500);
    assert.equal(slope.children.filter(m=>m.visible&&m.count>0).length,2);
    assert.equal(sample(-82+768,98-544),n);
    assert.equal(sample(0,-196),0);
    assert.equal(sample(-82,98),n);
});

test('南坡跨列只在静帧预热一块；折返不重建，传送后旧块退出',async()=>{
    await load();
    const {buildSlope}=await import(`${source}components/flower/meadowField.ts`);
    const reads=[];
    const slope=buildSlope(JSON.parse(asset('.json')),'balanced',(i,j)=>{reads.push([i,j]);return []});
    const update=slope.userData.update;
    update(-86,98);
    assert.ok(reads.length>0);
    for(let i=0;i<20;i++){
        const n=reads.length;update(-86,98);
        assert.ok(reads.length-n<=1);
    }
    const n=reads.length;
    for(let i=0;i<5;i++){update(-84,98);update(-86,98)}
    assert.equal(reads.length,n);
    update(250,-205);reads.length=0;update(-86,98);
    assert.ok(reads.length>0);
});

test('实装网格按机位切换，周期位置可见、中心花不重复，远离后零绘制',async()=>{
    await load();
    const {buildField,updateField}=await import(`${source}components/flower/meadowField.ts`);
    const field=buildField(JSON.parse(asset('.json')),'balanced',20261018);
    const inspect=(x,z)=>{
        updateField(field,x,z,40);
        let calls=0,triangles=0,flowers=0,near=0,far=0,glows=0;
        field.traverseVisible(o=>{
            if(!o.isMesh)return;
            calls++; triangles+=(o.geometry.instanceCount??o.count)*o.geometry.index.count/3;
            if(o.name==='glow') {
                assert.ok(o.material.transparent && !o.material.depthWrite && o.material.depthTest);
                glows+=o.geometry.instanceCount;
                assert.equal(o.geometry.attributes.bloomCenter.count, glows);
                return;
            }
            if(o.name==='flower') { flowers+=o.count; near++; }
            if(o.name==='flowerFar') { flowers+=o.count; far++; }
            assert.ok(o.geometry.getAttribute('color') && o.material.vertexColors);
        });
        return {calls,triangles,flowers,near,far,glows};
    };
    const base=inspect(0,-196);
    assert.ok(base.near>0 && base.far>0 && base.calls<=128);
    assert.equal(base.glows,base.flowers);
    assert.equal(base.flowers,(await load()).planMeadow('balanced',20261018).reduce((n,p)=>n+p.flowers.length,0));
    assert.deepEqual(inspect(768,-740),base);
    assert.deepEqual(field.position.toArray(),[768,0,-740]);
    assert.equal(inspect(0,0).calls,0);
});

test('花海分块按物种共用矩阵容量，进新格不再按各块株数产生不同 WGSL 数组；不多画一株',async()=>{
    const {planMeadow}=await load();
    const {buildField}=await import(`${source}components/flower/meadowField.ts`);
    for(const tier of ['low','balanced','high']) {
        const field=buildField(JSON.parse(asset('.json')),tier,20261018);
        const patches=planMeadow(tier,20261018);
        for(const kind of ['flower','grass']) {
            const sizes=patches.map(p=>(kind==='flower'?p.flowers:p.grass).length);
            const capacities=new Set();
            patches.forEach((_,i)=>{
                const tile=field.children[i];
                const a=tile.getObjectByName(kind),b=tile.getObjectByName(kind+'Far');
                assert.equal(a?.count??0,sizes[i]);
                assert.equal(b?.count??0,sizes[i]);
                if(!a)return;
                assert.equal(a.instanceMatrix,b.instanceMatrix);
                assert.ok(a.instanceMatrix.count>=a.count);
                capacities.add(a.instanceMatrix.count);
            });
            assert.deepEqual([...capacities],[Math.max(...sizes)],`${tier}/${kind}: ${capacities.size} 种容量`);
        }
    }
});
