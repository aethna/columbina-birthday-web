import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry,InstancedMesh,Matrix4,MeshStandardMaterial,PerspectiveCamera,WebGPUCoordinateSystem} from 'three/webgpu';
import {bindUnderstoryView,balanceBoulder} from '../src/components/world/understory.ts';

test('地被按当前镜头筛选，边缘交叠不漏画，转身及空帧后可恢复，换格不复活旧实例',()=>{
    const mesh=new InstancedMesh(new BoxGeometry(2,2,2),new MeshStandardMaterial(),1600);
    mesh.frustumCulled=false;
    const c=new PerspectiveCamera(90,1,.1,50);
    c.coordinateSystem=WebGPUCoordinateSystem;c.updateProjectionMatrix();
    const refill=bindUnderstoryView(mesh);
    function set(...points){
        mesh.count=points.length;
        points.forEach(([x,z],i)=>mesh.setMatrixAt(i,new Matrix4().makeTranslation(x,0,z)));
        mesh.instanceMatrix.needsUpdate=true;refill();
    }
    function view(x,z){
        c.lookAt(x,0,z);c.updateMatrixWorld();mesh.onBeforeRender(null,null,c);
        return Array.from({length:mesh.count},(_,i)=>mesh.instanceMatrix.array[i*16+14]);
    }
    set([0,7],[0,-9],[6,-5],[30,-2],[0,-75]);
    assert.deepEqual(view(0,-1),[-9,-5]);
    const version=mesh.instanceMatrix.version;
    assert.deepEqual(view(0,-1),[-9,-5]);assert.equal(mesh.instanceMatrix.version,version);
    assert.deepEqual(view(-1,0),[]);
    assert.deepEqual(view(0,1),[7]);
    assert.deepEqual(view(0,-1),[-9,-5]);
    set([0,-3],[0,-4],[0,42]);assert.deepEqual(view(0,-1),[-3,-4]);
    set();assert.deepEqual(view(0,1),[]);
});

test('巨石反照率随天色变化，正午保持压色，夜间保留纹理不靠发光',()=>{
    const m=new MeshStandardMaterial({color:0x8b8175}),day=m.color.clone();
    const apply=balanceBoulder;
    apply(m,0,1);
    const night=m.color.clone();
    assert.ok(night.r>day.r && night.g>day.g && night.b>day.b);
    assert.equal(m.emissive.getHex(),0);
    apply(m,.5,1);assert.ok(m.color.g>day.g && m.color.g<night.g);
    apply(m,1,1);assert.ok(m.color.equals(day));
});
