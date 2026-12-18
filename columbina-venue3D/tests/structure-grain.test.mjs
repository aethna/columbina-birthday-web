import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import * as T from 'three/webgpu';
import { lights } from 'three/tsl';

const src=new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id,ctx,next){
        if(ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id))id+='.ts';
        return next(id,ctx);
    },
    load(url,ctx,next){
        if(url!==src+'components/game/CollectProps.tsx')return next(url,ctx);
        // Exercise the actual CPU assembly without starting React or the render loop.
        const source=ts.transpileModule(readFileSync(new URL(url),'utf8')+'\nexport {buildAll};',{
            compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020},
        }).outputText;
        return {format:'module',source,shortCircuit:true};
    },
});
globalThis.window={location:{search:''}};
const {buildViaduct}=await import('../src/components/rail/viaduct.ts');
const {rockTile}=await import('../src/core/shaders/worldHeight.ts');
const line=buildViaduct();
const renderer=new T.WebGPURenderer({canvas:{width:1,height:1}});
renderer.hasFeature=()=>false;

function checkGrain(mesh){
    const b=renderer.backend.createNodeBuilder(mesh,renderer);
    b.scene=new T.Scene();b.camera=new T.PerspectiveCamera();b.context.material=mesh.material;
    b.lightsNode=lights([new T.DirectionalLight()]);b.build();
    const bindings=b.uniforms.fragment.filter(u=>u.value===rockTile);
    assert.equal(bindings.length,1,mesh.name+' 未绑定共用细纹');
    assert.equal(b.fragmentShader.split(`textureSample( ${bindings[0].name},`).length-1,1,
        mesh.name+' 应只做一次带 mip 的细纹采样');
}

function checkFaces(mesh){
    const {index,attributes:{position,uv}}=mesh.geometry;
    assert.equal(uv?.count,position.count,mesh.name+' 缺少纹理坐标');
    const a=new T.Vector2(),b=new T.Vector2(),c=new T.Vector2();
    for(let i=0;i<index.count;i+=3){
        a.fromBufferAttribute(uv,index.getX(i));
        b.fromBufferAttribute(uv,index.getX(i+1));
        c.fromBufferAttribute(uv,index.getX(i+2));
        assert.ok(Math.abs(b.sub(a).cross(c.sub(a)))>0,`${mesh.name} 三角面 ${i/3} 纹理退化`);
    }
}

for(const [surface,names] of [
    ['站台铺装与月门',['霜月原','残月峡','花海湖','琉璃谷','碎月仪与岩脊']],
    ['桥面与枕木',Array.from({length:10},(_,i)=>`桥面与枕木 ${i}`)],
    ['钢轨',Array.from({length:10},(_,i)=>`钢轨 ${i}`)],
    ['桥墩基座、柱身及顶盖',Array.from({length:6},(_,i)=>`桥墩 ${i}`)],
    ['晶簇与霜松',['晶心','冰壳','霜林西坡','霜林东坡']],
])test(surface+'：真正采样细纹，索引面全部展开，保留顶点色与雾',()=>{
    const seen=new Set();
    for(const name of names){
        const mesh=line.getObjectByName(name),m=mesh.material;
        assert.ok(m.vertexColors && mesh.geometry.attributes.color && m.fog, name);
        if(!seen.has(m)){checkGrain(mesh);seen.add(m);}
        checkFaces(mesh);
    }
});

test('枕木顶面顺长边出纹，不随线路转角换向',()=>{
    for(const mesh of line.getObjectByName('双轨').children.filter(o=>o.name.startsWith('桥面'))){
        const {index,attributes:{position:p,normal,uv}}=mesh.geometry;
        assert.ok(uv,'枕木只有顶点色');
        let matched=0;
        // Each 4.43 × 0.46 m sleeper has two half-width panels on its upper face.
        for(let i=0;i<index.count;i+=3){
            if(normal.getY(index.getX(i))<.9)continue;
            const edges=[0,1,2].map(k=>{
                const j=index.getX(i+k),q=index.getX(i+(k+1)%3);
                const metres=new T.Vector3().fromBufferAttribute(p,j).distanceTo(new T.Vector3().fromBufferAttribute(p,q));
                const tiles=new T.Vector2().fromBufferAttribute(uv,j).distanceTo(new T.Vector2().fromBufferAttribute(uv,q));
                return {metres,density:tiles/metres};
            }).sort((a,b)=>a.metres-b.metres);
            const [short,long]=edges;
            if(Math.abs(long.metres-4.43)>.01 || Math.abs(short.metres-.23)>.01)continue;
            assert.ok(short.density>long.density*3,mesh.name+' 木纹误横穿枕木');
            matched++;
        }
        assert.ok(matched>0,mesh.name+' 没有找到枕木顶面');
    }
});

test('任务石碑和岸石的两种基色均保留并参与贴图，呼吸灯与轨旁光效不套岩纹',async()=>{
    const {buildAll}=await import('../src/components/game/CollectProps.tsx');
    const {group,pulse}=buildAll();
    const stone=new Map();
    group.traverse(o=>{
        if(!o.isMesh)return;
        const rgb=o.material.color.getHex();
        if(rgb!==0x8b8f96 && rgb!==0x4e545c)return;
        assert.ok(o.geometry.attributes.uv && o.material.flatShading && o.material.emissive.getHex()===0);
        if(stone.has(rgb))assert.equal(o.material,stone.get(rgb).material);
        else stone.set(rgb,o);
    });
    assert.equal(stone.size,2);
    for(const mesh of stone.values())checkGrain(mesh);
    for(const {mat} of pulse)assert.ok(!mat.colorNode && !mat.map);
    for(const name of ['金星','星河','霜月原·召车铃']){
        const mat=line.getObjectByName(name).material;
        assert.ok(!mat.colorNode && !mat.map,name);
    }
    const ice=line.getObjectByName('冰壳').material;
    assert.ok(ice.transparent && !ice.depthWrite && ice.opacity===.53);
});
