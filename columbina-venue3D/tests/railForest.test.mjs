import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {registerHooks} from 'node:module';
const src=new URL('../src/',import.meta.url).href;
registerHooks({resolve(id,ctx,next){
    if(ctx.parentURL?.startsWith(src)&&id.startsWith('.')&&!/\.\w+$/.test(id))id+='.ts';
    return next(id,ctx);
}});
globalThis.window={location:{search:''}};
const f=await import('../src/core/forest.ts');
const {nearestRail}=await import('../src/core/world/railway.ts');
const key=p=>`${p.key}:${p.x},${p.z}`;

test('红林减量后两侧仍有连续的密林和林窗',()=>{
    // 1.67 同样 32 个 32 m 分区共 398 棵，P10/P90=9/16。剔除南部新增的山岩禁区带 Z≥64。
    const counts=new Map();
    for(let x=-11;x<11;x++)for(let z=0;z<2;z++){
        if(x>=-3&&x<3)continue;
        let n=0;
        f.collectTreeTile(x,z,f.DEFAULT_FOREST_SEED,()=>n++);
        counts.set(`${x},${z}`,n);
    }
    const sorted=[...counts.values()].sort((a,b)=>a-b);
    const total=sorted.reduce((s,n)=>s+n,0);
    // 1.70 的抽样范围按两轮各保留 2/3 换算；1.71 的 4 / 13 棵林窗和密林界线同比换算。
    assert.ok(total>335*4/9&&total<460*4/9,`全区树量 ${total}`);
    const sparse=3,dense=9;
    assert.ok(sorted[3]<=sparse&&sorted[28]>=dense,`P10/P90=${sorted[3]}/${sorted[28]}`);
    // 同一片林分可以跨越 Z=0 边界，连通性多检查北边紧邻的一排；总量和分位仍仅用原 32 格。
    for(let x=-11;x<11;x++)if(x<-3||x>=3){
        let n=0;
        f.collectTreeTile(x,-1,f.DEFAULT_FOREST_SEED,()=>n++);
        counts.set(`${x},-1`,n);
    }
    // 至少两对相邻区同样稀疏/稠密，单格白噪声的离群值不足以形成林窗。
    for(const match of [n=>n<=sparse,n=>n>=dense]){
        let pairs=0;
        for(const [cell,n] of counts){
            if(!match(n))continue;
            const [x,z]=cell.split(',').map(Number);
            for(const id of [`${x+1},${z}`,`${x},${z+1}`])if(match(counts.get(id)))pairs++;
        }
        assert.ok(pairs>=2,`成片分区不足：${pairs}`);
    }
});

test('相对 1.71 再减红地三分之一，南坡不跟减，禁入区不变',async t=>{
    const {southWeight}=await import('../src/core/world/south.ts');
    const {uTerrainAmp}=await import('../src/core/shaders/uniforms.ts');
    const original=uTerrainAmp.value;
    t.after(()=>{uTerrainAmp.value=original});
    uTerrainAmp.value=.55; // WorldController 运行值，非 uniform 初始值
    // 1 m 格心测绘。不能把新铺的石坛还算在可植林地里，也不拿两边的总棵数相除。
    const {worldHeightCPU:h,forestWeight}=await import('../src/core/worldRegions.ts');
    const {rangeAt}=await import('../src/core/world/ranges.ts');
    const {inSiteClearing}=await import('../src/core/world/moonSites.ts');
    const {tdiff,tdiffZ}=await import('../src/core/worldWrap.ts');
    const {NPC_STAND_XZ,POINT_SPOTS,pointXZ}=await import('../src/core/game/layout.ts');
    const spots=[...Object.values(NPC_STAND_XZ),...Object.keys(POINT_SPOTS).flatMap(pointXZ)];
    const area=[0,0];
    for(let x=-383.5;x<384;x++)for(let z=-383.5;z<160;z++){
        if(inSiteClearing(x,z)||forestWeight(x,z)<.02||rangeAt(x,z,3)>28||rangeAt(x,z,1)+rangeAt(x,z,2)>86)continue;
        if(Math.hypot(h(x+1.6,z)-h(x-1.6,z),h(x,z+1.6)-h(x,z-1.6))>3.2*.85)continue;
        if(spots.some(([p,q])=>Math.abs(tdiff(x,p))<4.5&&Math.hypot(tdiff(x,p),tdiffZ(z,q))<4.5))continue;
        area[Number(southWeight(x,z)>=.5)]++;
    }
    const hectares=area.map(a=>a/10000);
    const n=[0,0];
    for(let i=-12;i<12;i++)for(let j=-12;j<5;j++){
        f.collectTreeTile(i,j,f.DEFAULT_FOREST_SEED,p=>n[Number(southWeight(p.x,p.z)>=.5)]++);
    }
    const ratio=(n[1]/hectares[1])/(n[0]/hectares[0]);
    assert.deepEqual(area,[153937,43984]);
    assert.equal(n[1],113,'南坡也被减了树');
    assert.equal(n[0],844,'默认地图红区应从 1266 棵减少 422 棵');
    assert.ok(Math.abs(ratio-.4686)<.001,`红/绿 ${n}，面积 ${hectares}，绿地密度为红地的 ${ratio}`);
});

test('森林加载清单只包含参与散布的模型，远近层用到的资产都可用',()=>{
    const keys=f.activeForestKeys;
    for(const k of ['f_roots','f_branches','f_deadtree'])assert.ok(!keys.includes(k),`无用下载 ${k}`);
    const used=new Set();
    for(const [x,z] of [[-154,24],[-81,111],[249,8],[-165,55]]){
        f.collectForest(x,z,f.DEFAULT_FOREST_SEED,p=>used.add(p.key));
    }
    assert.ok(used.size>18);
    for(const k of used)assert.ok(keys.includes(k)&&f.FOREST_ASSETS[k],k);
});

test('草坡不混入林下杂色花，红地仍保留原花',async()=>{
    const {southWeight}=await import('../src/core/world/south.ts');
    let red=0,green=0;
    for(const z of [20,105])f.collectForest(-154,z,f.DEFAULT_FOREST_SEED,p=>{
        if(p.key.startsWith('f_flower'))southWeight(p.x,p.z)>=.5?green++:red++;
    });
    assert.ok(red>0);assert.equal(green,0);
});

test('南侧近远景采用同一片绿林的冷暖明暗；北侧保留双叶色',async()=>{
    const {LEAF_TINTS}=await import('../src/core/leafTint.ts');
    const {southWeight}=await import('../src/core/world/south.ts');
    const {Color}=await import('three/webgpu');
    const north=LEAF_TINTS.map(hex=>new Color(hex).toArray());
    const south=new Map();
    let northernTrees=0;
    for(let i=-12;i<12;i++){
        f.collectTreeTile(i,0,f.DEFAULT_FOREST_SEED,p=>{
            assert.deepEqual(p.leafRGB,north[p.tint]);
            northernTrees++;
        });
        // 减树后原单行不足 60 棵，扩大至整片纯绿坡核对叶色，不降低样本要求。
        for(let j=1;j<=4;j++)f.collectTreeTile(i,j,f.DEFAULT_FOREST_SEED,p=>{
            if(southWeight(p.x,p.z)<1)return;
            const [r,g,b]=p.leafRGB;
            assert.ok(g>r&&g>b,`绿色没有占主色：${p.leafRGB}`);
            south.set(key(p),p.leafRGB);
        });
    }
    assert.ok(northernTrees>60&&south.size>60);
    const colors=[...south.values()];
    assert.ok(colors.some(([r,g,b])=>b>2*r&&g<.23),'无深青叶');
    assert.ok(colors.some(([r,g,b])=>r>1.7*b&&g>.38),'无浅黄绿叶');
    const matches=new Set();
    for(const x of [-250,-155,150,260])f.collectForest(x,104,f.DEFAULT_FOREST_SEED,p=>{
        if(!f.FOREST_ASSETS[p.key].leafy||southWeight(p.x,p.z)<1)return;
        assert.deepEqual(p.leafRGB,south.get(key(p)));
        matches.add(key(p));
    });
    assert.ok(matches.size>5);
});

test('横向 768、纵向 544 米为精确周期：格心、近景全层与远冠都不累积漂移',()=>{
    function sample(x,z,dx=0,dz=0){
        const near=[],far=[];
        const signature=p=>[p.key,+(p.x-dx).toFixed(8),+(p.z-dz).toFixed(8),+p.y.toFixed(8),p.h,p.rot,p.sxz,p.tint,p.leafRGB].join('/');
        f.collectForest(x+dx,z+dz,137,p=>near.push(signature(p)));
        f.collectTreeTile(Math.floor((x+dx)/32),Math.floor((z+dz)/32),137,p=>far.push(signature(p)));
        assert.ok(near.length>0&&far.length>0,'接缝样本为空');
        return [near.sort(),far.sort()];
    }
    for(const [x,z] of [[383,159],[-367,-382],[-123,78]]){
        const base=sample(x,z);
        for(const [dx,dz] of [[768,0],[0,544],[-1536,-1088]]){
            const copy=sample(x,z,dx,dz);
            for(const i of [0,1]){
                assert.equal(copy[i].length,base[i].length,`实例数 @ ${x},${z} + ${dx},${dz}`);
                for(let j=0;j<base[i].length;j++)assert.equal(copy[i][j],base[i][j]);
            }
            assert.equal(f.forestDensity(x+dx,z+dz),f.forestDensity(x,z));
        }
    }
});

test('各批次的树根都避开 NPC 与采集物的接近区，不受种子影响',async()=>{
    const layout=await import('../src/core/game/layout.ts');
    const spots=[...Object.values(layout.NPC_STAND_XZ),...Object.keys(layout.POINT_SPOTS).flatMap(layout.pointXZ)];
    assert.equal(spots.length,34);
    for(const seed of [f.DEFAULT_FOREST_SEED,137,31])for(const [x,z] of spots){
        const check=p=>assert.ok(Math.hypot(p.x-x,p.z-z)>=4,`树根 ${p.x},${p.z} 挡住 ${x},${z}`);
        for(let i=Math.floor((x-4)/32);i<=Math.floor((x+4)/32);i++){
            for(let j=Math.floor((z-4)/32);j<=Math.floor((z+4)/32);j++)f.collectTreeTile(i,j,seed,check);
        }
    }
});

test('跨 32m 的格只归属一次：南部远林与任务点不重复上传同一件道具',()=>{
    for(const [x,z] of [[0,300],[-50,202],[0,96],[-65,37.5]]){
        const items=[];
        f.collectForest(x,z,f.DEFAULT_FOREST_SEED,p=>items.push(key(p)));
        assert.ok(items.length>0);
        assert.equal(items.length,new Set(items).size,`重复实例 @${x},${z}`);
    }
});

test('车上远林沿用地面种子、高度、禁入带，跨格时内圈树位和树种不变',()=>{
    assert.equal(typeof f.collectTreeTile,'function','没有分区远冠，40m 以外是空的');
    const trees=new Map();
    for(let i=-6;i<=3;i++)for(let j=-4;j<=6;j++){
        f.collectTreeTile(i,j,f.DEFAULT_FOREST_SEED,p=>{
            assert.equal(Math.floor(p.x/f.CHUNK),i);
            assert.equal(Math.floor(p.z/f.CHUNK),j);
            assert.ok(f.FOREST_ASSETS[p.key].leafy);
            assert.ok(nearestRail(p.x,p.z).gap>6);
            assert.ok(!trees.has(key(p)));
            trees.set(key(p),p);
        });
    }
    assert.ok([...trees.values()].some(p=>p.z>125&&p.x<50&&p.x>0));
    let n=0;
    // 会场边两格减树后只余 6 个样本，再取相邻 -96 边界，保留原样本下限。
    for(const x of [-97,-95,-65,-63])f.collectForest(x,38,f.DEFAULT_FOREST_SEED,p=>{
        if(!f.FOREST_ASSETS[p.key].leafy)return;
        assert.deepEqual(trees.get(key(p)),p);
        n++;
    });
    assert.ok(n>10);
});

test('行车跨过格界只替换边缘，重用远林批次，反向回程不丢树', async()=>{
    const api=await import('../src/core/forest.ts');
    assert.ok(api.createTreeWindow, '没有可滑动的树层');
    const forest=api.createTreeWindow(f.DEFAULT_FOREST_SEED);
    const a=forest.update(-65,38);
    const b=forest.update(-63,38);
    assert.ok(a.size>1 && a.size===b.size);
    let reused=0;
    for(const [id,tile] of a) if(b.get(id)===tile)reused++;
    assert.ok(reused>a.size*.8 && reused<a.size);
    assert.equal(forest.update(-60,40),b,'同一格内不应重建');
    assert.deepEqual(forest.update(-65,38),a);
    assert.equal(forest.update(151,-136).size,a.size,'站台召车后缓存不能累积');
});

test('近树真正交付后才摘掉同一树的远冠，禁用近层时覆盖所有树',()=>{
    const near=new Set(), far=[];
    f.collectForest(-65,38,f.DEFAULT_FOREST_SEED,p=>{if(f.FOREST_ASSETS[p.key].leafy)near.add(f.treeCellId(p))});
    for (const tile of f.createTreeWindow(f.DEFAULT_FOREST_SEED).update(-65,38).values()) far.push(...tile);
    assert.equal(new Set(far.map(p=>f.treeCellId(p))).size,far.length);
    assert.ok(near.size>0);
    assert.equal(far.filter(p=>f.needsCrown(p,near)).length,far.length-near.size);
    assert.ok(far.every(p=>f.needsCrown(p,null)));
});

test('列车与滑翔扩大远景而不扩大近景；落地平滑收回，传送清空',async()=>{
    const {advanceVista,VISTA_CLIP}=await import('../src/core/world/visRadius.ts');
    assert.equal(typeof advanceVista,'function');
    const step=(v,m,riding=false)=>advanceVista(v,riding,m,1/60);
    let v=step(0,{mode:'jump',glideWeight:0});
    assert.equal(v,0);
    for(let i=0;i<36;i++){
        const next=step(v,{mode:'glide',glideWeight:1,y:18,groundY:0});
        assert.ok(next>=v && next-v<.13);v=next;
    }
    assert.ok(v>.95);
    assert.equal(step(v,{teleport:true}),0);
    assert.ok(step(v,{mode:'ground'})>0);
    for(let i=0;i<120;i++)v=step(v,{mode:'ground'});
    assert.equal(v,0);
    const {railLength,railPoint}=await import('../src/core/world/railway.ts');
    const {Vector3}=await import('three/webgpu');
    const path=Array.from({length:128},(_,i)=>railPoint(railLength*i/128,new Vector3()));
    const span=Math.max(...path.flatMap(a=>path.map(b=>a.distanceTo(b))));
    assert.ok(VISTA_CLIP>span+62+10,'远平面应覆盖整条铁路及最大拉远镜头');
    assert.equal(step(0,undefined,true),1);
});
