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
  applyVertexSwayShaped,
  softenGrassWind,
  applySlopeAlignment,
  applyViewDependentTilt,
} from "./shaderHelpers";
import {
  GRASS_SHAPE_ON,
  GRASS_LEAF_ROOT_GAIN,
  GRASS_LEAF_SHOULDER,
  GRASS_WIND_FACING_SCALE,
  GRASS_YAW_BLADE,
  GRASS_YAW_CLUMP,
} from "./grassShape";
import { uTime, uWindDir, uGlobalHueShift, uWindFacing, uWindScale, uWindSpeed, uWindStrength, uSkyBlend, uVacuumNight, uSunDir } from "../../../core/shaders/uniforms";
import {
  characterContactFactor,
  VENUE_NIGHT_SOFT_ROSE,
  VENUE_NIGHT_ROOT_MIX,
} from "../../../core/shaders/characterContact";
import { REGION_BY_ID } from "../../../core/worldRegions";
import { GRASS_LAYOUT } from "./config";
import {
  GRASS_TONE_NEAR,
  GRASS_TONE_FAR,
  GRASS_PATCH_AMPLITUDE,
  GRASS_PATCH_X,
  GRASS_PATCH_Z,
  GRASS_PATCH_Y,
  GRASS_PATCH_Z2,
  GRASS_PATCH_CROSS,
  GRASS_FAR_NORMAL_FLATTEN,
  GRASS_FAR_COLOR_FLATTEN,
  GRASS_ROSE_BASE,
  GRASS_ROSE_TIP,
  GRASS_ROSE_BASE_MIX,
  GRASS_ROSE_TIP_MIX,
  GRASS_FAR_TINT_LEVEL,
  GRASS_NIGHT_ROOT_GAIN,
  GRASS_NIGHT_TIP_GAIN,
  GRASS_NIGHT_GREEN_SCALE,
  GRASS_NIGHT_FILL,
  GRASS_NIGHT_FILL_GREEN,
  GRASS_NIGHT_FILL_LO,
  GRASS_NIGHT_FILL_HI,
  GRASS_NIGHT_WAVE,
  GRASS_NIGHT_AO_RELIEF,
  GRASS_NIGHT_GLOW_ROOT,
  GRASS_NIGHT_GLOW_TIP,
  GRASS_NIGHT_FAR_GLOW,
  GRASS_SPARK_THRESHOLD_LO,
  GRASS_SPARK_THRESHOLD_HI,
  GRASS_SPARK_STRENGTH,
  GRASS_SPARK_COLOR,
  GRASS_WIND_FREQ,
  GRASS_WIND_CROSS,
  GRASS_WIND_SPEED,
  GRASS_WIND_SWEEP,
  GRASS_WIND_FAR_SCALE,
  GRASS_WIND_WAVE_MAIN,
  GRASS_WIND_WAVE_CROSS,
  GRASS_FAR_SHEEN_START,
  GRASS_FAR_SHEEN_END,
} from "./grassTone";
import { southFieldNode, meadowTipNode, landscapeTint } from '../../../core/shaders/worldHeight';
import { grassPaintedLight, grassPaintedGlow } from "./grassLight";
import { RAIL_ON } from '../../../core/world/railway';
import { shiftHSV } from "../../../../packages/three-core/src/utils/tsl/color";
/* ★ 分区草密度：月球那片地长出草来是穿帮的（见 `core/worldRegions.ts` 的 grass.density） */
import { regionGrassMaskNode, forestWeightNode, hexToVec3, regionWeightNode, FOREST_GRASS_BASE, FOREST_GRASS_TIP, craterFloorWeightNode, CRATER_GRASS_BASE, CRATER_GRASS_TIP } from "../../../core/shaders/worldHeight";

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
  // Pack the four scalar blade values into one vec4 varying: every component
  // interpolates exactly as before, while saving 3 vertex output locations
  // (WebGPU guarantees only 16 interpolants: location 0..15).
  const vBlade = varying(vec4(0.0));
  const vWorldPos = varying(vec3(0.0));
  // Region mask and south-field weights are both vec2; pack them as well so
  // shadow/lighting varyings on real devices keep headroom below location 16.
  const vBiome = varying(vec4(0.0));
  // vLand.xyz = 地表色 × 画师光斑因子；vLand.w = 草穗辉光量（与顶点光斑同算，片元直接复用，
  // 不再重算整套世界光斑/宴会/低频；仍是 1 个 vec4 varying、location 数不变）。
  const vLand = varying(vec4(1));
  const vSide = varying(vec3(0.0));

  const near = GRASS_TONE_NEAR;
  const far = GRASS_TONE_FAR;

  const material = new THREE.MeshStandardNodeMaterial();
  material.side = THREE.DoubleSide;
  // Only the reference tier samples the per-pixel region mask. Other tiers already
  // skip forbidden roots and taper the rest in compute, without an alpha-test pass.
  material.alphaTest = reference ? 0.5 : 0;

  const uGroupOffset = uniforms.uGroupOffset ?? uniform(new THREE.Vector3(0, 0, 0));
  // 宴会暖穗门控：由 useGrassUniforms 按 store 的 phase 只读写入（feast/done=1，其余恒 0）。
  const uFeastWarm = uniforms.uFeastWarm ?? float(0.0);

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
    const clumpSeed01 = d2.z;
    const perBladeHash01 = d2.w;
    // Preserve the common gust but vary the yaw on either side of the curved blade.
    const yaw = reference ? atan(d2.x,d2.y)
      : GRASS_SHAPE_ON
        // gshape：与参考档同样的柔和牵引系数，避免缓存档把 0..4.5 的风强直接乘进朝向。
        ? d2.x.add(d2.y.mul(uWindFacing).mul(softenGrassWind(windStrength01)).mul(float(GRASS_WIND_FACING_SCALE))).add(Math.PI)
        : d2.x.add(d2.y.mul(uWindFacing).mul(windStrength01)).add(Math.PI);
    // gshape：用已有逐叶/逐簇种子打散整齐同向排列；?gshape=0 保持原式。
    const angle = GRASS_SHAPE_ON
      ? yaw.add(perBladeHash01.sub(.5).mul(float(GRASS_YAW_BLADE)))
        .add(clumpSeed01.sub(.5).mul(float(GRASS_YAW_CLUMP)))
        .add(fan.mul(leafSeed.mul(.4).add(.24)))
      : yaw.add(fan.mul(leafSeed.mul(.4).add(.24)));
    const rotSin = sin(angle);
    const rotCos = cos(angle);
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
    // gshape：原地风强保留成片变化，但压成柔和、可呼吸的幅度（不再把近景压平）。
    const windStrength = GRASS_SHAPE_ON
      ? softenGrassWind(windStrength01).mul(windDistanceFalloff)
      : windStrength01.mul(windDistanceFalloff);

    // Get UV coordinates
    const uvCoords = uv();
    const t = uvCoords.y; // Position along blade (0 = base, 1 = tip)
    const s = uvCoords.x.sub(0.5).mul(2.0); // Side position (-1 to 1)

    // Bezier Control Points
    const p0 = vec3(0.0, 0.0, 0.0); // Base point
    let p3 = vec3(0.0, height, 0.0); // Tip point
    let { p1, p2 } = getBezierControlPoints(bladeType, height, bend, GRASS_SHAPE_ON);

    // Apply Wind Push (affects control points for overall blade push)
    const getWindDir = getWindDirection(uWindDir);
    // gshape：把世界风向先转到叶片本地系，再在 rotateFast(yaw) 后还原为同一个
    // 世界顺风方向——整片草顺着同一个风起伏，但每片叶的朝向/拱弯仍各不相同。
    // 旧型直接把世界风向加进本地控制点，随后被 yaw 二次旋转（会随朝向拧歪）。
    const windPushed = GRASS_SHAPE_ON
      ? applyWindPush(() => {
          const W = getWindDir();
          return vec3(
            W.x.mul(rotCos).add(W.z.mul(rotSin)),
            float(0.0),
            W.z.mul(rotCos).sub(W.x.mul(rotSin))
          );
        })(p1, p2, p3, windStrength, height)
      : applyWindPush(getWindDir)(p1, p2, p3, windStrength, height);
    p1 = windPushed.p1;
    p2 = windPushed.p2;
    p3 = windPushed.p3;

    // Calculate spine and tangent
    const spine = bezier3(p0, p1, p2, p3, t);
    const tangent = normalize(bezier3Tangent(p0, p1, p2, p3, t));

    // Calculate side direction (perpendicular to tangent, used for blade width)
    const ref = vec3(0.0, 0.0, 1.0);
    const side = normalize(cross(ref, tangent));

    // Apply sin-like sway effect to vertices at top of blade.
    // 两个分支各自调用、各自传参（不把不同签名的函数写成联合类型）；?gshape=0 走原始调用。
    const swayOffset = GRASS_SHAPE_ON
      ? applyVertexSwayShaped(
          getWindDir,
          uTime,
          uniforms.uWindSwayFreqMin,
          uniforms.uWindSwayFreqMax,
          uniforms.uWindSwayStrength
        )(side, t, height, windStrength, perBladeHash01, worldXZ, clumpSeed01, leafSeed)
      : applyVertexSway(
          getWindDir,
          uTime,
          uniforms.uWindSwayFreqMin,
          uniforms.uWindSwayFreqMax,
          uniforms.uWindSwayStrength
        )(side, t, height, windStrength, perBladeHash01, worldXZ);
    const spineWithSway = spine.add(swayOffset);
    const normal = normalize(cross(side, tangent));

    // gshape：根更宽、下段更饱满、叶尖单调收束到 0（沿用 uBaseWidth/uTipThin 控制）。
    const widthFactor = GRASS_SHAPE_ON
      ? uniforms.uBaseWidth.add(float(GRASS_LEAF_ROOT_GAIN))
        .mul(pow(oneMinus(t), uniforms.uTipThin))
        .mul(oneMinus(t.mul(float(GRASS_LEAF_SHOULDER))))
      : t.add(uniforms.uBaseWidth).mul(pow(float(1.0).sub(t), uniforms.uTipThin));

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
    vBlade.assign(vec4(t, smoothstep(float(near), float(far), dist), clumpSeed01, perBladeHash01));
    // P3：所有画质档都复用已有的 vWorldPos varying（不新增 varying），让风浪色块与
    // patch 在低/中档同样按世界坐标成片，而不是退化成常量。
    vWorldPos.assign(worldPosFinal);
    if (!reference || RAIL_ON) {
      const region = reference ? vec2(0) : vec2(d1.w, fract(d0.w).mul(2));
      const south = RAIL_ON ? southFieldNode(instancePos.xz) : vec2(0);
      vBiome.assign(vec4(region, south));
    }
    // P3 画师光斑层：世界锚定的明暗大色块与银粉受光带，逐叶写入 vLand（不新增 varying）。
    // 仅夜色生效；不含相机/时间，同机位稳定不漂。宴会暖穗由 uFeastWarm 门控，宴会前恒 0。
    const nightV = oneMinus(uSkyBlend).mul(oneMinus(uVacuumNight));
    const painted = grassPaintedLight(instancePos.xz, uFeastWarm);
    vLand.assign(vec4(
      landscapeTint(instancePos.xz).mul(mix(vec3(1.0, 1.0, 1.0), painted.xyz, nightV)),
      painted.w.mul(nightV),
    ));
    vSide.assign(sideRotated);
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

    // P3：收窄宽度法线扰动，减轻细草近景毛刺与亚像素锯齿高光。
    const widthNormalStrength = float(0.12);
    const sideNorm = normalize(vSide);
    const baseNormal = normalize(vGeoNormal);
    const geoNormal = normalize(
      baseNormal.add(sideNorm.mul(ny).mul(widthNormalStrength))
    );

    // A sparse, backlit patch exposes the undersides formerly hidden by neighbouring
    // blades. Wrap only the downward-facing lobe toward the sky, preserving the
    // midrib and the moving specular response on the upper surface.
    const facing = geoNormal.mul(faceDirection);
    const backLobe = oneMinus(facing.y.max(0));
    const lift = backLobe.mul(sparse ? .42 : .30);
    // 白天逆光：背光叶面只剩低半球光，把朝下的法线半球进一步托向天空，
    // 让草根/叶背也能吃到天光；uSkyBlend 只在白天生效（夜晚/真空权重为 0，保持原貌）。
    const dayLift = backLobe.mul(oneMinus(smoothstep(float(-0.15), float(0.35), facing.y))).mul(uSkyBlend);
    // At subpixel sizes the normals converge toward the field's mean instead
    // of alternating between black backs and bright tips at the horizon.
    const blade = reference
      ? facing
      : vec3(facing.x, facing.y.max(-.1).add(lift).add(dayLift.mul(sparse ? .34 : .26)), facing.z);
    // P3：远处更早把法线收向草地均值（从 15 m 起、约 27 m 收满），
    // 细草在亚像素尺度不再黑背/亮尖交替。
    const farSheen = smoothstep(float(GRASS_FAR_SHEEN_START), float(GRASS_FAR_SHEEN_END), vBlade.y);
    return transformNormalToView(mix(blade, vec3(0,1,0), farSheen.mul(GRASS_FAR_NORMAL_FLATTEN)));
  })();

  // Calculate AO factor (reusable across colorNode, roughnessNode, and envNode)
  const calculateAO = () => {
    return mix(
      float(reference ? .35 : sparse ? .51 : .45),
      float(1.0),
      clamp(pow(vBlade.x, uniforms.uAOPower), float(0.0), float(1.0))
    );
  };

  // 夜色权重：白天与真空区为 0（沿用原材质色）；只在有夜空的区域生效。
  const night = oneMinus(uSkyBlend).mul(oneMinus(uVacuumNight));
  // 月坑/南坡绿区权重：color 与 emissive 共用同一节点，参考档不多采一次分区遮罩。
  const wCraterNode = reference ? craterFloorWeightNode(vWorldPos.xz) : vBiome.y;
  const greenKNode = RAIL_ON
    ? clamp(wCraterNode.add(vBiome.z), float(0.0), float(1.0))
    : clamp(wCraterNode, float(0.0), float(1.0));

  // Fragment shader for color calculation
  material.colorNode = Fn(() => {
    /* ★ 森林里把草**染绿**（用户 m07705：「颜色改成绿色，不就是森林里的地面了么」）。
       只换 base/tip 两支颜色，后面的 clump/blade 种子变化与 AO 照常，
       所以林下草地仍有疏密深浅，不是一块平色。 */
    const wForest = reference ? forestWeightNode(vWorldPos.xz) : vBiome.x;
    /* ★★ 2026-10-20 task-17：月坑「飞船草区」改**绿色**（用户 m01992 原话：
       「飞船周围 + 飞船底部 = 绿色草叶（成片、颜色绿）」）。
       ⚠️ 这是**两套**配色：会场/森林的草是朱红家族（`uBaseColor/uTipColor` +
       `FOREST_GRASS_*`），坑内草区是绿（`CRATER_GRASS_*`），由 `wCrater` 分开，
       坑外 `wCrater = 0` ⇒ 会场与森林逐位不变（零回归）。
       手法与森林那支完全相同：只换 base/tip 两支颜色，clump/blade 种子变化与 AO 照常。 */
    const wCrater = wCraterNode;
    const regionDensity = reference ? regionGrassMaskNode(vWorldPos.xz, wCrater) : float(1);
    const oldBase = mix(
      mix(uniforms.uBaseColor, hexToVec3(FOREST_GRASS_BASE), wForest),
      hexToVec3(CRATER_GRASS_BASE), wCrater,
    );
    const oldTip = mix(
      mix(uniforms.uTipColor, hexToVec3(FOREST_GRASS_TIP), wForest),
      hexToVec3(CRATER_GRASS_TIP), wCrater,
    );
    const rawBase = RAIL_ON ? mix(oldBase,hexToVec3('#164d3d'),vBiome.z) : oldBase;
    const rawTip = RAIL_ON ? mix(oldTip,meadowTipNode(vBiome.w),vBiome.z) : oldTip;
    /* ★ P3 风格化：干玫瑰酒红主调。绿色区域（月坑绿草区 + 铁路南坡草甸）不染色，
       保留绿色区分；花海是独立网格，不经过本材质，原色不变。 */
    const greenK = greenKNode;
    const roseW = oneMinus(greenK);
    const nightW = night.mul(mix(float(1.0), float(GRASS_NIGHT_GREEN_SCALE), greenK));
    const baseC = mix(rawBase, mix(rawBase, hexToVec3(GRASS_ROSE_BASE), float(GRASS_ROSE_BASE_MIX)), roseW);
    const tipC = mix(rawTip, mix(rawTip, hexToVec3(GRASS_ROSE_TIP), float(GRASS_ROSE_TIP_MIX)), roseW);
    // 青翠：绿色区只做轻微提青/保饱和（越靠近叶尖越明显），莓红区不受影响（greenK=0 时不变）。
    const freshBase = baseC.mul(mix(vec3(1.0), vec3(0.90, 1.05, 1.12), greenK));
    const freshTip = tipC.mul(mix(vec3(1.0), vec3(0.92, 1.03, 1.06), greenK));
    // Base Color (Height Gradient)
    const color = mix(freshBase, freshTip, vBlade.x);

    // Color Layering：近处保留簇/叶差异，再叠一层成片明暗（~8–12 m 缓变）；
    // 远处把逐簇/逐叶的乘性差异收平到 1，减少细草与发丝交错时的高对比闪烁。
    const clumpSeedFactor = mix(uniforms.uClumpSeedRange.x, uniforms.uClumpSeedRange.y, vBlade.z);
    const bladeSeedFactor = mix(uniforms.uBladeSeedRange.x, uniforms.uBladeSeedRange.y, vBlade.w);
    const nearClump = mix(clumpSeedFactor, float(1.0), vBlade.y);
    const nearBlade = mix(bladeSeedFactor, float(1.0), vBlade.y);
    // 成片明暗复用已有的 vWorldPos.xz（不新增 varying：顶点输出已占满 16 个 location）。
    const patchXZ = vWorldPos.xz;
    const patch = sin(patchXZ.x.mul(GRASS_PATCH_X).add(sin(patchXZ.y.mul(GRASS_PATCH_Z)).mul(GRASS_PATCH_CROSS)))
      .mul(sin(patchXZ.y.mul(GRASS_PATCH_Y).add(patchXZ.x.mul(GRASS_PATCH_Z2))));
    const patchFactor = oneMinus(vBlade.y).mul(patch).mul(GRASS_PATCH_AMPLITUDE).add(1.0);

    // P3：低频风浪色块。只用世界坐标、时间与风向（不含相机，不追镜头），
    // 约 50 m 尺度缓慢推进；乘性均值 1，不产生全屏闪动，远处幅度收窄。
    const windDirN = normalize(uWindDir);
    const windPhase = dot(patchXZ, windDirN).mul(GRASS_WIND_FREQ).sub(uTime.mul(GRASS_WIND_SPEED));
    const windLateral = dot(patchXZ, vec2(windDirN.y.negate(), windDirN.x));
    const windWave = sin(windPhase).mul(GRASS_WIND_WAVE_MAIN)
      .add(sin(windLateral.mul(GRASS_WIND_CROSS).add(windPhase.mul(0.5))).mul(GRASS_WIND_WAVE_CROSS));
    const windFade = oneMinus(vBlade.y.mul(GRASS_WIND_FAR_SCALE));
    const windFactor = windWave.mul(GRASS_WIND_SWEEP).mul(windFade).add(1.0);

    let finalColor: THREE.Node = color.mul(nearClump).mul(nearBlade).mul(patchFactor).mul(windFactor);
    // 起伏色块：低频 patch 正半周压成暖玫瑰暗部（保住红相），绿色区由 roseW 排除。
    const patchTone = oneMinus(vBlade.y).mul(smoothstep(float(-0.25), float(0.75), patch)).mul(0.55).mul(roseW);
    finalColor = finalColor.mul(mix(vec3(1.0), vec3(0.99, 0.86, 1.00), patchTone));
    // 大尺度明暗斑驳（约 30–45 m 宽软起伏）：夜里读成成片莓红/琥珀红，而不是平铺灰紫。
    const broadWave = sin(patchXZ.x.mul(0.083).add(patchXZ.y.mul(0.057)).add(0.6)).mul(0.62)
      .add(sin(patchXZ.y.mul(0.071).sub(patchXZ.x.mul(0.043)).add(2.1)).mul(0.38));
    finalColor = finalColor.mul(broadWave.mul(0.11).mul(oneMinus(vBlade.y)).add(1.0));

    // Height-based AO：夜色里只把草根压暗收浅一些（不改 roughness/env 的 AO）。
    const ao = calculateAO();
    finalColor = finalColor.mul(mix(ao, float(1.0), nightW.mul(GRASS_NIGHT_AO_RELIEF)));

    // P3 远处收窄：收成柔和的干玫瑰/区域绿中间调色块（不再是暗色硬压），
    // 同时保留收窄后的风浪相位，避免远处一片死色或一条亮带。
    const farTint = mix(freshBase, freshTip, float(0.5)).mul(GRASS_FAR_TINT_LEVEL).mul(windFactor);
    finalColor = mix(finalColor, farTint, vBlade.y.mul(GRASS_FAR_COLOR_FLATTEN));

    // P3 夜色：草根乘冷蓝紫、草尖乘细银蓝；绿色区域减弱增益以保留绿相区分。
    const nightMask = smoothstep(float(0.12), float(0.95), vBlade.x);
    const nightGain = mix(
      vec3(GRASS_NIGHT_ROOT_GAIN[0], GRASS_NIGHT_ROOT_GAIN[1], GRASS_NIGHT_ROOT_GAIN[2]),
      vec3(GRASS_NIGHT_TIP_GAIN[0], GRASS_NIGHT_TIP_GAIN[1], GRASS_NIGHT_TIP_GAIN[2]),
      nightMask,
    );
    finalColor = finalColor.mul(mix(vec3(1.0), nightGain, nightW));

    // 夜间会场草根收成连贯的柔灰玫瑰（只压草根段；绿草区/其他分区/昼色不动）。
    const venueNight = regionWeightNode(vWorldPos.xz, REGION_BY_ID.venue).mul(night).mul(oneMinus(greenK));
    const rootMask = oneMinus(smoothstep(float(0.12), float(0.62), vBlade.x));
    finalColor = mix(
      finalColor,
      vec3(hexToVec3(VENUE_NIGHT_SOFT_ROSE)),
      clamp(venueNight.mul(rootMask).mul(float(VENUE_NIGHT_ROOT_MIX * 0.40)), float(0.0), float(1.0)),
    );

    // P3 月夜填充：只抬暗叶（随反照率亮度淡出），复用已算出的风浪/低频 patch 形成成片起伏；
    // 绿色区用冷绿下限保住绿相。夜外 nightW=0 保持不变；接触阴影仍在下一步乘入。
    const moonLuma = dot(finalColor, vec3(0.2126, 0.7152, 0.0722));
    const moonFill = mix(
      vec3(GRASS_NIGHT_FILL[0], GRASS_NIGHT_FILL[1], GRASS_NIGHT_FILL[2]),
      vec3(GRASS_NIGHT_FILL_GREEN[0], GRASS_NIGHT_FILL_GREEN[1], GRASS_NIGHT_FILL_GREEN[2]),
      greenK,
    ).mul(oneMinus(smoothstep(float(GRASS_NIGHT_FILL_LO), float(GRASS_NIGHT_FILL_HI), moonLuma)))
      .mul(nightW)
      .mul(windWave.mul(windFade).mul(GRASS_NIGHT_WAVE).add(1.0))
      .mul(patchFactor);
    finalColor = finalColor.add(moonFill);

    // 解析接触阴影（脚下软椭圆 + 背月淡投影），湖面不经过本材质。
    finalColor = finalColor.mul(characterContactFactor(vWorldPos.xz, uSunDir));

    const hueShifted = shiftHSV(finalColor, vec3(uGlobalHueShift, float(0.0), float(0.0)));
    /* ★ 分区密度：月球是 0，浅海潮间带是 0.14，会场是 1。
       用 **世界坐标**（vWorldPos）而不是局部坐标 —— 整片草跟着相机跳格，
       用局部坐标会让整块草地一起忽隐忽现。区域边界是几十米的尺度，
       一片叶子只有 0.5 米，所以叶内插值不会出问题。 */
    return vec4(hueShifted.mul(vLand.xyz), regionDensity);
  })();

  // P3 补光：草根冷蓝紫、草尖细银蓝，沿草根到草尖渐强；远处收窄，避免整条
  // 远处草地被均匀托亮成白带。白天和真空区不补（night=0），沿用原有材质发光色。
  // 另加近处少量精致点光：按已有逐叶/逐簇种子稳定抽样，仅在草尖、仅近处。
  material.emissiveNode = Fn(() => {
    const tip01 = smoothstep(float(0.12), float(0.95), vBlade.x);
    // gshape：月夜非绿区叶片上段多一层柔光，复用已有 tip01/nightGlow 与 color 的绿区节点。
    // 昼夜/真空仍由 night 门控；月坑绿草与南坡草甸（greenKNode）保持原补光。
    const tipMoon = GRASS_SHAPE_ON
      ? mix(float(1.0), float(1.0).add(tip01.mul(0.28)), oneMinus(greenKNode))
      : float(1.0);
    const glow = mix(
      vec3(GRASS_NIGHT_GLOW_ROOT[0], GRASS_NIGHT_GLOW_ROOT[1], GRASS_NIGHT_GLOW_ROOT[2]),
      vec3(GRASS_NIGHT_GLOW_TIP[0], GRASS_NIGHT_GLOW_TIP[1], GRASS_NIGHT_GLOW_TIP[2]),
      tip01,
    );
    const farGlow = oneMinus(vBlade.y.mul(GRASS_NIGHT_FAR_GLOW));
    const nightGlow = glow.mul(night).mul(farGlow).mul(mix(float(0.85), float(1.15), vBlade.x)).mul(tipMoon);
    const sparkSeed = fract(vBlade.w.mul(13.7).add(vBlade.z.mul(7.31)).add(0.17));
    const spark = smoothstep(float(GRASS_SPARK_THRESHOLD_LO), float(GRASS_SPARK_THRESHOLD_HI), sparkSeed)
      .mul(smoothstep(float(0.45), float(0.95), vBlade.x))
      .mul(oneMinus(vBlade.y));
    const sparkGlow = vec3(GRASS_SPARK_COLOR[0], GRASS_SPARK_COLOR[1], GRASS_SPARK_COLOR[2])
      .mul(spark.mul(GRASS_SPARK_STRENGTH));
    // 月下银青穗浪：只在风浪波峰处的草尖加一层冷银青微光，按已有簇种子疏密变化；
    // 与 colorNode 的风浪同频（不含相机、不加 varying/uniform/纹理），远端随 vBlade.y 收掉。
    const crestDir = normalize(uWindDir);
    const crestPhase = dot(vWorldPos.xz, crestDir).mul(GRASS_WIND_FREQ).sub(uTime.mul(GRASS_WIND_SPEED));
    const crestLateral = dot(vWorldPos.xz, vec2(crestDir.y.negate(), crestDir.x));
    const crestWave = sin(crestPhase).mul(GRASS_WIND_WAVE_MAIN)
      .add(sin(crestLateral.mul(GRASS_WIND_CROSS).add(crestPhase.mul(0.5))).mul(GRASS_WIND_WAVE_CROSS));
    const crest = smoothstep(float(0.15), float(0.85), crestWave)
      .mul(tip01).mul(night).mul(oneMinus(greenKNode)).mul(oneMinus(vBlade.y))
      .mul(mix(float(0.55), float(1.0), vBlade.z));
    const crestGlow = vec3(0.56, 0.74, 0.80).mul(crest.mul(0.028));
    // P3 画师光斑层：草穗银粉受光带 + 局部暖铜背光 + 宴会金拱脚暖穗（世界锚定、无时间项）。
    // 复用既有 vWorldPos / vBlade / greenKNode / night，不新增 varying/纹理/灯。
    const paintedSeed = fract(vBlade.w.mul(11.3).add(vBlade.z.mul(7.7)).add(0.31));
    const paintedTip = smoothstep(float(0.30), float(0.98), vBlade.x);
    const greenGuard = oneMinus(greenKNode.mul(float(0.35)));
    const paintedGlow = grassPaintedGlow(vLand.w, paintedTip, paintedSeed, greenGuard);
    // 白天逆光次表面透射补色：只在白天（uSkyBlend）且可见叶面背光时抬近处暗叶，
    // 草根砖红/绿区青绿、草尖暖橙；复用已有 vGeoNormal/vBlade/greenKNode 与太阳方向，
    // 不新增 varying/uniform/灯。远叶收掉、AO 与接触阴影仍乘入，夜色项保持原样。
    const sunView = normalize(transformNormalToView(normalize(uSunDir)));
    const viewFacing = normalize(transformNormalToView(normalize(vGeoNormal))).mul(faceDirection);
    const dayBack = smoothstep(
      float(0.15),
      float(0.85),
      oneMinus(clamp(dot(viewFacing, sunView), float(0.0), float(1.0))),
    );
    const dayRoot = mix(vec3(0.50, 0.10, 0.055), vec3(0.06, 0.24, 0.18), greenKNode);
    const dayTip = mix(vec3(0.95, 0.42, 0.15), vec3(0.30, 0.56, 0.30), greenKNode);
    const dayFill = mix(dayRoot, dayTip, tip01)
      .mul(dayBack)
      .mul(uSkyBlend)
      .mul(oneMinus(vBlade.y))
      .mul(calculateAO())
      .mul(characterContactFactor(vWorldPos.xz, uSunDir))
      .mul(float(0.42));
    return materialEmissive.add(nightGlow).add(crestGlow).add(sparkGlow).add(paintedGlow.mul(night)).add(dayFill);
  })();

  // Override roughness with AO effect: bottom (low AO) is rougher, top (high AO) is smoother
  material.roughnessNode = Fn(() => {
    const ao = calculateAO();
    const baseRoughness = materialRoughness;
    // P3：近处草尖只略光滑（0.82×，保留少量可控点光），草根更粗糙；
    // 远处收窄到基础粗糙度，高光不再在水平线上聚成一条白带。
    const nearRough = mix(baseRoughness.mul(float(1.0)), baseRoughness.mul(float(0.82)),
      smoothstep(float(0.35), float(1.0), vBlade.x));
    const aoRough = mix(baseRoughness, nearRough, remapClamp(ao, float(0.35), float(1.0), float(0.0), float(1.0)));
    const farSheen = smoothstep(float(GRASS_FAR_SHEEN_START), float(GRASS_FAR_SHEEN_END), vBlade.y);
    const roughness = mix(aoRough, baseRoughness.mul(float(1.0)), farSheen);
    return clamp(roughness, float(0.0), float(1.0));
  })();

  material.envNode = Fn(() => {
    const envMap = material.envMap;
    if (envMap) {
      const ao = calculateAO();
      // P3：远处环境高光收窄，减弱天际线上成片的白亮反光。
      const farSheen = smoothstep(float(GRASS_FAR_SHEEN_START), float(GRASS_FAR_SHEEN_END), vBlade.y);
      const envSample = pmremTexture(envMap).mul(ao).mul(oneMinus(farSheen.mul(float(0.6))));
      return envSample;
    }
    return vec3(0.0, 0.0, 0.0);
  })();


  return {
    material,
  };
}
