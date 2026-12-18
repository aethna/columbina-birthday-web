import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { Group, Vector3 } from 'three/webgpu';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
const { buildViaduct } = await import('../src/components/rail/viaduct.ts');
const { pushRailStructures } = await import('../src/components/rail/buildingCollision.ts');
const { worldHeightCPU } = await import('../src/core/worldRegions.ts');
const { WORLD_SIZE } = await import('../src/core/worldWrap.ts');
const { QNUM } = await import('../src/core/utils/query.ts');
const { stops, bellAt, pavingHeight } = await import('../src/core/world/railway.ts');
const { createLocomotion } = await import('../src/core/world/locomotion.ts');
const { createTrip } = await import('../src/core/world/trip.ts');
const { solidColliders: solids, piers } = buildViaduct().userData;
const ground = (x,z) => new Vector3(x,worldHeightCPU(x,z)+pavingHeight(x,z),z);
const push = (p, offset = {x:0,z:0}) => pushRailStructures(p,offset,solids);
const dist = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const body = QNUM('charr',.3);

test('高架柱脚、柱身、外扩石檐仅阻挡与人物实际等高的部分', () => {
    const columns = solids.filter(s => s.kind==='pier');
    assert.equal(columns.length, piers.length-stops.length);
    const pole = columns[0], r = piers[0].r;
    // Top rim's widest actual vertex lies well outside the circular column base.
    const rim=pole.edges.flat().filter(p=>p.y===pole.yMax).sort((a,b)=>dist(b,pole)-dist(a,pole))[0];
    const corner=rim.clone().setY(pole.yMax-.2);
    assert.ok(dist(corner,pole)>1.5*r);
    assert.ok(push(corner));
    assert.ok(dist(corner,rim)>=body-1e-5);
    assert.equal(push(ground(rim.x,rim.z)),false,'不能把高处石檐投影成地面墙');
    assert.equal(push(new Vector3(pole.x,pole.yMax+.1,pole.z)),false);
    assert.equal(push(new Vector3(pole.x,pole.yMin-2,pole.z)),false);
    const height=QNUM('charh',1.62);
    assert.equal(push(new Vector3(pole.x,pole.yMin-height-.01,pole.z)),false,'人物头顶低于基底时不应碰撞');
    assert.equal(push(new Vector3(pole.x,pole.yMin-height+.01,pole.z)),true);
    const shaft = new Vector3(pole.x,pole.yMin+1.6,pole.z);
    assert.ok(push(shaft));
    assert.ok(dist(shaft,pole)>.5*r+body && dist(shaft,pole)<r+body);
    for (const [i,p] of columns.entries()) {
        const feet=ground(p.x,p.z);
        assert.ok(push(feet),`桥墩/站柱 ${i} 未阻挡`);
        assert.ok(dist(feet,p)>=piers[i].r*Math.cos(Math.PI/8)+body-1e-5);
    }
});

test('周期副本、柱间、站台铺装与升降口不受整片隐形墙影响', () => {
    const p=piers[0], shift={x:WORLD_SIZE,z:-544};
    const original=ground(p.x+.15,p.z-.05), moved=original.clone(), stale=original.clone();
    for (const v of [moved,stale]) {v.x+=shift.x;v.z+=shift.z;}
    assert.ok(push(original) && push(moved,shift) && push(stale));
    assert.ok(Math.hypot(moved.x-original.x-shift.x,moved.z-original.z-shift.z)<1e-6);
    assert.ok(dist(moved,stale)<1e-6);
    for(let t=-5;t<=5;t+=.1)assert.equal(push(ground(p.x+t,p.z+2)),false);
    for(const s of stops) {
        const {center,right,along}=s.paving;
        for(let t=-2;t<2;t+=.1) {
            const v=center.clone().addScaledVector(along,t).addScaledVector(right,.5);
            assert.ok(pavingHeight(v.x,v.z)>0);
            assert.equal(push(ground(v.x,v.z)),false,`${s.name} 站台中央步道被挡`);
        }
    }
});

test('四站召车铃中心不可穿，推出后仍能按铃且可从当前位置绕柱登车', () => {
    assert.equal(solids.filter(s=>s.kind==='bell').length,stops.length);
    for(const stop of stops) {
        const {bell}=stop, p=ground(bell.x,bell.z);
        assert.ok(push(p),`${stop.name}站铃中心没有保留实体碰撞`);
        assert.ok(Math.abs(dist(p,bell)-(.42+body))<1e-5);
        assert.equal(bellAt(p.x,p.z),stop);
        assert.equal(push(ground(bell.x+1.05,bell.z)),false);
        const trip=createTrip(piers), player=new Group();
        player.position.copy(p);player.userData.locomotion=createLocomotion();
        assert.ok(trip.summon(p.x,p.z) && trip.board(player),`无法在 ${stop.name} 召车并登车`);
        for(let i=0;i<300&&!trip.menu;i++)trip.step(1/30);
        assert.ok(trip.menu && trip.phase==='ready');
        trip.release();
    }
});

test('月门落地岩脊、晶谷落地晶体与霜松按单个轮廓挡人，浮岛和星河下方可走', () => {
    for(const [kind,x,z,count] of [['rock',169,-117,10],['crystal',-171,-105,72],['fir',-45,-106]]) {
        const family=solids.filter(s=>s.kind===kind);
        if(count)assert.equal(family.length,count);
        assert.ok(family.find(s=>s.x===x && s.z===z),`${kind} 缺少源几何代理`);
        const p=ground(x,z);
        assert.ok(push(p) && dist(p,{x,z})>body,`${kind} 缺少落地碰撞`);
        assert.equal(push(new Vector3(x,Math.max(...family.map(s=>s.yMax))+1,z)),false);
    }
    for(const [x,z] of [[-179,-103],[-177,-100],[175,-151]])assert.equal(push(ground(x,z)),false);
});

test('步行正撞会贴轮廓滑动，不能直穿桥墩或站台小柱，退开时不吸附', () => {
    for (const step of [.04,.1,.23]) for (const r of [1.24,.48]) {
        const pole=piers.find(s=>s.r===r), p=ground(pole.x-4,pole.z);
        let min=Infinity,slip=0;
        for(let d=0;d<8;d+=step) {
            const prev=p.clone();
            p.x+=step;
            push(p);
            min=Math.min(min,dist(p,pole));
            slip=Math.max(slip,Math.abs(p.z-pole.z));
            // A rounded corner redirects part of the step. Its correction cannot
            // exceed the distance to the last valid position.
            assert.ok(dist({x:prev.x+step,z:prev.z},p)<=step+1e-5);
            assert.equal(push(p.clone()),false);
        }
        assert.ok(min>=r*Math.cos(Math.PI/8)+body-1e-5 && min<=r+body);
        assert.ok(slip>body);
        p.z+=Math.sign(p.z-pole.z)*step;
        assert.equal(push(p),false);
    }
});

test('传送进重叠晶簇或霜松时不能在多个实体间来回震荡', () => {
    const stuck=[];
    for(const solid of solids) {
        const p=ground(solid.x,solid.z);
        push(p);
        // Check each shape separately: opposing projections can cancel and mask an overlap.
        for(const near of solids) {
            if(Math.abs(p.x-near.x)>near.reach+body || Math.abs(p.z-near.z)>near.reach+body)continue;
            const v=p.clone();
            if(pushRailStructures(v,{x:0,z:0},[near]) && dist(v,p)>.001)stuck.push(solid.kind);
        }
    }
    assert.equal(stuck.length,0,`仍有 ${stuck.length} 次穿入`);
});

test('西霜林窄缝：持续前进不向后弹，深处传送就近脱困', () => {
    let p=ground(-64.72963672625458,-111.82835904904806);
    push(p); // Reground after the previous step changes the contact height.
    for(let i=0;i<30;i++) {
        const old=p.clone();
        p.x+=.1;pushRailStructures(p,{x:0,z:0},solids,old.x,old.z);
        assert.ok(p.x>=old.x-.001,`向后弹了 ${old.x-p.x} 米`);
        p=ground(p.x,p.z);
    }
    const deep=ground(-60.675081349863234,-121.73413060552149),q=deep.clone();
    const free=deep.clone().add(new Vector3(2.3811874,0,1.2727712));
    assert.equal(push(free),false);
    assert.ok(push(q) && !push(q.clone()));
    assert.ok(dist(q,deep)<dist(free,deep)+body, `附近有空地却跳开了 ${dist(q,deep)} 米`);
});
