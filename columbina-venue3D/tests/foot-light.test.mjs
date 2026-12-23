import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ThreeMmdLoader } from '@yohawing/three-mmd-loader';
import { AdditiveBlending, Box3, Group, ImageLoader, Quaternion, Scene, SRGBColorSpace, Vector3 } from 'three';
import { createLocomotion, stepLocomotion } from '../src/core/world/locomotion.ts';
import { bindLocomotionPose } from '../src/components/columbina/locomotionPose.ts';
import { createFootLight } from '../src/components/columbina/footLight.ts';

const asset = name => readFileSync(new URL(`../public/${name}`, import.meta.url));
const loader = new ThreeMmdLoader();
const m = await loader.loadModel(asset('columbina/少女.pmx'));
const clips = new Map();
for (const name of ['walk', 'dash']) {
    clips.set(name, (await loader.loadAnimation(asset(`columbina/g5/${name}_loop.vmd`))).animation);
}
const box = new Box3().setFromObject(m.root);
const scale = 1.62 / (box.max.y - box.min.y);
m.root.scale.setScalar(scale);
m.root.position.y = -box.min.y * scale;
const bones = m.mesh.skeleton.bones;
const bone = name => bones.find(b => b.userData.mmdBoneName === name);
const toe = side => bone(side + '足先EX').getWorldPosition(new Vector3());
const applyPose = bindLocomotionPose(bones);
const ik = { ik: false, morphOverrides: { indices: new Int32Array([0]), weights: new Float32Array([0]) } };
const ground = (x, z) => 1.2 + x * 0.21 - z * 0.12;

// 仅替换浏览器的图片解码；其余均为真实模型、贴图 URL、场景节点与运动状态机。
function setup(t, clip = 'walk') {
    let finish;
    t.mock.method(ImageLoader.prototype, 'load', (url, ready) => { finish = () => ready({ src: url }); });
    const scene = new Scene(), player = new Group();
    player.add(m.root);
    scene.add(player);
    player.rotation.y = 1.27;
    player.position.set(13, 0, -21);
    m.setAnimation(clips.get(clip));
    const light = createFootLight(scene, bones, 1.62, ground);
    t.after(() => { light.dispose(); player.remove(m.root); });
    const s = createLocomotion();
    const pose = phase => {
        m.update(phase * (clip === 'walk' ? 70 : 65) / 30, ik);
        // 与游戏默认站距一致。变形链驱动鞋子，普通链不是唯一坐标源。
        for (const side of ['左', '右']) for (const suffix of ['足', '足D']) {
            const b = bone(side + suffix);
            b.quaternion.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (side === '左' ? 1 : -1) * Math.PI / 60));
            b.updateMatrix();
        }
        applyPose(s);
    };
    const tick = (phase, moving = 2, dt = 1 / 60, blocked = false) => light.update(s, dt, phase, moving, blocked);
    return { scene, player, light, root: light.root, s, pose, finish, tick };
}

for (const clip of ['walk', 'dash']) {
    test(`真实 PMX + ${clip}：跨回绕左右各触发一次，追踪低脚而非角色中心，贴合坡面`, t => {
        const { player, root, s, pose, finish, tick } = setup(t, clip);
        finish();
        const hits = [];
        // 从一个周期的中段起步，第二步跨过播放器回绕；不要求恰好踩中某一帧。
        const n = clip === 'walk' ? 113 : 53;
        for (let i = 0; i < n; ++i) {
            const phase = (0.68 + i / n) % 1;
            const dt = (clip === 'walk' ? 2.92 : 1.45) / n;
            player.translateZ(2 * dt);
            s.speed = 2;
            s.groundY = ground(player.position.x, player.position.z);
            player.position.y = s.groundY + 0.06 + 0.05 * (1 - Math.cos(phase * 4 * Math.PI));
            pose(phase);
            const old = root.visible;
            tick(phase, 2, dt);
            if (!root.visible || old) continue;
            const side = hits.length ? '右' : '左';
            const foot = toe(side);
            assert.ok(foot.y - s.groundY < 0.16, `相位 ${phase} 的${side}脚仍在半空`);
            const p = root.getWorldPosition(new Vector3());
            assert.ok(Math.hypot(p.x - foot.x, p.z - foot.z) < 0.001, '光圈没有踩在实际脚尖上');
            const gap = p.y - ground(p.x, p.z);
            assert.ok(gap > 0 && gap < 0.11, `距地 ${gap} m`);
            const normal = root.getWorldDirection(new Vector3());
            assert.ok(normal.dot(new Vector3(-0.21, 1, 0.12).normalize()) > 0.999, '没有顺应坡度');
            hits.push(side);
        }
        assert.deepEqual(hits, ['左', '右']);
    });
}

test('低帧率：恰好采到落脚边沿或一步跨过回绕时不丢圈，涉浅水贴水面', t => {
    const { root, pose, finish, tick, s } = setup(t);
    finish();
    Object.assign(s, { mode: 'wade', waterY: 8, speed: 2 });
    for (const phases of [[0.42, 0.445, 0.451], [0.94, 0.002, 0.01]]) {
        tick(phases[0], 2, 1 / 10, true);
        for (const ph of phases) { pose(ph); tick(ph, 2, 1 / 10); }
        assert.ok(root.visible, `漏掉 ${phases} 的落脚`);
        assert.ok(root.position.y > 8 && root.position.y < 8.05);
    }
});

test('光圈随时间渐亮、向外扩散、渐隐；转身和抬脚不拖动旧光圈，冻结不推进', t => {
    const { player, root, pose, finish, tick, s } = setup(t);
    finish();
    s.speed = 2;
    pose(0.46);
    tick(0.42);
    tick(0.46);
    assert.ok(root.visible);
    const origin = root.getWorldPosition(new Vector3());
    assert.ok(s.footprint?.strength > 0 && s.footprint.x === origin.x && s.footprint.z === origin.z, '草应向落点让开');
    const start = root.material.opacity, width = root.scale.x;
    player.rotation.y = -2;
    player.position.x += 1;
    pose(0.55);
    for (let i = 0; i < 5; ++i) tick(0.55, 0);
    const peak = root.material.opacity;
    assert.ok(peak > start && start > 0 && peak <= 1);
    assert.ok(root.scale.x > width);
    tick(0.55, 0, 0);
    assert.equal(root.material.opacity, peak);
    for (let i = 0; i < 11; ++i) tick(0.55, 0);
    assert.ok(root.getWorldPosition(new Vector3()).distanceTo(origin) < 1e-6);
    assert.equal(s.footprint.x, origin.x);
    assert.equal(s.footprint.z, origin.z);
    assert.ok(root.material.opacity > 0 && root.material.opacity < peak);
    for (let i = 0; i < 20; ++i) tick(0.55, 0);
    assert.equal(root.visible, false);
    assert.equal(s.footprint.strength, 0, '消散后草叶应复原');
});

for (const glide of [false, true]) {
    test(`${glide ? '滑翔' : '原地跳'}：空中不踏地，落地即使无水平速度也只有一圈，邻接步态事件不重复`, t => {
        const { root, s, pose, finish, tick, player } = setup(t);
        finish();
        const y = ground(player.position.x, player.position.z);
        let land = -1, wasAir = false, sawGlide = false;
        const peaks = [];
        for (let i = 0; i < 210; i++) {
            const speed = land >= 0 ? 2 : 0;
            stepLocomotion(s, { dt: 1 / 60, groundY: y, walkY: y, depth: 0, waterY: 0, speed,
                pressed: i === 1 || (glide && i === 10), held: glide && i > 0, teleport: false });
            player.position.y = s.y;
            if (s.mode === 'glide') sawGlide = true;
            if (wasAir && s.contact) land = i;
            const phase = land === -1 ? (i % 60) / 60 : 0.437 + 0.006 * (i - land);
            pose(phase);
            tick(phase, speed);
            if (land < 0) assert.equal(root.visible, false);
            else peaks.push(root.visible ? root.material.opacity : 0);
            wasAir = !s.contact;
        }
        assert.equal(sawGlide, glide);
        assert.ok(land >= 1 && peaks[0] > 0, '离地到触地的边沿丢了');
        // 落地后 2 帧即过本脚相位，不应重复；约 85 帧后换另一只脚，不能吞掉新的一步。
        const maxima = peaks.flatMap((v, i) => v >= (peaks[i - 1] ?? 0) && v > peaks[i + 1] ? [i] : []);
        assert.equal(maxima.length, 2);
        assert.ok(maxima[0] < 10 && maxima[1] >= 85 && maxima[1] < 100, `落地后峰值帧：${maxima}`);
        assert.ok(peaks[2] > peaks[1], '恢复走路时光圈被重置');
        assert.equal(peaks.at(-1), 0);
    });
}

test('站立慢漂、游泳、入水、传送、车厢内行走都不产生落脚圈，也不在退出时补发', t => {
    const { root, pose, finish, tick, s } = setup(t);
    finish();
    pose(0.46);
    for (const mode of ['idle', 'swim', 'teleport', 'ride']) {
        Object.assign(s, createLocomotion(), { speed: 2, mode: 'glide', contact: false });
        if (mode !== 'idle') tick(0.4);
        for (let i = 0; i < 80; ++i) {
            Object.assign(s, createLocomotion(), { speed: mode === 'idle' ? 0 : 2,
                mode: mode === 'swim' ? 'swim' : 'ground', teleport: mode === 'teleport' });
            tick((0.42 + i / 80) % 1, s.speed, 1 / 60, mode === 'ride');
            assert.equal(root.visible, false, mode);
        }
        Object.assign(s, createLocomotion());
        tick(0.47, 0);
        assert.equal(root.visible, false, mode + ' 退出后补发');
    }
    s.speed = 2;
    tick(0.89);
    tick(0.96);
    assert.ok(root.visible);
    s.pendingTeleport = true;
    tick(0.97);
    assert.equal(root.visible, false, '传送时旧落点没有清除');
});

test('使用用户的黑底原图，不加载白板，不写深度，不额外创建灯具，销毁后不再显示', t => {
    const { scene, player, root, pose, light, finish, tick, s } = setup(t);
    pose(0.46);
    s.speed = 2;
    tick(0.42);
    tick(0.46);
    assert.equal(root.visible, false);
    finish();
    const mat = root.material;
    assert.equal(mat.map.colorSpace, SRGBColorSpace);
    assert.equal(mat.blending, AdditiveBlending);
    assert.ok(mat.transparent && mat.depthTest && !mat.depthWrite);
    assert.equal(createHash('sha256').update(asset(mat.map.image.src.slice(1))).digest('hex'),
        'f0b79e37f85a391c0e160cce805036222ab8c8b10614788ba54d19bcd25358ed');
    scene.traverse(o => assert.ok(!o.isLight));
    const disposed = [];
    for (const part of [mat, mat.map, root.geometry]) part.addEventListener('dispose', () => disposed.push(part));
    light.dispose();
    assert.equal(new Set(disposed).size, 3);
    assert.deepEqual(scene.children, [player]);
});
