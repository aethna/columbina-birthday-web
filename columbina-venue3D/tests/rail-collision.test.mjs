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
const { stops, bellAt, pavingHeight, nearestRail } = await import('../src/core/world/railway.ts');
const { createLocomotion } = await import('../src/core/world/locomotion.ts');
const { createTrip } = await import('../src/core/world/trip.ts');
const { solidColliders: solids, piers } = buildViaduct().userData;
const { firCollision, firShape, firTrunk } = await import('../src/components/rail/firNeedles.ts');
const { firBlockingRadius, firGrovePlan } = await import('../src/components/rail/scenery.ts');
const firGrove = firGrovePlan();
const ground = (x,z) => new Vector3(x,worldHeightCPU(x,z)+pavingHeight(x,z),z);
const push = (p, offset = {x:0,z:0}) => pushRailStructures(p,offset,solids);
const dist = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const body = QNUM('charr',.3);
const approx = (a, b, e = .001) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);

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
    const firSample = firGrove.trees.find(t => t.side < 0);
    for(const [kind,x,z,count] of [['rock',169,-117,10],['crystal',-171,-105,72],['fir',firSample.x,firSample.z]]) {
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

test('西霜林最紧保留树对：沿两树间连续前进不向后弹，树心传送就近脱困', () => {
    // 用保留树两两之间的树身阻挡半径找最紧的一对（西坡），验证穿过其间时不回弹。
    const west = firGrove.trees.filter(t => t.side < 0);
    let pair = null, tightest = Infinity;
    for (let i = 0; i < west.length; i++) for (let j = i + 1; j < west.length; j++) {
        const a = west[i], b = west[j], d = Math.hypot(a.x - b.x, a.z - b.z);
        const free = d - firBlockingRadius(a) - firBlockingRadius(b);
        if (free < tightest) { tightest = free; pair = [a, b]; }
    }
    assert.ok(tightest >= .6, `保留树间最紧净距 ${tightest} 已低于角色直径`);
    const [a, b] = pair, len = Math.hypot(b.x - a.x, b.z - a.z);
    let p = ground(a.x + (b.x - a.x) * .15, a.z + (b.z - a.z) * .15);
    push(p);
    let progress = 0;
    for (let i = 0; i < 45; i++) {
        const old = p.clone();
        p.x += (b.x - a.x) / len * .1; p.z += (b.z - a.z) / len * .1;
        pushRailStructures(p, { x: 0, z: 0 }, solids, old.x, old.z);
        const fwd = ((p.x - old.x) * (b.x - a.x) + (p.z - old.z) * (b.z - a.z)) / len;
        assert.ok(fwd >= -.001, `向后弹了 ${(-fwd).toFixed(3)} 米`);
        assert.ok(fwd <= .1 + 1e-5, `单步向前推进过量 ${fwd}`);
        progress = Math.max(progress, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / len);
        p = ground(p.x, p.z);
    }
    assert.ok(progress > .5 * len, `没能穿过保留树间的小径 ${progress.toFixed(2)}/${len.toFixed(2)}`);
    // 传送到保留树心：推出到最近空位，再次求解不再运动；不能跳到远处空地。
    const deep = ground(a.x, a.z), q = deep.clone();
    const free = deep.clone().add(new Vector3(2.3811874, 0, 1.2727712));
    assert.equal(push(free), false);
    assert.ok(push(q) && !push(q.clone()));
    assert.ok(dist(q, deep) < dist(free, deep) + body, `附近有空地却跳开了 ${dist(q, deep)} 米`);
});

// 与 scenery.ts 相同的原始螺旋树位公式；只读取，不改变种子和树高。
const firLayout = [];
for (const side of [-1, 1]) for (let i = 0; i < 88; i++) {
    const a = i * 2.39996, r = 2.9 * Math.sqrt(i);
    const x = side * (45 + Math.cos(a) * r), z = -106 + Math.sin(a) * r * .72;
    if (Math.hypot(x, z + 196) < 72 || nearestRail(x, z).gap < 15) continue;
    const seed = Math.sin(13.11 * i + side) * .5 + .5;
    firLayout.push({ x, y: worldHeightCPU(x, z), z, h: 4 + seed * 9.5, seed, side });
}
const pointKey = (p) => `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)}`;
const pushOne = (p, s, offset = { x: 0, z: 0 }) => pushRailStructures(p, offset, [s]);

test('保留的霜松碰撞是贴合 firTrunk 树身的窄轮廓：保留根部高度与跨地图副本，不挡树冠', () => {
    const firs = solids.filter(s => s.kind === 'fir');
    // 疏林后的保留树与碰撞一一对应：移除的 40 棵不再留下碰撞。
    assert.equal(firLayout.length, 176);
    assert.equal(firGrove.trees.length + firGrove.removed.length, 176);
    assert.equal(firs.length, firGrove.trees.length);
    assert.equal(firs.length, 136);
    for (const t of firGrove.removed) {
        assert.ok(!firs.some(s => s.x === t.x && s.z === t.z), `已移除的树仍留下碰撞 ${t.x},${t.z}`);
    }
    for (const t of firGrove.trees) {
        const s = firs.find(q => q.x === t.x && q.z === t.z);
        assert.ok(s, `霜松 ${t.x},${t.z} 缺少碰撞`);
        const shape = firShape(t), spec = firTrunk(t, shape);
        const apex = spec.rings.at(-1);
        // 顶端收进冠内尖点，底环保留地下板根；不是旧三层锥的固定高度包络。
        approx(s.yMax, apex.y);
        assert.ok(s.yMin <= spec.bottomY && s.yMin > spec.bottomY - .5, `底部 ${s.yMin} / ${spec.bottomY}`);
        // 碰撞顶点恰好是 firTrunk 可见树干的环顶点（含埋地根环、喇叭口、弓曲与冠内尖点）。
        const got = new Set(), want = new Set(firCollision(t).flat().map(pointKey));
        for (const [a, b] of s.edges) { got.add(pointKey(a)); got.add(pointKey(b)); }
        assert.deepEqual([...got].sort(), [...want].sort(), `碰撞顶点不是 firTrunk 树身 ${t.x},${t.z}`);
        // 地面、上坡脚位与下坡脚位的树心都保留树身/根部阻挡，且明显窄于旧三层锥。
        // 上坡脚位时树干已随弓曲偏移，中心到树根仅残留少量偏移，故按是否脱离轮廓判断。
        for (const [lift, limit, least] of [[0, 1.75, body], [.8, 1.85, .15], [-.3, 1.7, body]]) {
            const p = new Vector3(t.x, t.y + lift, t.z);
            assert.ok(pushOne(p, s), `树身/根部未挡 ${t.x},${t.z} lift=${lift}`);
            assert.ok(dist(p, t) >= least && dist(p, t) <= limit, `推出距离 ${dist(p, t).toFixed(3)} lift=${lift}`);
            assert.equal(pushOne(p.clone(), s), false, `推出后仍在轮廓内 lift=${lift}`);
        }
        // 树冠中段，在弯曲主轴之外 0.5R 处应放行。
        const cy = t.y + shape.crownBase + shape.crownH * .5, cx = t.x + shape.lean * .62;
        for (let k = 0; k < 12; k++) {
            const a = k * Math.PI / 6;
            const crown = new Vector3(cx + Math.cos(a) * shape.radius * .5, cy, t.z + Math.sin(a) * shape.radius * .5);
            assert.equal(pushOne(crown, s), false, `树冠被挡 ${t.x},${t.z} ${k}`);
        }
        // 脚底高于冠内顶点后不误挡。
        assert.equal(pushOne(new Vector3(t.x, apex.y + .05, t.z), s), false);
        // 单树窄轮廓：地面一圈接触范围不超过树冠半径的一半。
        assert.ok(s.reach < shape.radius * .5, `轮廓过宽 ${s.reach}/${shape.radius}`);
    }
    // 跨地图副本：推出位移与本地一致（东西坡各抽一棵保留树）。
    const westTree = firGrove.trees.find(t => t.side < 0), eastTree = firGrove.trees.find(t => t.side > 0);
    for (const t of [westTree, eastTree]) {
        const s = firs.find(q => q.x === t.x && q.z === t.z);
        const base = new Vector3(t.x + .15, t.y, t.z - .2), local = base.clone();
        assert.ok(pushOne(local, s));
        for (const shift of [{ x: WORLD_SIZE, z: -544 }, { x: -WORLD_SIZE, z: 544 }]) {
            const moved = base.clone();
            moved.x += shift.x; moved.z += shift.z;
            assert.ok(pushOne(moved, s, shift), '跨地图副本丢失碰撞');
            approx(moved.x - shift.x, local.x, 1e-6);
            approx(moved.z - shift.z, local.z, 1e-6);
        }
    }
});

test('霜松窄轮廓滑动抗振：持续穿过树身不后退、不抖动，推出后再次求解保持不动', () => {
    for (const t of [firGrove.trees[10], firGrove.trees[60], firGrove.trees[110]]) {
        const s = solids.find(q => q.kind === 'fir' && q.x === t.x && q.z === t.z);
        assert.ok(s, `缺少保留树碰撞 ${t.x},${t.z}`);
        let p = new Vector3(t.x - 2.6, t.y, t.z + .12);
        p.y = worldHeightCPU(p.x, p.z);
        pushOne(p, s);
        let crossed = false;
        for (let i = 0; i < 120; i++) {
            const old = p.clone();
            p.x += .09;
            p.y = worldHeightCPU(p.x, p.z);
            pushOne(p, s, { x: 0, z: 0 });
            assert.ok(p.x >= old.x - .001, `向后弹了 ${old.x - p.x} 米`);
            assert.ok(Math.hypot(p.x - old.x - .09, p.z - old.z) <= .1, '横向单步修正过大');
            const settled = p.clone();
            assert.equal(pushOne(settled, s), false, '推出后仍被判定碰撞');
            assert.ok(dist(settled, p) < 1e-6, '静止时仍在抖动');
            if (p.x > t.x + 1.2) { crossed = true; break; }
        }
        assert.ok(crossed, `没能沿树身滑过并继续前进 ${t.x},${t.z}`);
    }
});
