/**
 * grassLight.ts —— 草地「画师光斑层」：世界锚定的疏密色块 / 错落折线斑影 / 银粉受光带 /
 * 暖铜草尖背光 / 宴会金拱脚暖穗。
 *
 * 约束：
 *  · 全部复用已有 vWorldPos / vLand / vBlade / night / greenK，不新增 varying、纹理、光源与后处理；
 *  · 不含相机与时间项（不追镜头、不漂移、不闪烁），只在夜色权重内生效；
 *  · 斑影/受光带在顶点写入 vLand（逐叶一次），片元只补少量草穗辉光；
 *  · 宴会暖穗由 useGrassUniforms 的 store 只读单 uniform `uFeastWarm` 门控，宴会前恒为 0
 *    （不会出现桌面形光圈）。
 */
import {
  abs, clamp, float, length, max, mix, oneMinus, sin, smoothstep, vec2, vec3, vec4,
} from "three/tsl";
import { BANQUET_XZ, CAKE_STAND_XZ } from "../../../core/game/layout";
import {
  GRASS_LIGHT_BAND,
  GRASS_LIGHT_COPPER,
  GRASS_LIGHT_FEAST,
  GRASS_LIGHT_KEY,
  GRASS_LIGHT_SHADE,
  GRASS_LIGHT_STROKE,
} from "./grassTone";

const f = (v: number) => float(v);
const rgb = (c: readonly number[]) => vec3(c[0], c[1], c[2]);

/** 柔和的域扭曲：得到手绘般的不规则边缘，而不是几何圆/直条。 */
function painterly(xz: any) {
  return vec2(
    xz.x.add(sin(xz.y.mul(0.21).add(0.7)).mul(1.15)),
    xz.y.add(sin(xz.x.mul(0.17).sub(1.1)).mul(1.05)),
  );
}

/** 柔边椭圆：中心 1 → 边缘 0（归一化半径约 0.3..1.0 内柔和过渡）。 */
function softEllipse(p: any, cx: number, cz: number, rx: number, rz: number, rot: number) {
  const dx = p.x.sub(cx);
  const dz = p.y.sub(cz);
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const u = dx.mul(c).add(dz.mul(s)).div(rx);
  const v = dz.mul(c).sub(dx.mul(s)).div(rz);
  return oneMinus(smoothstep(f(0.3), f(1.0), length(vec2(u, v))));
}

function keyMask(p: any, xz: any) {
  const K = GRASS_LIGHT_KEY;
  const core = softEllipse(p, K.x, K.z, K.rx, K.rz, K.rot);
  // 沿开场镜头右方向（世界 x 更负、z 更负）更亮；另一侧软收，形成「一侧偏亮」。
  const dx = xz.x.sub(K.x);
  const dz = xz.y.sub(K.z);
  const side = dx.mul(-0.846).add(dz.mul(-0.534)).div(K.rx);
  const asym = smoothstep(f(-0.75), f(0.45), side);
  return core.mul(mix(f(K.sideLo), f(1.0), asym));
}

function shadeMask(p: any) {
  const S = GRASS_LIGHT_SHADE;
  return softEllipse(p, S.x, S.z, S.rx, S.rz, S.rot);
}

function strokeMask(p: any) {
  const S = GRASS_LIGHT_STROKE;
  const w = sin(p.y.mul(0.23).add(1.3)).mul(S.warpA)
    .add(sin(p.x.mul(0.15).sub(0.8)).mul(S.warpB));
  const a = sin(p.x.mul(S.freqA[0]).add(p.y.mul(S.freqA[1])).add(w));
  const b = sin(p.x.mul(S.freqB[0]).add(p.y.mul(S.freqB[1])).add(w.mul(1.3)).add(2.1));
  const bandA = oneMinus(smoothstep(f(S.bandA[0]), f(S.bandA[1]), abs(a)));
  const bandB = oneMinus(smoothstep(f(S.bandB[0]), f(S.bandB[1]), abs(b)));
  // 大尺度包络把条带断成疏密不一的短段，避免规则条纹/噪点。
  const envA = smoothstep(f(-0.15), f(0.55), sin(p.x.mul(0.12).add(p.y.mul(0.09)).add(1.05)));
  const envB = smoothstep(f(-0.10), f(0.50), sin(p.x.mul(0.085).sub(p.y.mul(0.11)).add(3.4)));
  return max(bandA.mul(envA), bandB.mul(envB).mul(0.9));
}

function bandMask(p: any) {
  const w = sin(p.y.mul(0.14).add(p.x.mul(0.05)).add(0.5)).mul(1.1);
  const band = oneMinus(smoothstep(f(0.35), f(0.95), abs(sin(p.x.mul(0.13).add(p.y.mul(0.19)).add(w).add(0.6)))));
  const env = smoothstep(f(-0.2), f(0.5), sin(p.x.mul(0.07).add(p.y.mul(0.1)).add(2.2)));
  return band.mul(env);
}

function feastMask(p: any) {
  const F = GRASS_LIGHT_FEAST;
  const tx = BANQUET_XZ[0];
  const tz = BANQUET_XZ[1];
  let urn: any = f(0.0);
  for (const [ox, oz] of F.urns) {
    const dx = p.x.sub(tx + ox).div(F.urnRadius);
    const dz = p.y.sub(tz + oz).div(F.urnRadius);
    urn = urn.add(oneMinus(smoothstep(f(0.25), f(1.0), length(vec2(dx, dz)))));
  }
  const wash = softEllipse(p, tx, tz, F.washRadius[0], F.washRadius[1], 0);
  return clamp(urn.mul(F.urnGain).add(wash.mul(F.washGain)), f(0.0), f(1.0));
}

/** 顶点光斑（一次算完）：rgb = vLand 乘性因子；w = 草穗辉光量（供片元直接复用，不重算）。 */
export function grassPaintedLight(xz: any, feastK: any) {
  const p = painterly(xz);
  const key = keyMask(p, xz);
  const band = bandMask(p);
  const stroke = strokeMask(p);
  const shade = shadeMask(p);
  const feast = feastMask(p).mul(feastK);

  const litK = key.mul(GRASS_LIGHT_KEY.gain)
    .add(band.mul(GRASS_LIGHT_BAND.gain))
    .add(feast.mul(GRASS_LIGHT_FEAST.urnGain));
  // 光斑 / 银粉受光带 / 宴会暖池：暖色乘性叠加，保留酒红与绿草的底色差异。
  const warm = rgb(GRASS_LIGHT_KEY.color).mul(key.mul(GRASS_LIGHT_KEY.gain))
    .add(rgb(GRASS_LIGHT_BAND.color).mul(band.mul(GRASS_LIGHT_BAND.gain)))
    .add(rgb(GRASS_LIGHT_FEAST.color).mul(feast.mul(GRASS_LIGHT_FEAST.urnGain)));

  // 暗影微调：近处主位脚底 (0,-10) 与桌心后侧只减影不增亮，避免近黑泥斑；
  // 中景左侧树影/折线斑影仍保留（开场明暗与 V04 的左侧明暗、两侧暖色不变）。
  const mainD = length(xz.sub(vec2(CAKE_STAND_XZ[0], CAKE_STAND_XZ[1])));
  const mainGuard = oneMinus(smoothstep(f(2.5), f(7.0), mainD));
  const backGuard = softEllipse(p, BANQUET_XZ[0], BANQUET_XZ[1] + 1.6, 8.0, 4.8, 0).mul(0.85);
  const guard = max(mainGuard, backGuard);
  // 树影软斑与折线斑影取较重者，避免叠成死黑；各自强度受控，再乘近场守卫。
  const dark = max(
    shade.mul(GRASS_LIGHT_SHADE.strength),
    stroke.mul(GRASS_LIGHT_STROKE.strength),
  ).mul(oneMinus(guard.mul(0.7)));

  const factor = clamp(
    vec3(1.0, 1.0, 1.0).add(warm).sub(vec3(dark, dark, dark)),
    vec3(0.52, 0.52, 0.52),
    vec3(2.5, 2.5, 2.5),
  );
  return vec4(factor, clamp(litK, f(0.0), f(1.4)));
}

/** 片元草尖辉光：只做草尖蒙版 + 稳定种子抽样；世界光斑/宴会/低频全部复用顶点 vLand.w。 */
export function grassPaintedGlow(lightK: any, tip01: any, seed: any, greenGuard: any) {
  const lit = clamp(lightK, f(0.0), f(1.4));
  const tipW = mix(f(0.20), f(1.0), tip01);

  const silver = rgb(GRASS_LIGHT_KEY.color).mul(lit).mul(tipW).mul(0.10);

  // 局部暖铜背光：已有逐叶/逐簇种子稳定抽样 × 草尖蒙版 × 受光量（不随时间闪）。
  const copperSel = smoothstep(f(GRASS_LIGHT_COPPER.seedLo), f(GRASS_LIGHT_COPPER.seedHi), seed);
  const copperTip = smoothstep(f(0.45), f(1.0), tip01);
  const copper = rgb(GRASS_LIGHT_COPPER.color)
    .mul(copperSel.mul(copperTip).mul(clamp(lit, f(0.0), f(1.0))).mul(GRASS_LIGHT_COPPER.strength));

  return silver.add(copper.mul(greenGuard));
}
