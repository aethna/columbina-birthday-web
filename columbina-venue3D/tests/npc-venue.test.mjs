import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

// 无浏览器的编排测试：跑实际 GameLayer 的 JSX 分支和坐标查询，不挂载 Canvas。
test('委托→宴会沿用同一群像边界，互动点与实际传入的站位/座位一一对应', () => {
    const src = readFileSync(new URL('../src/components/game/GameLayer.tsx', import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(src, { compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS,
    } });
    const stand = [{ x: 70, z: 10 }, { x: -12, z: 84 }];
    const seat = [{ x: -1, z: 1 }, { x: 4, z: 2 }];
    const state = { phase: 'quest', delivered: [], accepted: [] };
    const store = Object.assign(select => select(state), { getState: () => state });
    const crowd = {
        NPC_ROSTER: [{ id: 'a' }, { id: 'b' }], NpcCrowd() {}, VenueNpcCrowd() {},
        npcStandSpots: () => stand, npcSeatSpots: () => seat,
    };
    const imports = {
        'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
        react: { useEffect() {}, useRef: current => ({ current }) },
        '@react-three/fiber': { useThree() {}, useFrame() {} },
        '../../core/utils/query': { QNUM: (_, d) => d },
        '../../core/store/gameStore': { useGameStore: store },
        '../../core/game/questStore': { useGameStore2: store },
        '../npc/NpcCrowd': crowd,
    };
    const exports = {}, win = {};
    new Function('require', 'exports', 'window', outputText)(key => imports[key] ?? {}, exports, win);
    const render = () => exports.GameLayer().props.children.find(e => e?.props?.spots);
    const first = render();
    state.phase = 'feast';
    const next = render();
    assert.equal(next.key, first.key, '不能销毁缓存边界');
    assert.equal(first.type, crowd.VenueNpcCrowd);
    assert.equal(next.type, first.type);
    assert.equal(first.props.sit, false);
    assert.equal(next.props.sit, true);
    assert.equal(first.props.spots, stand);
    assert.equal(next.props.spots, seat);
    assert.deepEqual(win.__game.npcPos('b'), [-12, 84]);
    assert.deepEqual(win.__game.npcPos('b', true), [4, 2]);
    state.phase = 'letter';
    assert.equal(render(), undefined);
});
