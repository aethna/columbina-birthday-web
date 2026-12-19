import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { Group, PerspectiveCamera, Scene, WebGPURenderer } from 'three/webgpu';
import { lights } from 'three/tsl';
import { makeMoonRibbon } from '../src/components/rail/moonRibbon.ts';

const straightPoints = (count = 401) => Array.from({ length: count }, (_, i) => ({
    x: i * 0.5,
    y: 12 + Math.sin(i * 0.03) * 0.2,
    z: Math.cos(i * 0.02) * 0.4,
}));

function findMesh(root, name) {
    let found;
    root.traverse((object) => {
        if (object.isMesh && object.name === name) found = object;
    });
    assert.ok(found, `missing ${name} mesh`);
    return found;
}

test('moon ribbon builds a soft blue-violet unlit strip 9 cm below the sampled path', () => {
    const { root } = makeMoonRibbon(straightPoints());
    assert.ok(root instanceof Group);

    const surface = findMesh(root, 'moon-ribbon-surface');
    const geometry = surface.geometry;
    const positions = geometry.getAttribute('position');
    const alpha = geometry.getAttribute('aAlpha');
    const colors = geometry.getAttribute('color');

    assert.ok(positions.count > 401);
    assert.ok(alpha, 'surface needs a soft alpha falloff at both edges');
    assert.ok(colors, 'surface needs a blue-violet vertex gradient');
    assert.equal(surface.material.isMeshBasicNodeMaterial, true);
    assert.equal(surface.material.transparent, true);
    assert.equal(surface.material.depthWrite, false);

    const ys = Array.from({ length: positions.count }, (_, i) => positions.getY(i));
    const pathY = straightPoints().map((point) => point.y);
    assert.ok(Math.min(...ys) < Math.min(...pathY) - 0.089);
    assert.ok(Math.max(...ys) < Math.max(...pathY) - 0.089);
    assert.ok(Math.max(...ys) > Math.max(...pathY) - 0.091);
    assert.equal(Math.min(...Array.from({ length: alpha.count }, (_, i) => alpha.getX(i))), 0);
    assert.ok(Math.max(...Array.from({ length: colors.count }, (_, i) => colors.getZ(i))) > 0.15);
    assert.ok(Math.max(...Array.from({ length: colors.count }, (_, i) => colors.getX(i))) > 0.04);
});

test('update advances the visible ribbon window and applies opacity without closing the route', () => {
    const { root, update } = makeMoonRibbon(straightPoints());
    const surface = findMesh(root, 'moon-ribbon-surface');
    const range = surface.geometry.drawRange;
    const totalIndices = surface.geometry.index.count;

    update(0, 0.6, 0);
    const startRange = { ...range };
    assert.equal(startRange.start, 0);
    assert.ok(startRange.count > 0 && startRange.count < totalIndices);
    assert.equal(surface.material.opacity, 0.6);

    update(0.5, 0.4, 1.2);
    const middleRange = { ...range };
    assert.ok(middleRange.start > startRange.start);
    assert.ok(surface.material.opacity < 0.41 && surface.material.opacity > 0.39);

    update(0.75, 0.25, 2.4);
    const laterRange = { ...range };
    assert.ok(laterRange.start > middleRange.start);
    assert.ok(laterRange.count > 0);

    update(1, 0, 3.6);
    assert.ok(range.count > 0, 'tail remains visible at the final route sample');
    assert.equal(surface.material.opacity, 0);
    assert.equal(root.visible, false);
});

test('flow filaments animate with seconds and dispose all owned geometries/materials', () => {
    const { root, update, dispose } = makeMoonRibbon(straightPoints());
    const filaments = findMesh(root, 'moon-ribbon-filaments');
    const position = filaments.geometry.getAttribute('position');
    update(0.5, 0.8, 0.5);
    const before = Array.from(position.array);
    update(0.5, 0.8, 1.5);
    assert.notDeepEqual(Array.from(position.array), before);

    const geometries = [];
    const materials = [];
    root.traverse((object) => {
        if (object.isMesh) {
            geometries.push(object.geometry);
            materials.push(...(Array.isArray(object.material) ? object.material : [object.material]));
        }
    });
    let geometryDisposed = 0;
    let materialDisposed = 0;
    for (const geometry of geometries) geometry.addEventListener('dispose', () => geometryDisposed++);
    for (const material of materials) material.addEventListener('dispose', () => materialDisposed++);
    dispose();
    assert.equal(geometryDisposed, geometries.length);
    assert.equal(materialDisposed, materials.length);
});

test('船下有光、前长后短；非整点进度时路面和丝线都柔化到零，不出现横切面和脱落的微星', () => {
    // At halfway by sample index the boat is at 80 m, not half the 200 m arc.
    const points = Array.from({length: 401}, (_, i) => ({x: i <= 200 ? i * .4 : 80 + (i - 200) * .6, y: 1, z: 0}));
    const ribbon = makeMoonRibbon(points);
    ribbon.update(.501, 1, 2);
    for (const mesh of ribbon.root.children) {
        const {attributes, index, drawRange} = mesh.geometry;
        const rows = new Map();
        for (let i = drawRange.start; i < drawRange.start + drawRange.count; ++i) {
            const v = index.getX(i), x = attributes.position.getX(v);
            rows.set(x, Math.max(rows.get(x) ?? 0, attributes.aAlpha.getX(v)));
        }
        const xs = [...rows.keys()].sort((a,b) => a-b);
        assert.ok(xs.length > 0);
        if (mesh.name.endsWith('microstars')) {
            assert.ok(xs[0] > 62 && xs.at(-1) < 149, '微星不能游离在光带前后');
            continue;
        }
        const center = rows.get(80);
        assert.ok(center > 0 && center < .6);
        assert.ok(xs[0] < 76 && xs.at(-1) - 80 > 80 - xs[0]);
        assert.equal(rows.get(xs[0]), 0, mesh.name + ' 尾端');
        assert.equal(rows.get(xs.at(-1)), 0, mesh.name + ' 前端');
        assert.ok(rows.get(xs[3]) > 0 && rows.get(xs[3]) < center, '尾迹应渐隐');
        assert.ok(rows.get(xs.at(-4)) > 0 && rows.get(xs.at(-4)) < center, '向前应渐隐');
    }
    ribbon.dispose();
});

test('WebGPU 将渐变色和透明度编入光带材质，平面单次提交，隐藏时不上传丝线', () => {
    const renderer = new WebGPURenderer({canvas: {width: 1, height: 1}});
    renderer.hasFeature = () => false;
    const ribbon = makeMoonRibbon(straightPoints());
    for (const mesh of ribbon.root.children) {
        const builder = renderer.backend.createNodeBuilder(mesh, renderer);
        builder.camera = new PerspectiveCamera();
        builder.scene = new Scene();
        builder.lightsNode = lights([]);
        builder.context.material = mesh.material;
        builder.build();
        assert.match(builder.vertexShader, /\baAlpha\b/);
        assert.match(builder.vertexShader, /\bcolor\b/);
        assert.match(builder.fragmentShader, /@fragment/);
        assert.equal(mesh.material.forceSinglePass, true);
    }
    const attr = findMesh(ribbon.root, 'moon-ribbon-filaments').geometry.attributes.position;
    const version = attr.version;
    ribbon.update(.25, 0, 3);
    assert.equal(attr.version, version);
    ribbon.dispose();
});
