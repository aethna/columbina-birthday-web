/**
 * 宴会主角构图（调研 `_logs/astra-review/inspect-angle0.png`）：
 * 站在蛋糕台 (0,-10) 时，镜头绕到角色后方约 20°、水平距 3.4 m、高 1.8 m，
 * 看向角色上方 1.12 m。蛋糕落在角色右前方，不被头饰压住。
 * 这里只给出几何；何时取景由 `useFollowCamera` 决定（到场一次，之后交给用户手控）。
 */
export const VENUE_AZIMUTH = 20 * Math.PI / 180;
export const VENUE_DISTANCE = 3.4;
export const VENUE_CAMERA_HEIGHT = 1.8;
export const VENUE_LOOK_HEIGHT = 1.12;
/** 离蛋糕台多近时取景一次；走远超过 REARM 才重新武装。 */
export const VENUE_ENTER_RADIUS = 0.9;
export const VENUE_REARM_RADIUS = 2.0;

export type VenuePhase = 'letter' | 'quest' | 'feast' | 'done';

/**
 * 宴会取景的每帧状态机（纯逻辑，便于测试）：
 * - 离开 feast/done 或走出 REARM 半径 → 重新武装；
 * - 走到 ENTER 半径内、尚未取景、且没有全屏界面（freezeLook）→ 返回 true 只取景一次。
 * 取景之后不再返回 true，用户的环绕/缩放不会被覆盖。
 */
export function venueFrameStep(state: { framed: boolean }, phase: VenuePhase, dx: number, dz: number, freezeLook: boolean) {
    const d2 = dx * dx + dz * dz;
    const feasting = phase === 'feast' || phase === 'done';
    if (!feasting || d2 > VENUE_REARM_RADIUS * VENUE_REARM_RADIUS) state.framed = false;
    const snap = feasting && !state.framed && d2 <= VENUE_ENTER_RADIUS * VENUE_ENTER_RADIUS && !freezeLook;
    if (snap) state.framed = true;
    return snap;
}

export function venueView(x: number, y: number, z: number, lookY = y + VENUE_LOOK_HEIGHT) {
    return {
        x: x - Math.sin(VENUE_AZIMUTH) * VENUE_DISTANCE,
        y: y + VENUE_CAMERA_HEIGHT,
        z: z - Math.cos(VENUE_AZIMUTH) * VENUE_DISTANCE,
        lookX: x,
        lookY,
        lookZ: z,
    };
}
