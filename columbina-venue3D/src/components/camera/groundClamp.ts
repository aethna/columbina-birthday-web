// src/components/camera/groundClamp.ts
//
// 视角限制（用户 任务6）：镜头向下转时不能钻到地面以下，绕山转时也不能钻进山体。
// 判据统一为「相机位置不得低于其 (x,z) 处的地表 + 净空」：
//   · 地表 = worldHeightCPU（地形含山脉/环形山）+ pavingHeight（石砖/台基抬升）；
//   · 跟随（轨道）相机：保持目标点不动，抬高俯仰（减小 polar 角），把机位抬回地表之上；
//   · 第一人称相机：头顶挂点若因贴坡/贴壁低于地表，直接抬到地表 + 净空。
// 这里只读世界高度，不写任何状态，方便在没有场景的空测试里单独验证。

import type { Camera } from 'three';
import { worldHeightCPU } from '../../core/worldRegions';
import { pavingHeight } from '../../core/world/railway';

/** 跟随相机净空（米）：高于地表/台面，避免近裁剪面切进地面。 */
export const CAMERA_GROUND_CLEARANCE = 0.5;
/** 第一人称净空（米）：头骨相机只需离开地表，不改变平时的挂点高度。 */
export const FPV_GROUND_CLEARANCE = 0.25;

/** 相机在 (x,z) 允许的最低 y。 */
export function cameraGroundY(x: number, z: number, clearance = CAMERA_GROUND_CLEARANCE): number {
  return worldHeightCPU(x, z) + pavingHeight(x, z) + clearance;
}

/** CameraControls 里本模块用到的最小接口（便于测试注入假控制器）。 */
export interface OrbitCameraControl {
  polarAngle: number;
  rotatePolarTo(polar: number, enableTransition?: boolean): Promise<void> | void;
  update(delta: number): boolean | void;
}

/**
 * 跟随相机防入地/入山。
 *
 * camera-controls 的球坐标：机位 = 目标 + dist * (sinφ·dirXZ, cosφ)，φ = polarAngle（从 +Y 起算）。
 * 保住当前方位角与距离，只把俯仰角收到「机位恰好在地表净空之上」的最大 φ 以内；
 * 已经合规时什么也不做（不干扰正常操作手感）。
 */
export function clampFollowCamera(
  ctrl: OrbitCameraControl | null | undefined,
  camera: Camera,
  tx: number,
  ty: number,
  tz: number,
): void {
  if (!ctrl) return;
  const p = camera.position;
  const dx = p.x - tx;
  const dy = p.y - ty;
  const dz = p.z - tz;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dist < 1e-4) return;

  const clearance = CAMERA_GROUND_CLEARANCE;
  // 已经在净空之上：不动。
  if (p.y >= worldHeightCPU(p.x, p.z) + pavingHeight(p.x, p.z) + clearance) return;

  const hLen = Math.hypot(dx, dz);
  const dirX = hLen > 1e-5 ? dx / hLen : 0;
  const dirZ = hLen > 1e-5 ? dz / hLen : 1;
  const allowed = (phi: number) => {
    const s = Math.sin(phi);
    const cx = tx + dirX * dist * s;
    const cz = tz + dirZ * dist * s;
    const cy = ty + Math.cos(phi) * dist;
    return cy >= worldHeightCPU(cx, cz) + pavingHeight(cx, cz) + clearance;
  };
  // 连正上方（φ=0，机位在目标头顶）都不合规：没有合法俯仰，保持原样。
  if (!allowed(0)) return;

  // 二分：找满足条件的最大 φ（机位最低）。
  let lo = 0;
  let hi = Math.PI / 2;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (allowed(mid)) lo = mid; else hi = mid;
  }
  const target = Math.min(ctrl.polarAngle, lo);
  if (ctrl.polarAngle - target > 1e-3) {
    void ctrl.rotatePolarTo(target, false);
    ctrl.update(0);
  }
}
