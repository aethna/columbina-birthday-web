import type { Texture, TextureNode } from 'three/webgpu';
import { Fn, cameraPosition, float, length, mix, output, positionWorld, sin, smoothstep, texture, vec2, vec3, vec4 } from 'three/tsl';
import { CRATERS, LAKE_ON, POND_DEEP_IN, POND_SHALLOW_R } from '../../core/worldRegions';
import { WORLD_SIZE, WORLD_DEPTH } from '../../core/worldWrap';
import { craterBlueWeightNode, craterFloorWeightNode, renderFadeNode, landscapeTint } from '../../core/shaders/worldHeight';
import { QNUM } from '../../core/utils/query';

// 原地板 50m 方图在半径 24m 内的线性均值。远景不驻留纹理，也不能退成水下蓝底。
const mean = vec3(.01229, .01981, .03693);
const ISLAND_DUST_ON = QNUM('islanddust', 1)! > 0;

/**
 * 月坑花岛干地的冷月尘与花环青紫反光。必须挂在 meadowOutputNode 真正采信的
 * field 层（近盘烘焙地板 / 远盘均值共用），Terrain 的 colorNode 会被 outputNode 覆盖。
 * r 用环面折回后的花岛半径；r>=28 m 完全收口，湖面/水下不参与。
 */
function islandDustField(world: any, local: any, r: any, field: any) {
    const dry = craterBlueWeightNode(world.xz)
        .mul(float(1).sub(smoothstep(float(26.4), float(28), r)))
        .toVar();
    const u = local.x.mul(float(Math.cos(0.62))).add(local.y.mul(float(Math.sin(0.62))));
    const v = local.x.mul(float(-Math.sin(0.62))).add(local.y.mul(float(Math.cos(0.62))));
    // 宽幅刷痕：两路低频 + 慢变相位，形成 17/37 m 尺度的明暗而不是直条纹。
    const brush = sin(u.mul(float(0.36)).add(sin(v.mul(float(0.15)).add(float(1.3))).mul(float(1.4))))
        .mul(float(0.62))
        .add(sin(u.mul(float(0.17)).sub(v.mul(float(0.42))).add(float(2.7))).mul(float(0.38)));
    const brush01 = brush.mul(float(0.5)).add(float(0.5));
    const gain = float(1).add(dry.mul(float(0.12).add(brush.mul(float(0.06)))));
    // 加性冷尘：银灰-靛蓝（R/G 也抬起，不只堆蓝），宽幅斑纹控制强弱。
    const tint = vec3(float(0.011), float(0.015), float(0.020))
        .mul(dry.mul(float(0.55).add(brush01.mul(float(0.45)))));
    // 花环反光：径向带先做一次非同心扰动，再用方向/刷痕打碎，避免规则圆环。
    const ringR = r.add(brush.mul(float(1.1)));
    const ringW = smoothstep(float(18.5), float(23.5), ringR)
        .mul(float(1).sub(smoothstep(float(25), float(28), ringR)))
        .mul(dry);
    const sector = sin(local.x.mul(float(0.71)).add(local.y.mul(float(0.53))).add(float(0.8)))
        .mul(float(0.5))
        .add(float(0.5));
    const ringMask = ringW
        .mul(float(0.30).add(brush01.mul(float(0.45))))
        .mul(float(0.35).add(sector.mul(float(0.65))));
    const ringCol = mix(
        vec3(float(0.06), float(0.15), float(0.22)),
        vec3(float(0.15), float(0.08), float(0.24)),
        sector,
    );
    return field.mul(gain).add(tint).add(ringCol.mul(ringMask.mul(float(0.14))));
}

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
        const baseField = LAKE_ON
            ? (floor ? mix(mean, sample, detail) : mean).mul(landscapeTint(world.xz))
            : (floor ? sample : mean);
        const field = ISLAND_DUST_ON ? islandDustField(world, local, r, baseField) : baseField;
        if (!LAKE_ON) return vec4(mix(output.rgb, field, weight.mul(detail).mul(.96)), output.a);
        // Three r182 normally fogs before outputNode. For the lake we turn off
        // that first application and feed the composited floor to the scene fog.
        const shaded = vec4(mix(output.rgb, field, meadowCoverNode(r)), output.a);
        if (!builder.fogNode) return shaded;
        output.assign(shaded);
        return builder.fogNode;
    })();
}
