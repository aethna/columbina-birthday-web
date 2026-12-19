import { useEffect, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import type { Group, Material, Mesh, Object3D, Texture } from 'three';
import { regionActive } from '../../core/quality';
import { QNUM } from '../../core/utils/query';
import { tdiff, tdiffZ } from '../../core/worldWrap';

const always = QNUM('stream', 1) === 0 || QNUM('visr', 1) === 0;
export function useRegion(x:number, z:number, radius:number, periodic=true, retain?:()=>boolean) {
    const [active,setActive] = useState(always);
    useFrame(({camera})=>{
        const distance = periodic ? Math.hypot(tdiff(camera.position.x,x),tdiffZ(camera.position.z,z))
            : Math.hypot(camera.position.x-x, camera.position.z-z);
        const next = regionActive(active, distance, radius, always, active && retain?.());
        if (next !== active) setActive(next);
    });
    return active;
}

function isCloseableImage(image: unknown): image is Pick<ImageBitmap, 'close'> {
    return typeof image === 'object' && image !== null && 'close' in image && typeof image.close === 'function';
}

// 仅供本区域独占的资源使用。共享月壤由地形的缓存释放，不能在碎石中重复释放。
export function releaseMeshes(meshes: Iterable<Mesh>, ownsTextures=true) {
    const geometries = new Set<Mesh['geometry']>(), materials = new Set<Material>(), textures = new Set<Texture>();
    for(const mesh of meshes) {
        if ('isInstancedMesh' in mesh) (mesh as import('three').InstancedMesh).dispose();
        geometries.add(mesh.geometry);
        for(const mat of Array.isArray(mesh.material)?mesh.material:[mesh.material]) materials.add(mat);
    }
    for(const mat of materials) {
        if(ownsTextures) for(const value of Object.values(mat)) if((value as Texture)?.isTexture) textures.add(value as Texture);
        mat.dispose();
    }
    for(const geo of geometries) geo.dispose();
    const images=new Set<Pick<ImageBitmap, 'close'>>();
    for(const texture of textures) {
        texture.dispose();
        const image = texture.image;
        if(isCloseableImage(image)) images.add(image);
    }
    for(const image of images) image.close();
}
function release(group:Group,ownsTextures:boolean) {
    const meshes: Mesh[]=[];
    group.traverse((obj:Object3D)=>{ if((obj as Mesh).isMesh) meshes.push(obj as Mesh); });
    releaseMeshes(meshes,ownsTextures);
}

/** 短暂 StrictMode 重挂不发起第二份下载。加载途中离区，完成后只释放，不再挂回。 */
export function useLocalAsset(build:()=>Promise<Group|null>, ownsTextures=true) {
    const [group,setGroup] = useState<Group|null>(null);
    useEffect(()=>{
        let alive=true, owned:Group|null=null;
        Promise.resolve().then(async()=>{
            if (!alive) return;
            const g=await build();
            if (!g) return;
            if (!alive) release(g,ownsTextures);
            else { owned=g; setGroup(g); }
        }).catch(err=>console.warn('[stream]',err));
        return ()=>{ alive=false; if(owned) release(owned,ownsTextures); };
    },[build,ownsTextures]);
    return group;
}
