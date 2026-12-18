import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { MeshBasicNodeMaterial, type Mesh } from 'three/webgpu';
import { cameraPosition, float, Fn, length, mix, positionLocal, positionWorld, sin, smoothstep, vec3 } from 'three/tsl';
import { bedNode, coastNode, hexToVec3 } from '../../core/shaders/worldHeight';
import { uSkyBlend, uTime } from '../../core/shaders/uniforms';
import { type Coast, SEA_Y } from '../../core/world/coasts';
import { rippleMask, uWaterPlayer } from '../../core/world/waterState';
import { nearestRegionCenter } from '../../core/worldRegions';
import { useRegion } from '../world/stream';

// 每片海只交一张圆面，地形负责遮挡岛礁；不抓屏、不反射重绘，也不需要全屏深度纹理。
export function seaMaterial(coast:Coast) {
    const mat=new MeshBasicNodeMaterial({transparent:true,depthWrite:false});
    const field=coastNode(positionWorld.xz);
    const depth=float(SEA_Y).sub(bedNode(field));
    mat.colorNode=Fn(()=>{
        const p=positionLocal.xy, t=uTime;
        const ripple=sin(p.y.mul(4.4).add(p.x.mul(.72)).add(t.mul(1.6)).add(sin(p.x.mul(2).sub(t))));
        const wave=sin(p.y.mul(1.5).sub(p.x.mul(.63)).sub(t).add(ripple.mul(.31)));
        const wash=wave.mul(.6).add(ripple.mul(.4));
        const distance=length(positionWorld.sub(cameraPosition));
        const detail=smoothstep(18,82,distance).oneMinus();
        const nearSand=depth.add(wash.mul(.08)).add(field.b.sub(.5).mul(.36));
        const col=mix(hexToVec3(coast.shoal),hexToVec3(coast.deep),smoothstep(.1,2.36,nearSand));
        const light=field.b.mul(.3).add(.83).add(wash.mul(.068));
        const surf=smoothstep(.02,.22,nearSand).oneMinus().mul(.72);
        const sparkle=smoothstep(.86,1,wash).mul(detail).mul(.44);
        const radius=length(positionWorld.xz.sub(uWaterPlayer.xy));
        const wake=rippleMask(radius,t);
        const foam=mix(vec3(.16,.42,.71),vec3(.69,.94,1),uSkyBlend);
        return col.mul(light).mul(uSkyBlend.mul(.57).add(.68))
            .add(vec3(.73,.98,1).mul(surf.add(sparkle))).add(foam.mul(wake));
    })();
    mat.opacityNode=smoothstep(-.015,.17,depth).mul(smoothstep(.04,1.8,depth).mul(.39).add(.58));
    return mat;
}

function Surface({coast}:{coast:Coast}) {
    const mesh=useRef<Mesh>(null);
    const mat=useMemo(()=>seaMaterial(coast),[coast]);
    // material 是属性而非 R3F 子节点，离区时自行释放；地形图集由世界共享。
    useEffect(()=>()=>mat.dispose(),[mat]);
    useFrame(({camera})=>{
        if(mesh.current) nearestRegionCenter(camera.position.x,camera.position.z,coast.cx,coast.cz,mesh.current.position);
    });
    return <mesh ref={mesh} name={coast.name} rotation={[-Math.PI/2,0,0]} position={[coast.cx,SEA_Y,coast.cz]} material={mat} renderOrder={2}>
        <circleGeometry args={[61,64]}/>
    </mesh>;
}

export function CoastalSea({coast}:{coast:Coast}) {
    const near=useRegion(coast.cx,coast.cz,148);
    return near ? <Surface coast={coast}/> : null;
}
