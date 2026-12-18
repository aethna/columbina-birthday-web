// @ts-expect-error The installed WebGPU entry point has no type declarations.
import { Color, Frustum, Matrix4, Sphere, StorageInstancedBufferAttribute, type Camera, type InstancedMesh, type MeshStandardMaterial } from 'three/webgpu';

const sunTint=new Color('#8b8175');
// The source albedo is already brown. At night compensate the warm absorption,
// not the lighting of the entire scene. The normal, roughness and colour maps stay live.
const moonTint=new Color().setRGB(1.04,1.44,1.82);
export function balanceBoulder(material:MeshStandardMaterial,dayness:number,gain:number) {
    material.color.copy(sunTint).lerp(moonTint,1-dayness).multiplyScalar(gain);
}

/** Static ground cover only: never compact moving leaves, collision data or
 * per-instance colours. Keep the source matrices until the next forest refill.
 * The renderer supplies the actual camera here, including turns within a cell. */
export function bindUnderstoryView(mesh:InstancedMesh) {
    // r182 copies the interleaved version/range one frame after upload (#33614).
    // Storage bindings read this same attribute immediately, even on a 180° turn.
    mesh.instanceMatrix=new StorageInstancedBufferAttribute(mesh.instanceMatrix.array,16);
    const source=new Float32Array(mesh.instanceMatrix.array.length);
    const order=new Int32Array(mesh.instanceMatrix.count);
    const bounds:Sphere[]=[];
    const local=new Matrix4(),clip=new Matrix4(),previous=new Matrix4(),frustum=new Frustum();
    let size=0,dirty=true;
    mesh.onBeforeRender=(_renderer:unknown,_scene:unknown,camera:Camera)=>{
        if(!size)return; // Also leaves the -800 m warm-up draw alone.
        clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(mesh.matrixWorld);
        if(!dirty && clip.equals(previous))return;
        previous.copy(clip);
        frustum.setFromProjectionMatrix(clip,camera.coordinateSystem,camera.reversedDepth);
        let count=0,changed=false;
        const target=mesh.instanceMatrix;
        for(let i=0;i<size;i++){
            if(!frustum.intersectsSphere(bounds[i]))continue;
            if(order[count]!==i){
                order[count]=i;
                for(let j=0;j<16;j++)target.array[count*16+j]=source[i*16+j];
                changed=true;
            }
            count++;
        }
        dirty=false;
        mesh.count=count;
        if(changed){
            target.clearUpdateRanges();
            target.addUpdateRange(0,count*16);
            target.needsUpdate=true;
        }
    };
    return ()=>{
        size=mesh.count;
        order.fill(-1,0,size);
        dirty=true;
        if(!size)return;
        if(!mesh.geometry.boundingSphere)mesh.geometry.computeBoundingSphere();
        source.set(mesh.instanceMatrix.array.subarray(0,size*16));
        for(let i=0;i<size;i++){
            mesh.getMatrixAt(i,local);
            const b=bounds[i]??=new Sphere();
            b.copy(mesh.geometry.boundingSphere!).applyMatrix4(local);
            b.radius+=.02;
        }
    };
}
