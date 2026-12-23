import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
    NPC_LOD_DEFAULTS, NPC_LOD_FALLBACK_PALETTE, npcFocalPx, npcLodPx, resolveNpcLodTier,
    resolveNpcPalette, buildNpcProxyTemplate, createNpcProxyField,
} from '../src/components/npc/NpcLod.ts';

/* ───────────────────────── 投影/距离带分档（纯函数） ───────────────────────── */

test('默认阈值冻结且是「全模→替身→远裁」的保守三档；投影焦长按视口高换算', () => {
    assert.ok(Object.isFrozen(NPC_LOD_DEFAULTS));
    assert.deepEqual({ ...NPC_LOD_DEFAULTS }, {
        fullPx: 64, backPx: 90, enterDist: 16, backDist: 12,
        hidePx: 16, hideDist: 45, backHidePx: 26, backHideDist: 33,
    });
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
    cam.updateProjectionMatrix();
    for (const h of [720, 1080]) {
        const f = npcFocalPx(cam.projectionMatrix, h);
        assert.ok(Math.abs(f - (Math.abs(cam.projectionMatrix.elements[5]) * h * 0.5)) < 1e-9);
        // 1.6m 身高：720p 在 ~15.6m 落到 64px；1080p 在 ~23.4m 才落到 64px
        if (h === 720) assert.ok(Math.abs(npcLodPx(1.6, 15.6, f) - 64) < 0.6);
        else assert.ok(Math.abs(npcLodPx(1.6, 23.4, f) - 64) < 0.6);
    }
    // 屏幕高度 0/负不产生 NaN/负焦长；距离极小有下限；身高负值夹 0
    assert.ok(Number.isFinite(npcFocalPx(cam.projectionMatrix, 0)));
    assert.ok(npcFocalPx(cam.projectionMatrix, -10) >= 0);
    assert.equal(npcLodPx(1.6, 0, 935), 1.6 * 935 / 0.01);
    assert.equal(npcLodPx(-1, 10, 935), 0);
    assert.equal(npcLodPx(1.6, -5, 935), 1.6 * 935 / 0.01);
    assert.equal(npcLodPx(1.6, 10, -935), 0);
    const f1080 = npcFocalPx(cam.projectionMatrix, 1080);
    assert.ok(npcLodPx(1.6, 10, f1080) > npcLodPx(1.6, 20, f1080));
});

test('初始分档：近/大永远是 full；需同时「距离 > 16m 且 < 64px」才进 proxy，极远才 hidden', () => {
    const t = (px, dist, focus = false) => resolveNpcLodTier(undefined, { px, dist, focus });
    assert.equal(t(200, 5), 'full');
    assert.equal(t(63, 15), 'full', '距离不够不进替身');
    assert.equal(t(64, 30), 'full', '像素 >= 64 不进替身');
    assert.equal(t(63.9, 16.1), 'proxy');
    assert.equal(t(16, 45), 'proxy', '距离刚好 45 不算 hidden');
    assert.equal(t(15, 45.1), 'hidden');
    assert.equal(t(16, 90), 'proxy', '像素刚好 16 不 hidden');
    assert.equal(t(15.9, 80), 'hidden');
    assert.equal(t(90, 80), 'full', '像素 >= 90（回差上沿）直接 full');
    assert.equal(t(12, 12), 'full', '距离 <= 12（回差下沿）直接 full');
    assert.equal(t(15, 80, true), 'full', '焦点永远 full');
    assert.equal(t(NaN, NaN), 'full', '非法读数回退 full 不隐藏人');
    assert.equal(resolveNpcLodTier(undefined, { px: -5, dist: 20 }), 'proxy', '负像素夹到 0 就按最小处理');
});

test('滞回：full↔proxy 的 12~16m / 64~90px、proxy↔hidden 的 33~45m / 16~26px 不会来回抖', () => {
    const at = (prev, px, dist) => resolveNpcLodTier(prev, { px, dist });
    // full → proxy 需 d>16 且 px<64
    assert.equal(at('full', 80, 20), 'full');
    assert.equal(at('full', 63, 20), 'proxy');
    // proxy → full 需 d<=12 或 px>=90；中间带（12,16]×[64,90) 全部维持 proxy
    assert.equal(at('proxy', 89, 15), 'proxy');
    assert.equal(at('proxy', 64, 13), 'proxy');
    assert.equal(at('proxy', 50, 12), 'full');
    assert.equal(at('proxy', 90, 40), 'full');
    // proxy → hidden 需 d>45 且 px<16
    assert.equal(at('proxy', 20, 44), 'proxy');
    assert.equal(at('proxy', 15.9, 44), 'proxy');
    assert.equal(at('proxy', 16, 46), 'proxy');
    assert.equal(at('proxy', 15.9, 46), 'hidden');
    // hidden → proxy 需 d<=33 或 px>=26；中间带维持 hidden
    assert.equal(at('hidden', 25, 40), 'hidden');
    assert.equal(at('hidden', 10, 33.1), 'hidden');
    assert.equal(at('hidden', 25.9, 50), 'hidden');
    assert.equal(at('hidden', 26, 50), 'proxy');
    assert.equal(at('hidden', 10, 33), 'proxy');
    // hidden → full 需 d<=12 或 px>=90；否则只能回到 proxy
    assert.equal(at('hidden', 95, 50), 'full');
    assert.equal(at('hidden', 20, 12), 'full');
    assert.equal(at('hidden', 10, 11.9), 'full');
    assert.equal(at('hidden', 10, 20), 'proxy');
    // focus 优先于一切，且离开焦点后从 full 规则重算（不会直接掉 hidden 除非极远）
    assert.equal(resolveNpcLodTier('hidden', { px: 10, dist: 80, focus: true }), 'full');
    assert.equal(resolveNpcLodTier('proxy', { px: 10, dist: 80, focus: true }), 'full');
});

test('自定义阈值被严格遵守：调大/调小都按传入值分档', () => {
    const tight = { ...NPC_LOD_DEFAULTS, fullPx: 200, backPx: 240, enterDist: 3, backDist: 2,
        hidePx: 40, hideDist: 8, backHidePx: 60, backHideDist: 5 };
    assert.equal(resolveNpcLodTier(undefined, { px: 150, dist: 5 }, tight), 'proxy');
    assert.equal(resolveNpcLodTier(undefined, { px: 250, dist: 50 }, tight), 'full');
    assert.equal(resolveNpcLodTier(undefined, { px: 30, dist: 9 }, tight), 'hidden');
    assert.equal(resolveNpcLodTier('hidden', { px: 50, dist: 6 }, tight), 'hidden');
    assert.equal(resolveNpcLodTier('hidden', { px: 50, dist: 5 }, tight), 'proxy');
    assert.equal(resolveNpcLodTier('proxy', { px: 245, dist: 20 }, tight), 'full');
    assert.equal(resolveNpcLodTier('proxy', { px: 500, dist: 200 }, tight), 'full');
});

/* ───────────────────────── 替身模板与配色 ───────────────────────── */

const stats = (verts) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const v of verts) {
        minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x);
        minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
        minZ = Math.min(minZ, v.z); maxZ = Math.max(maxZ, v.z);
    }
    return { minX, maxX, minY, maxY, minZ, maxZ, w: maxX - minX, h: maxY - minY, d: maxZ - minZ };
};

test('替身模板：站姿/坐姿都是三角面片、含发肤衣三区、人形尺寸合理、坐姿腿脚前伸且更矮', () => {
    for (const sit of [false, true]) {
        const v = buildNpcProxyTemplate(sit);
        assert.ok(v.length > 300 && v.length < 4000, `顶点数 ${v.length}`);
        assert.equal(v.length % 3, 0, '顶点必须成三角形');
        const regions = new Set(v.map(p => p.region));
        assert.deepEqual([...regions].sort(), ['hair', 'outfit', 'skin']);
        for (const p of v) {
            assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
            assert.ok(p.shade >= 0.4 && p.shade <= 1.0001, `shade=${p.shade}`);
            assert.ok(p.y >= -0.02 && p.y <= 1.2);
        }
        const b = stats(v);
        assert.ok(b.w > 0.2 && b.w < 0.6, `宽 ${b.w}`);
        assert.ok(b.h > 0.8 && b.h < 1.05, `高 ${b.h}`);
        // 并列渲染确认确定性（A/B 截图可逐位复现）
        assert.deepEqual(v, buildNpcProxyTemplate(sit));
    }
    const stand = stats(buildNpcProxyTemplate(false));
    const sit = stats(buildNpcProxyTemplate(true));
    assert.ok(sit.h < stand.h - 0.05, '坐姿应比站姿矮');
    assert.ok(sit.maxZ > 0.3, '坐姿脚/大腿应前伸');
    assert.ok(stand.maxZ < 0.15, '站姿不应向前伸出一截');
    // 坐姿背面也有后发（-Z 方向有明显延伸）
    assert.ok(sit.minZ < -0.08);
});

test('配色：合法值夹到 0..1；缺项、非数组、含 NaN 整段回退保守默认，不把发色染成随机色', () => {
    const valid = resolveNpcPalette({ hair: [0.2, 0.3, 0.4], skin: [0.9, 0.8, 0.7], outfit: [0.1, 0.2, 0.3] });
    assert.deepEqual(valid, { hair: [0.2, 0.3, 0.4], skin: [0.9, 0.8, 0.7], outfit: [0.1, 0.2, 0.3] });
    assert.deepEqual(resolveNpcPalette(null), {
        hair: [...NPC_LOD_FALLBACK_PALETTE.hair], skin: [...NPC_LOD_FALLBACK_PALETTE.skin],
        outfit: [...NPC_LOD_FALLBACK_PALETTE.outfit],
    });
    const clamp = resolveNpcPalette({ hair: [-1, 2, 0.5], skin: [NaN, 0.5, 0.5], outfit: 'red' });
    assert.deepEqual(clamp.hair, [0, 1, 0.5]);
    assert.deepEqual(clamp.skin, [...NPC_LOD_FALLBACK_PALETTE.skin]);
    assert.deepEqual(clamp.outfit, [...NPC_LOD_FALLBACK_PALETTE.outfit]);
    // 不共享数组引用（改返回的配色不污染后续/默认）
    const p1 = resolveNpcPalette({});
    p1.hair[0] = 0.99;
    assert.notEqual(resolveNpcPalette({}).hair[0], 0.99);
    assert.notEqual(NPC_LOD_FALLBACK_PALETTE.hair[0], 0.99);
});

/* ───────────────────────── 合并替身场（单 mesh / 单 draw） ───────────────────────── */

const roster = [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }];
const palettes = {
    alpha: { hair: [0.5, 0.25, 0.1], skin: [0.95, 0.85, 0.78], outfit: [0.1, 0.2, 0.9] },
    beta: { hair: [0.9, 0.9, 0.9], skin: [0.9, 0.8, 0.7], outfit: [0.8, 0.1, 0.1] },
    // gamma 故意缺配色 → 使用回退色
};

test('替身场：14 人一个 BufferGeometry / 一个 Mesh / 一个不透明的 Basic 材质（1 draw）', () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}` }));
    const field = createNpcProxyField(many, { n0: palettes.alpha }, { sit: true });
    assert.equal(field.mesh.name, 'npc-lod-proxy');
    assert.equal(field.mesh.isMesh, true);
    assert.equal(field.mesh.frustumCulled, false, '世界坐标直写包围球，避开错误剔除');
    assert.equal(field.slots.length, 14);
    assert.deepEqual(field.slots.map(s => s.id), many.map(m => m.id));
    assert.equal(field.slots[13].start, 13 * field.vertexCount);
    assert.equal(field.slots[13].count, field.vertexCount);
    assert.equal(field.mesh.geometry.attributes.position.count, 14 * field.vertexCount);
    assert.equal(field.mesh.geometry.attributes.position.usage, THREE.DynamicDrawUsage);
    const m = field.mesh.material;
    assert.ok(m.isMeshBasicNodeMaterial);
    assert.equal(m.vertexColors, true);
    assert.equal(m.transparent, false);
    assert.equal(m.depthWrite, true);
    assert.equal(m.side, THREE.DoubleSide);
    assert.equal(m.fog, false, '避免场景雾把远处替身洗成背景色');
    assert.equal(m.toneMapped, false);
    assert.equal(field.mesh.renderOrder, 0);
    // 顶点颜色按 region 着色、sRGB→线性；换一个发色只改 hair 区域
    const tpl = buildNpcProxyTemplate(true);
    const hairIdx = tpl.findIndex(v => v.region === 'hair');
    const outfitIdx = tpl.findIndex(v => v.region === 'outfit');
    const col = field.mesh.geometry.attributes.color;
    const srgb = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    const probe = (slot, j) => [col.getX(slot * field.vertexCount + j), col.getY(slot * field.vertexCount + j), col.getZ(slot * field.vertexCount + j)];
    const got = probe(0, hairIdx);
    assert.ok(Math.abs(got[0] - srgb(0.5) * tpl[hairIdx].shade) < 1e-5);
    assert.ok(Math.abs(got[1] - srgb(0.25) * tpl[hairIdx].shade) < 1e-5);
    assert.ok(Math.abs(got[2] - srgb(0.1) * tpl[hairIdx].shade) < 1e-5);
    const alt = createNpcProxyField([{ id: 'n0' }], { n0: { ...palettes.alpha, hair: [0.9, 0.1, 0.1] } }, { sit: true });
    const c0 = alt.mesh.geometry.attributes.color;
    assert.ok(Math.abs(c0.getX(hairIdx) - srgb(0.9) * tpl[hairIdx].shade) < 1e-5);
    assert.ok(Math.abs(c0.getX(outfitIdx) - srgb(0.1) * tpl[outfitIdx].shade) < 1e-5, '换发色不能动衣服');
    field.dispose(); alt.dispose();
});

test('替身场 update：只显示 proxy 档，full/hidden 塌缩成零面积；位置/朝向/身高按成员写入', () => {
    const field = createNpcProxyField(roster, palettes, { sit: false });
    const attr = field.mesh.geometry.attributes.position;
    const tpl = buildNpcProxyTemplate(false);
    const vc = field.vertexCount;
    const get = (slot, j) => [attr.getX(slot * vc + j), attr.getY(slot * vc + j), attr.getZ(slot * vc + j)];
    const members = [
        { id: 'alpha', tier: 'full', x: 1, y: 0, z: 2, yaw: 0, height: 1 },
        { id: 'beta', tier: 'proxy', x: 2, y: 0, z: 3, yaw: 0, height: 1.6 },
        { id: 'gamma', tier: 'hidden', x: 4, y: 0, z: 5, yaw: 0, height: 1 },
        { id: 'ghost', tier: 'proxy', x: 9, y: 9, z: 9, yaw: 0, height: 1 },
    ];
    assert.equal(field.update(members), 1, '只有 beta 一个可见');
    // alpha(full)/gamma(hidden) 所有顶点塌到同一点：零面积三角形
    for (let j = 0; j < vc; j++) {
        assert.deepEqual(get(0, j), [1, 0, 2]);
        assert.deepEqual(get(2, j), [4, 0, 5]);
    }
    // beta：写入以 (2,0,3) 为原点、高度 1.6 的模板
    for (let j = 0; j < vc; j++) {
        const p = get(1, j), t = tpl[j];
        assert.ok(Math.abs(p[0] - (2 + t.x * 1.6)) < 1e-5);
        assert.ok(Math.abs(p[1] - (0 + t.y * 1.6)) < 1e-5);
        assert.ok(Math.abs(p[2] - (3 + t.z * 1.6)) < 1e-5);
    }
    const b = stats(Array.from({ length: vc }, (_, j) => ({ x: get(1, j)[0], y: get(1, j)[1], z: get(1, j)[2] })));
    assert.ok(b.h > 1.35 && b.h < 1.6, `1.6m 替身高度 ${b.h}`);
    // 没有新变化不重标 needsUpdate；改位置才重传
    const version0 = attr.version;
    assert.equal(field.update(members), 1);
    assert.equal(attr.version, version0, '相同输入不应重复上传');
    members[1].x = 5;
    assert.equal(field.update(members), 1);
    assert.ok(attr.version > version0);
    assert.ok(Math.abs(get(1, 0)[0] - (5 + tpl[0].x * 1.6)) < 1e-5);

    // 朝向：绕 Y 轴旋转 yaw=π/2，公式 x'=lx cos + lz sin, z'=-lx sin + lz cos
    const yaw = Math.PI / 2;
    members[1].x = 0; members[1].z = 0; members[1].yaw = yaw;
    assert.equal(field.update(members), 1);
    for (let j = 0; j < vc; j++) {
        const t = tpl[j], p = get(1, j);
        const lx = t.x * 1.6, ly = t.y * 1.6, lz = t.z * 1.6;
        assert.ok(Math.abs(p[0] - (lx * Math.cos(yaw) + lz * Math.sin(yaw))) < 1e-5);
        assert.ok(Math.abs(p[1] - ly) < 1e-5);
        assert.ok(Math.abs(p[2] - (-lx * Math.sin(yaw) + lz * Math.cos(yaw))) < 1e-5);
    }
    // 全部 full/hidden → 可见数 0；height <= 0.1 回退 1 不当缩放杀手
    const allFull = members.map(m => ({ ...m, tier: 'full' }));
    assert.equal(field.update(allFull), 0);
    members[1].tier = 'proxy'; members[1].height = 0;
    assert.equal(field.update(members), 1);
    const top = Math.max(...Array.from({ length: vc }, (_, j) => get(1, j)[1]));
    assert.ok(top > 0.8 && top < 1.1, '非法身高回退 1m 模板');
    field.dispose();
});

test('替身场 dispose：从父节点摘除并释放几何与材质', () => {
    const field = createNpcProxyField(roster, palettes);
    const scene = new THREE.Scene();
    scene.add(field.mesh);
    assert.equal(scene.children.includes(field.mesh), true);
    let geoDisposed = false, matDisposed = false;
    field.mesh.geometry.addEventListener('dispose', () => { geoDisposed = true; });
    field.mesh.material.addEventListener('dispose', () => { matDisposed = true; });
    field.dispose();
    assert.equal(scene.children.includes(field.mesh), false);
    assert.equal(geoDisposed, true);
    assert.equal(matDisposed, true);
    // 空名册也要能建（不崩，至少 1 个占位 slot）
    const empty = createNpcProxyField([], {});
    assert.equal(empty.slots.length, 0);
    assert.equal(empty.mesh.geometry.attributes.position.count, empty.vertexCount);
    empty.dispose();
});
