import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {existsSync} from 'node:fs';
import * as THREE from 'three/webgpu';
import {setMmdGeometryMorphSource} from '../node_modules/@yohawing/three-mmd-loader/dist/three/internal-morph-source.js';
const adapter = existsSync('build/mmdCompat.js') ? await import('../build/mmdCompat.js') : null;
if (adapter) registerHooks({load(url,ctx,next){
    const orig=next(url,ctx);
    if (!url.endsWith('/sparse-morph-runtime.js')) return orig;
    return {...orig,source:adapter.patchMorph(orig.source.toString())};
}});
const runtime=await import('../node_modules/@yohawing/three-mmd-loader/dist/webgpu/sparse-morph-runtime.js');
function fixture(){
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute([1,2,3],3));
    setMmdGeometryMorphSource(geometry,[{densePositionOffsets:new Float32Array([0,.125,-.5])}]);
    const mesh={geometry,morphTargetInfluences:[0]};
    assert.equal(runtime.enableMmdTslSparsePositionMorphs(mesh),true);
    return mesh;
}
test('首次、权重改变、设备变化时派发，同值跳算，失败后重试',()=>{
    const mesh=fixture();let n=0;
    const r={backend:{device:{},isWebGPUBackend:true},compute(){n++}};
    const run=()=>runtime.computeMmdTslSparsePositionMorphs(r,mesh);
    run();run();assert.equal(n,1);
    mesh.morphTargetInfluences[0]=.8;run();run();assert.equal(n,2);
    r.backend.device={};run();assert.equal(n,3);
    mesh.morphTargetInfluences[0]=0;
    assert.throws(()=>runtime.computeMmdTslSparsePositionMorphs({...r,compute(){throw Error('device lost')}},mesh));
    run();assert.equal(n,4);
    assert.equal(mesh.geometry.attributes.position.mmdPositionMorphLimits[0],.5);
});
test('r182 卸载恢复原始 geometry，重复释放无害',()=>{
    const m=fixture();assert.equal(runtime.disposeMmdTslSparsePositionMorphs(m),true);
    assert.deepEqual([...m.geometry.attributes.position.array],[1,2,3]);
    assert.equal(runtime.disposeMmdTslSparsePositionMorphs(m),false);
});
