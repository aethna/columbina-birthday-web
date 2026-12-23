// src/components/grass/core/grassCompute.ts

import {
  Fn,
  vec2,
  vec3,
  vec4,
  fract,
  sin,
  cos,
  dot,
  mix,
  instancedArray,
  textureLevel,
  globalId,
  sqrt,
  length,
  min,
  atan,
  If,
  Return,
  float,
  floor,
  round,
  int,
  uint,
  oneMinus,
  smoothstep,
  step,
  select,
  atomicAdd,
  atomicStore,
  abs,
} from "three/tsl";

import { uWindDir, uWindScale, uWindSpeed, uWindStrength, uWindFacing, uTime } from "../../../core/shaders/uniforms";
import type { LODBufferConfig } from "./config";
import { grassBands, GRASS_CLIP_MARGIN, GRASS_CLOSE_RADIUS, GRASS_LAYOUT } from "./config";
import { calculateWindStrength, applyWindFacingAndNormalize } from "../../../core/shaders/windHelpers";
import { getTerrainNormal } from "../../../core/shaders/terrainHelpers";
import { RAIL_ON, stops } from '../../../core/world/railway';
import { courts, skiff, SHORE_RADIUS } from '../../../core/world/moonSites';
import { WORLD_SIZE, WORLD_DEPTH } from '../../../core/worldWrap';
import { rangeNode, southFieldNode } from '../../../core/shaders/worldHeight';
/* ★ 世界高度（分区版）：草要长在分区地形上，月球那块地不长草 */
import {
  craterFloorWeightNode,
  CRATER_GRASS_HEIGHT_K,
  CRATER_GRASS_WIDTH_K,
  FOREST_GRASS_H,
  getWorldHeight,
  forestWeightNode,
  regionGrassMaskNode,
} from "../../../core/shaders/worldHeight";
import { hash2to1, hash2to2, softenGrassWind } from "./shaderHelpers";
import { GRASS_SHAPE_ON, GRASS_WIND_FACING_SCALE } from "./grassShape";
import { KEEP_OUT_MAX, KEEP_H_MIN } from "../../../core/world/keepOut";

/**
 * 道具避让因子：1 = 这里可以长满草，0 = 这里在道具肚子里，必须一根不长。
 *
 * `q` 是「归一化椭圆距离」（1 = 正好在占地边界上），然后用
 * `smoothstep(1.0, 1.45, q)` 造一条 0.45 个半轴宽的过渡带：
 * 直接 `q < 1 ? 0 : 1` 会在道具周围切出一圈**刀切的圆坑**，草叶从满高
 * 突然变没，看起来像被除草机推过；有过渡带才是「石头把草压弯了」。
 *
 * ⚠️ 与 `core/world/keepOut.ts` 的 CPU 版 `keepOutFactor()` **必须同参**
 *    （`1.0 / 1.45`）。两边不同的话，花丛会正好摆在草被清掉的边缘上。
 *
 * ⚠️ 空槽位（`KEEP_OUT_EMPTY`）是「9999 远处 + 1e-3 半径」，归一化距离能到 1e7 量级，
 *    `smoothstep` 直接饱和成 1 ⇒ 不影响任何像素。**不能**用半径 0 的槽位：会除零得到 NaN，
 *    NaN 参与 `min()` 之后整片草的高度都会变 NaN（表现为草全部消失）。
 */
const keepOutAt = (worldXZ: any, uniforms: any) => {
  const keep = float(1.0).toVar();
  for (let k = 0; k < KEEP_OUT_MAX; k++) {
    const a = uniforms.uKeepA.element(k);   // (中心x, 中心z, 半轴x, 半轴z)
    const dx = worldXZ.x.sub(a.x);
    const dz = worldXZ.y.sub(a.y);
    // 旋转后的过渡带一定在以长半轴为半径的外接圆内。方框留一点浮点余量。
    const bound = a.z.max(a.w).mul(1.451);
    If(abs(dx).lessThanEqual(bound).and(abs(dz).lessThanEqual(bound)), () => {
      const b = uniforms.uKeepB.element(k);   // (cosθ, sinθ, _, _)
      const lx = dx.mul(b.x).sub(dz.mul(b.y));
      const lz = dx.mul(b.y).add(dz.mul(b.x));
      const nx = lx.div(a.z);
      const nz = lz.div(a.w);
      const q = sqrt(nx.mul(nx).add(nz.mul(nz)));
      keep.assign(min(keep, smoothstep(float(1.0), float(1.45), q)));
    });
  }
  return keep;
};

export function createGrassCompute(
  grassData: ReturnType<typeof instancedArray>,
  lodConfigs: LODBufferConfig[],
  uniforms: Record<string, any>,
) {

  const {near, mid, reference} = GRASS_LAYOUT;
  // Exactly one append per surviving root. All random decisions use world-grid PCG,
  // never the moving buffer index or the order of atomic appends.
  const append = (config: LODBufferConfig, index: any) => {
    const offset = atomicAdd(config.drawStorage.get('instanceCount'), uint(1));
    config.indices.element(offset).assign(index);
  };

  const performCulling = Fn(([worldPos]: [any]) => {
    const radius = float(GRASS_CLIP_MARGIN);
    const viewProjMatrix = uniforms.uViewProjectionMatrix;
    const clipPos = viewProjMatrix.mul(vec4(worldPos.x, worldPos.y, worldPos.z, float(1.0)));

    const isInFront = clipPos.w.greaterThan(radius.negate());
    const xIn = abs(clipPos.x).lessThan(clipPos.w.add(radius));
    const yIn = abs(clipPos.y).lessThan(clipPos.w.add(2.5));
    const zIn = clipPos.z.lessThan(clipPos.w.add(radius));

    return isInFront.and(xIn).and(yIn).and(zIn);
  });

  const computeFn = Fn(() => {
    const bladeRandX = uniforms.uBladeRandomness.x;
    const bladeRandY = uniforms.uBladeRandomness.y;
    const bladeRandZ = uniforms.uBladeRandomness.z;

    // Two lattices, one dispatch. Signed starts are permanent world cells,
    // not offsets into a square that changes phase with the camera.
    const base = uniforms.uDispatchRectangle, detail = uniforms.uDetailRectangle;
    const gridIndex = globalId.x.toConst();
    const baseCount = uint(base.w);
    If(gridIndex.greaterThanEqual(baseCount.add(uint(detail.w))), () => { Return(); });
    const extra = gridIndex.greaterThanEqual(baseCount);
    const rect = select(extra, detail, base).toConst();
    const k = select(extra, gridIndex.sub(baseCount), gridIndex).toConst();
    const cell = rect.xy.add(vec2(float(k.div(uint(rect.z))),float(k.mod(uint(rect.z))))).toConst();
    const spacing = select(extra,float(near.spacing),float(mid.spacing));
    const period = vec2(WORLD_SIZE,WORLD_DEPTH);
    const cells = round(period.div(spacing));
    const id = cell.sub(floor(cell.div(cells)).mul(cells));
    const globalGridX = int(id.x).add(select(extra,int(11),int(23))).toConst();
    const globalGridZ = int(id.y).toConst();
    const xz = cell.add(hash2to2(globalGridX,globalGridZ)).mul(spacing).toConst();
    const worldPos = vec3(xz.x,0,xz.y);
    const diff = worldPos.sub(uniforms.uCameraPosition);
    // A cheap conservative reject only. Exact fade below uses terrain Y.
    const inRange = length(diff.xz).lessThan(select(extra,float(near.radius),float(mid.radius)));
    const isCloseEnough = abs(diff.x).add(abs(diff.z)).lessThan(float(GRASS_CLOSE_RADIUS));

    If(inRange, () => {
      const worldXZ = vec2(worldPos.x, worldPos.z);
      const local = worldXZ.sub(round(worldXZ.div(period)).mul(period)).toVar();
      // Honor the same island/shoreline mask as the lake. No terrain FBM or Voronoi for water.
      const craterWeight = craterFloorWeightNode(worldXZ).toVar();
      const density = regionGrassMaskNode(worldXZ, craterWeight).toVar();
      If(density.lessThanEqual(0), () => { Return(); });
      if (RAIL_ON) {
        for(const p of courts){
          const d=local.sub(vec2(p.x,p.z));
          If(dot(d,d).lessThan((SHORE_RADIUS+.15)**2),()=>{ Return(); });
        }
        const keel=local.sub(vec2(skiff.x,skiff.z)).div(vec2(1.95,.79));
        If(dot(keel,keel).lessThan(1),()=>{ Return(); });
        const band = rangeNode(worldXZ).toVar();
        If(band.g.add(band.b).greaterThan(.35), () => { Return(); });
        // 2m/像素的净空图只作粗筛。按草根的真实 XZ 对齐地砖，不能把线性插值的边缘也挖掉。
        If(band.a.greaterThan(0), () => {
          for(const {paving:{center,right,along,halfWidth,halfLength}} of stops){
            const d=local.sub(vec2(center.x,center.z));
            If(abs(dot(d,vec2(right.x,right.z))).lessThan(halfWidth)
              .and(abs(dot(d,vec2(along.x,along.z))).lessThan(halfLength)),()=>{ Return(); });
          }
        });
      }
      const charDiff = worldXZ.sub(uniforms.uCharacterWorldPos.xz);
      const charDist = length(charDiff);
      // One very small texture lookup per *candidate*, not per vertex or pixel. Leave
      // short turf on paths, rather than exposing a hard cut or a brown bare strip.
      const map = uniforms.uClearanceMap;
      const clear = reference ? float(1) : textureLevel(uniforms.clearanceTexture,
        worldXZ.sub(map.xy).mul(map.z), float(0)).r.toVar();
      // Terrain
      const terrainHeightFn = getWorldHeight();
      const th = terrainHeightFn(worldXZ).toVar();
      const finalPos = vec3(worldPos.x, worldPos.y.add(th), worldPos.z);
      // Testing X/W or Y/W at sea level punches holes in the elevated meadows.
      If(isCloseEnough.not().and(performCulling(finalPos).not()), () => { Return(); });
      // Use the displaced root, not y=0 or player distance. At 60 m above a
      // station no blade should draw a disk underneath the train. On a ridge
      // at that same elevation the nearby grass is still at full density.
      const rank = hash2to1(globalGridX.add(71), globalGridZ.sub(237));
      const arrival = hash2to1(globalGridX.add(113), globalGridZ.add(573));
      const bands = grassBands(finalPos.sub(uniforms.uCameraPosition),rank,arrival);
      const fade = select(extra,bands.near,bands.mid).toVar();
      If(fade.lessThanEqual(.002), () => { Return(); });
      const tn = getTerrainNormal(terrainHeightFn)(worldXZ, th);

      // Voronoi / clumping
      const bladesPerClump = float(uniforms.uClumpSize);

      const getClumpInfo = (gx: any, gz: any) => {
        const cx = floor(float(gx).div(bladesPerClump));
        const cz = floor(float(gz).div(bladesPerClump));
        const minD2 = float(1e9).toVar();
        const secondMinD2 = float(1e9).toVar();
        const bestID = vec2(0.0).toVar();
        const secondBestID = vec2(0.0).toVar();
        const bestDiff = vec2(0.0).toVar();
        const fx = fract(float(gx).div(bladesPerClump));
        const fz = fract(float(gz).div(bladesPerClump));
        const currentPos = vec2(fx, fz);
        const offsets = [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
        offsets.forEach(([ox, oy]) => {
          const neighborX = cx.add(float(ox));
          const neighborZ = cz.add(float(oy));
          const rand = hash2to2(int(neighborX), int(neighborZ));
          const point = vec2(float(ox), float(oy)).add(rand);
          const diff = point.sub(currentPos);
          const d2 = dot(diff, diff);
          If(d2.lessThan(minD2), () => {
            secondMinD2.assign(minD2);
            secondBestID.assign(bestID);
            bestDiff.assign(diff);
            minD2.assign(d2);
            bestID.assign(vec2(neighborX, neighborZ));
          }).ElseIf(d2.lessThan(secondMinD2), () => {
            secondMinD2.assign(d2);
            secondBestID.assign(vec2(neighborX, neighborZ));
          });
        });
        const d1 = sqrt(minD2);
        const d2 = sqrt(secondMinD2);
        const smoothness = uniforms.uClumpBlendSmoothness ?? float(0.2);
        const centerFactor = smoothstep(float(0.0), smoothness, d2.sub(d1));
        const toCenter = bestDiff.mul(uniforms.uClumpSize);
        return { bestID, secondBestID, centerFactor, toCenter };
      };

      const { bestID, secondBestID, centerFactor, toCenter } = getClumpInfo(local.x, local.y);
      const blendFactor = mix(float(0.5), float(1.0), centerFactor);

      const getClumpParams = (idx: any, idy: any) => {
        const h1 = hash2to1(int(idx), int(idy));
        const h2 = hash2to1(int(idx).add(123), int(idy).add(456));
        const h3 = hash2to1(int(idx).add(789), int(idy).add(101));
        const h4 = hash2to1(int(idx).add(999), int(idy).add(999));
        const h = mix(uniforms.uBladeHeightMin, uniforms.uBladeHeightMax, h1);
        const w = mix(uniforms.uBladeWidthMin, uniforms.uBladeWidthMax, h2);
        const b = mix(uniforms.uBendAmountMin, uniforms.uBendAmountMax, h3);
        return { height: h, width: w, bend: b, type: h4 };
      };

      const p1 = getClumpParams(bestID.x, bestID.y);
      const p2 = getClumpParams(secondBestID.x, secondBestID.y);
      const height = mix(p2.height, p1.height, blendFactor);
      const width = mix(p2.width, p1.width, blendFactor);
      const bend = mix(p2.bend, p1.bend, blendFactor);
      const type = p1.type;

      const bladeRandSeed = hash2to1(globalGridX, globalGridZ);
      const bladeRandSeed2 = hash2to1(globalGridX.add(1), globalGridZ);
      const bladeRandSeed3 = hash2to1(globalGridX.add(2), globalGridZ);
      const finalHeight = height.mul(mix(oneMinus(bladeRandX), float(1.0).add(bladeRandX), bladeRandSeed));
      const finalWidth = width.mul(mix(oneMinus(bladeRandY), float(1.0).add(bladeRandY), bladeRandSeed2));
      const finalBend = bend.mul(mix(oneMinus(bladeRandZ), float(1.0).add(bladeRandZ), bladeRandSeed3));

      const perBladeHash01 = bladeRandSeed;
      const clumpSeed01 = hash2to1(int(bestID.x).add(47), int(bestID.y).add(31));
      const clumpHash = hash2to1(int(bestID.x), int(bestID.y));
      const baseAngle = atan(toCenter.y, toCenter.x).mul(uniforms.uCenterYaw).mul(centerFactor)
        .add(perBladeHash01.sub(0.5).mul(uniforms.uBladeYaw))
        .add(clumpHash.sub(0.5).mul(uniforms.uClumpYaw).mul(centerFactor));

      // Only the reference path computes live FBM wind each frame. The cached tier stores
      // angle + shortest rotation to wind, so moving and stationary use *identical* gusts.
      const forest = forestWeightNode(worldXZ).toVar();
      const wind = reference ? calculateWindStrength(worldXZ, uWindDir, uWindScale, uTime, uWindSpeed, uWindStrength) : forest;
      // gshape：参考档的顺风朝向只留少量牵引（旧型把风强 0..4.5 直接当系数，
      // 大段草地会被整片拧到同一朝向）；?gshape=0 时下面两个节点与改前完全一致。
      const facingWind = GRASS_SHAPE_ON ? softenGrassWind(wind) : wind;
      const facingAmount = GRASS_SHAPE_ON ? uWindFacing.mul(float(GRASS_WIND_FACING_SCALE)) : uWindFacing;
      const angle = reference ? applyWindFacingAndNormalize(baseAngle, facingWind, uWindDir, facingAmount).mul(6.28318) : baseAngle;
      const delta = atan(uWindDir.y, uWindDir.x).sub(baseAngle);
      const rotX = reference ? sin(angle) : angle;
      const rotY = reference ? cos(angle) : atan(sin(delta), cos(delta));

      // Character interaction
      const safeCharDir = select(
        charDist.lessThan(float(0.001)),
        vec2(0.0, 0.0),
        charDiff.div(charDist)
      );
      const pushFactor = oneMinus(smoothstep(float(0), uniforms.uCharacterPushRadius, charDist));
      const activePush = step(float(0.001), pushFactor);
      const finalPushStrength = pushFactor.mul(uniforms.uCharacterPushAmount).mul(activePush).mul(uniforms.uContact);
      const pushVector = safeCharDir.mul(finalPushStrength);

      const data = grassData.element(gridIndex);
      /* 道具避让（`core/world/keepOut.ts`）。
       *
       * ★ 2026-10-19 改：**只压高度、不压宽度**，而且下限是 8%（`KEEP_H_MIN`）而不是 0。
       *   第一版把宽度和高度一起乘 0，道具脚下就剩一块纯地形色的平地 ——
       *   用户看图直接问「这一片不长草的地板是啥？」，一块没有任何草的褐色椭圆
       *   读起来就是水泥地。留一截矮草茬之后变成「被踩秃的草皮」，
       *   草茎也不会再穿过石头（8% × 0.6 m ≈ 5 cm）。
       *   宽度保持 1 是安全的：草叶本来就贴地向上长，只要高度够矮，
       *   就不会出现「贴在边界上那一圈头发丝细三角」的闪点问题。 */
      const keepFactor = keepOutAt(local, uniforms);
      const keepHeight = min(clear, mix(float(KEEP_H_MIN), float(1), keepFactor));
      const heightScale = mix(float(1), float(FOREST_GRASS_H), forest)
        .mul(RAIL_ON ? southFieldNode(worldXZ).x.mul(1.24).add(1) : 1);
      // Shorten grass between the camera and the character's shins without flattening
      // a circular hole around the player. Bound the effect to the last 1.25 m of sightline.
      const view = uniforms.uCameraPosition.xz.sub(uniforms.uCharacterWorldPos.xz);
      const toward = view.div(length(view).max(.001));
      const shinDist = length(charDiff.sub(toward.mul(dot(charDiff, toward).clamp(0, 1.25))));
      const shinHeight = reference ? float(1) : float(1).sub(oneMinus(smoothstep(float(.15), float(.91), shinDist)).mul(.6).mul(uniforms.uContact));
      const scale = min(keepHeight, shinHeight).mul(fade).mul(density);
      // Keep a readable width near the end; shrinking both axes by the full
      // fade would make the centre of the transition almost bare. Controls
      // supply variation about their default means (width .03, height .6).
      const coverage = select(extra,float(.016/.03),float(1)).mul(GRASS_LAYOUT.width)
        .mul(bands.distance.mul(select(extra,float(.012),float(.022))).add(1));
      const widthScale = mix(float(1.0), float(CRATER_GRASS_WIDTH_K), craterWeight).mul(coverage).mul(smoothstep(0,.22,fade));
      const craterHeight = mix(float(1.0), float(CRATER_GRASS_HEIGHT_K), craterWeight);
      const regionHeight = finalHeight.mul(select(extra,float(.42/.6),float(.46/.6))).mul(scale).mul(heightScale).mul(craterHeight);
      // Only floor(type * 3) was read. Use the fractional bits for the root's regional colour.
      data.get("data0").assign(vec4(finalPos, floor(type.mul(3)).add(craterWeight.mul(.5))));
      data.get("data1").assign(vec4(
        finalWidth.mul(widthScale),
        regionHeight,
        finalBend.mul(scale).mul(heightScale),
        wind
      ));
      data.get("data2").assign(vec4(rotX, rotY, clumpSeed01, perBladeHash01));
      data.get("data3").assign(vec4(tn.x, tn.z, pushVector.x, pushVector.y));

      const jitter = hash2to1(globalGridX.add(37), globalGridZ.add(51)).mul(2).sub(1);
      const close = bands.distance.mul(jitter.mul(uniforms.uLODNoiseScale).add(1)).lessThan(lodConfigs[0].maxDistance);
      If(extra,()=>{
        If(close,()=>append(lodConfigs[0],gridIndex)).Else(()=>append(lodConfigs[1],gridIndex));
      }).Else(()=>append(lodConfigs[2],gridIndex));
    });
  });

  return {
    computeFn,
  };
}

export function createResetDrawBufferCompute(lodConfigs: LODBufferConfig[], tipThin: any) {
  const resetFn = Fn(() => {
    // The first triangle of the blade plane joins both tip vertices. A positive
    // taper puts those vertices at the same position, leaving that triangle with no area.
    const firstIndex = select(tipThin.greaterThan(0), uint(3), uint(0)).toConst();
    lodConfigs.forEach((lodConfig) => {
      const drawBuffer = lodConfig.drawStorage;
      drawBuffer.get("indexCount").assign(uint(lodConfig.indexCount).sub(firstIndex));
      atomicStore(drawBuffer.get("instanceCount"), uint(0));
      drawBuffer.get("firstIndex").assign(firstIndex);
      drawBuffer.get("baseVertex").assign(int(0));
      drawBuffer.get("firstInstance").assign(uint(0));
    });
  });

  // Each reset lane owns one record. The default 64-lane group would also launch lanes past the buffer.
  return resetFn().compute(1, [1]);
}
