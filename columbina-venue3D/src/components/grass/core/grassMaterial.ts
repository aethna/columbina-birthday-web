import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  materialEmissive,
  attribute,
  atan,
  sin,
  cos,
  fract,
  vec3,
  vec2,
  instancedArray,
  instanceIndex,
  cameraPosition,
  modelWorldMatrix,
  vec4,
  uv,
  float,
  normalize,
  select,
  floor,
  cross,
  pow,
  mix,
  dot,
  length,
  oneMinus,
  smoothstep,
  sqrt,
  max,
  varying,
  abs,
  clamp,
  transformNormalToView,
  faceDirection,
  pmremTexture,
  uniform,
  remapClamp,
  materialRoughness,
} from "three/tsl";

import {
  bezier3,
  bezier3Tangent,
} from "../../../../packages/three-core/src/utils/tsl/math";
import {
  getBezierControlPoints,
  getWindDirection,
  applyWindPush,
  applyVertexSway,
  applySlopeAlignment,
  applyViewDependentTilt,
} from "./shaderHelpers";
import { uTime, uWindDir, uGlobalHueShift, uWindFacing, uWindScale, uWindSpeed, uWindStrength, uSkyBlend, uVacuumNight } from "../../../core/shaders/uniforms";
import { GRASS_LAYOUT } from "./config";
import { southFieldNode, meadowTipNode, landscapeTint } from '../../../core/shaders/worldHeight';
import { RAIL_ON } from '../../../core/world/railway';
import { shiftHSV } from "../../../../packages/three-core/src/utils/tsl/color";
/* ★ 分区草密度：月球那片地长出草来是穿帮的（见 `core/worldRegions.ts` 的 grass.density） */
import { regionGrassMaskNode, forestWeightNode, hexToVec3, FOREST_GRASS_BASE, FOREST_GRASS_TIP, craterFloorWeightNode, CRATER_GRASS_BASE, CRATER_GRASS_TIP } from "../../../core/shaders/worldHeight";

/**
 * Creates a grass material with vertex shader that scales blade geometry
 * based on computed blade width and height parameters
 */
export function createGrassMaterial(
  grassData: ReturnType<typeof instancedArray>,
  visibleIndicesBuffer: ReturnType<typeof instancedArray>,
  uniforms: Record<string, any>,
  cluster = false,
) {
  const { reference, sparse } = GRASS_LAYOUT;

  // Define varyings for passing data from vertex to fragment
  const vGeoNormal = varying(vec3(0.0));
  const vHeight = varying(float(0.0));
  const vDistFade = varying(float(0.0));
  const vWorldPos = varying(vec3(0.0));
  const vRegion = varying(vec2(0));
  const vSouth = varying(vec2(0));
  const vLand = varying(vec3(1));
  const vSide = varying(vec3(0.0));
  const vClumpSeed = varying(float(0.0));
  const vBladeSeed = varying(float(0.0));

  const near = 15;
  const far = 30;

  const material = new THREE.MeshStandardNodeMaterial();
  material.side = THREE.DoubleSide;
  // Only the reference tier samples the per-pixel region mask. Other tiers already
  // skip forbidden roots and taper the rest in compute, without an alpha-test pass.
  material.alphaTest = reference ? 0.5 : 0;

  const uGroupOffset = uniforms.uGroupOffset ?? uniform(new THREE.Vector3(0, 0, 0));

  const trueIndex = visibleIndicesBuffer.element(instanceIndex);
  const data = grassData.element(trueIndex);

  const grassVertex = Fn(() => {
    const d0 = data.get("data0").toConst();
    const d1 = data.get("data1").toConst();
    const d2 = data.get("data2").toConst();
    const d3 = data.get("data3").toConst();

    const instancePos = d0.xyz;
    const bladeType = floor(d0.w);
    const width = d1.x;
    // Height and bend already include the layer's 3-D fade. Never apply a
    // second, flat mask centred on the snapped group here.
    const fan = cluster ? attribute('fan', 'float') : float(0);
    const dist = length(cameraPosition.sub(instancePos));
    const spread = smoothstep(6,18,dist);
    const wing = abs(fan);
    const leafSeed = fract(d2.w.mul(7.13).add(fan.mul(.29)));
    const shape = mix(float(1), float(.93), wing);
    const height = d1.y.mul(mix(float(1), leafSeed.mul(.32).add(.71), wing)).max(.00001);
    const bend = d1.z;
    // Cached instances do not contain a time sample. Two world-space travelling waves
    // drive coherent yaw/push, plus the original per-tip sway below, even at rest.
    const flow = instancePos.xz.mul(uWindScale).add(getWindDirection(uWindDir)().xz.mul(uTime).mul(uWindSpeed));
    const windStrength01 = reference ? d1.w : sin(dot(flow, vec2(3.1, 1.4))).mul(.09)
      .add(sin(dot(flow, vec2(-1.7, 4.3))).mul(.06)).add(.5).mul(uWindStrength);
    // Preserve the common gust but vary the yaw on either side of the curved blade.
    const yaw = reference ? atan(d2.x,d2.y) : d2.x.add(d2.y.mul(uWindFacing).mul(windStrength01)).add(Math.PI);
    const angle = yaw.add(fan.mul(leafSeed.mul(.4).add(.24)));
    const rotSin = sin(angle);
    const rotCos = cos(angle);
    const clumpSeed01 = d2.z;
    const perBladeHash01 = d2.w;
    const tnX = d3.x;
    const tnZ = d3.y;
    const pushVector = d3.zw;
    const tnY = sqrt(max(float(0.0), float(1.0).sub(tnX.mul(tnX)).sub(tnZ.mul(tnZ))));
    const tn = vec3(tnX, tnY, tnZ);

    const rotateFast = (v: any) =>
      vec2(v.x.mul(rotCos).sub(v.y.mul(rotSin)), v.x.mul(rotSin).add(v.y.mul(rotCos)));

    const worldBasePos = instancePos;
    const worldXZ = vec2(worldBasePos.x, worldBasePos.z);

    // Calculate wind distance falloff (1.0 = full wind at near, 0.0 = no wind at far)
    // If uWindDistanceEnd is not set (0), use full wind strength
    const windDistanceFalloff = select(
      uniforms.uWindDistanceEnd.greaterThan(float(0.0)),
      oneMinus(
        smoothstep(uniforms.uWindDistanceStart, uniforms.uWindDistanceEnd, dist)
      ),
      float(1.0)
    );
    const windStrength = windStrength01.mul(windDistanceFalloff);

    // Get UV coordinates
    const uvCoords = uv();
    const t = uvCoords.y; // Position along blade (0 = base, 1 = tip)
    const s = uvCoords.x.sub(0.5).mul(2.0); // Side position (-1 to 1)

    // Bezier Control Points
    const p0 = vec3(0.0, 0.0, 0.0); // Base point
    let p3 = vec3(0.0, height, 0.0); // Tip point
    let { p1, p2 } = getBezierControlPoints(bladeType, height, bend);

    // Apply Wind Push (affects control points for overall blade push)
    const getWindDir = getWindDirection(uWindDir);
    const windPushed = applyWindPush(getWindDir)(p1, p2, p3, windStrength, height);
    p1 = windPushed.p1;
    p2 = windPushed.p2;
    p3 = windPushed.p3;

    // Calculate spine and tangent
    const spine = bezier3(p0, p1, p2, p3, t);
    const tangent = normalize(bezier3Tangent(p0, p1, p2, p3, t));

    // Calculate side direction (perpendicular to tangent, used for blade width)
    const ref = vec3(0.0, 0.0, 1.0);
    const side = normalize(cross(ref, tangent));

    // Apply sin-like sway effect to vertices at top of blade
    const vertexSway = applyVertexSway(
      getWindDir,
      uTime,
      uniforms.uWindSwayFreqMin,
      uniforms.uWindSwayFreqMax,
      uniforms.uWindSwayStrength
    );
    const swayOffset = vertexSway(side, t, height, windStrength, perBladeHash01, worldXZ);
    const spineWithSway = spine.add(swayOffset);
    const normal = normalize(cross(side, tangent));

    const widthFactor = t.add(uniforms.uBaseWidth).mul(pow(float(1.0).sub(t), uniforms.uTipThin));

    const wingOffset = fan.mul(height).mul(.12).mul(t);
    const lposBase = spineWithSway.add(side.mul(width.mul(shape).mul(widthFactor).mul(s).add(wingOffset)));
    const lposXZ = rotateFast(vec2(lposBase.x, lposBase.z));
    let lpos: THREE.Node = vec3(lposXZ.x, lposBase.y, lposXZ.y);
    if (cluster) {
      // The anchor is attached to the ground, not to the rotating wind phase. Offset
      // on the tangent plane (before slope alignment) to hide rows without floating.
      const offset = fan.mul(mix(float(.038),float(.098),spread)).mul(GRASS_LAYOUT.width);
      lpos = lpos.add(vec3(d2.w.sub(.5).mul(2), 0, leafSeed.sub(.5).mul(2)).mul(offset));
    }

    // Character push: apply pre-computed push vector (direction * strength from compute)
    const pushLen = length(pushVector);
    lpos = vec3(
      lpos.x.add(pushVector.x.mul(pow(t, float(2.0)))),
      lpos.y.mul(oneMinus(pushLen.mul(uniforms.uCharacterFlattenAmount).mul(t))),
      lpos.z.add(pushVector.y.mul(pow(t, float(2.0))))
    );

    const normalXZ = rotateFast(vec2(normal.x, normal.z));
    let normalRotated = vec3(normalXZ.x, normal.y, normalXZ.y);

    // Rotate side vector for fragment shader
    const sideXZ = rotateFast(vec2(side.x, side.z));
    let sideRotated = normalize(vec3(sideXZ.x, side.y, sideXZ.y));

    // Slope Alignment: Align the local "Up" vector (0,1,0) to the "Terrain Normal"
    // 光圈只影响落脚点及前景的一小段，保留草根，不改实例数或触发全场重算。
    const stamp = uniforms.uFootprint;
    const pressedY = lpos.y.toVar();
    If(stamp.z.greaterThan(0), () => {
      const delta = worldXZ.sub(stamp.xy);
      const view = cameraPosition.xz.sub(stamp.xy);
      const axis = view.div(length(view).max(.001));
      const offset = delta.sub(axis.mul(dot(delta, axis).clamp(0, .78)));
      const amount = oneMinus(smoothstep(.16, 1.10, dot(offset, offset))).mul(stamp.z);
      pressedY.mulAssign(oneMinus(amount.mul(.955)));
    });
    lpos = vec3(lpos.x, pressedY, lpos.z);
    applySlopeAlignment(tn, lpos, sideRotated, normalRotated);

    const worldPos = vec3(
      instancePos.x.add(lpos.x),
      instancePos.y.add(lpos.y),
      instancePos.z.add(lpos.z)
    );

    const positionFinal = applyViewDependentTilt(
      lpos,
      worldPos,
      sideRotated,
      normalRotated,
      uvCoords,
      t,
      uniforms.uThicknessStrength.mul(shape).mul(smoothstep(0,.014,width)),
      modelWorldMatrix,
      cameraPosition
    );

    // Calculate tilt delta in local space (from lpos)
    const tiltDelta = positionFinal.sub(lpos);
    const tiltDeltaWorld = modelWorldMatrix.mul(vec4(tiltDelta.x, tiltDelta.y, tiltDelta.z, float(0.0))).xyz;
    const worldPosFinal = worldPos.add(tiltDeltaWorld);
    const worldPosFinal4 = vec4(worldPosFinal.x, worldPosFinal.y, worldPosFinal.z, float(1.0));

    vGeoNormal.assign(normalRotated);
    vHeight.assign(t);
    vDistFade.assign(smoothstep(float(near), float(far), dist));
    if (reference) vWorldPos.assign(worldPosFinal);
    else vRegion.assign(vec2(d1.w, fract(d0.w).mul(2)));
    if (RAIL_ON) vSouth.assign(southFieldNode(instancePos.xz));
    vLand.assign(landscapeTint(instancePos.xz));
    vSide.assign(sideRotated);
    vClumpSeed.assign(clumpSeed01);
    vBladeSeed.assign(perBladeHash01); 
    return worldPosFinal4;
  });

  material.positionNode = Fn(() => {
    const worldPos = grassVertex();
    return worldPos.sub(uGroupOffset);
  })();

  // Set normal node for PBR lighting
  material.normalNode = Fn(() => {
    // Width shaping (Rim + Midrib)
    const uvCoords = uv();
    const u = uvCoords.x.sub(0.5);
    const au = abs(u);

    const mid01 = smoothstep(uniforms.uMidSoft.negate(), uniforms.uMidSoft, u);
    const rimMask = smoothstep(
      uniforms.uRimPos,
      uniforms.uRimPos.add(uniforms.uRimSoft),
      au
    );
    const v01 = mix(mid01, oneMinus(mid01), rimMask);
    const ny = v01.mul(2.0).sub(1.0);

    const widthNormalStrength = float(0.35);
    const sideNorm = normalize(vSide);
    const baseNormal = normalize(vGeoNormal);
    const geoNormal = normalize(
      baseNormal.add(sideNorm.mul(ny).mul(widthNormalStrength))
    );

    // A sparse, backlit patch exposes the undersides formerly hidden by neighbouring
    // blades. Wrap only the downward-facing lobe toward the sky, preserving the
    // midrib and the moving specular response on the upper surface.
    const facing = geoNormal.mul(faceDirection);
    const lift = oneMinus(facing.y.max(0)).mul(sparse ? .32 : .21);
    // At subpixel sizes the normals converge toward the field's mean instead
    // of alternating between black backs and bright tips at the horizon.
    const blade = reference ? facing : vec3(facing.x, facing.y.max(-.1).add(lift), facing.z);
    return transformNormalToView(mix(blade, vec3(0,1,0), vDistFade.mul(.72)));
  })();

  // Calculate AO factor (reusable across colorNode, roughnessNode, and envNode)
  const calculateAO = () => {
    return mix(
      float(reference ? .35 : sparse ? .51 : .45),
      float(1.0),
      clamp(pow(vHeight, uniforms.uAOPower), float(0.0), float(1.0))
    );
  };

  // Fragment shader for color calculation
  material.colorNode = Fn(() => {
    /* ★ 森林里把草**染绿**（用户 m07705：「颜色改成绿色，不就是森林里的地面了么」）。
       只换 base/tip 两支颜色，后面的 clump/blade 种子变化与 AO 照常，
       所以林下草地仍有疏密深浅，不是一块平色。 */
    const wForest = reference ? forestWeightNode(vWorldPos.xz) : vRegion.x;
    /* ★★ 2026-10-20 task-17：月坑「飞船草区」改**绿色**（用户 m01992 原话：
       「飞船周围 + 飞船底部 = 绿色草叶（成片、颜色绿）」）。
       ⚠️ 这是**两套**配色：会场/森林的草是朱红家族（`uBaseColor/uTipColor` +
       `FOREST_GRASS_*`），坑内草区是绿（`CRATER_GRASS_*`），由 `wCrater` 分开，
       坑外 `wCrater = 0` ⇒ 会场与森林逐位不变（零回归）。
       手法与森林那支完全相同：只换 base/tip 两支颜色，clump/blade 种子变化与 AO 照常。 */
    const wCrater = reference ? craterFloorWeightNode(vWorldPos.xz) : vRegion.y;
    const regionDensity = reference ? regionGrassMaskNode(vWorldPos.xz, wCrater) : float(1);
    const oldBase = mix(
      mix(uniforms.uBaseColor, hexToVec3(FOREST_GRASS_BASE), wForest),
      hexToVec3(CRATER_GRASS_BASE), wCrater,
    );
    const oldTip = mix(
      mix(uniforms.uTipColor, hexToVec3(FOREST_GRASS_TIP), wForest),
      hexToVec3(CRATER_GRASS_TIP), wCrater,
    );
    const baseC = RAIL_ON ? mix(oldBase,hexToVec3('#164d3d'),vSouth.x) : oldBase;
    const tipC = RAIL_ON ? mix(oldTip,meadowTipNode(vSouth.y),vSouth.x) : oldTip;
    // Base Color (Height Gradient)
    const color = mix(baseC, tipC, vHeight);
    
    // Color Layering
    const clumpSeedFactor = mix(uniforms.uClumpSeedRange.x, uniforms.uClumpSeedRange.y, vClumpSeed);
    const bladeSeedFactor = mix(uniforms.uBladeSeedRange.x, uniforms.uBladeSeedRange.y, vBladeSeed);
    let finalColor: THREE.Node = color.mul(clumpSeedFactor).mul(bladeSeedFactor);

    // Height-based AO (reuse calculateAO)
    finalColor = finalColor.mul(calculateAO());

    // Distance-based Shading Simplification
    finalColor = mix(finalColor, tipC.mul(.23).mul(clumpSeedFactor), vDistFade.mul(.87));


    const hueShifted = shiftHSV(finalColor, vec3(uGlobalHueShift, float(0.0), float(0.0)));
    /* ★ 分区密度：月球是 0，浅海潮间带是 0.14，会场是 1。
       用 **世界坐标**（vWorldPos）而不是局部坐标 —— 整片草跟着相机跳格，
       用局部坐标会让整块草地一起忽隐忽现。区域边界是几十米的尺度，
       一片叶子只有 0.5 米，所以叶内插值不会出问题。 */
    return vec4(hueShifted.mul(vLand), regionDensity);
  })();

  // 背光草保留冷色天光，沿草根到草尖渐强。白天和真空区不补，沿用原有材质发光色。
  const night = oneMinus(uSkyBlend).mul(oneMinus(uVacuumNight));
  material.emissiveNode = materialEmissive.add(vec3(.011, .015, .031)
    .mul(night).mul(vHeight.mul(1.2).add(.38)).mul(vClumpSeed.mul(.38).add(.81)));

  // Override roughness with AO effect: bottom (low AO) is rougher, top (high AO) is smoother
  material.roughnessNode = Fn(() => {
    const ao = calculateAO();
    // Base roughness from material property, modulated by AO
    const baseRoughness = materialRoughness;
    const roughnessMin = baseRoughness.mul(float(0.5));
    const roughnessMax = baseRoughness.mul(float(1));
    const roughness = mix(roughnessMax, roughnessMin, remapClamp(ao, float(0.35), float(1.0), float(0.0), float(1.0)));
    return clamp(roughness, float(0.0), float(1.0));
  })();

  material.envNode = Fn(() => {
    const envMap = material.envMap;
    if (envMap) {
      const ao = calculateAO();
      const envSample = pmremTexture(envMap).mul(ao);
      return envSample;
    }
    return vec3(0.0, 0.0, 0.0);
  })();


  return {
    material,
  };
}
