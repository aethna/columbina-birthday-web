import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
const { CHAR_LAYER, classifyCharacterMaterial, tagCharacterRenderLayers,
    applyCharacterRenderLayers, compareCharacterRenderOrder } = await import('../src/core/characterRenderLayer.ts');

// 名字取自真实 PMX 探测（少女.pmx / 月之女神 / 15 个 NPC）。
test('头发归 HAIR 层，背衣归 BACK_CLOTH 层，其余归 NORMAL 层', () => {
    for (const n of ['髮', '髮+', '前髪', '头发', '发饰', '发', '发2', '髪', '髪+']) {
        assert.equal(classifyCharacterMaterial(n), CHAR_LAYER.HAIR, n);
    }
    for (const n of ['披风', '披风带', '披肩', '披肩饰', '裙', '裙摆', '裙1', '外套', '衣服', '衣摆1', '后摆', '背带', '服饰', '飘带', '袖', '领结', '袜']) {
        assert.equal(classifyCharacterMaterial(n), CHAR_LAYER.BACK_CLOTH, n);
    }
    for (const n of ['颜', '肌', '体', '面', '目', '头饰', '耳坠', '手镯', '腰饰', '鞋', '饰', '带', '']) {
        assert.equal(classifyCharacterMaterial(n), CHAR_LAYER.NORMAL, n);
    }
    // 定义域顺序：名字同时含发与衣时按头发层（优先保证头发在最高层）。
    assert.equal(classifyCharacterMaterial('发饰披风'), CHAR_LAYER.HAIR);
});

test('tag 只给非轮廓材质打层标记', () => {
    const mats = [
        { userData: { mmdMaterial: { name: '髮' } } },
        { userData: { mmdMaterial: { name: '披风' } } },
        { userData: { mmdMaterial: { name: '体' } } },
        { userData: { mmdMaterial: { name: '髮' }, mmdTslOutlineMaterial: true } },
    ];
    const mesh = { isMesh: true, material: mats };
    let visited = 0;
    tagCharacterRenderLayers({ traverse: (cb) => { visited++; cb(mesh); } });
    assert.equal(visited, 1);
    assert.deepEqual(mats.map(m => m.userData.charLayer), [2, 1, 0, undefined]);
});

test('apply 只给头发层加负向深度偏移，不改 depthWrite / visible（修复轮廓涂黑与衣衣遮挡）', () => {
    const mats = [
        { userData: { charLayer: CHAR_LAYER.HAIR }, depthWrite: false, visible: true },   // 髮+ 加算层
        { userData: { charLayer: CHAR_LAYER.HAIR }, depthWrite: true, visible: true },
        { userData: { charLayer: CHAR_LAYER.BACK_CLOTH }, depthWrite: true, visible: true },
        { userData: { mmdTslOutlineMaterial: { sourceMaterialIndex: 0 } }, depthWrite: true, visible: true },
        { userData: { charLayer: CHAR_LAYER.NORMAL }, depthWrite: true, visible: true },
    ];
    const mesh = { isMesh: true, material: mats };
    applyCharacterRenderLayers({ traverse: (cb) => cb(mesh) });
    // 深度写入与可见性保持不变
    assert.deepEqual(mats.map(m => m.depthWrite), [false, true, true, true, true]);
    assert.deepEqual(mats.map(m => m.visible), [true, true, true, true, true]);
    // 只有头发层带 polygonOffset，且朝相机（负值）
    assert.equal(mats[0].polygonOffset, true);
    assert.equal(mats[0].polygonOffsetFactor < 0, true);
    assert.equal(mats[0].polygonOffsetUnits < 0, true);
    assert.equal(mats[1].polygonOffset, true);
    for (const m of [mats[2], mats[3], mats[4]]) assert.equal(m.polygonOffset, undefined);
});

test('排序：常规(地形最后) → 背衣 → 头发', () => {
    const it = (layer, name) => ({ object: { name }, material: { userData: { charLayer: layer } } });
    const items = [
        it(2, 'a'), it(1, 'b'), it(0, 'c'), it(0, 'terrain'), it(0, 'd'), it(2, 'e'),
    ];
    items.sort(compareCharacterRenderOrder);
    assert.deepEqual(items.map(x => x.material.userData.charLayer), [0, 0, 0, 1, 2, 2]);
    assert.equal(items[2].object.name, 'terrain');
    // 带 charLayer 的 terrain 仍在它自己的层内最后；没打标也能安全比较。
    assert.equal(compareCharacterRenderOrder({}, {}), 0);
});
