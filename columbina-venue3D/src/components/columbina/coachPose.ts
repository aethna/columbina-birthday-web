import type { ThreeMmdModel } from '@yohawing/three-mmd-loader';

type Bone = ThreeMmdModel['mesh']['skeleton']['bones'][number];
const RAD = Math.PI / 180;

/** 少女 PMX 的低座姿势。角色面朝局部 +Z；身高 1.62 m 时角色根在座面下 0.806 m。
 * 在本帧 VMD、足锁与次级姿势之后调用。离座时不再调用，下一帧由 VMD 还原。 */
export function bindCoachPose(bones: Bone[]) {
    const byName = new Map(bones.map(b => [b.userData.mmdBoneName ?? b.name, b]));
    const targets: Array<() => void> = [];
    function pose(name: string, x = 0, y = 0, z = 0) {
        const b = byName.get(name);
        if (!b) return;
        const q = b.quaternion.clone().setFromEuler(b.rotation.clone().set(x * RAD, y * RAD, z * RAD, 'XYZ'));
        targets.push(() => { b.quaternion.copy(q); b.updateMatrix(); });
        return q;
    }
    // 绑定时可能已经播放过 VMD，不能把某一步的上下起伏当作静止高度。
    for (const name of ['全ての親', 'センター', 'グルーブ', '腰']) {
        const b = byName.get(name);
        const rest = b?.userData.mmdRestPosition;
        const parent = b?.parent?.userData.mmdRestPosition ?? [0, 0, 0];
        if (b && rest) {
            const p = b.position.clone().set(rest[0] - parent[0], rest[1] - parent[1], parent[2] - rest[2]);
            targets.push(() => b.position.copy(p));
        }
        pose(name);
    }
    pose('下半身');
    pose('上半身', 4);
    pose('上半身1', 3);
    pose('上半身2', 2);
    pose('首', -3);
    pose('頭', -3);
    for (const side of ['左', '右']) {
        const sign = side === '左' ? 1 : -1;
        pose('腰キャンセル' + side);
        // 座面仅高出地毯 0.328 m，膝要略高于髋，不能按等高的直角坐姿摆腿。
        for (const suffix of ['', 'D']) {
            pose(side + '足' + suffix, -105.5);
            pose(side + 'ひざ' + suffix, 105.5);
            pose(side + '足首' + suffix);
        }
        pose(side + '足先EX');
        for (const part of ['肩P', '肩', '肩C', '腕捩', '手捩']) pose(side + part);
        const arm = pose(side + '腕', -25, 0, -30 * sign);
        const elbow = pose(side + 'ひじ', -94, 0, -65 * sign);
        // 前臂向前、略向内合，角度以胸口为基准，扣掉上臂的旋转。
        if (arm && elbow) elbow.premultiply(arm.clone().invert());
        pose(side + '手首', 7);
    }

    // 站姿次级解算器没有座垫/靠背碰撞体。仅坐下时让裙前片顺大腿铺开，
    // 长发、后摆和束带在座面上折回。以 PMX 的静止坐标算一次，不能逐帧累加。
    const unit = 0.07896429; // 1.62 m / 少女 PMX 的绑定高度
    function restPoint(b: Bone) {
        const [x, y, z] = b.userData.mmdRestPosition;
        return b.position.clone().set(x, y, -z).multiplyScalar(unit);
    }
    const draped = new Map<Bone, Bone['position']>();
    for (const b of bones) {
        const name = b.userData.mmdBoneName ?? b.name;
        const part = /^([左右]?)(F2?|pf|Q|x|qd|pj)_(\d+)_(\d+)$/.exec(name);
        if (!part || !b.userData.mmdRestPosition) continue;
        const [, side, kind, row, col] = part;
        const p = restPoint(b);
        const sign = side === '左' || (!side && p.x > 0) ? 1 : -1;
        const fold = Math.max(0, 0.965 - p.y);
        if (kind === 'x') {
            // 袖口随前臂向前翻，避免整幅大袖垂进座垫。
            const d = Math.max(0, Number(row) - 2);
            p.z += d * 0.024;
            p.y += d * 0.016;
        } else if (kind === 'Q') {
            const lane = Math.min(Number(col), 13 - Number(col));
            const t = Number(row) / 8;
            const front = [1, 1, 0.88, 0.48, 0.10, 0, 0][lane];
            p.z += t * (0.26 * front - 0.04 * (1 - front));
            p.y += t * (0.285 * front + 0.089 * (1 - front));
        } else {
            // 逐渐收紧纵向间距；为末节骨以外的发梢、带尖留出约 7 cm 蒙皮余量。
            p.y += fold - fold / (1 + fold / 0.088);
            if (kind === 'pj') {
                const t = Math.max(0, 1.04 - p.y);
                p.z += t * 1.5;
                p.y += t * 0.75;
            } else if (kind === 'qd') {
                p.z += fold * 0.46;
            } else {
                p.z += fold * (kind === 'pf' ? 0.72 : 0.55);
                p.x += sign * fold * (kind === 'pf' ? 0.14 : 0.24);
            }
        }
        draped.set(b, p);
    }
    for (const [b, p] of draped) {
        const parent = b.parent as Bone;
        const local = p.clone().sub(draped.get(parent) ?? restPoint(parent)).divideScalar(unit);
        targets.push(() => { b.position.copy(local); b.quaternion.identity(); b.updateMatrix(); });
    }
    return () => { for (const apply of targets) apply(); };
}
