import type { Texture, TextureNode } from 'three/webgpu';
import { Fn, cameraPosition, float, length, mix, output, positionWorld, smoothstep, texture, vec2, vec3, vec4 } from 'three/tsl';
import { CRATERS, LAKE_ON, POND_DEEP_IN, POND_SHALLOW_R } from '../../core/worldRegions';
import { WORLD_SIZE, WORLD_DEPTH } from '../../core/worldWrap';
import { craterFloorWeightNode, renderFadeNode, landscapeTint } from '../../core/shaders/worldHeight';

// 原地板 50m 方图在半径 24m 内的线性均值。远景不驻留纹理，也不能退成水下蓝底。
const mean = vec3(.01229, .01981, .03693);

/** 干岸和整个内浅滩都沿用花床，进入深水后才过渡到湖底。 */
export function meadowCoverNode(r: any) {
    return float(1).sub(smoothstep(float(POND_SHALLOW_R), float(POND_DEEP_IN), r));
}

export function meadowDetailNode(distance:any, cut:number) {
    return float(1).sub(smoothstep(cut*.6,cut*.92,distance));
}

// Three r182 copies outputNode but drops fog=false. Re-enabling fog makes
// outputNode return the cached pre-meadow colour on the solid inner disc.
export function solidTerrainMaterial<M extends {clone():M; fog:boolean; alphaTest:number; opacityNode:unknown}>(edge:M) {
    const solid=edge.clone();
    solid.fog=edge.fog;
    solid.alphaTest=0;
    solid.opacityNode=null;
    return solid;
}

export function meadowOutputNode(floor?: Texture | TextureNode, cut=40) {
    return Fn((builder:any) => {
        const world = positionWorld;
        const p = world.xz.sub(vec2(CRATERS[0].x, CRATERS[0].z));
        const period = vec2(WORLD_SIZE, WORLD_DEPTH);
        const local = p.sub(p.div(period).round().mul(period));
        const r = length(local);
        const weight = craterFloorWeightNode(world.xz);
        const distance = length(world.sub(cameraPosition));
        const detail = LAKE_ON ? meadowDetailNode(distance,cut) : renderFadeNode(distance);
        // 50m 烘焙图仅覆盖 ±25m，边缘镜像延展以免 clamp 产生放射状拖痕。
        const uv = local.mul(vec2(1/50,-1/50)).add(.5);
        const sample = floor ? texture(floor, LAKE_ON ? uv.mod(2).sub(1).abs().oneMinus() : uv).rgb : mean;
        if (!LAKE_ON) return vec4(mix(output.rgb, sample, weight.mul(detail).mul(.96)), output.a);
        const field = (floor ? mix(mean, sample, detail) : mean).mul(landscapeTint(world.xz));
        // Three r182 normally fogs before outputNode. For the lake we turn off
        // that first application and feed the composited floor to the scene fog.
        const shaded = vec4(mix(output.rgb, field, meadowCoverNode(r)), output.a);
        if (!builder.fogNode) return shaded;
        output.assign(shaded);
        return builder.fogNode;
    })();
}
