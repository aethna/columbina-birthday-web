import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ThreeMmdLoader } from '@yohawing/three-mmd-loader';
import { Box3, Group, Vector3 } from 'three';
import { bindCoachPose } from '../src/components/columbina/coachPose.ts';

const loader = new ThreeMmdLoader();
const m = await loader.loadModel(readFileSync(new URL('../public/columbina/少女.pmx', import.meta.url)));
const walk = await loader.loadAnimation(readFileSync(new URL('../public/columbina/g5/walk_loop.vmd', import.meta.url)));
const box = new Box3().setFromObject(m.root);
const scale = 1.62 / (box.max.y - box.min.y);
m.root.scale.setScalar(scale);
m.root.position.y = -box.min.y * scale;
const player = new Group();
player.add(m.root);
const bones = m.mesh.skeleton.bones;
const world = name => bones.find(b => b.userData.mmdBoneName === name).getWorldPosition(new Vector3());
m.setAnimation(walk.animation);

test('真实 PMX：低座双膝朝 +Z，髋部稳定，脚跟落地，取消坐姿后恢复原步态', () => {
    const seat = (1.670 - 1.436) * 1.4;
    const frame = t => { m.update(t); player.updateMatrixWorld(true); };
    frame(0.2);
    const joints = ['腰', '頭', '右手首', '左足首D', '右ひざD', '右F_18_1', 'Q_7_1', 'pf_7_5', '左x_9_1'];
    const standing = joints.map(world);
    const apply = bindCoachPose(bones);
    player.position.y = seat - 0.806;
    let hip;
    for (let i = 0; i < 32; ++i) {
        frame(i / 30);
        apply();
        player.updateMatrixWorld(true);
        for (const side of ['左', '右']) {
            const thigh = world(side + '足D'), knee = world(side + 'ひざD'), ankle = world(side + '足首D');
            assert.ok(knee.z - thigh.z > 0.34, `大腿前伸 ${knee.z - thigh.z} m`);
            assert.ok(knee.y - ankle.y > 0.35 && ankle.y > 0.08 && ankle.y < 0.13, `踝高 ${ankle.y} m`);
            assert.ok(thigh.y - seat > 0.045 && thigh.y - seat < 0.125, `髋高 ${thigh.y - seat} m`);
            assert.ok(world(side + '手首').z > 0.14, '双手向前放在膝上');
            for (const joint of ['足', 'ひざ', '足首']) assert.ok(world(side + joint).distanceTo(world(side + joint + 'D')) < 1e-5);
        }
        hip ??= world('左足D');
        assert.ok(hip.distanceTo(world('左足D')) < 0.0001, '停住后仍有步态根骨抖动');
    }
    // 脚踝位置不等于鞋底高，另量左右鞋实际蒙皮。
    m.mesh.skeleton.update();
    const g = m.mesh.geometry, shoe = g.groups[m.mesh.material.findIndex(m => m.name === '鞋')];
    const low = [Infinity, Infinity], v = new Vector3();
    for (let j = shoe.start; j < shoe.start + shoe.count; ++j) {
        const i = g.index.getX(j);
        m.mesh.applyBoneTransform(i, v.fromBufferAttribute(g.attributes.position, i)).applyMatrix4(m.mesh.matrixWorld);
        const s = v.x > 0 ? 0 : 1;
        low[s] = Math.min(low[s], v.y);
    }
    assert.ok(low.every(y => Math.abs(y) < 0.01), `左右鞋底高度 ${low} m`);
    player.position.y = 0;
    frame(0.2);
    for (const [i, name] of joints.entries()) {
        assert.ok(world(name).distanceTo(standing[i]) < 0.0001, `${name} 未还原`);
    }
});

test('实模坐姿：长发、披风、束带不穿出靠背或座垫，前裙铺在腿上', () => {
    const apply = bindCoachPose(bones);
    player.position.set(0, -0.806, 0.04);
    m.update(0.25);
    apply();
    player.updateMatrixWorld(true);
    m.mesh.skeleton.update();
    const g = m.mesh.geometry, v = new Vector3();
    const penetration = [];
    for (const [k, mat] of m.mesh.material.entries()) {
        if (!['髮', '披风', '带', '裙', '披肩', '袖'].includes(mat.name)) continue;
        const subset = g.groups[k];
        const indices = new Set(g.index.array.subarray(subset.start, subset.start + subset.count));
        let n = 0;
        for (const i of indices) {
            m.mesh.applyBoneTransform(i, v.fromBufferAttribute(g.attributes.position, i)).applyMatrix4(m.mesh.matrixWorld);
            if (v.z < -0.35 || (v.z < 0.30 && v.y < -0.015)) n++;
        }
        if (n) penetration.push([mat.name, n]);
    }
    assert.deepEqual(penetration, []);
    assert.ok(world('Q_7_1').z > 0.25 && world('Q_7_1').y > 0.18, '裙子前片应沿大腿向前铺开');
    player.position.set(0, 0, 0);
});
