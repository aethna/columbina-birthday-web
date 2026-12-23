import {
  vec2,
  vec3,
  vec4,
  float,
  uint,
  normalize,
  sin,
  mod,
  mix,
  Fn,
  pow,
  length,
  smoothstep,
  cameraPosition,
  cross,
  clamp,
  acos,
  If,
  abs,
  texture,
  oneMinus,
  select,
  dot,
} from "three/tsl";
import { rotateAxis } from "../../../core/shaders/terrainHelpers";
import { DEFAULT_GRASS_AREA_SIZE } from "./config";
import { safeNormalize2D, } from "../../../../packages/three-core/src/utils/tsl/math";
import {
  GRASS_LEAF_UP_1,
  GRASS_LEAF_UP_2,
  GRASS_LEAF_ARCH_1,
  GRASS_LEAF_ARCH_2,
  GRASS_WIND_SOFT,
  GRASS_SWAY_WAVE,
  GRASS_SWAY_GAIN,
  GRASS_SWAY_HIGH,
} from "./grassShape";

// PCG Hash: no sin, no mod — stable and non-repeating (integer in -> random 0..1 out)
const PCG_MUL = 747796405;
const PCG_ADD = 2891336453;
const PCG_OUT = 277803737;
const PCG_MAX = 4294967295.0;

export const pcgHash = Fn(([u]: [any]) => {
  const state = uint(u).mul(uint(PCG_MUL)).add(uint(PCG_ADD));
  let word = state.shiftRight(state.shiftRight(uint(28)).add(uint(4))).bitXor(state);
  word = word.mul(uint(PCG_OUT));
  word = word.shiftRight(uint(22)).bitXor(word);
  return float(word).div(float(PCG_MAX));
});

export const hash2to1 = Fn(([x, y]: [any, any]) => {
  const seed = uint(x).mul(uint(1597334677)).add(uint(y).mul(uint(3812015801)));
  return pcgHash(seed);
});

export const hash2to2 = Fn(([x, y]: [any, any]) => {
  const seed1 = uint(x).mul(uint(1597334677)).add(uint(y).mul(uint(3812015801)));
  const seed2 = uint(x).mul(uint(3812015801)).add(uint(y).mul(uint(1597334677)));
  return vec2(pcgHash(seed1), pcgHash(seed2));
});

/**
 * Gets Bezier control points based on blade type
 */
export const getBezierControlPoints = (
  discreteType: any,
  height: any,
  bend: any,
  shaped = false,
) => {
  const isType0 = discreteType.equal(float(0.0));
  const isType1 = discreteType.equal(float(1.0));

  if (shaped) {
    // gshape：只压低静态拱弯、抬高下/中段控制点；p3 由调用方保持 (0, height, 0)，
    // 所以草尖高度与草根位置一个都不动（不靠整体拔高草来藏角色/填缝）。
    const pick = (values: readonly number[]) =>
      select(isType0, float(values[0]), select(isType1, float(values[1]), float(values[2])));
    const p1 = vec3(0.0, height.mul(pick(GRASS_LEAF_UP_1)), bend.mul(pick(GRASS_LEAF_ARCH_1)));
    const p2 = vec3(0.0, height.mul(pick(GRASS_LEAF_UP_2)), bend.mul(pick(GRASS_LEAF_ARCH_2)));
    return { p1, p2 };
  }

  // Type 0
  const p1_type0 = vec3(0.0, height.mul(0.4), bend.mul(0.5));
  const p2_type0 = vec3(0.0, height.mul(0.75), bend.mul(0.7));

  // Type 1
  const p1_type1 = vec3(0.0, height.mul(0.35), bend.mul(0.6));
  const p2_type1 = vec3(0.0, height.mul(0.7), bend.mul(0.8));

  // Type 2
  const p1_type2 = vec3(0.0, height.mul(0.3), bend.mul(0.7));
  const p2_type2 = vec3(0.0, height.mul(0.65), bend.mul(1.0));

  const p1 = select(isType0, p1_type0, select(isType1, p1_type1, p1_type2));
  const p2 = select(isType0, p2_type0, select(isType1, p2_type1, p2_type2));

  return { p1, p2 };
};

/**
 * 把原始风强（0..~4.5）压成柔和幅度：soften(w) = w / (1 + w * GRASS_WIND_SOFT)。
 * 仍然随原地风场单调变化（保留成片顺风起伏），只是不再把草整片压平/同向。
 */
export const softenGrassWind = (wind: any) =>
  wind.div(wind.mul(float(GRASS_WIND_SOFT)).add(float(1.0)));

/**
 * Returns wind direction calculation function
 * @param uWindDir - Wind direction uniform (vec2)
 */
export function getWindDirection(uWindDir: any) {
  return () => {
    const windDir2D = safeNormalize2D(uWindDir);
    return vec3(windDir2D.x, 0.0, windDir2D.y);
  };
}

/**
 * Returns function that applies wind push effect to Bezier control points
 */
export function applyWindPush(getWindDirection: () => any) {
  return (
    p1: any,
    p2: any,
    p3: any,
    windStrength: any,
    height: any
  ) => {
    const windDir = getWindDirection();
    const windScale = windStrength;

    const tipPush = windScale.mul(height).mul(0.25);
    const midPush1 = windScale.mul(height).mul(0.08);
    const midPush2 = windScale.mul(height).mul(0.15);

    const p1Pushed = p1.add(windDir.mul(midPush1));
    const p2Pushed = p2.add(windDir.mul(midPush2));
    const p3Pushed = p3.add(windDir.mul(tipPush));

    return { p1: p1Pushed, p2: p2Pushed, p3: p3Pushed };
  };
}

/**
 * Returns function that applies wind sway effect to Bezier control points
 */
export function applyWindSway(
  getWindDirection: () => any,
  uTime: any,
  uWindSwayFreqMin: any,
  uWindSwayFreqMax: any,
  uWindSwayStrength: any
) {
  return (
    p1: any,
    p2: any,
    p3: any,
    windStrength: any,
    height: any,
    perBladeHash01: any,
    t: any,
    worldXZ: any
  ) => {
    // Two directions: along wind + cross wind (adds natural "twist")
    const W = getWindDirection();
    const CW = normalize(vec3(W.z.negate(), float(0.0), W.x));
    const windDir2 = vec2(W.x, W.z);

    // Gust envelope (slow breathing)
    const seed = mod(perBladeHash01.mul(3.567), float(1.0));
    const gust = float(0.65).add(
      float(0.35).mul(sin(uTime.mul(0.35).add(seed.mul(6.28318))))
    );

    // Traveling wave along wind direction (big-scale flow)
    const wave = dot(worldXZ, windDir2).mul(0.15);

    // Per-blade frequency variation: mix between min and max based on hash
    const baseFreq = mix(uWindSwayFreqMin, uWindSwayFreqMax, seed);
    const phase = perBladeHash01.mul(6.28318).add(wave);

    // Low freq (main sway) + high freq (small flutter)
    const low = sin(uTime.mul(baseFreq).add(phase).add(t.mul(2.2)));
    const high = sin(
      uTime.mul(baseFreq.mul(5.0)).add(phase.mul(1.7)).add(t.mul(5.0))
    );

    // Amplitude: keep it small
    const amp = height.mul(windStrength);
    const swayLow = amp.mul(gust).mul(uWindSwayStrength);
    const swayHigh = amp.mul(0.8).mul(uWindSwayStrength);

    // Direction blend: mostly wind, a bit cross wind driven by high component
    const dir = normalize(W.add(CW.mul(high.mul(0.35))));

    // Apply on control points (root stable, tip strongest)
    const p1Sway = p1.add(
      dir.mul(
        low.mul(swayLow).mul(0.25).add(high.mul(swayHigh).mul(0.25).mul(0.3))
      )
    );
    const p2Sway = p2.add(
      dir.mul(
        low.mul(swayLow).mul(0.55).add(high.mul(swayHigh).mul(0.55).mul(0.6))
      )
    );
    const p3Sway = p3.add(
      dir.mul(low.mul(swayLow).mul(1.0).add(high.mul(swayHigh).mul(1.0)))
    );

    return { p1: p1Sway, p2: p2Sway, p3: p3Sway };
  };
}

/**
 * Returns function that calculates vertex sway offset for top of blade
 * Creates sin-like swaying motion perpendicular to blade axis
 */
export function applyVertexSway(
  getWindDirection: () => any,
  uTime: any,
  uWindSwayFreqMin: any,
  uWindSwayFreqMax: any,
  uWindSwayStrength: any
) {
  return (
    side: any,
    t: any,
    height: any,
    windStrength: any,
    perBladeHash01: any,
    worldXZ: any
  ) => {
    // Only affects vertices near the tip (t close to 1.0)
    const topSwayMask = smoothstep(float(0.5), float(1.0), t);
    
    // Get wind direction for wave calculation
    const W = getWindDirection();
    const windDir2 = vec2(W.x, W.z);
    
    // Gust envelope (slow breathing)
    const seed = mod(perBladeHash01.mul(3.567), float(1.0));
    const gust = float(0.65).add(
      float(0.35).mul(sin(uTime.mul(0.35).add(seed.mul(6.28318))))
    );
    
    // Traveling wave along wind direction
    const wave = dot(worldXZ, windDir2).mul(0.15);
    
    // Per-blade frequency variation
    const baseFreq = mix(uWindSwayFreqMin, uWindSwayFreqMax, seed);
    const phase = perBladeHash01.mul(6.28318).add(wave);
    
    // Sin wave for sway (low freq main sway + high freq flutter)
    const low = sin(uTime.mul(baseFreq).add(phase).add(t.mul(2.2)));
    const high = sin(
      uTime.mul(baseFreq.mul(5.0)).add(phase.mul(1.7)).add(t.mul(5.0))
    );
    
    // Amplitude increases with height and wind strength
    const amp = height.mul(windStrength);
    const swayLow = amp.mul(gust).mul(uWindSwayStrength);
    const swayHigh = amp.mul(0.8).mul(uWindSwayStrength);
    
    // Combine low and high frequency sway
    const swayAmount = low.mul(swayLow).add(high.mul(swayHigh));
    
    // Apply sway in side direction, scaled by top mask
    return side.mul(swayAmount).mul(topSwayMask);
  };
}

/**
 * gshape 专用顶点摆动（旧 applyVertexSway 原样保留给 ?gshape=0）：
 * - 大尺度风仍是原有的世界坐标行进波 + 原地风强（保持成片顺风起伏）；
 * - 摆动相位改用更短一些的空间波（~18.5 m）+ 已有簇/叶种子错峰，
 *   相邻草簇同向起伏但错开一点相位，不再完全随机或全场一条线；
 * - 每个草簇有慢速“呼吸”振幅，高频小颤幅更小，轮廓更柔。
 */
export function applyVertexSwayShaped(
  getWindDirection: () => any,
  uTime: any,
  uWindSwayFreqMin: any,
  uWindSwayFreqMax: any,
  uWindSwayStrength: any
) {
  return (
    side: any,
    t: any,
    height: any,
    windStrength: any,
    perBladeHash01: any,
    worldXZ: any,
    clumpSeed01: any,
    leafSeed: any
  ) => {
    const topSwayMask = smoothstep(float(0.5), float(1.0), t);
    const W = getWindDirection();
    const windDir2 = vec2(W.x, W.z);

    // 行进波：比旧 0.15 更短，近景就能看到一层层传播。
    const wave = dot(worldXZ, windDir2).mul(float(GRASS_SWAY_WAVE));

    // 频率：簇与叶混合，保留原有 [min,max] 区间。
    const freqSeed = mix(clumpSeed01, perBladeHash01, float(0.4));
    const baseFreq = mix(uWindSwayFreqMin, uWindSwayFreqMax, freqSeed);

    // 相位：簇相位为主、叶相位小幅错峰、再叠行进波。
    const phase = clumpSeed01.mul(6.28318).mul(0.55)
      .add(leafSeed.mul(6.28318).mul(0.28))
      .add(wave);

    // 慢呼吸：0.72..1.0，每簇自己的节律。
    const breath = float(0.72).add(
      float(0.28).mul(sin(uTime.mul(0.42).add(clumpSeed01.mul(6.28318)).add(wave.mul(0.5))))
    );

    const low = sin(uTime.mul(baseFreq).add(phase).add(t.mul(2.2)));
    const high = sin(
      uTime.mul(baseFreq.mul(5.0)).add(phase.mul(1.7)).add(t.mul(5.0))
    );

    const amp = height.mul(windStrength).mul(uWindSwayStrength).mul(float(GRASS_SWAY_GAIN));
    const swayAmount = low.mul(amp).mul(breath).add(high.mul(amp).mul(float(GRASS_SWAY_HIGH)));

    return side.mul(swayAmount).mul(topSwayMask);
  };
}

/**
 * Returns function that computes lighting normal by blending geometry normal with clump normal
 * Based on height and distance from camera
 */
export function computeLightingNormal(near: number, far: number) {
  return Fn(
    ([geoNormal, toCenter, height, worldPos]: [any, any, any, any]) => {
      // Clump normal: cone-shaped normal pointing towards clump center
      const clumpNormal = normalize(vec3(toCenter.x, float(0.7), toCenter.y));

      // Height mask: bottom is influenced more by the clump; top by geometry
      const heightMask = pow(float(1.0).sub(height), float(0.7));

      // Distance mask: further from the camera, blend more toward clump normal
      const dist = length(cameraPosition.sub(worldPos));
      const distMask = smoothstep(float(near), float(far), dist);

      // Blend geometry normal and clump normal
      const blendFactor = heightMask.mul(distMask);
      const blendedNormal = normalize(mix(geoNormal, clumpNormal, blendFactor));
      
      return blendedNormal;
    }
  );
}

/**
 * Applies slope alignment rotation to align grass blade with terrain normal
 * Rotates position, side, and normal vectors to match terrain slope
 */
export function applySlopeAlignment(
  terrainNormal: any,
  lpos: any,
  sideRotated: any,
  normalRotated: any
) {
  // Slope Alignment: Align the local "Up" vector (0,1,0) to the "Terrain Normal"
  const up = vec3(float(0.0), float(1.0), float(0.0));
  const axis = cross(up, terrainNormal);
  const dotProd = clamp(dot(up, terrainNormal), float(-1.0), float(1.0));
  const angle = acos(dotProd);
  
  // Only rotate if slope is significant
  const axisLen = length(axis);
  const minAxisLen = float(0.001);
  const shouldRotate = axisLen.greaterThan(minAxisLen);
  
  If(shouldRotate, () => {
    const axisNorm = normalize(axis);
    lpos.assign(rotateAxis(lpos, axisNorm, angle));
    sideRotated.assign(rotateAxis(sideRotated, axisNorm, angle));
    normalRotated.assign(rotateAxis(normalRotated, axisNorm, angle));
  });
}

/**
 * Applies view-dependent tilt to make grass blades appear thicker when viewed from the side
 * @param posObj - Object space position
 * @param posW - World space position
 * @param side - Side vector (object space)
 * @param normal - Normal vector (object space)
 * @param uvCoords - UV coordinates (x: width across blade, y: height along blade)
 * @param t - Shape parameter (0 at base, 1 at tip)
 * @param uGeometryThicknessStrength - Strength uniform for thickness effect
 * @param modelWorldMatrix - Model to world matrix
 * @param cameraPos - Camera position in world space
 */
export function applyViewDependentTilt(
  posObj: any,
  posW: any,
  side: any,
  normal: any,
  uvCoords: any,
  t: any,
  uGeometryThicknessStrength: any,
  modelWorldMatrix: any,
  cameraPos: any
) {
  const camDirW = normalize(cameraPos.sub(posW));
  
  // Transform side vector to world space (only need side for camDirLocalY)
  const sideW = normalize(modelWorldMatrix.mul(vec4(side, float(0.0))).xyz);
  
  // Convert camera direction Y component from world space to local space
  // camDirLocalY = dot(camDirW, sideW)
  const camDirLocalY = dot(camDirW, sideW);
  
  // Edge mask: stronger on edges when viewed from side
  const edgeMask = uvCoords.x.sub(float(0.5)).mul(camDirLocalY);
  edgeMask.mulAssign(pow(abs(camDirLocalY), float(1.2)));
  const edgeMaskClamped = clamp(edgeMask, float(0.0), float(1.0));
  
  // Center mask: stronger at base, weaker at tip
  const centerMask = pow(float(1.0).sub(t), float(0.5)).mul(pow(t.add(float(0.05)), float(0.33)));
  const centerMaskClamped = clamp(centerMask, float(0.0), float(1.0));
  
  // Calculate tilt amount
  const tilt = uGeometryThicknessStrength.mul(edgeMaskClamped).mul(centerMaskClamped);
  
  // Normal XZ component (horizontal normal)
  const normalXZ = normalize(vec3(normal.x, float(0.0), normal.z));
  
  // Apply tilt offset
  return posObj.add(normalXZ.mul(tilt));
}

/**
 * Samples terrain height and normal from heightmap texture
 * @param worldXZ - World XZ position (vec2)
 * @param uGroupOffset - Group offset uniform (vec3)
 * @param heightmap - Storage texture containing height (R) and normal (GBA)
 * @returns Object with height (th) and normalized terrain normal (tn)
 */
export const sampleTerrainHeightAndNormal = (
  worldXZ: any,
  uGroupOffset: any,
  heightmap: any
) => {
  // Calculate UV coordinates for terrain sampling
  const uvCoord = worldXZ.sub(uGroupOffset.xz).div(DEFAULT_GRASS_AREA_SIZE).add(vec2(0.5));
  uvCoord.y = oneMinus(uvCoord.y);
  
  // Sample height and normal from texture
  const heightmapSample = texture(heightmap, uvCoord);
  const th = heightmapSample.r;
  
  // Extract normal from GBA channels and remap from [0, 1] back to [-1, 1]
  // Formula: (value - 0.5) * 2.0 = value * 2.0 - 1.0
  const normalX = heightmapSample.g.mul(float(2.0)).sub(float(1.0));
  const normalY = heightmapSample.b.mul(float(2.0)).sub(float(1.0));
  const normalZ = heightmapSample.a.mul(float(2.0)).sub(float(1.0));
  const normalRaw = vec3(normalX, normalY, normalZ);
  
  // Normalize to ensure it's a unit vector (handles any precision loss from storage)
  const normalLen = length(normalRaw);
  const threshold = float(0.0001);
  const defaultNormal = vec3(float(0.0), float(1.0), float(0.0));
  const tn = select(
    normalLen.greaterThan(threshold),
    normalize(normalRaw),
    defaultNormal
  );
  
  return { th, tn };
};

/**
 * Applies character push effect to grass blade position
 * Pushes blades away from character and flattens them, with more effect at the tip
 * @param lpos - Local position of the blade vertex (vec3)
 * @param worldXZ - World XZ position of the blade base (vec2)
 * @param uCharacterWorldPos - Character world position uniform (vec3)
 * @param t - Position along blade (0 = base, 1 = tip) (float)
 * @param pushRadius - Radius of push effect (float, default 0.8)
 * @param pushAmount - Maximum push distance (float, default 0.3)
 * @param flattenAmount - Maximum flatten factor (float, default 0.5)
 * @returns Modified local position (vec3)
 */
export const applyCharacterPush = (
  lpos: any,
  worldXZ: any,
  uCharacterWorldPos: any,
  t: any,
  pushRadius: any = float(0.8),
  pushAmount: any = float(0.3),
  flattenAmount: any = float(0.5)
) => {
  // Calculate distance from character to blade
  const diff = worldXZ.sub(vec2(uCharacterWorldPos.x, uCharacterWorldPos.z));
  const diffLength = length(diff);
  const pushStrength = smoothstep(pushRadius, float(0), diffLength); // 1 near character, 0 far
  
  // Normalize direction vector (from character to blade) for pushing away
  const pushDirection = normalize(diff);
  
  // Push blade away from character (more at the tip, less at the base)
  const heightWeight = pow(t, float(2.0)); // near base (t~0) minimal, tip (t~1) maximal
  const pushOffset = vec3(
    pushDirection.x.mul(pushAmount),
    float(0.0),
    pushDirection.y.mul(pushAmount)
  ).mul(heightWeight).mul(pushStrength);
  
  let resultPos = lpos.add(pushOffset);
  
  // Flatten blade height near character (reduce Y component)
  const flattenFactor = pushStrength.mul(flattenAmount);
  resultPos = vec3(
    resultPos.x,
    resultPos.y.mul(oneMinus(flattenFactor)),
    resultPos.z
  );
  
  return resultPos;
};
