/** 高度均为世界米，速度为 m/s。每个角色持有一份；不在 React/store 逐帧派发。 */
export type MotionMode = 'ground' | 'wade' | 'swim' | 'jump' | 'fall' | 'glide';

export function createLocomotion() {
    return {
        mode: 'ground' as MotionMode, y: 0, vy: 0, groundY: 0, depth: 0, waterY: 0, speed: 0,
        contact: true, canInteract: true, swimWeight: 0, airWeight: 0, glideWeight: 0,
        glideTime: 0, landingTime: -1, glideOn: false,
        footprint: { x: 0, z: 0, strength: 0 },
        effort: 0, stroke: 0, teleport: false, pendingTeleport: false,
    };
}
export type Locomotion = ReturnType<typeof createLocomotion>;

interface MotionFrame {
    dt: number;
    groundY: number;
    /** 原有站立/步态起伏、浅水沉降的和。只在脚下有支撑时使用。 */
    walkY: number;
    waterY: number;
    depth: number;
    speed: number;
    pressed: boolean;
    held: boolean;
    teleport: boolean;
}

const JUMP_SPEED = 5.1;
const GRAVITY = 12.8;
const GLIDE_SINK = 0.92;
const SWIM_ENTER = 0.95, SWIM_EXIT = 0.7;
const FLOAT_DEPTH = 1.02;

function blend(current: number, target: number, dt: number): number {
    const next = target + (current - target) * Math.exp(-11 * dt);
    return Math.abs(next - target) < 0.001 ? target : next;
}

/** 水底不参与空中的位置积分；只在下降时接水，迎面上坡仍然可以截住跳跃。 */
export function stepLocomotion(s: Locomotion, f: MotionFrame): void {
    const dt = Math.min(Math.max(f.dt, 0), 0.1);
    s.teleport = f.teleport;
    s.pendingTeleport = false;
    s.speed = f.teleport ? 0 : f.speed;
    s.groundY = f.groundY;
    s.depth = f.depth;
    s.waterY = f.waterY;
    const deep = f.depth >= (s.mode === 'swim' && !f.teleport ? SWIM_EXIT : SWIM_ENTER);
    let airborne = !s.contact && !f.teleport;
    let sailDt = 0;
    let jumped = false;
    if (!f.teleport && !airborne && !deep && f.pressed) {
        airborne = true;
        jumped = true;
        s.vy = JUMP_SPEED;
        s.y = Math.max(f.groundY, f.walkY);
    }
    // 风之翼：按一下跳起；空中再按一下空格展开/收起，滑翔姿态自己维持，不必一直按住。
    // 起跳同一帧的那次按键只负责起跳，不切换风之翼；落地前可反复切换。
    if (f.teleport) {
        s.glideOn = false;
    } else if (airborne && f.pressed && !jumped) {
        s.glideOn = !s.glideOn;
    }
    if (airborne) {
        if (s.glideOn) {
            // 滑翔中：不再受重力加速，匀速缓降。
            s.mode = 'glide';
            s.vy = -GLIDE_SINK;
            s.y += dt * s.vy;
            sailDt = dt;
        } else {
            s.y += dt * (s.vy - GRAVITY * dt / 2);
            s.vy -= GRAVITY * dt;
            s.mode = s.vy > 0 ? 'jump' : 'fall';
        }
        if (s.y <= f.groundY || (s.vy <= 0 && s.y <= (deep ? f.waterY : f.walkY))) airborne = false;
    }
    // 空中收翼仍处于本次飞行，不能回到蹬地起跳姿态。着水和短跳不播收翼落地。
    if (f.teleport || airborne || deep) s.landingTime = -1;
    else if (!s.contact && s.glideTime > 0) s.landingTime = 0;
    else if (s.landingTime >= 0) {
        s.landingTime += dt;
        if (s.landingTime >= .44) s.landingTime = -1;
    }
    if (!airborne) {
        s.glideTime = s.glideWeight = 0;
        s.glideOn = false;
    } else if (sailDt > 0) {
        s.glideTime += sailDt;
        s.glideWeight = Math.min(1, s.glideWeight + sailDt / .26);
    } else if (dt > 0) {
        s.glideWeight = Math.max(0, s.glideWeight - dt / .14);
    }
    s.contact = !airborne;
    s.canInteract = !airborne && !deep;
    if (!airborne) {
        s.vy = 0;
        s.mode = deep ? 'swim' : f.depth > 0 ? 'wade' : 'ground';
    }

    const swim = s.mode === 'swim' ? 1 : 0;
    if (f.teleport) {
        s.swimWeight = swim;
        s.airWeight = s.glideWeight = s.effort = s.stroke = 0;
        s.glideOn = false;
    } else {
        s.swimWeight = blend(s.swimWeight, swim, dt);
        s.airWeight = blend(s.airWeight, airborne ? 1 : 0, dt);
        if (s.landingTime >= 0) s.airWeight = 0;
        s.effort = blend(s.effort, swim * Math.min(1, s.speed / 1.3), dt);
        // Aurelia 行进时 4.5 rad/s；停下来时改为轻缓踩水，换速不重置相位。
        if (s.swimWeight > 0) s.stroke = (s.stroke + dt * (2 + 2.5 * s.effort)) % (2 * Math.PI);
    }

    if (s.mode === 'swim') {
        const target = f.waterY - FLOAT_DEPTH + Math.sin(s.stroke) * 0.022;
        // 跳入水中先下沉，再稳定漂浮；坡底比浮深高时双脚不能穿地。
        s.y = Math.max(f.groundY, f.teleport ? target : blend(s.y, target, dt));
    } else if (!airborne) {
        // 爬上浅滩时渐进恢复步态起伏，常规陆地不引入额外阻尼。
        s.y = s.swimWeight ? f.walkY + (f.groundY - f.walkY) * s.swimWeight : f.walkY;
    }
}

/** 镜头锚点跟脚底而非水底；游泳时保留水面上方的视线。 */
export function followTargetY(s: Locomotion | undefined, y: number): number {
    return s?.mode === 'swim' ? Math.max(y + 1, s.waterY + 0.28) : y + 1;
}

/** 直接传送也要使旧交互目标立即失效，不能靠位移阈值猜测短距离换位。 */
export function markTeleport(s: Locomotion | undefined): void {
    if (!s) return;
    s.pendingTeleport = true;
    s.canInteract = false;
}
