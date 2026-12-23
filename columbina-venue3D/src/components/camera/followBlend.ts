/**
 * 跟随相机的构图过渡状态机（纯逻辑，按真实帧间隔 dt（秒）推进，便于单测）。
 *
 * 只处理三件事，不改最终构图、不接管 camera-controls 的轨道/缩放：
 *  1. 开场偏构图（openingView 的 lead 偏移）在首次走动后按秒平滑归零，
 *     而不是在同一帧直接清零（旧行为会造成一次约 0.4 m 的镜头横移）。
 *  2. 走近蛋糕台的首次宴会取景：正常步行由调用方交给 `camera-controls.setLookAt(..., true)`
 *     完成平滑（本模块只决定 glide 还是 snap）；出生 / 切阶段 / 传送 / 原本就站在蛋糕台
 *     （含全屏界面关闭后）必须立刻到位。
 *  3. 离开会场时，注视点高出标准跟随的那 0.12 m（1.12 → 1.00）按秒回落，
 *     避免 `moveTo` 一次性改目标造成注视高度跳变。
 *
 * 传送 / 轨道出口由调用方硬切；本模块用 `hardResetFollowBlend` 同步内部状态。
 */
import { venueFrameStep, VENUE_ENTER_RADIUS, VENUE_LOOK_HEIGHT } from './venueView.ts';
import type { VenuePhase } from './venueView.ts';

/** 开场偏构图 → 标准跟随的过渡时长（秒，按真实 dt 累加，帧率无关）。 */
export const OPENING_LEAD_RELEASE_SECONDS = 1.1;
/** 离开会场时，注视高度回落到标准跟随的时长（秒，按真实 dt 累加，帧率无关）。 */
export const VENUE_LOOK_RELEASE_SECONDS = 0.7;
/** 宴会取景相对于标准跟随注视点（脚上方 1 m）的抬高量：1.12 - 1.00。 */
export const VENUE_LOOK_EXTRA = VENUE_LOOK_HEIGHT - 1;
/** 开场固定出生点；与原实现一致，用作「尚未离开出生点」的判据。 */
const SPAWN_X = 0;
const SPAWN_Z = -10;

export interface LeadOffset {
    x: number;
    y: number;
    z: number;
}

export interface FollowBlendState {
    /** 宴会取景状态（原 venueFrameStep 的 state，原样复用）。 */
    venueFramed: { framed: boolean };
    /** 当前实际生效的开场偏构图偏移。 */
    leadX: number;
    leadY: number;
    leadZ: number;
    /** 上一次从 openingLead ref 读到的外部值，用于识别 resetCamera / 手动清零。 */
    refLeadX: number;
    refLeadY: number;
    refLeadZ: number;
    leadReleased: boolean;
    leadReleasing: boolean;
    leadFromX: number;
    leadFromY: number;
    leadFromZ: number;
    leadElapsed: number;
    /** 当前注视点抬高量（0 → 0.12 m），只在离场时按秒回落。 */
    venueLook: number;
    venueFrom: number;
    venueElapsed: number;
    venueReleasing: boolean;
    /** 上一帧采样：判断「走进来」还是「本来就在台前 / 刚出生 / 切阶段」。 */
    hasPrev: boolean;
    prevPhase: VenuePhase | null;
    prevInsideVenue: boolean;
}

/** 本帧宴会取景的处理方式：不触发 / 立刻到位 / 交给 camera-controls 平滑。 */
export type VenueEnterMode = 'none' | 'snap' | 'glide';

export interface FollowBlendInput {
    /** 真实帧间隔（秒），来自 useFrame 的 delta。 */
    dt: number;
    x: number;
    z: number;
    phase: VenuePhase;
    standDx: number;
    standDz: number;
    teleport: boolean;
    /** contact === false（离地 / 跳跃 / 下落）。 */
    airborne: boolean;
    freezeLook: boolean;
    /** openingLead ref 的当前值（由 resetCamera 写入、手动旋转清零）。 */
    openingLead: LeadOffset;
}

export interface FollowBlendPlan {
    leadX: number;
    leadY: number;
    leadZ: number;
    /** 加在 followTargetY + leadY 之上的注视高度抬高量（米）。 */
    venueLook: number;
    venue: VenueEnterMode;
}

/** 0..1 的 smoothstep：两端速度为 0，配合按秒累加的 elapsed 得到帧率无关的过渡。 */
export function smoothStep01(t: number): number {
    const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
    return x * x * (3 - 2 * x);
}

export function createFollowBlendState(): FollowBlendState {
    return {
        venueFramed: { framed: false },
        leadX: 0,
        leadY: 0,
        leadZ: 0,
        refLeadX: 0,
        refLeadY: 0,
        refLeadZ: 0,
        leadReleased: false,
        leadReleasing: false,
        leadFromX: 0,
        leadFromY: 0,
        leadFromZ: 0,
        leadElapsed: 0,
        venueLook: 0,
        venueFrom: 0,
        venueElapsed: 0,
        venueReleasing: false,
        hasPrev: false,
        prevPhase: null,
        prevInsideVenue: false,
    };
}

/** 退出跟随模式（enabled=false）时清空，重新进入时第一帧会按 ref / 出生点重新对齐。 */
export function resetFollowBlendState(state: FollowBlendState): void {
    state.venueFramed.framed = false;
    state.leadX = state.leadY = state.leadZ = 0;
    state.refLeadX = state.refLeadY = state.refLeadZ = 0;
    state.leadReleased = false;
    state.leadReleasing = false;
    state.leadFromX = state.leadFromY = state.leadFromZ = 0;
    state.leadElapsed = 0;
    state.venueLook = 0;
    state.venueFrom = 0;
    state.venueElapsed = 0;
    state.venueReleasing = false;
    state.hasPrev = false;
    state.prevPhase = null;
    state.prevInsideVenue = false;
}

/**
 * 轨道出口等外部硬切：本帧调用方已经用 setLookAt(..., false) + update(0) 把相机放好，
 * 这里只同步内部状态——lead 立刻清零、不再过渡、下一帧的宴会取景按「立刻到位」处理。
 */
export function hardResetFollowBlend(state: FollowBlendState, openingLead: LeadOffset): void {
    state.leadX = state.leadY = state.leadZ = 0;
    state.refLeadX = openingLead.x;
    state.refLeadY = openingLead.y;
    state.refLeadZ = openingLead.z;
    state.leadReleased = true;
    state.leadReleasing = false;
    state.leadFromX = state.leadFromY = state.leadFromZ = 0;
    state.leadElapsed = 0;
    if (!state.venueFramed.framed) {
        state.venueLook = 0;
        state.venueReleasing = false;
        state.venueElapsed = 0;
    }
    state.hasPrev = false;
    state.prevPhase = null;
    state.prevInsideVenue = false;
}

export function stepFollowBlend(state: FollowBlendState, input: FollowBlendInput): FollowBlendPlan {
    const dt = Number.isFinite(input.dt) && input.dt > 0 ? input.dt : 0;
    const ref = input.openingLead;

    // 1) 外部改写 openingLead（resetCamera 装填开场构图 / 手动旋转清零）→ 立即对齐，不做二次过渡。
    //    本帧先原样采用新构图，不在同一帧立刻开始释放（下一帧若已离开出生点再平滑归零）。
    let refChanged = false;
    if (ref.x !== state.refLeadX || ref.y !== state.refLeadY || ref.z !== state.refLeadZ) {
        refChanged = true;
        state.refLeadX = ref.x;
        state.refLeadY = ref.y;
        state.refLeadZ = ref.z;
        state.leadX = ref.x;
        state.leadY = ref.y;
        state.leadZ = ref.z;
        state.leadReleased = false;
        state.leadReleasing = false;
        state.leadElapsed = 0;
    }

    // 2) 开场偏构图释放：传送直接归零；正常走动 / 离地按固定秒数平滑过渡到 0。
    if (input.teleport) {
        state.leadX = state.leadY = state.leadZ = 0;
        state.leadReleased = true;
        state.leadReleasing = false;
        state.leadElapsed = 0;
    } else if (!refChanged && !state.leadReleased && (input.airborne || input.x !== SPAWN_X || input.z !== SPAWN_Z)) {
        state.leadReleased = true;
        state.leadFromX = state.leadX;
        state.leadFromY = state.leadY;
        state.leadFromZ = state.leadZ;
        state.leadElapsed = 0;
        state.leadReleasing = state.leadFromX !== 0 || state.leadFromY !== 0 || state.leadFromZ !== 0;
    }
    if (state.leadReleasing) {
        state.leadElapsed += dt;
        const t = state.leadElapsed / OPENING_LEAD_RELEASE_SECONDS;
        if (t >= 1) {
            state.leadX = state.leadY = state.leadZ = 0;
            state.leadReleasing = false;
        } else {
            const keep = 1 - smoothStep01(t);
            state.leadX = state.leadFromX * keep;
            state.leadY = state.leadFromY * keep;
            state.leadZ = state.leadFromZ * keep;
        }
    }

    // 3) 宴会取景触发（原 venueFrameStep 状态机原样复用）。
    const phaseChanged = state.prevPhase !== null && state.prevPhase !== input.phase;
    const entered = venueFrameStep(state.venueFramed, input.phase, input.standDx, input.standDz, input.freezeLook);
    let venue: VenueEnterMode = 'none';
    if (entered) {
        // 只有「真的从外面走进来」才平滑取景；出生 / 切阶段 / 传送 / 原本就站在台前
        // （含全屏界面关闭后）一律立即到位，避免加载存档或切阶段时还从旧机位缓慢飞过去。
        const snap = input.teleport || !state.hasPrev || phaseChanged || state.prevInsideVenue;
        venue = snap ? 'snap' : 'glide';
        state.leadX = state.leadY = state.leadZ = 0;
        state.leadReleased = true;
        state.leadReleasing = false;
        state.leadElapsed = 0;
        state.venueLook = VENUE_LOOK_EXTRA;
        state.venueReleasing = false;
        state.venueElapsed = 0;
    }

    // 4) 取景保持期间注视高度固定 1.12 m；离场（走远 / 非宴会阶段）按秒从 0.12 m 回落到 0。
    if (state.venueFramed.framed) {
        state.venueLook = VENUE_LOOK_EXTRA;
        state.venueReleasing = false;
        state.venueElapsed = 0;
    } else if (input.teleport || state.venueLook <= 0) {
        state.venueLook = 0;
        state.venueReleasing = false;
        state.venueElapsed = 0;
    } else {
        if (!state.venueReleasing) {
            state.venueReleasing = true;
            state.venueFrom = state.venueLook;
            state.venueElapsed = 0;
        }
        state.venueElapsed += dt;
        const t = state.venueElapsed / VENUE_LOOK_RELEASE_SECONDS;
        if (t >= 1) {
            state.venueLook = 0;
            state.venueReleasing = false;
        } else {
            state.venueLook = state.venueFrom * (1 - smoothStep01(t));
        }
    }

    // 5) 记录本帧采样，供下一帧判断「走进来」还是「本来就在台前」。
    state.hasPrev = true;
    state.prevPhase = input.phase;
    state.prevInsideVenue = input.standDx * input.standDx + input.standDz * input.standDz
        <= VENUE_ENTER_RADIUS * VENUE_ENTER_RADIUS;

    return {
        leadX: state.leadX,
        leadY: state.leadY,
        leadZ: state.leadZ,
        venueLook: state.venueLook,
        venue,
    };
}
