/**
 * 跟随相机的动感收尾（纯逻辑，按真实 dt 推进，便于单测与移动端降帧）。
 *
 * 只服务两件事，不改 CameraControls 的轨道、缩放或游戏移动：
 *   1. 漫游起停：角色位移经低通后映射为很小的注视点前瞻（<=0.22 m），
 *      停步/进入宴会/界面冻结时平滑回正；只翻译注视目标，不额外旋转镜头。
 *   2. 宴会入场：给既有 setLookAt(..., true) 的 glide 一个短暂的阻尼窗口，
 *      让 20° 侧后机位（角色、蛋糕、后方装饰弧灯）的转场更从容；
 *      终点仍完全由 venueView 决定。
 */
export const ROAM_LEAD_SECONDS = 0.08;
export const ROAM_LEAD_MAX = 0.22;
export const ROAM_FOLLOW_ATTACK = 9;
export const ROAM_FOLLOW_RELEASE = 4.2;
const ROAM_STOP_SPEED = 0.03;
const ROAM_MAX_STEP_DT = 0.1;
const ROAM_MAX_TRACK_SPEED = 6;
const ROAM_MAX_SAMPLE_DISTANCE = 2.4;

export interface RoamFollowState {
    prevX: number;
    prevZ: number;
    hasPrev: boolean;
    velX: number;
    velZ: number;
    leadX: number;
    leadZ: number;
}

export interface RoamFollowInput {
    /** 真实帧间隔（秒）；<=0 只更新锚点，长帧不采速度并平滑回正。 */
    dt: number;
    x: number;
    z: number;
    /** 传送 / 切阶段 / 轨道出口时立刻归零。 */
    teleport: boolean;
    /** 宴会取景或界面冻结时不前瞻，避免主体构图漂移。 */
    hold: boolean;
}

export interface RoamFollowPlan {
    leadX: number;
    leadZ: number;
}

/** 宴会入场时短暂放大的 CameraControls 阻尼（秒）；只放缓转场，不改终点。 */
export const VENUE_GLIDE_SMOOTH_TIME = 0.16;
/** 阻尼窗口时长（秒）；之后恢复 CameraControls 原本的 0.1 s。 */
export const VENUE_GLIDE_SECONDS = 0.9;

function clearMotion(state: RoamFollowState): void {
    state.velX = 0;
    state.velZ = 0;
    state.leadX = 0;
    state.leadZ = 0;
}

export function createRoamFollowState(): RoamFollowState {
    return {
        prevX: 0,
        prevZ: 0,
        hasPrev: false,
        velX: 0,
        velZ: 0,
        leadX: 0,
        leadZ: 0,
    };
}

export function resetRoamFollowState(state: RoamFollowState): void {
    clearMotion(state);
    state.prevX = 0;
    state.prevZ = 0;
    state.hasPrev = false;
}

export function stepRoamFollow(state: RoamFollowState, input: RoamFollowInput): RoamFollowPlan {
    const x = input.x;
    const z = input.z;
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
        clearMotion(state);
        state.hasPrev = false;
        return { leadX: 0, leadZ: 0 };
    }

    const rawDt = input.dt;
    const dt = Number.isFinite(rawDt) && rawDt > 0 ? Math.min(rawDt, ROAM_MAX_STEP_DT) : 0;
    const freshSample = dt > 0 && rawDt <= ROAM_MAX_STEP_DT;

    // 传送 / 头一帧：清零并重设锚点。
    if (input.teleport || !state.hasPrev) {
        clearMotion(state);
        state.prevX = x;
        state.prevZ = z;
        state.hasPrev = true;
        return { leadX: 0, leadZ: 0 };
    }
    // 零时长帧（暂停）：保持已有前瞻，不产生跳变。
    if (dt <= 0) {
        state.prevX = x;
        state.prevZ = z;
        return { leadX: state.leadX, leadZ: state.leadZ };
    }

    const dx = x - state.prevX;
    const dz = z - state.prevZ;
    const step = Math.hypot(dx, dz);
    state.prevX = x;
    state.prevZ = z;

    // 单帧位移或速度过大：通常是外部传送/切镜头，不是正常走动。
    if (step > ROAM_MAX_SAMPLE_DISTANCE || (freshSample && step / dt > ROAM_MAX_TRACK_SPEED)) {
        clearMotion(state);
        return { leadX: 0, leadZ: 0 };
    }

    // 卡顿/切后台的长帧不采速度，只让已有前瞻按 release 平滑回正。
    const moving = !input.hold && freshSample && step / dt > ROAM_STOP_SPEED;
    const targetVx = moving ? dx / dt : 0;
    const targetVz = moving ? dz / dt : 0;
    const targetSpeed = Math.hypot(targetVx, targetVz);
    const currentSpeed = Math.hypot(state.velX, state.velZ);
    // 起步时较快跟上角色，停步/回正用较慢释放，避免一顿一挫。
    const gain = targetSpeed > currentSpeed ? ROAM_FOLLOW_ATTACK : ROAM_FOLLOW_RELEASE;
    const alpha = 1 - Math.exp(-gain * dt);
    let vx = state.velX + (targetVx - state.velX) * alpha;
    let vz = state.velZ + (targetVz - state.velZ) * alpha;
    if (Math.hypot(vx, vz) < 0.01) {
        vx = 0;
        vz = 0;
    }
    state.velX = vx;
    state.velZ = vz;

    let leadX = vx * ROAM_LEAD_SECONDS;
    let leadZ = vz * ROAM_LEAD_SECONDS;
    const leadLength = Math.hypot(leadX, leadZ);
    if (leadLength > ROAM_LEAD_MAX) {
        const k = ROAM_LEAD_MAX / leadLength;
        leadX *= k;
        leadZ *= k;
    }
    if (Math.hypot(leadX, leadZ) < 0.001) {
        leadX = 0;
        leadZ = 0;
    }
    state.leadX = leadX;
    state.leadZ = leadZ;
    return { leadX, leadZ };
}
