import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { Box3, Group, ImageLoader, Vector3 } from 'three';
import { ThreeMmdLoader } from '@yohawing/three-mmd-loader';
import { createGlider } from '../src/components/columbina/glider.ts';
import { bindLocomotionPose } from '../src/components/columbina/locomotionPose.ts';
import { createLocomotion } from '../src/core/world/locomotion.ts';

const src = new URL('../src/',import.meta.url).href;
registerHooks({resolve(id,ctx,next){
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id+='.ts';
    return next(id,ctx);
}});
globalThis.location={search:''};
globalThis.window={location};
const {createSecondaryMotion,updateSecondary}=await import('../src/components/columbina/secondaryMotion.ts');
const loader=new ThreeMmdLoader();
const model=await loader.loadModel(readFileSync(new URL('../public/columbina/少女.pmx',import.meta.url)));
const anim=await loader.loadAnimation(readFileSync(new URL('../public/columbina/g5/walk_loop.vmd',import.meta.url)));
const box=new Box3().setFromObject(model.root);
const scale=1.62/(box.max.y-box.min.y);
model.root.scale.setScalar(scale);model.root.position.y=-box.min.y*scale;
model.setAnimation(anim.animation);
const bones=model.mesh.skeleton.bones;
const byName=new Map(bones.map(b=>[b.userData.mmdBoneName,b]));
const local=(player,name)=>player.worldToLocal(byName.get(name).getWorldPosition(new Vector3()));

test('同相位同抬底：四束后发在月坑、平地和高架上不受世界海拔影响',t=>{
    // Match runtime: create the rig before mounting the model under the player.
    const rig=createSecondaryMotion(model.mesh,new Set(),{collide:false,repel:0});
    const player=new Group();player.add(model.root);t.after(()=>player.remove(model.root));
    const strands=['左F_19_1','右F_19_1','左F2_14_1','右F2_14_1'];
    const sample=(y,weight=1)=>{
        player.position.set(-10,y,-190);rig.hairBaseY=y;rig.gaitW=weight;rig.primed=false;
        for(let frame=0;frame<5;frame++){
            model.update(.2);updateSecondary(rig,1/60,0,2);player.updateMatrixWorld(true);
        }
        return strands.map(n=>local(player,n));
    };
    const flat=sample(0);
    for(const p of flat)assert.ok(p.y>1 && p.y<1.2,'要保留已调好的走路抬底，并非关闭它');
    for(const y of [-2.45,32])sample(y).forEach((p,i)=>{
        assert.ok(p.distanceTo(flat[i])<.001,`${strands[i]} 在地高 ${y} 时的局部高度 ${p.y}，平地为 ${flat[i].y}`);
    });
    const before=sample(0,.989),after=sample(0,.991);
    after.forEach((p,i)=>assert.ok(p.distanceTo(before[i])<.01,'走路权重过 .99 时发尾不应瞬间翻起'));
    for(const base of [NaN,Infinity,-Infinity]){
        rig.hairBaseY=base;rig.gaitW=1;rig.primed=false;
        for(let i=0;i<5;i++){model.update(.2);updateSecondary(rig,1/60,0,2);player.updateMatrixWorld(true);}
        for(const n of strands)assert.ok(local(player,n).y<1,'无支撑面时不能抬底');
    }
});

test('后发迎风时检查实际蒙皮，不让靠近翼扣的发根翻回翼内',t=>{
    t.mock.method(ImageLoader.prototype,'load',(url,ready)=>ready({src:url}));
    const player=new Group();player.add(model.root);
    const sail=createGlider(player,bones,1.62);t.after(()=>{sail.dispose();player.remove(model.root)});
    const apply=bindLocomotionPose(bones);
    const state={...createLocomotion(),mode:'glide',airWeight:1,glideWeight:1,glideTime:1,contact:false,y:2};
    const g=model.mesh.geometry,{position,skinIndex,skinWeight}=g.attributes;
    const hair=[];
    for(let i=0;i<position.count;i++)if([0,1,2,3].some(k=>skinWeight.array[i*4+k]>.15 && /^[左右]F/.test(bones[skinIndex.array[i*4+k]].userData.mmdBoneName)))hair.push(i);
    assert.ok(hair.length>3000);
    const p=new Vector3();let min=Infinity,bad;
    for(let frame=0;frame<90;frame++){
        model.update(.2);apply(state);sail.update(state,1/60,true);player.updateMatrixWorld(true);
        const m=sail.root.matrixWorld.clone().invert().multiply(model.mesh.matrixWorld);
        for(const i of hair){
            model.mesh.applyBoneTransform(i,p.fromBufferAttribute(position,i)).applyMatrix4(m).multiplyScalar(sail.root.scale.x);
            if(p.y< -1.05||p.y>.025)continue;
            if(-p.z<min){min=-p.z;bad=[i,frame,p.toArray(),...[0,1,2,3].map(k=>bones[skinIndex.array[i*4+k]].userData.mmdBoneName)]}
        }
    }
    assert.ok(min>0,`翼面最小间隙 ${min} m ${JSON.stringify(bad)}`);
});

test('稳飞时发尾和各层衣料有横向风摆：同一 VMD 姿态下相对各自根部移动，落地不改姿态',t=>{
    t.mock.method(ImageLoader.prototype,'load',(url,ready)=>ready({src:url}));
    const player=new Group();player.add(model.root);
    const sail=createGlider(player,bones,1.62);t.after(()=>{sail.dispose();player.remove(model.root)});
    const apply=bindLocomotionPose(bones);
    const state={...createLocomotion(),mode:'glide',airWeight:1,glideWeight:1,glideTime:1,contact:false,y:2};
    const pairs=[['左F_19_1','左F_0_1'],['右F2_14_1','右F_0_1'],['pf_9_4','pf_0_4'],['左pj_10_1','左pj_0_1'],['右qd_15_1','右qd_0_1'],['左x_12_0','左x_0_0']];
    const series=pairs.map(()=>[]);
    for(let i=0;i<90;i++){
        model.update(.2);apply(state);sail.update(state,1/60,true);player.updateMatrixWorld(true);
        for(const [j,[tip,base]] of pairs.entries()){
            const d=local(player,tip).sub(local(player,base));
            series[j].push(d.x);
        }
    }
    for(const [i,x] of series.entries()){
        const pp=Math.max(...x)-Math.min(...x);
        // Compare to the traveller's 1.62 m scale: visible but not a whole-body swing.
        assert.ok(pp>(i<3?.055:.025)&&pp<.26,`${pairs[i][0]} 横向峰峰值 ${pp} m`);
    }
    model.update(.2);const q=bones.map(b=>b.quaternion.clone());
    sail.update(createLocomotion(),1/60);
    assert.ok(bones.every((b,i)=>b.quaternion.equals(q[i])));
});
