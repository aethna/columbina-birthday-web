import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const src = new URL('../src/', import.meta.url);
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src.href) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };
const core = name => import(new URL(`core/${name}.ts`, src));

function transpile(path) {
    const { outputText } = ts.transpileModule(readFileSync(new URL(path, src), 'utf8'), {
        compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX,
            target: ts.ScriptTarget.ES2022,
            module: ts.ModuleKind.CommonJS,
        },
    });
    return outputText;
}

function load(path, modules) {
    const exports = {};
    new Function('require', 'exports', transpile(path))(id =>
        modules[id] ?? modules[id.split('/').at(-1)] ?? (() => null), exports);
    return exports;
}

test('PhotoBar 正式与 ?testbtns=1 均无「完成当前任务」，保留初始化/相册/拍照', () => {
    const labelsFor = (testbtns) => {
        const state = {
            shots: [], albumOpen: false, cakeCut: false,
            openAlbum() {}, showToast() {}, reset() {},
        };
        const useGameStore2 = Object.assign(sel => sel(state), { getState: () => state });
        const gameState = { characterRef: { current: null } };
        const useGameStore = Object.assign(sel => sel(gameState), { getState: () => gameState });
        const IconButton = props => ({ props });
        const Tooltip = props => ({ props });
        const icon = props => ({ props });
        const modules = {
            react: { useCallback: fn => fn, useEffect() {} },
            'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
            '@mui/material': { IconButton, Tooltip },
            PhotoCamera: icon, PhotoLibrary: icon, RestartAlt: icon,
            questStore: { useGameStore2 },
            gameStore: { useGameStore },
            PhotoSnap: { snapPhoto: () => false },
            interact: { clearNearest() {} },
            layout: { SPAWN_XZ: [0, 0], SPAWN_YAW: 0 },
            guideState: { setGuide() {}, setQuestArrow() {} },
            query: { QSTR: (k, d) => (k === 'testbtns' ? testbtns : d ?? null) },
        };
        const { PhotoBar } = load('ui/PhotoBar.tsx', modules);
        const labels = [];
        const walk = (o) => {
            if (Array.isArray(o)) { o.forEach(walk); return; }
            if (!o || typeof o !== 'object') return;
            if (o.props) {
                const label = o.props['aria-label'];
                if (typeof label === 'string') labels.push(label);
                walk(o.props.children);
            }
        };
        walk(PhotoBar());
        return labels;
    };

    for (const mode of [null, '1']) {
        const labels = labelsFor(mode);
        assert.ok(labels.includes('拍照'), `拍照 missing at testbtns=${mode}`);
        assert.ok(labels.includes('相册'), `相册 missing at testbtns=${mode}`);
        assert.ok(labels.includes('初始化'), `初始化 missing at testbtns=${mode}`);
        assert.equal(labels.some(l => l.includes('完成当前任务')), false,
            `完成当前任务 still present at testbtns=${mode}`);
    }
    const off = labelsFor('0');
    assert.ok(off.includes('拍照'));
    assert.ok(off.includes('相册'));
    assert.equal(off.includes('初始化'), false);
    assert.equal(off.some(l => l.includes('完成当前任务')), false);
});

const store = await core('game/questStore');
const { LETTERS, QUESTS } = await core('game/copy');
const { encodeQuestSave, decodeQuestSave } = await core('game/questSave');

function enterQuestWithDeps() {
    const st = store.useGameStore2;
    st.getState().reset();
    for (let i = 0; i < LETTERS.length; i++) st.getState().finishLetter();
    st.getState().setLettersReady();
    st.getState().sendLetters();
    assert.equal(st.getState().phase, 'quest');
    return st;
}

function deliverAllQuests(st) {
    for (let i = 0; i < QUESTS.length; i++) {
        const q = QUESTS[i];
        st.getState().acceptQuest(q.id);
        st.getState().deliverQuest(q.id);
        if (i < QUESTS.length - 1) {
            assert.equal(st.getState().phase, 'quest');
            assert.equal(st.getState().pendingFeast, false);
        }
    }
    return st;
}

test('questStore 不再暴露跳阶段/强制完成，13 项交付后必须对话收尾才进宴会', () => {
    const st = store.useGameStore2;
    st.getState().reset();
    assert.equal('setPhase' in st.getState(), false);
    assert.equal('finishAcceptedQuests' in st.getState(), false);

    deliverAllQuests(enterQuestWithDeps());
    assert.equal(st.getState().delivered.length, QUESTS.length);
    assert.equal(st.getState().phase, 'quest');
    assert.equal(st.getState().pendingFeast, true);

    st.getState().openDialog('npc', ['第一句', '第二句']);
    st.getState().nextDialogLine();
    assert.equal(st.getState().dialog.line, 1);
    assert.equal(st.getState().phase, 'quest');
    st.getState().nextDialogLine();
    assert.equal(st.getState().dialog, null);
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().pendingFeast, false);

    deliverAllQuests(enterQuestWithDeps());
    st.getState().openDialog('npc', ['只有一句']);
    assert.equal(st.getState().phase, 'quest');
    st.getState().closeDialog();
    assert.equal(st.getState().dialog, null);
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().pendingFeast, false);
});

test('closePhoto 无图不改状态，未切蛋糕或其它阶段只收图，切蛋糕后真实关图才推进 done', () => {
    const st = enterQuestWithDeps();
    st.getState().openPhoto('photo-in-quest.png', '委托中合影');
    st.getState().closePhoto();
    assert.equal(st.getState().photo, null);
    assert.equal(st.getState().photoSeen, false);
    assert.equal(st.getState().phase, 'quest');

    deliverAllQuests(enterQuestWithDeps());
    st.getState().openDialog('npc', ['一句']);
    st.getState().closeDialog();
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().cakeCut, false);

    const before = st.getState();
    st.getState().closePhoto();
    assert.equal(st.getState().photo, null);
    assert.equal(st.getState().photoSeen, before.photoSeen);
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().cakeCut, false);

    st.getState().openPhoto('photo-before-cake.png', '未切蛋糕合影');
    assert.ok(st.getState().photo);
    st.getState().closePhoto();
    assert.equal(st.getState().photo, null);
    assert.equal(st.getState().photoSeen, before.photoSeen);
    assert.equal(st.getState().phase, 'feast');
    assert.equal(st.getState().cakeCut, false);

    st.getState().cutCake();
    assert.equal(st.getState().cakeCut, true);
    st.getState().closePhoto();
    assert.equal(st.getState().photo, null);
    assert.equal(st.getState().photoSeen, false);
    assert.equal(st.getState().phase, 'feast');

    st.getState().openPhoto('/venue/game/photo_feast.png', '生日宴合影');
    assert.ok(st.getState().photo);
    st.getState().closePhoto();
    assert.equal(st.getState().photo, null);
    assert.equal(st.getState().photoSeen, true);
    assert.equal(st.getState().phase, 'done');
});

test('已完成存档的加载结果不受移除影响', () => {
    const doneState = {
        phase: 'done', lettersWritten: LETTERS.length, lettersReady: true, lettersSent: true,
        accepted: QUESTS.map(q => q.id), collected: {}, picked: {},
        delivered: QUESTS.map(q => q.id), cakeCut: true, photoSeen: true,
    };
    assert.equal(decodeQuestSave(encodeQuestSave(doneState)).phase, 'done');
    assert.equal(decodeQuestSave(encodeQuestSave({
        ...doneState, phase: 'feast', cakeCut: false, photoSeen: false,
    })).phase, 'feast');
});

test('__game 不再提供强制推进探针，保留正常读状态/坐标/寻路/相机入口', () => {
    const modules = {
        react: { useEffect() {}, useMemo: fn => fn(), useRef: current => ({ current }) },
        'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
        '@react-three/fiber': { useFrame() {} },
        query: { QNUM: (_k, d) => d, QSTR: () => null },
    };
    load('components/game/GameLayer.tsx', modules);
    const g = globalThis.window.__game;
    assert.ok(g, '__game missing');
    for (const k of ['setPhase', 'writeAll', 'sendAll', 'acceptAll', 'deliverAll', 'deliverOne', 'acceptOne', 'cutCake']) {
        assert.equal(k in g, false, `__game.${k} still present`);
    }
    assert.equal('finishAcceptedQuests' in g, false);
    for (const k of ['phase', 'letters', 'quests', 'deliveredIds', 'nearest', 'playerXZ', 'warp', 'nav', 'navTo', 'cam']) {
        assert.equal(typeof g[k], 'function', `__game.${k} missing`);
    }
});

test('受限产品文件不再包含被移除的跳阶段/强制完成标识', () => {
    const files = ['ui/PhotoBar.tsx', 'core/game/questStore.ts', 'components/game/GameLayer.tsx'];
    const tokens = ['finishAcceptedQuests', 'deliverAll', 'deliverOne', 'writeAll', 'sendAll', 'acceptAll', 'acceptOne', 'setPhase', 'TaskAltIcon'];
    for (const file of files) {
        const text = readFileSync(new URL(file, src), 'utf8');
        for (const token of tokens) assert.equal(text.includes(token), false, `${file} still contains ${token}`);
    }
});
