import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const src = new URL('../src/', import.meta.url).href;
registerHooks({resolve(name, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && name.startsWith('.') && !/\.\w+$/.test(name)) name += '.ts';
    return next(name,ctx);
}});
globalThis.window = {location:{search:''}};
const wrap = await import('../src/core/worldWrap.ts');
const world = await import('../src/core/worldRegions.ts');
const {worldHeightCPU: height} = world;
const {coastAt, COASTS} = await import('../src/core/world/coasts.ts');
const {pondDepthAt} = await import('../src/core/world/waterState.ts');
const near = (a,b,eps=1e-9) => assert.ok(Math.abs(a-b)<eps, `${a} vs ${b}`);

test('南边折回北边，不把 Z 基本域误当以原点对称的最近距离',()=>{
    assert.deepEqual(world.nearestRegionCenter(767,159,0,-300),{x:768,z:244});
    for(const [z,expected] of [[-384,-384],[-300,-300],[-384.25,159.75],[0,0],[159,159],[160,-384],[1248,-384]]) {
        assert.equal(wrap.wrapZ(z),expected);
    }
    assert.equal(wrap.tdiffZ(-300,0),244);
    assert.equal(wrap.tdiffZ(159,-383),-2);
    assert.equal(wrap.tdiffZ(272,0),-272);
    assert.equal(wrap.tdiff(272,0),272);
});

test('原点、会场、月岛、峡谷和四站原标高不动；每份副本含基础噪声同高',()=>{
    // 旧版默认 uniform、原位采样；不能将母本整体平移或沿 Z 压扁。
    const landmarks = [[0,0,-.000220950038636],[13.5,31.125,-.208950777277258],
        [0,-196,-2.44470854010083],[-181,-192,2.7337900242203],[213,-159,37.431295145676],
        [-33,-302,19.2461344917657],[-55.30898374619615,55.493152201525575,.05526658471946],
        [150.53577461601648,-131.9709517426272,-.374374701366],
        [-50.841463797556855,-243.5255848988514,.0499511947489],
        [-161.9753049962152,-144.30311269247977,-1.816651354384]];
    for (const [x,z,y] of landmarks) for(const [dx,dz] of [[0,0],[768,0],[0,-544],[-1536,1632]]) {
        near(height(x+dx,z+dz),y,1e-7);
    }
});

test('双海仅在真实北岸与折返后的北岸，南部保留段不产生幽灵水面',()=>{
    for (const [i,x] of [-280,280].entries()) {
        assert.equal(coastAt(x,244),COASTS[i]);
        assert.equal(coastAt(x,468),undefined);
        near(pondDepthAt(x,244), i===0?2.2:2.35);
        for(let z=90;z<=160;z++) assert.equal(pondDepthAt(x,z),0);
    }
});

test('丘陵、林路波场与地形在矩形四边及旧折返点连续，多圈保持同高',()=>{
    const tables=[wrap.WILD_WAVES_L,wrap.WILD_WAVES_M,wrap.DENS_WAVES_L,wrap.DENS_WAVES_M,wrap.PATH_WAVES,wrap.MUSH_WAVES];
    for(let x=-384;x<=384;x+=7.5) {
        for(const z of [-384,-300.125,-272,96,128,159.875,160]) {
            for(const t of tables) near(wrap.periodicWaves(x,z,t),wrap.periodicWaves(x-768,z+544,t));
            near(height(x,z),height(x,z+544));
            near(height(x,z),height(x+768,z));
        }
        near(height(x,-384+.00001),height(x,160-.00001),.0001);
    }
    for(let z=-384;z<=160;z+=4.25) near(height(-384+.00001,z),height(384-.00001,z),.0001);
});

test('山体与轨道净空共用 CPU 双线性高度场，缩短 Z 后仍按 2m 像素中心对齐',async()=>{
    const {rangeAt}=await import('../src/core/world/ranges.ts');
    const {rangeTexture,mineralTexture}=await import('../src/core/shaders/worldHeight.ts');
    for(const t of [rangeTexture,mineralTexture]) {
        assert.deepEqual([t.image.width,t.image.height,t.image.data.length],[384,272,384*272*4]);
    }
    const {data}=rangeTexture.image;
    for(const [x,z] of [[51,-314],[-33,-302],[206,-86],[-47,52],[0,-227],[213,-159],[384,160]]) {
        for(let c=0;c<4;c++){
            const i=Math.floor(x/2),j=Math.floor(z/2);
            const at=(u,v)=>data[4*((u+384)%384+384*((v+272)%272))+c];
            const bilinear=(at(i,j)+at(i+1,j)+at(i,j+1)+at(i+1,j+1))*.25;
            near(rangeAt(2*i+1+768,2*j+1-544,c),bilinear);
        }
    }
});

test('正南向北侧折返时最近点仍在首站一侧，不因整条线的固定中心先行跳变', async()=>{
    const {nearestRail, stops, pavingHeight, TILE}=await import('../src/core/world/railway.ts');
    const {createTrip}=await import('../src/core/world/trip.ts');
    const r=createTrip();
    const coachZ=r.coach.elements[14];
    for(const z of [121,122,123,159,160,161,165]) {
        const nearest=nearestRail(0,z);
        near(nearest.gap,z-70.8,.1);
        near(nearest.oz,0);
        near(nearestRail(0,z-544).oz,-544);
        r.align(0,z);near(r.coach.elements[14],coachZ);
        r.align(0,z-544);near(r.coach.elements[14],coachZ-544);
    }
    for(const {bell,paving} of stops) {
        assert.ok(r.summon(bell.x-768,bell.z+544));
        near(pavingHeight(paving.center.x-768,paving.center.z+544),TILE.height);
    }
});

test('在新南界同时看见南段本线和北段副本，近处不缺桥、不断轨且不复制模型资源', async()=>{
    const {buildViaduct, createRailView}=await import('../src/components/rail/viaduct.ts');
    const line=buildViaduct(), geometries=new Set(), materials=new Set();
    line.traverse(o=>{if(o.isMesh){geometries.add(o.geometry);materials.add(o.material);}});
    assert.equal(typeof createRailView,'function');
    const update=createRailView(line);
    for(const [x,z] of [[0,121],[0,123],[0,160],[768,-384],[-1536,1248]]) {
        update(x,z);
        line.updateMatrixWorld(true);
        const offsets=new Map();
        line.traverseVisible(o=>{
            if(!o.isMesh)return;
            assert.ok(geometries.has(o.geometry) && materials.has(o.material));
            const [ox,,oz]=o.matrixWorld.elements.slice(12,15);
            if(!offsets.has(o.geometry))offsets.set(o.geometry,new Set());
            const visible=offsets.get(o.geometry),key=`${ox},${oz}`;
            assert.ok(!visible.has(key),`在 ${key} 重叠绘制同一批 ${o.name}`);
            visible.add(key);
        });
        const baseZ=z===-384?-544:z===1248?1088:0;
        for(const name of ['桥面与枕木 0','钢轨 0','霜月原·召车铃','桥墩 0']) {
            assert.ok(offsets.get(line.getObjectByName(name).geometry)?.has(`${x},${baseZ}`),`不见了：${name}`);
        }
        for(const name of ['桥面与枕木 5','钢轨 5','花海湖·召车铃']) {
            assert.ok(offsets.get(line.getObjectByName(name).geometry)?.has(`${x},${baseZ+544}`),`不见了：${name}`);
        }
    }
});
