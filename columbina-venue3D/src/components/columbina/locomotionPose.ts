import type { Locomotion } from '../../core/world/locomotion';
import type { ThreeMmdModel } from '@yohawing/three-mmd-loader';

type Bone = ThreeMmdModel['mesh']['skeleton']['bones'][number];
const RAD = Math.PI / 180;
function smooth(t: number) {
    const x = Math.min(1, Math.max(0, t));
    return x * x * (3 - 2 * x);
}

/** 用 PMX 原始骨名绑定一次。只接管主链和滑翔手指，不碰头发、裙摆或 IK 目标。
 *  VMD 已在本帧重写骨姿，在次级物理读父骨前做局部 slerp，绝不叠加上帧旋转。 */
export function bindLocomotionPose(bones: Bone[]) {
    const byName = new Map<string, Bone>();
    for (const b of bones) byName.set(b.userData.mmdBoneName ?? b.name, b);
    const euler = bones[0]?.rotation.clone();
    const target = bones[0]?.quaternion.clone();
    const bind = (...names: string[]) => {
        const group = names.map(n => byName.get(n)).filter((b): b is Bone => b !== undefined);
        return (weight: number, x: number, y = 0, z = 0) => {
            if (!group.length) return;
            target.setFromEuler(euler.set(x * RAD, y * RAD, z * RAD, 'XYZ'));
            for (const b of group) {
                b.quaternion.slerp(target, weight);
                b.updateMatrix();
            }
        };
    };
    const torso = bind('上半身', '上半身1', '上半身2', '上半身２');
    const gaze = bind('首', '頭');
    const hips = bind('下半身');
    const sides = ['左', '右'].map((side, index) => ({
        sign: index === 0 ? 1 : -1,
        arm: bind(side + '腕'), elbow: bind(side + 'ひじ'), wrist: bind(side + '手首'),
        fingers: bind(...['人指', '中指', '薬指', '小指'].flatMap(f => ['１', '２', '３'].map(i => side + f + i))),
        // 普通骨驱动裙子，D 链驱动腿部蒙皮；必须使用同一套目标角。
        thigh: bind(side + '足', side + '足D'), knee: bind(side + 'ひざ', side + 'ひざD'),
        foot: bind(side + '足首', side + '足首D'),
    }));

    return (s: Locomotion): void => {
        // 接地先由右脚承重，再屈膝卸力、放下左脚。恢复的底姿是本帧实际的站姿或步态。
        if (s.landingTime >= 0) {
            const t = s.landingTime, w = 1 - smooth((t - .10) / .34);
            const sink = smooth(t / .09) * (1 - smooth((t - .09) / .20));
            const trail = 1 - smooth(t / .26);
            torso(w, (5 + 12 * trail + 8 * sink) / 3);
            gaze(w, -3 - 5 * trail);
            hips(w, 0);
            for (const limb of sides) {
                const lag = limb.sign > 0 ? trail : 0;
                limb.thigh(w, -4 - 12 * sink + 9 * lag, 0, limb.sign * 2);
                limb.knee(w, 8 + 26 * sink + 26 * lag);
                limb.foot(w, -5 - 13 * sink - 6 * lag);
                limb.arm(w, 4, limb.sign * 7, limb.sign * (17 * trail - 15));
                limb.elbow(w, -6, -limb.sign * 9);
            }
            return;
        }
        const total = s.airWeight + s.swimWeight;
        if (!total) return;
        const weight = Math.min(1, total);
        const swim = s.swimWeight / total;
        // 参考 2：收翼时先放下支撑腿，双手仍在身体两侧，不重复起跳的抬膝。
        const air = 1 - swim;
        const glide = air * smooth(s.glideWeight);
        const fall = (air - glide) * smooth(s.glideTime / .15);
        const jump = air - glide - fall;
        // 干地的 waterY=0 是占位值，山谷地面可能比它低几米。
        const surface = s.depth > 0 ? Math.max(s.groundY, s.waterY) : s.groundY;
        const reachDown = s.mode === 'glide' ? 1 - smooth((s.y - surface - .04) / .24) : 0;
        const swell = Math.sin(s.glideTime * 3.2);
        const push = s.effort * swim;
        // 手臂仍是蛙泳（两侧共用同一时钟：外划 → 抱水换气 → 滑行）；
        // 腿改成自由泳上下交替打腿（左右反相、膝踝略滞后），不再收腿外蹬。
        // 停止前进时缩成轻缓拨水，不重置水中相位。
        const phase = s.stroke / (2 * Math.PI);
        const open = smooth(phase / .21) - smooth((phase - .21) / .20);
        const pull = smooth((phase - .18) / .20) - smooth((phase - .38) / .22);
        const tuck = smooth((phase - .30) / .18) - smooth((phase - .48) / .21);
        const breath = smooth((phase - .08) / .26) - smooth((phase - .34) / .28);
        const tread = swim - push, wave = Math.sin(s.stroke);
        const pitch = 16 * tread + (62 - 15 * breath) * push;
        const lean = 7 * jump + (49 + 2 * swell - 28 * reachDown) * glide + 9 * fall + pitch;
        torso(weight, lean / 3);
        gaze(weight, -0.43 * lean - 4 * breath * push);
        hips(weight, 5 * tread + (22 - 4 * tuck) * push + 8 * glide);
        for (const limb of sides) {
            const side = limb.sign;
            // PMX 上臂绑定位向下约 42°，先还原为横向，再绕 Y 前伸；内划主要由肘部回收。
            // 按局部 +Z 前进：滑翔双手顺翼根向两侧打开；临地手臂下垂准备收拢。
            limb.arm(weight, 10 * jump - 29 * glide - pitch + (20 + 28 * open + 32 * pull) * push,
                -side * (-8 * glide + (15 + 6 * wave) * tread + (94 - 66 * open - 68 * pull) * push),
                side * ((34 + 2 * swell - 25 * reachDown) * glide + 22 * fall - 11 * jump
                    + (14 + 6 * wave) * tread + (42 - 8 * open - 26 * pull) * push));
            limb.elbow(weight, -11 * jump + 5 * glide - 14 * tread,
                -side * (8 * jump + 7 * glide + 21 * tread + (6 + 5 * open + 118 * pull) * push),
                side * (-4 * glide - 9 * tread - 14 * pull * push));
            limb.wrist(weight, -4 * swim, 0, -side * (4 * glide + 3 * jump + 8 * swim));
            if (glide) limb.fingers(weight * glide, 0, 0, -side * 7);
            const bent = side > 0;
            // 自由泳打腿：左右反相的高频小幅度摆动，小腿/脚掌比大腿略滞后。
            const flutter = Math.sin(s.stroke * 2) * side;
            const ankleWave = Math.sin(s.stroke * 2 - .8) * side;
            limb.thigh(weight, (-13 - side * 16) * jump + ((bent ? 9 : 14) - 14 * reachDown) * glide + (bent ? -5 : 3) * fall
                + (8 - 4 * wave) * tread + (-3 + 15 * flutter) * push, 0, side * (3 + 4 * tread));
            limb.knee(weight, (32 + side * 14) * jump + ((bent ? 48 - 16 * reachDown : 10) + 3 * swell) * glide + (bent ? 32 : 10) * fall
                + (25 + 7 * wave) * tread + (6 + 26 * Math.max(0, flutter)) * push,0,0);
            // 局部 +Z 是脚尖方向，绕 X 正转指向 -Y。踩水也保持跖屈。
            limb.foot(weight, -16 * air + (bent ? -6 : 22) * glide
                + 47 * tread + (58 + 5 * ankleWave) * push, 0);
        }
    };
}
