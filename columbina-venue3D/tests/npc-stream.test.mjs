import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import { getEventListeners } from 'node:events';

const stream = () => import('../src/components/npc/NpcStream.ts');

test('移动玩家与任务改选会重排剩余加载项，不改角色、相位与站位原索引', async () => {
    const { nextNpcIndex } = await stream();
    const defs = ['far', 'near', 'quest'].map(id => ({ id }));
    const spots = [{ x: 141, z: 0 }, { x: 10, z: -1 }, { x: 135, z: 10 }];
    const pending = new Set([0, 1, 2]);
    assert.equal(nextNpcIndex(pending, defs, spots, { x: 0, z: 0 }, null), 1);
    assert.equal(nextNpcIndex(pending, defs, spots, { x: 0, z: 0 }, 'quest'), 2);
    pending.delete(2);
    assert.equal(nextNpcIndex(pending, defs, spots, { x: 135, z: 0 }, 'quest'), 0);
    assert.deepEqual(spots.map(p => p.x), [141, 10, 135]);
    assert.deepEqual(defs.map(d => d.id), ['far', 'near', 'quest']);
});

test('上一阶段的骨骼、根位移、形变与父对象不会污染下一次姿势烘焙', async () => {
    const { captureRestPose, restoreRestPose } = await stream();
    const root = new THREE.Group(), bone = new THREE.Bone();
    bone.position.set(0, 3, 0);
    const mesh = { skeleton: new THREE.Skeleton([bone]), morphTargetInfluences: [0, 0] };
    const model = { root, mesh, runtime: { reset() { mesh.morphTargetInfluences.fill(1); } } };
    const rest = captureRestPose(model);
    for (let i = 0; i < 2; i++) {
        new THREE.Group().add(root);
        root.scale.setScalar(.079); root.position.y = .8;
        bone.position.set(1, 1, 1); bone.rotateX(.7); bone.scale.setScalar(2);
        mesh.morphTargetInfluences[0] = .8;
        restoreRestPose(model, rest);
        assert.equal(root.parent, null);
        assert.equal(root.position.y, 0);
        assert.equal(root.scale.y, 1);
        assert.deepEqual(mesh.morphTargetInfluences, [0, 0]);
        assert.deepEqual(bone.position.toArray(), [0, 3, 0]);
        assert.deepEqual(bone.quaternion.toArray(), [0, 0, 0, 1]);
        assert.deepEqual(bone.scale.toArray(), [1, 1, 1]);
        assert.equal(bone.matrix.elements[13], 3);
    }
});

test('不重复暖贴，越过上传预算时必须等帧，超大贴图独占批次，不因一张上传失败阻断', async () => {
    const { prepareNpcTextures } = await stream();
    const textures = [1024, 1024, 2048, 1024].map(width => new THREE.Texture({ width, height: width }));
    const prepared = new WeakSet(), uploaded = [];
    let frame = 0;
    const gl = { backend: { isWebGPUBackend: true }, initTexture(tex) {
        uploaded.push([frame, textures.indexOf(tex)]);
        if (tex === textures[1]) throw Error('upload');
    } };
    const options = { budgetBytes: 8 * 1024 * 1024, maxSize: 4096, warm: true, yieldFrame: async () => { frame++; } };
    const signal = new AbortController().signal;
    await prepareNpcTextures(gl, new Set(textures), prepared, signal, options);
    assert.deepEqual(uploaded, [[1, 0], [1, 1], [2, 2], [3, 3]]);
    await prepareNpcTextures(gl, new Set(textures), prepared, signal, options);
    assert.deepEqual(uploaded.slice(4), [[4, 1]]);
});

test('按实际块压缩完整 mip 字节分批上传，不错误沿用未压缩纹理的 RGBA 预算', async () => {
    const { prepareNpcTextures } = await stream();
    const make = () => new THREE.CompressedTexture([8, 4, 2, 1].map(width => ({
        width, height: width, data: new Uint8Array(Math.ceil(width/4) ** 2 * 16),
    })), 8, 8, THREE.RGBA_BPTC_Format);
    const textures = new Set([make(), make(), make()]), uploads = [];
    let tick = 0;
    const gl = { backend: { isWebGPUBackend: true }, initTexture: () => uploads.push(tick) };
    const stats = await prepareNpcTextures(gl, textures, new WeakSet(), new AbortController().signal, {
        budgetBytes: 224, maxSize: 8, warm: true, yieldFrame: async () => { tick++; },
    });
    assert.deepEqual(uploads, [1, 1, 2]);
    assert.equal(stats.bytes, 336);
});

test('上传途中取消，不再触碰余下贴图', async () => {
    const { prepareNpcTextures } = await stream();
    const abort = new AbortController();
    const textures = [0, 1].map(() => new THREE.Texture({ width: 1024, height: 1024 }));
    let count = 0;
    const gl = { backend: { isWebGPUBackend: true }, initTexture: () => { count++; } };
    await prepareNpcTextures(gl, new Set(textures), new WeakSet(), abort.signal, {
        budgetBytes: 8 * 1024 * 1024, maxSize: 4096, warm: true, yieldFrame: async () => abort.abort(),
    });
    assert.equal(count, 0);
});

test('离屏暂停整个骨架子树，镜头转回立即更新；近处、任务和首次预热不节流', async () => {
    const { NpcHolder, updateNpcActivity } = await stream();
    const camera = new THREE.PerspectiveCamera(60, 1, .1, 400);
    camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    camera.updateProjectionMatrix();
    const holder = new NpcHolder('a', 1.75);
    const bone = new THREE.Bone();
    holder.position.z = 100;
    holder.add(bone);
    const tick = (t, target) => {
        updateNpcActivity([holder], camera, 1080, t, target);
        holder.updateMatrixWorld(true);
        return holder.active;
    };
    assert.equal(tick(0), true);
    bone.position.x = 42;
    assert.equal(tick(.016), false);
    assert.equal(bone.matrixWorld.elements[12], 0);
    assert.equal(holder.visible, true, '不把 CPU 判断变成对所有相机生效的隐藏');
    camera.rotateY(Math.PI);
    assert.equal(tick(.032), true);
    assert.equal(bone.matrixWorld.elements[12], 42);
    assert.equal(tick(.048), false, '百米外不足二十像素的微动允许降频');
    assert.equal(tick(.064, 'a'), true);
    holder.position.z = 4;
    assert.equal(tick(.08), true);
    assert.equal(tick(.096), true);
});

test('缩放只作用于超限贴图，保持长宽比和色彩/翻转属性，失败时保留原图', async () => {
    const { limitNpcTexture } = await stream();
    const texture = new THREE.Texture({ width: 4096, height: 2048 });
    texture.flipY = false;
    texture.colorSpace = THREE.SRGBColorSpace;
    const original = texture.image;
    assert.equal(limitNpcTexture(texture, 4096, () => assert.fail()), false);
    assert.equal(limitNpcTexture(texture, 1024, () => ({ getContext: () => null })), false);
    assert.equal(texture.image, original);
    let draw;
    const canvas = { getContext: () => ({ drawImage(...args) { draw = args; } }) };
    assert.equal(limitNpcTexture(texture, 1024, () => canvas), true);
    assert.deepEqual(draw, [original, 0, 0, 1024, 512]);
    assert.equal(texture.image, canvas);
    assert.equal(texture.flipY, false);
    assert.equal(texture.colorSpace, THREE.SRGBColorSpace);
});

test('切后台不继续加载；恢复等到可见帧，隐藏时取消会解除监听', async () => {
    const { waitForNpcFrame } = await stream();
    const doc = Object.assign(new EventTarget(), { hidden: true });
    const abort = new AbortController();
    let pending;
    const win = { requestAnimationFrame(cb) { pending = cb; return 1; }, cancelAnimationFrame() { pending = undefined; } };
    const waiting = waitForNpcFrame(abort.signal, doc, win);
    assert.equal(pending, undefined);
    doc.hidden = false;
    doc.dispatchEvent(new Event('visibilitychange'));
    pending();
    await waiting;
    doc.hidden = true;
    const stopped = waitForNpcFrame(abort.signal, doc, win);
    abort.abort();
    await stopped;
    assert.equal(getEventListeners(doc, 'visibilitychange').length, 0);
    assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
});
