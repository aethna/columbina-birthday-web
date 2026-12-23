import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {BufferGeometry,BufferAttribute} from 'three/webgpu';
import * as v from '../src/components/world/vistaTrees.ts';

function inspectCrown(g){
    const wood=[],cards=[];
    for(let i=0;i<g.position.length/3;){
        if(g.uv[2*i]<0){wood.push(...g.position.slice(3*i,3*i+3));i++;continue;}
        const a=g.position.slice(3*i,3*i+3),b=g.position.slice(3*i+3,3*i+6),c=g.position.slice(3*i+6,3*i+9);
        // 实测每叶中点、水平宽度与侧/顶倾斜，不能用移除整个树冠或放大整棵树替代。
        const center=a.map((n,j)=>(n+c[j])/2);
        const width=Math.hypot(...a.map((n,j)=>n-b[j]));
        cards.push({center,width,top:Math.abs(c[1]-b[1])<width*.4});
        i+=4;
    }
    return {wood,cards};
}

test('八种远树降档不动枝干，整簇保留两侧一顶，叶片以原中心变大',()=>{
    for(const form of v.treeForms){
        const high=v.treePrototype(form,'high');
        const {cards,wood}=inspectCrown(high);
        for(const [tier,keep,scale] of [['balanced',.45,1.3],['low',.30,1.5]]){
            const g=v.treePrototype(form,tier);
            const reduced=inspectCrown(g);
            assert.deepEqual(reduced.wood,wood);
            assert.ok(Math.abs(reduced.cards.length/cards.length-keep)<.09,`${form} ${tier}: ${reduced.cards.length}/${cards.length}`);
            assert.equal(high.index.length-g.index.length,6*(cards.length-reduced.cards.length));
            assert.ok(g.index.every(i=>i>=0&&i<g.position.length/3));
            for(let i=0;i<reduced.cards.length;i+=3){
                const tuft=reduced.cards.slice(i,i+3);
                assert.deepEqual(tuft.map(t=>t.top),[false,false,true]);
                const sameCenter=t=>t.center.every((v,j)=>Math.abs(v-tuft[0].center[j])<1e-9);
                assert.ok(tuft.every(sameCenter));
                const full=cards.find(sameCenter);
                assert.ok(full&&Math.abs(tuft[0].width/full.width-scale)<1e-6);
            }
        }
    }
});

test('远树降档保留逐簇宽度差异与三面成组的中心，不因放大而挤成同一尺寸',()=>{
    for(const form of v.treeForms){
        const high=inspectCrown(v.treePrototype(form,'high'));
        const fullWidths=new Set(high.cards.map(c=>c.width)).size;
        for(const tier of ['balanced','low']){
            const {cards}=inspectCrown(v.treePrototype(form,tier));
            assert.equal(cards.length%3,0,`${form} ${tier} 叶卡不是三面一组`);
            const tufts=cards.length/3;
            const widths=new Set(cards.map(c=>c.width)).size;
            assert.ok(widths>=Math.ceil(tufts*.75),`${form} ${tier} 叶簇尺寸重复：${widths}/${tufts}`);
            assert.ok(widths<=fullWidths,`${form} ${tier} 叶簇尺寸种类超过高档：${widths}>${fullWidths}`);
            for(let i=0;i<cards.length;i+=3){
                const tuft=cards.slice(i,i+3);
                assert.deepEqual(tuft.map(t=>t.top),[false,false,true]);
                for(const c of tuft.slice(1))assert.ok(c.center.every((n,j)=>Math.abs(n-tuft[0].center[j])<1e-9),`${form} ${tier} 同簇三面中心裂开`);
            }
        }
    }
});

// 直接读项目二进制 GLB 的叶片组，不依赖浏览器图片解码。保留拆 UV 缝的重合点。
function nearLeaves(asset){
    const raw=readFileSync(new URL(`../public/forest/real/${asset}.glb`,import.meta.url));
    const end=20+raw.readUInt32LE(12),doc=JSON.parse(raw.toString('utf8',20,end));
    const leaf=doc.meshes.flatMap(m=>m.primitives).find(p=>doc.materials[p.material].name.includes('leaves'));
    function attribute(id,size){
        const a=doc.accessors[id],view=doc.bufferViews[a.bufferView];
        const Typed={5123:Uint16Array,5125:Uint32Array,5126:Float32Array}[a.componentType];
        const offset=raw.byteOffset+end+8+(view.byteOffset??0)+(a.byteOffset??0);
        return new BufferAttribute(new Typed(raw.buffer,offset,size*a.count),size);
    }
    return new BufferGeometry().setAttribute('position',attribute(leaf.attributes.POSITION,3))
        .setAttribute('uv',attribute(leaf.attributes.TEXCOORD_0,2)).setIndex(attribute(leaf.indices,1));
}

test('五种近景树在上传之前减少实际索引，不破坏 UV，四边叶片不拆成半片',()=>{
    assert.equal(typeof v.reduceLeafGeometry,'function');
    for(const name of ['p_oak','p_tall','ph_umbrella','ph_weeping','ph_blob']){
        const src=nearLeaves(name);
        for(const [tier,keep,scale] of [['high',1,1],['balanced',.45,1.3],['low',.30,1.5]]){
            const g=src.clone();
            v.reduceLeafGeometry(g,tier);
            assert.ok(Math.abs(g.index.count/src.index.count-keep)<.02,`${tier} ${name}: ${g.index.count}/${src.index.count}`);
            assert.deepEqual(g.attributes.uv.array,src.attributes.uv.array);
            if(tier==='high')assert.deepEqual(g.attributes.position.array,src.attributes.position.array);
            if(!['p_oak','p_tall','ph_umbrella'].includes(name))continue;
            const kept=new Set(g.index.array),xyz=src.attributes.position.array,scaled=g.attributes.position.array;
            for(let i=0;i<src.index.count;i+=6){
                const pair=Array.from(src.index.array.subarray(i,i+6));
                if(!pair.some(n=>kept.has(n)))continue;
                assert.ok(pair.every(n=>kept.has(n)),'半张叶片丢失');
                for(let axis=0;axis<3;axis++){
                    const values=pair.map(n=>xyz[3*n+axis]);
                    const center=(Math.min(...values)+Math.max(...values))/2;
                    for(const n of pair)assert.ok(Math.abs(scaled[3*n+axis]-center-scale*(xyz[3*n+axis]-center))<1e-5);
                }
            }
        }
    }
});
