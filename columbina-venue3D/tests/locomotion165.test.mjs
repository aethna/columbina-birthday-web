import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Box3, Group, Vector3 } from 'three';
import { ThreeMmdLoader } from '@yohawing/three-mmd-loader';
import { bindSlopePose } from '../src/components/columbina/slope.ts';
import { bindLocomotionPose } from '../src/components/columbina/locomotionPose.ts';
import { createLocomotion } from '../src/core/world/locomotion.ts';
import { registerHooks } from 'node:module';
import { terrainTriangles } from '../src/components/columbina/slope.ts';

const loader = new ThreeMmdLoader();
const asset = name => readFileSync(new URL('../public/columbina/'+name,import.meta.url));
const model = await loader.loadModel(asset('少女.pmx'));
model.setAnimation((await loader.loadAnimation(asset('g5/walk_loop.vmd'))).animation);
const bounds = new Box3().setFromObject(model.root), scale = 1.62/(bounds.max.y-bounds.min.y);
model.root.scale.setScalar(scale); model.root.position.y = -bounds.min.y*scale;
const group=new Group();group.add(model.root);
const bones=model.mesh.skeleton.bones, bone=name=>bones.find(b=>b.userData.mmdBoneName===name);
const pos=name=>bone(name).getWorldPosition(new Vector3());
const opts={ik:false,morphOverrides:{indices:new Int32Array([0]),weights:new Float32Array([0])}};
test('上坡沿用 G5 真实运动：全骨局部旋转、位置、相位不被额外短步循环改写',()=>{
    const slope=bindSlopePose(model.mesh,(_,z)=>4+.65*z,1.62);
    for(let i=0;i<70;i++){
        const cycle=i/70,distance=6*cycle;
        group.position.set(0,4.11+.65*distance,distance);
        model.update(i/30,opts); group.updateMatrixWorld(true);
        const original=bones.map(b=>[b.position.clone(),b.quaternion.clone()]);
        const report=slope(group,cycle,2,1/60);
        const changed=bones.filter((b,k)=>!b.position.equals(original[k][0])||!b.quaternion.equals(original[k][1]));
        assert.deepEqual(changed.map(b=>b.userData.mmdBoneName),[],`第 ${i} 帧：山坡不应改写 G5`);
        assert.equal(report.cycle,cycle);
    }
});

test('真实北峰和陡坡：换腿腾空时不向下拽人，低膝也不埋入坡面',async()=>{
    const hooks=registerHooks({resolve(id,ctx,next){
        if(ctx.parentURL?.includes('/src/')&&id.startsWith('.')&&!/\.\w+$/.test(id))id+='.ts';
        return next(id,ctx);
    }});
    globalThis.window={location:{search:''}};
    const {worldHeightCPU}=await import('../src/core/worldRegions.ts');
    hooks.deregister();
    const terrain=terrainTriangles(worldHeightCPU,.625),solve=bindSlopePose(model.mesh,terrain,1.62);
    for(const [x,z,yaw] of [[-35,-317.5,0],[-217.124,-161.942,2.00595]]){
        group.rotation.y=yaw;
        for(let i=0;i<70;i++){
            const start=worldHeightCPU(x,z)+.11;
            group.position.set(x,start,z);model.update(i/30,opts);group.updateMatrixWorld(true);
            const report=solve(group,i/70,2,1/60);
            assert.ok(report.shift>=0 && report.shift<.85,`frame ${i}: root shift ${report.shift}`);
            for(const n of ['左ひざD','右ひざD']){
                const v=pos(n);assert.ok(v.y>terrain(v.x,v.z)+.06,`${x},${z} 第 ${i} 帧：${n} 入地`);
            }
        }
    }
    group.rotation.y=0;
});

test('一轮蛙泳：同步外划、收至胸前、屈膝蹬夹、手脚伸直滑行；不交替打腿',()=>{
    group.position.set(0,0,0);
    const apply=bindLocomotionPose(bones);
    const poses=[];
    for(let i=0;i<=100;i++){
        model.update(.45,opts);
        apply({...createLocomotion(),mode:'swim',swimWeight:1,effort:1,stroke:Math.PI*2*i/100});
        const l=pos('左手首'),r=pos('右手首'),a=pos('左足首D'),b=pos('右足首D');
        assert.ok(Math.abs(l.z-r.z)<.012 && Math.abs(l.y-r.y)<.012,`双手未同步，${i}%: ${l.z-r.z}, ${l.y-r.y}`);
        assert.ok(Math.abs(a.z-b.z)<.012 && Math.abs(a.y-b.y)<.012,`双脚未同步，${i}%`);
        assert.ok(a.x-b.x>.055,`收腿时两踝不能交叉，${i}%：${a.x-b.x}`);
        assert.ok(l.x-r.x>.02,'两手不交叉');
        poses.push({p:i,width:l.x-r.x,reach:l.z-pos('腰').z,feet:a.x-b.x,knee:bone('左ひざD').rotation.x,
            ankle:a.z-pos('腰').z,head:pos('頭').y});
    }
    const sweep=poses.reduce((a,b)=>a.width>b.width?a:b),tuck=poses.reduce((a,b)=>a.knee>b.knee?a:b);
    const pull=poses.reduce((a,b)=>a.reach<b.reach?a:b),kick=poses.reduce((a,b)=>a.feet>b.feet?a:b);
    assert.ok(sweep.width>.69 && sweep.p<pull.p && pull.p<=tuck.p && tuck.p<kick.p,JSON.stringify({sweep,pull,tuck,kick}));
    assert.ok(tuck.knee>1.2 && kick.feet>.38 && pull.head>poses[90].head+.018);
    for(const p of poses.slice(84,100))assert.ok(p.reach>.54 && p.width<.25 && p.knee<.25 && p.feet<.19 && p.ankle<-.6,JSON.stringify(p));
    assert.ok(poses[90].reach-pull.reach>.2);
});
