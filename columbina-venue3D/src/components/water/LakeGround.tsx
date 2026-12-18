/** 固定的远岸补片。主地形照旧只处理近处；不为看清对岸扩大整张地形和草盘。 */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { Fn, float, length, modelPosition, positionLocal, positionWorld, smoothstep, uniform, vec2, vec3,
    screenCoordinate, interleavedGradientNoise, vertexStage } from 'three/tsl';
import { GROUND_FADE_ON, getWorldHeight, groundFadeEdgeReport, regionGroundColorNode, groundReliefNode, rangeNode, courtTerrainMask, localWorldNode } from '../../core/shaders/worldHeight';
import { skiff } from '../../core/world/moonSites';
import { uTerrainColor } from '../../core/shaders/uniforms';
import { POND_CX, POND_CZ, POND_R_OUT } from '../../core/world/waterState';
import { alignLake, lakeFade } from '../../core/world/lakeView';
import { RAIL_ON } from '../../core/world/railway';
import { qualityProfile } from '../../core/quality';
import { VISTA_CLIP } from '../../core/world/visRadius';
import { LAKE_ON } from '../../core/worldRegions';
import { MEADOW_ON } from '../flower/meadow';
import { meadowOutputNode } from '../flower/meadowGround';

const RADIUS = POND_R_OUT + 12;

// A single indexed sheet: shared vertices on the level boundaries, no skirts
// between levels. Quantise its origin to the coarsest cell for stable heights.
export function vistaGeometry(low:boolean) {
    const fine=low?3:2, step=fine*4;
    // The low tier's 12 m X pitch divides 768 but not 544. Use a separate
    // 2/4/8/16 m Z lattice, retaining fine samples at the near sheet overlap.
    const stepZ=low?16:step;
    function axis(vertical:boolean) {
        const a=[0];
        for(let d=0;d<VISTA_CLIP+(vertical?stepZ:step);){
            d+=vertical&&low ? (d<96?2:d<128?4:d<192?8:stepZ) : (d<120?fine:d<192?fine*2:step);
            a.push(d);
        }
        return a.slice(1).reverse().map(v=>-v).concat(a);
    }
    const xs=axis(false),zs=low?axis(true):xs;
    const geometry=new THREE.PlaneGeometry(-2*xs[0],-2*zs[0],xs.length-1,zs.length-1);
    const positions=geometry.attributes.position;
    for(let j=0;j<zs.length;j++)for(let i=0;i<xs.length;i++)positions.setXY(j*xs.length+i,xs[i],-zs[j]);
    return {geometry,step,stepZ};
}

export function distantGround(wide = false) {
    const near = uniform(new THREE.Vector3(0, 0, 40));
    const opacity = uniform(1);
    const hasCourts = uniform(0);
    const height = getWorldHeight();
    const mat = new THREE.MeshStandardNodeMaterial();
    mat.flatShading = wide;
    mat.roughness = 1;
    mat.alphaTest = 0.5;
    // 局部平面已绕 X 旋转 -90°。用真实高度场，但只算一次/顶点，不做多层地表细节。
    const xz = vec2(positionLocal.x.add(modelPosition.x), modelPosition.z.sub(positionLocal.y));
    mat.positionNode = Fn(() => {
        const h = height(xz);
        if (!wide) return vec3(positionLocal.xy,h);
        // Keep the track supported out to the far plane, including around bends.
        const boatDist=length(localWorldNode(xz).sub(vec2(skiff.x,skiff.z)));
        return vec3(positionLocal.xy,h.sub(smoothstep(4,7,boatDist).mul(.23)));
    })();
    const macro = vertexStage(Fn(() => regionGroundColorNode(xz, uTerrainColor, true, null))());
    // The whole field is shaded even outside the 40 m blade simulation. No
    // extra geometry or relaunch of the expensive height/noise stack per pixel.
    mat.colorNode = wide ? Fn(() => macro.mul(groundReliefNode(positionWorld.xz,vertexStage(rangeNode(xz)))))() : macro;
    if (LAKE_ON && MEADOW_ON) {
        mat.fog = false;
        mat.outputNode = meadowOutputNode();
    }
    mat.opacityNode = Fn(() => {
        // 近盘有更高细分，收口留半格防漏光；远端做屏幕抖动隐去轮廓，不改深度/透明排序。
        const d = length(positionWorld.xz.sub(near.xy));
        const beyond = d.greaterThan(near.z.sub(wide ? 2.5 : .65));
        if (wide) return beyond.select(hasCourts.greaterThan(0).select(courtTerrainMask(positionWorld.xz),1),0);
        const rim = float(1).sub(smoothstep(RADIUS - 6, RADIUS, length(positionLocal.xy)));
        return beyond.and(rim.mul(opacity).greaterThan(interleavedGradientNoise(screenCoordinate.xy))).select(1, 0);
    })();
    return { near, opacity, mat, hasCourts };
}

export function LakeGround() {
    const ref = useRef<THREE.Mesh>(null);
    const main = useRef<THREE.Mesh<THREE.PlaneGeometry> | null>(null);
    const { near, opacity, mat, hasCourts } = useMemo(()=>distantGround(RAIL_ON), []);
    const {geometry,step,stepZ}=useMemo(()=>RAIL_ON ? vistaGeometry(qualityProfile.tier==='low')
        : {geometry:new THREE.PlaneGeometry(2*RADIUS,2*RADIUS,112,112),step:1,stepZ:1},[]);
    useEffect(()=>()=>{ geometry.dispose(); mat.dispose(); },[geometry,mat]);
    useFrame(({ camera, scene }) => {
        if (!ref.current) return;
        if (RAIL_ON) {
            hasCourts.value=scene.children.some(o=>o.name==='环湖高架')?1:0;
            ref.current.position.set(Math.round(camera.position.x/step)*step,0,Math.round(camera.position.z/stepZ)*stepZ);
        } else opacity.value = lakeFade(alignLake(ref.current, camera));
        ref.current.visible = opacity.value > 0;
        if (!ref.current.visible) return;
        if (!main.current?.parent) {
            main.current = scene.getObjectByName('terrain') as THREE.Mesh<THREE.PlaneGeometry> | null;
            const half = (main.current?.geometry.parameters.width ?? 160) * 0.5;
            near.value.z = GROUND_FADE_ON ? groundFadeEdgeReport(half).cutR : 0.89 * half;
        }
        const p = main.current?.position ?? camera.position;
        near.value.x = p.x;
        near.value.y = p.z;
    });
    return <mesh ref={ref} name="lake-ground" material={mat} geometry={geometry} position={[POND_CX, 0, POND_CZ]} rotation={[-Math.PI/2, 0, 0]} />;
}
