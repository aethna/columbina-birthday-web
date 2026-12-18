import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';

function actor() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 2, 0], 3));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0], 4));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(8), 4));
    const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicNodeMaterial());
    const bone = new THREE.Bone();
    mesh.add(bone);
    mesh.bind(new THREE.Skeleton([bone]));
    mesh.frustumCulled = false;
    mesh.morphTargetInfluences = [0];
    mesh.position.set(30, 0, -6);
    mesh.updateMatrixWorld(true);
    return mesh;
}

test('首次绘制后仅剔除完全离屏的人物，镜头转回和未知形变时不误剔，卸载恢复钩子', async () => {
    const { buildMmdBoneBounds, attachMmdViewBounds } = await import('../src/components/columbina/MmdViewBounds.ts');
    const scene = new THREE.Scene(), mesh = actor(), camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    scene.add(mesh);
    const gl = { isWebGPURenderer: true, getPixelRatio: () => 1, getViewport: v => v.set(0, 0, 1024, 1024) };
    const before = scene.onBeforeRender, after = scene.onAfterRender, onMesh = mesh.onAfterRender;
    const release = attachMmdViewBounds(scene, mesh, buildMmdBoneBounds(mesh), true);
    function visible() {
        scene.onBeforeRender(gl, scene, camera, null);
        const frustum = new THREE.Frustum().setFromProjectionMatrix(
            new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
        const draws = !mesh.frustumCulled || frustum.intersectsObject(mesh);
        if (draws) mesh.onAfterRender();
        scene.onAfterRender(gl, scene, camera, null);
        assert.equal(mesh.frustumCulled, false);
        assert.equal(mesh.boundingSphere, null);
        return draws;
    }
    assert.equal(visible(), true);
    assert.equal(visible(), false);
    mesh.morphTargetInfluences[0] = 1;
    assert.equal(visible(), true);
    mesh.morphTargetInfluences[0] = 0;
    camera.lookAt(30, 1, -6);
    camera.updateMatrixWorld(true);
    assert.equal(visible(), true);
    release();
    assert.equal(scene.onBeforeRender, before);
    assert.equal(scene.onAfterRender, after);
    assert.equal(mesh.onAfterRender, onMesh);
    mesh.geometry.getAttribute('skinWeight').setX(0, -1);
    assert.equal(buildMmdBoneBounds(mesh), null);
});

test('不完整的后端不接管渲染方法，保留默认蒙皮路径', async () => {
    const { attachMmdSkeletonBuffers } = await import('../src/components/npc/MmdSkeletonBuffers.ts');
    const mesh = actor(), update = mesh.skeleton.update;
    const backend = { isWebGPUBackend: true, bindingUtils: { createBindGroup() {}, updateBinding() {} } };
    const release = attachMmdSkeletonBuffers({ backend }, mesh);
    assert.equal(mesh.skeleton.update, update);
    release();
});

test('爱诺和菲米尼原始非归一化权重不被改写，离屏仍可启用保守包围盒', async () => {
    const { buildMmdBoneBounds, attachMmdViewBounds } = await import('../src/components/columbina/MmdViewBounds.ts');
    const { ThreeMmdLoader, disposeMmdModel } = await import('@yohawing/three-mmd-loader');
    const { createModelLoadOptions } = await import('@yohawing/three-mmd-loader/webgpu');
    const { readFile } = await import('node:fs/promises');
    const loader = new ThreeMmdLoader();
    for (const id of ['aino', 'freminet']) {
        const model = await loader.loadModel(await readFile(new URL(`../public/models/${id}/main.pmx`, import.meta.url)), createModelLoadOptions());
        const mesh = model.mesh, scene = new THREE.Scene();
        const weights = mesh.geometry.getAttribute('skinWeight').array.slice();
        const box = buildMmdBoneBounds(mesh);
        assert.ok(box, id);
        assert.deepEqual(mesh.geometry.getAttribute('skinWeight').array, weights);
        mesh.castShadow = false;
        mesh.position.set(-180, 1, 90);
        mesh.scale.setScalar(.079);
        scene.add(mesh);
        scene.updateMatrixWorld(true);
        const release = attachMmdViewBounds(scene, mesh, box);
        mesh.onAfterRender();
        const gl = { isWebGPURenderer: true, getPixelRatio: () => 1, getViewport: v => v.set(0, 0, 1024, 1024) };
        scene.onBeforeRender(gl, scene, new THREE.PerspectiveCamera(60, 1, .1, 400), null);
        assert.equal(mesh.frustumCulled, true);
        const vertex = new THREE.Vector3();
        for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) {
            mesh.getVertexPosition(i, vertex);
            assert.ok(mesh.boundingSphere.containsPoint(vertex), `${id}:${i}`);
        }
        release();
        disposeMmdModel(model);
    }
});

test('同角色跨材质每版只上传一次，换角色/新版本独立上传，卸载恢复渲染器', async () => {
    const { attachMmdSkeletonBuffers } = await import('../src/components/npc/MmdSkeletonBuffers.ts');
    const a = actor(), b = actor(), records = new WeakMap(), writes = [];
    let draw = null;
    const backend = {
        isWebGPUBackend: true, device: { queue: { writeBuffer(buffer) { writes.push(buffer); } } },
        get(key) { if (!records.has(key)) records.set(key, {}); return records.get(key); },
        bindingUtils: {
            createBindGroup(group) { for (const binding of group.bindings) backend.get(binding).buffer ??= {}; },
            updateBinding(binding) { backend.device.queue.writeBuffer(backend.get(binding).buffer); },
        },
    };
    const utils = backend.bindingUtils, { createBindGroup, updateBinding } = utils;
    const gl = {
        isWebGPURenderer: true, backend, getRenderObjectFunction: () => draw, setRenderObjectFunction: fn => { draw = fn; },
        renderObject(_mesh, binding) {
            utils.createBindGroup({ bindings: [binding] }, {});
            utils.updateBinding(binding);
        },
    };
    const releaseA = attachMmdSkeletonBuffers(gl, a), releaseB = attachMmdSkeletonBuffers(gl, b);
    const skin = mesh => ({ isUniformBuffer: true, isNodeUniformBuffer: true, nodeUniform: { bufferType: 'mat4' },
        buffer: mesh.skeleton.boneMatrices, byteLength: mesh.skeleton.boneMatrices.byteLength, updateRanges: [] });
    const base = skin(a), outline = skin(a), other = skin(b);
    draw(a, base); draw(a, outline); draw(b, other);
    assert.equal(writes.length, 2);
    assert.equal(backend.get(base).buffer, backend.get(outline).buffer);
    assert.notEqual(writes[0], writes[1]);
    a.skeleton.update(); draw(a, outline); draw(a, base);
    assert.equal(writes.length, 3);
    outline.buffer = new Float32Array(base.buffer);
    draw(a, outline);
    assert.notEqual(backend.get(base).buffer, backend.get(outline).buffer);
    releaseA(); releaseA(); releaseB();
    assert.equal(draw, null);
    assert.equal(utils.createBindGroup, createBindGroup);
    assert.equal(utils.updateBinding, updateBinding);
});
