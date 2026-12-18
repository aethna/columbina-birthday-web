import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import * as T from 'three/webgpu';
import { lights } from 'three/tsl';

const src=new URL('../src/', import.meta.url).href;
registerHooks({resolve(id,ctx,next){
    if(ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id))id+='.ts';
    return next(id,ctx);
}});
globalThis.window={location:{search:''}};
const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
const {rockTile}=await import('../src/core/shaders/worldHeight.ts');
const world=buildViaduct();
const columns=world.getObjectByName('双轨').children.filter(o=>o.name.startsWith('桥墩 '));
const piers=world.userData.solidColliders.filter(s=>s.kind==='pier');

test('桥柱有独立石材；六批共用一次带 mip 的岩纹采样和抗锯齿砌缝，不换桥面、站台或山岩的材质',()=>{
    assert.equal(columns.length,6);
    const mesh=columns[0],mat=mesh.material;
    for(const other of ['桥面与枕木 0','钢轨 0','霜月原','裂纹岩体'])
        assert.ok(mat!==world.getObjectByName(other).material,`桥柱不该和 ${other} 共用材质`);
    assert.ok(columns.every(o=>o.material===mat && o.frustumCulled));
    assert.ok(mat.isMeshStandardNodeMaterial && mat.vertexColors && mat.fog && !mat.transparent);
    const renderer=new T.WebGPURenderer({canvas:{width:1,height:1}});
    renderer.hasFeature=()=>false;
    const b=renderer.backend.createNodeBuilder(mesh,renderer);
    b.scene=new T.Scene();b.camera=new T.PerspectiveCamera();b.context.material=mat;
    b.lightsNode=lights([new T.DirectionalLight()]);b.build();
    const relief=b.uniforms.fragment.filter(u=>u.value===rockTile);
    assert.equal(relief.length,1,'桥柱没有绑定地形复用的岩纹');
    assert.equal(b.fragmentShader.split(`textureSample( ${relief[0].name},`).length-1,1);
    assert.ok(rockTile.generateMipmaps && rockTile.minFilter===T.LinearMipmapLinearFilter);
    assert.ok(b.fragmentShader.includes('fwidth(') && b.fragmentShader.includes('smoothstep('),'砌缝在远景需要像素导数过滤');
});

test('所有高架和站台承重柱保持原实体轮廓，柱身展开有真实宽度、连续整圈 UV 和米制层高',()=>{
    // Match actual collider corners to indexed faces, without assuming each batch still owns six piers.
    const xyz=p=>[p.x,p.y,p.z].map(Math.fround).join(',');
    const points=new Set(), shafts=[];
    for(const mesh of columns){
        const {attributes:{position:p,uv,pierFacing},index}=mesh.geometry;
        assert.ok(uv && uv.count===p.count,mesh.name+' 没有纹理坐标');
        assert.equal(pierFacing.count,p.count);
        for(let i=0;i<index.count;i+=3){
            const ids=[0,1,2].map(k=>index.getX(i+k));
            const pos=ids.map(j=>new T.Vector3().fromBufferAttribute(p,j));
            for(const v of pos)points.add(xyz(v));
            const shaft=Math.max(...pos.map(v=>v.y))-Math.min(...pos.map(v=>v.y))>=2;
            assert.ok(ids.every(j=>pierFacing.getX(j)===Number(shaft)),'石材应覆盖整根柱身并避开青铜、金箍与底座');
            if(!shaft)continue;
            const [a,b,c]=ids.map(j=>new T.Vector2().fromBufferAttribute(uv,j));
            const rise=Math.abs(b.y-a.y);
            assert.ok(Math.abs(rise-Math.abs(pos[1].y-pos[0].y))<.0001,'上下接缝未按实际高度定位');
            assert.ok(Math.abs(b.clone().sub(a).cross(c.clone().sub(a)))>rise*.05,'未展开竖直侧壁');
            shafts.push({pos,coords:[a,b,c]});
        }
    }
    assert.equal(piers.length,40);
    for(const pier of piers){
        assert.ok(pier.edges.flat().every(p=>points.has(xyz(p))),`柱体几何与实体碰撞不一致 ${pier.x},${pier.z}`);
        const faces=shafts.filter(t=>Math.hypot(t.pos[0].x-pier.x,t.pos[0].z-pier.z)<1);
        assert.equal(faces.length,16,'八个柱面都要展开');
        const seams=new Map();
        for(const {pos,coords} of faces)pos.forEach((v,i)=>{
            const key=xyz(v),uv=coords[i];
            if(seams.has(key)){
                const prev=seams.get(key),du=uv.x-prev.x;
                assert.ok(Math.abs(du-Math.round(du))<.0001 && Math.abs(prev.y-uv.y)<.0001,'柱面接缝不闭合');
            }else seams.set(key,uv);
        });
    }
});
