/**
 * 出生点 (0,-10)，月牙桌 (-8.6,-3.2)。让角色在左、目标在右；窄屏减小侧偏。
 * 机位抬到 2.0 m：近处头饰相对远处轨道下沉得更快，开场横线不再贴着/穿过
 * 头饰（`_logs/astra-review` 实测原 1.62 m 时两者只差 ~0.03 NDC）。
 * 俯角 5.5°：目标比跟随中心 (y+1) 再抬高 0.59 m，原 13.2° 俯角会把开场
 * 星空里的提瓦特球体上半截切出画外；5.5° 时球体完整留在画幅内（NDC < 0.98），
 * 轨道仍从头饰上方通过。轨道本身不动。
 */
const OPENING_PITCH = 5.5 * Math.PI / 180;
const OPENING_DISTANCE = 4.25;
/** 开场看向点相对跟随中心 (y+1) 的抬升量，使俯角 = atan((2.0-(1+lift))/4.25)。 */
export const OPENING_LOOK_LIFT = 1 - OPENING_DISTANCE * Math.tan(OPENING_PITCH);
export function openingView(aspect: number) {
    const width = Math.min(1, Math.max(0.2, aspect * 9 / 16));
    const yaw = Math.atan2(-8.6, 6.8) + 0.34 * width;
    const aheadX = Math.sin(yaw), aheadZ = Math.cos(yaw);
    const leadX = -aheadZ * 0.4 * width, leadZ = aheadX * 0.4 * width;
    return {
        x: leadX - OPENING_DISTANCE * aheadX, y: 2.0, z: leadZ - OPENING_DISTANCE * aheadZ,
        leadX, leadZ, lookY: OPENING_LOOK_LIFT,
    };
}
