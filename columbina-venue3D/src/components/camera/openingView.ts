/** 出生点 (0,-10)，月牙桌 (-8.6,-3.2)。让角色在左、目标在右；窄屏减小侧偏。 */
export function openingView(aspect: number) {
    const width = Math.min(1, Math.max(0.2, aspect * 9 / 16));
    const yaw = Math.atan2(-8.6, 6.8) + 0.34 * width;
    const aheadX = Math.sin(yaw), aheadZ = Math.cos(yaw);
    const leadX = -aheadZ * 0.4 * width, leadZ = aheadX * 0.4 * width;
    return { x: leadX - 4.25 * aheadX, y: 1.62, z: leadZ - 4.25 * aheadZ, leadX, leadZ };
}
