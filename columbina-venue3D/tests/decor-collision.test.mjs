import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import ts from 'typescript';
import { Group } from 'three';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };

const { registerDecorColliders, pushDecor, decorColliderCount } =
    await import('../src/core/world/decorCollision.ts');
const { planFeastLayout } = await import('../src/components/venue/feastGeometry.ts');
const { BANQUET_XZ, CAKE_STAND_XZ, DESK_XZ, DESK_YAW } = await import('../src/core/game/layout.ts');
const { DESK_HALF_X, DESK_HALF_Z } = await import('../src/core/world/keepOut.ts');

const CHAR_R = 0.30;
const TABLE_X = BANQUET_XZ[0], TABLE_Z = BANQUET_XZ[1];
const flat = () => 0;
const plan = () => planFeastLayout({
    tableX: TABLE_X, tableZ: TABLE_Z, tableR: 2.4, tableH: 0.78,
    floorY: 0, groundAt: flat, mainSeat: CAKE_STAND_XZ,
});

function makeRoot(x = 0, z = 0, y = 0) {
    const root = new Group();
    root.position.set(x, y, z);
    return root;
}

test('布景碰撞注册：隐藏根/隐藏祖先/远距副本/卸载都不挡人，注销幂等且不误删新实例', () => {
    const root = makeRoot();
    const release = registerDecorColliders(root, [{ x: 0, z: 0, r: 0.2, y: 0, h: 2 }]);
    assert.equal(decorColliderCount(), 1);
    const p = { x: 0.05, y: 0, z: 0 };
    assert.equal(pushDecor(p, CHAR_R), true);
    assert.ok(Math.hypot(p.x, p.z) >= 0.2 + CHAR_R - 1e-6);
    assert.equal(pushDecor(p, CHAR_R), false, '推出后不应再命中');

    // 根隐藏（prepare 期 / 重开）：不挡。
    root.visible = false;
    assert.equal(decorColliderCount(), 0);
    assert.equal(pushDecor({ x: 0, y: 0, z: 0 }, CHAR_R), false);
    root.visible = true;

    // 祖先隐藏（VisGate 远距停绘）：同样不挡。
    const gate = new Group();
    gate.add(root);
    gate.visible = false;
    assert.equal(decorColliderCount(), 0);
    assert.equal(pushDecor({ x: 0, y: 0, z: 0 }, CHAR_R), false);
    gate.visible = true;
    assert.equal(pushDecor({ x: 0, y: 0, z: 0 }, CHAR_R), true);

    // 随根节点平移到最近副本：原点不再挡，副本处才挡。
    root.position.set(768, 0, -544);
    assert.equal(pushDecor({ x: 0, y: 0, z: 0 }, CHAR_R), false);
    assert.equal(pushDecor({ x: 768, y: 0, z: -544 }, CHAR_R), true);
    // 根节点自身不动、由父节点（VisGate）平移到副本：碰撞也跟着父节点走。
    root.position.set(0, 0, 0);
    gate.position.set(-768, 0, 544);
    assert.equal(pushDecor({ x: 0, y: 0, z: 0 }, CHAR_R), false);
    assert.equal(pushDecor({ x: -768, y: 0, z: 544 }, CHAR_R), true);
    gate.position.set(0, 0, 0);

    release();
    release();
    assert.equal(decorColliderCount(), 0);
    assert.equal(pushDecor({ x: 768, y: 0, z: -544 }, CHAR_R), false);

    // 旧实例的 release 不能注销新实例。
    const old = registerDecorColliders(root, [{ x: 0, z: 0, r: 0.2 }]);
    old();
    const fresh = registerDecorColliders(root, [{ x: 0, z: 0, r: 0.2 }]);
    old();
    assert.equal(decorColliderCount(), 1);
    fresh();
});

test('布景碰撞按角色脚到头的高度区间判断：完全高于花器/树脚时不挡', () => {
    const root = makeRoot(0, 0, 1);
    const release = registerDecorColliders(root, [{ x: 0, z: 0, r: 0.33, y: 0, h: 1.0 }]);
    assert.equal(pushDecor({ x: 0, y: 2.2, z: 0 }, CHAR_R), false, '脚底已高于碰撞体顶');
    assert.equal(pushDecor({ x: 0, y: 0.2, z: 0 }, CHAR_R), true);
    assert.equal(pushDecor({ x: 0, y: -2.0, z: 0 }, CHAR_R), false, '整个人都在碰撞体下方');
    release();
});

test('宴会布局只给 4 树、4 花器、独立金属拱脚加碰撞；桌面/蛋糕/花草/主位不加', () => {
    const p = plan();
    assert.equal(p.trees.length, 4);
    assert.equal(p.urns.length, 4);
    const trees = p.colliders.filter((c) => c.kind === 'tree');
    const urns = p.colliders.filter((c) => c.kind === 'urn');
    const arches = p.colliders.filter((c) => c.kind === 'arch');
    assert.equal(trees.length, 4);
    assert.equal(urns.length, 4);
    assert.equal(arches.length, 10, '7 组拱肋共 14 只脚，其中 4 只与花器同心合并');
    assert.equal(p.colliders.length, 18);
    assert.ok(p.colliders.every((c) => ['tree', 'urn', 'arch'].includes(c.kind)));

    // 树干/花器的位置与半径来自实际布局。
    const treeKey = (c) => `${c.x.toFixed(3)},${c.z.toFixed(3)}`;
    assert.deepEqual(new Set(trees.map(treeKey)), new Set([
        '-8.800,2.400', '8.800,2.400', '-9.400,-1.400', '9.400,-1.400',
    ]));
    assert.ok(trees.some((c) => Math.abs(c.r - 0.17) < 1e-9));
    assert.ok(trees.some((c) => Math.abs(c.r - 0.17 * 0.86) < 1e-9));
    assert.ok(urns.every((c) => c.r <= 0.33 + 1e-9 && c.h <= 1.0 + 1e-9));

    // 主拱外脚/侧拱外脚与花器同心，不重复注册；侧拱内脚保留窄金属碰撞。
    assert.ok(!arches.some((c) => Math.hypot(c.x - 4.1, c.z - 3.65) < 0.03));
    assert.ok(!arches.some((c) => Math.hypot(c.x + 4.1, c.z - 3.65) < 0.03));
    assert.ok(arches.some((c) => Math.hypot(c.x - 3.3034, c.z - 1.9312) < 0.005 && Math.abs(c.r - 0.044) < 1e-9));
    assert.ok(arches.every((c) => c.r <= 0.062 + 1e-9), '拱脚必须是窄碰撞');

    // 所有碰撞体都在桌椅/蛋糕/花草/飘带之外：离桌心至少 3.5m（椅背外沿 3.12m）。
    assert.ok(p.colliders.every((c) => Math.hypot(c.x, c.z) > 3.5));
    // 主位（−Z）与蛋糕台方向没有任何布景碰撞。
    const mainLocalZ = CAKE_STAND_XZ[1] - TABLE_Z;
    assert.ok(p.colliders.every((c) => c.z > mainLocalZ + 1.5));
});

test('宴会入口/主位/座位圈/门下通道保持可通行（只有窄脚与树干挡人）', () => {
    const root = makeRoot(TABLE_X, TABLE_Z);
    const release = registerDecorColliders(root, plan().colliders);
    const hit = (x, z, y = 0) => pushDecor({ x: TABLE_X + x, y, z: TABLE_Z + z }, CHAR_R);
    try {
        // 主位与从主位走向桌沿的通道。
        assert.equal(hit(CAKE_STAND_XZ[0] - TABLE_X, CAKE_STAND_XZ[1] - TABLE_Z), false);
        for (let z = CAKE_STAND_XZ[1] - TABLE_Z; z <= -2.82; z += 0.1) {
            assert.equal(hit(0, z), false, `主位通道 z=${z.toFixed(2)} 被布景挡住`);
        }
        // 主拱正下方与侧拱正下方。
        for (const x of [-2.8, -1.4, 0, 1.4, 2.8]) {
            assert.equal(hit(x, 3.65), false, `主拱下 x=${x} 被挡住`);
        }
        assert.equal(hit(4.9, 1.1), false, '右侧拱下被挡住');
        assert.equal(hit(-4.9, 1.1), false, '左侧拱下被挡住');
        // 15 席座位圈（r=2.82）都还能站人（椅子本身另算）。
        for (let k = 0; k < 15; k++) {
            const a = -Math.PI / 2 + (k * 2 * Math.PI) / 15;
            assert.equal(hit(2.82 * Math.cos(a), 2.82 * Math.sin(a)), false, `第 ${k} 席被布景挡住`);
        }
    } finally {
        release();
    }
});

test('左树与月牙石桌排除区重叠：注册的树碰撞能推出，且不会把角色塞进桌面', () => {
    const p = plan();
    const leftTree = p.colliders.find((c) => c.kind === 'tree' && Math.abs(c.x + 8.8) < 1e-9);
    assert.ok(leftTree, '缺少左侧宴会树碰撞');
    const tx = TABLE_X + leftTree.x, tz = TABLE_Z + leftTree.z;
    // 树心确实落在月牙桌「含角色半径」的排除椭圆内（所以需要合并收敛）。
    const wx = tx - DESK_XZ[0], wz = tz - DESK_XZ[1];
    const c = Math.cos(DESK_YAW), s = Math.sin(DESK_YAW);
    const lx = wx * c - wz * s, lz = wx * s + wz * c;
    const q = (lx / (DESK_HALF_X + CHAR_R)) ** 2 + (lz / (DESK_HALF_Z + CHAR_R)) ** 2;
    assert.ok(q < 1, `左树心不在月牙桌排除区内 q=${q}`);

    const root = makeRoot(TABLE_X, TABLE_Z);
    const release = registerDecorColliders(root, [leftTree]);
    try {
        // 树心 → 被推出到树半径 + 角色半径之外。
        const pt = { x: tx, y: 0, z: tz };
        assert.equal(pushDecor(pt, CHAR_R), true);
        assert.ok(Math.hypot(pt.x - tx, pt.z - tz) >= leftTree.r + CHAR_R - 1e-6);
    } finally {
        release();
    }
});

/* ── 阶段/显隐：跑真实 GameLayer 的 JSX 分支，确认桌椅与 FeastDecor 共用 showFeast ── */
function loadGameLayer(state) {
    const source = readFileSync(new URL('../src/components/game/GameLayer.tsx', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS,
    } });
    const store = Object.assign((select) => select(state), { getState: () => state });
    const Banquet = function Banquet() {};
    const FeastDecor = function FeastDecor() {};
    const noop = () => {};
    const imports = {
        'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
        react: { useEffect: noop, useMemo: (fn) => fn(), useRef: (current) => ({ current }) },
        '@react-three/fiber': { useFrame: noop, useThree: noop },
        'three/webgpu': {},
        '../../core/store/gameStore': { useGameStore: store },
        '../../core/world/moonPanel': { moon: { locked: false, active: false } },
        '../../core/utils/query': { QNUM: (_k, d) => d },
        '../../core/game/layout': {},
        '../../core/game/copy': { LETTERS: [], NPCS: [], POINT_COPY: {}, QUESTS: [], STAND_CHAT: {}, FEAST_CHAT: {}, FINAL_NOTE: '' },
        '../../core/game/questStore': { useGameStore2: store, canDeliver: () => false, questOfNpc: () => null },
        '../../core/game/interact': { registerInteractable: noop, updateNearest: noop, clearNearest: noop, startInteractKey: noop, interactState: {} },
        '../../ui/guideState': { setGuide: noop },
        '../../ui/npcMapState': { setNpcMarks: noop },
        '../../core/game/autowalk': { cancelNav: noop, navActiveId: noop, navState: {}, navStep: noop, questInteractTarget: noop, toggleAutowalk: noop },
        '../../core/worldRegions': { nearestRegionCenter: noop },
        '../../core/world/locomotion': { markTeleport: noop },
        './DeskProps': { DeskProps: noop },
        './CollectProps': { CollectProps: noop },
        '../npc/NpcCrowd': { VenueNpcCrowd: noop, NPC_ROSTER: [], npcStandSpots: () => [], npcSeatSpots: () => [] },
        '../venue/Banquet': { Banquet },
        '../venue/FeastDecor': { FeastDecor },
        '../../core/world/keepOut': { setKeepOutProps: noop },
        '../grass/hooks/useGrassUniforms': { syncKeepOutUniforms: noop },
        './PhotoSnap': { PhotoSnap: noop },
        './QuestArrow': { QuestArrow: noop },
        '../flower/FlowerClusters': { FlowerClusters: noop },
    };
    const exports = {};
    new Function('require', 'exports', 'window', outputText)(
        (key) => imports[key] ?? {}, exports, { location: { search: '' } },
    );
    return {
        Banquet, FeastDecor,
        render: () => {
            const layer = exports.GameLayer();
            const find = (type) => layer.props.children.find((e) => e?.type === type);
            return { banquet: find(Banquet)?.props, decor: find(FeastDecor)?.props };
        },
    };
}

test('阶段同步：开场/委托中不显示宴会装饰，末个交付收尾前仍隐藏，收尾后桌椅与 FeastDecor 同时显示，重开无残留', () => {
    const state = {
        phase: 'letter', delivered: [], accepted: [], collected: {}, picked: {},
        writingIndex: -1, lettersReady: false, lettersSent: false, cakeCut: false,
        dialog: null, photo: null, pendingFeast: false, albumOpen: false, fade: null,
    };
    const gl = loadGameLayer(state);
    const check = (visible, prepare) => {
        const { banquet, decor } = gl.render();
        assert.ok(banquet && decor, '缺少 Banquet 或 FeastDecor');
        assert.equal(banquet.visible, visible, 'Banquet 可见性与 showFeast 不一致');
        assert.equal(decor.visible, visible, 'FeastDecor 可见性与 showFeast 不一致');
        assert.equal(decor.prepare, prepare, 'FeastDecor prepare 只应在委托后段隐藏预热');
    };
    check(false, false); // 刚进游戏
    state.phase = 'quest';
    check(false, false); // 委托早期
    state.delivered = Array(7).fill('q');
    check(false, false); // 未到预热阈值
    state.delivered = Array(8).fill('q');
    check(false, true); // 只隐藏预热
    state.delivered = Array(12).fill('q');
    check(false, true);
    state.delivered = Array(13).fill('q'); // 末个已交付但对话未收尾（pendingFeast）
    state.pendingFeast = true;
    check(false, true);
    state.phase = 'feast'; // 对话收尾，pendingFeast 兑现
    state.pendingFeast = false;
    check(true, false);
    state.phase = 'done';
    check(true, false);
    // 重开：回到写信阶段，两者同时隐藏且不再预热。
    state.phase = 'letter';
    state.delivered = [];
    check(false, false);
});

test('FeastDecor 实际构建：prepare/隐藏时不挡人，显示后 18 个碰撞体生效，卸载后无残留', async () => {
    const threeWebgpu = await import('three/webgpu');
    const { mergeGeometries } = await import('three/addons/utils/BufferGeometryUtils.js');
    const reactJsx = createRequire(import.meta.url)('react/jsx-runtime');
    const query = await import('../src/core/utils/query.ts');
    const worldRegions = await import('../src/core/worldRegions.ts');
    const layout = await import('../src/core/game/layout.ts');
    const decor = await import('../src/core/world/decorCollision.ts');
    const ribbons = await import('../src/components/venue/feastRibbons.ts');
    const trim = await import('../src/components/venue/tableTrim.ts');
    const canopy = await import('../src/components/venue/ringCanopy.ts');
    const warm = await import('../src/components/venue/banquetWarm.ts');
    const fg = await import('../src/components/venue/feastGeometry.ts');
    const noop = () => {};
    const imports = {
        react: { useEffect: noop, useLayoutEffect: noop, useRef: (c) => ({ current: c }), useState: (v) => [v, noop] },
        '@react-three/fiber': { useFrame: noop, useThree: () => ({ scene: null }) },
        'react/jsx-runtime': reactJsx,
        'three/webgpu': threeWebgpu,
        'three/addons/utils/BufferGeometryUtils.js': { mergeGeometries },
        '../../core/utils/query': query,
        '../../core/worldRegions': worldRegions,
        '../../core/game/layout': layout,
        '../../core/world/decorCollision': decor,
        './Banquet': {
            BANQUET_X: layout.BANQUET_XZ[0], BANQUET_Z: layout.BANQUET_XZ[1],
            BANQUET_YAW: Math.PI / 2, TABLE_H: 0.78, TABLE_R: 2.4,
        },
        './feastRibbons': ribbons,
        './tableTrim': trim,
        './ringCanopy': canopy,
        './banquetWarm': warm,
        './feastGeometry': fg,
    };
    const source = readFileSync(new URL('../src/components/venue/FeastDecor.tsx', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    } });
    const exports = {};
    new Function('require', 'exports', 'window', 'console', outputText)(
        (key) => imports[key] ?? {}, exports, globalThis.window,
        { log: noop, warn: noop, error: noop },
    );
    const { buildFeastDecor, disposeFeastGroup } = exports;
    assert.ok(buildFeastDecor && disposeFeastGroup, 'FeastDecor 构建/释放入口缺失');
    const g = buildFeastDecor();
    assert.equal(g.visible, false, 'prepare 期建好的组必须默认隐藏');
    assert.equal(g.userData.colliders.length, 18);
    assert.equal(decorColliderCount(), 0, '隐藏组不得产生可见碰撞');

    const tree = g.userData.colliders.find((c) => c.kind === 'tree');
    const p = { x: g.position.x + tree.x, y: g.position.y + tree.y, z: g.position.z + tree.z };
    assert.equal(pushDecor(p, CHAR_R), false, '隐藏的 FeastDecor 不得挡人');

    g.visible = true;
    assert.equal(decorColliderCount(), 18);
    assert.equal(pushDecor(p, CHAR_R), true, '显示后树干应挡人');
    assert.ok(Math.hypot(p.x - (g.position.x + tree.x), p.z - (g.position.z + tree.z)) >= tree.r + CHAR_R - 1e-6);

    disposeFeastGroup(g);
    assert.equal(decorColliderCount(), 0);
    assert.equal(pushDecor(p, CHAR_R), false, '卸载后不得留下隐形碰撞');
});
