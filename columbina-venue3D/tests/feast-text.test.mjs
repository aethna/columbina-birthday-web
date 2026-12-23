/**
 * V21 生日宴加载小剧场 —— 逻辑与组件行为测试。
 *
 * 纯逻辑直接 import feastText.ts 断言；FeastLoading.tsx 用 typescript 转译后在一套
 * 最小 hooks/timer 沙盒里渲染（项目没有 jsdom），从而真正验证：逐字打字、1.5 s 换句、
 * 长等待续编、ready 最终句、degraded 诚实提示、进度语义（仅正常就绪可 100%）、
 * 减少动效整句直出、以及卸载时定时器/媒体查询监听/阶段重挂载的清理。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as feastText from '../src/ui/feastText.ts';

const componentUrl = new URL('../src/ui/FeastLoading.tsx', import.meta.url);
const textUrl = new URL('../src/ui/feastText.ts', import.meta.url);
const componentSource = readFileSync(componentUrl, 'utf8');
const textSource = readFileSync(textUrl, 'utf8');

const transpiled = ts.transpileModule(componentSource, {
    fileName: 'FeastLoading.tsx',
    reportDiagnostics: true,
    compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
    },
});
const syntaxErrors = (transpiled.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
assert.deepEqual(syntaxErrors, [], 'FeastLoading.tsx 应能无错转译');
const componentJs = transpiled.outputText;

/* ───────────────────────────── 组件沙盒 ───────────────────────────── */

function jsxElement(type, props, key) {
    const resolvedKey = key !== undefined ? key : props && 'key' in props ? props.key : null;
    return { type, props: props ?? {}, key: resolvedKey ?? null };
}
const jsxRuntime = {
    jsx: jsxElement,
    jsxs: jsxElement,
    Fragment: Symbol.for('react.fragment'),
};

function createFeastHarness(initialProps, { reducedMotion = false } = {}) {
    const intervals = new Map();
    let nextTimerId = 1;
    let now = 0;

    function fakeSetInterval(fn, ms) {
        const id = nextTimerId++;
        intervals.set(id, { fn, ms, next: now + ms });
        return id;
    }
    function fakeClearInterval(id) {
        intervals.delete(id);
    }
    function advance(ms) {
        const target = now + ms;
        for (;;) {
            let pickId = null;
            let pickNext = Infinity;
            for (const [id, timer] of intervals) {
                if (timer.next <= target && timer.next < pickNext) {
                    pickNext = timer.next;
                    pickId = id;
                }
            }
            if (pickId === null) break;
            const timer = intervals.get(pickId);
            now = timer.next;
            timer.next = now + timer.ms;
            timer.fn();
        }
        now = target;
    }

    const mediaListeners = new Set();
    const mediaQuery = {
        get matches() {
            return reducedMotion;
        },
        addEventListener(type, fn) {
            if (type === 'change') mediaListeners.add(fn);
        },
        removeEventListener(type, fn) {
            if (type === 'change') mediaListeners.delete(fn);
        },
    };
    const win = { matchMedia: () => mediaQuery };

    let currentProps = { ...initialProps };
    let currentInst = null;
    let hookIndex = 0;
    let rendering = false;
    let dirty = false;
    let Component = null;
    let rootTree = null;
    const live = new Map();

    function requestRender() {
        if (rendering) {
            dirty = true;
            return;
        }
        renderNow();
    }

    const reactHooks = {
        useState(initial) {
            const inst = currentInst;
            const i = hookIndex++;
            if (inst.hooks[i] === undefined) {
                inst.hooks[i] = { value: typeof initial === 'function' ? initial() : initial };
            }
            const slot = inst.hooks[i];
            return [
                slot.value,
                (next) => {
                    const value = typeof next === 'function' ? next(slot.value) : next;
                    if (Object.is(value, slot.value)) return;
                    slot.value = value;
                    requestRender();
                },
            ];
        },
        useEffect(fn, deps) {
            const inst = currentInst;
            const i = hookIndex++;
            const prev = inst.hooks[i];
            let changed = !prev || !prev.deps;
            if (!changed) {
                changed = deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
            }
            if (changed) inst.pending.push({ i, fn, deps, prevCleanup: prev && prev.cleanup });
        },
        useRef(initial) {
            const inst = currentInst;
            const i = hookIndex++;
            if (inst.hooks[i] === undefined) inst.hooks[i] = { current: initial };
            return inst.hooks[i];
        },
    };

    function unmountAt(prefix) {
        for (const [path, inst] of [...live]) {
            if (path === prefix || path.startsWith(`${prefix}>`)) {
                for (const slot of inst.hooks) {
                    if (slot && typeof slot.cleanup === 'function') slot.cleanup();
                }
                live.delete(path);
            }
        }
    }

    function renderNode(node, path) {
        if (node === null || node === undefined || typeof node === 'boolean') return node;
        if (typeof node === 'string' || typeof node === 'number') return node;
        if (Array.isArray(node)) return node.map((child, i) => renderNode(child, `${path}.${i}`));
        if (typeof node !== 'object' || !('type' in node)) return node;

        if (typeof node.type === 'function') {
            let inst = live.get(path);
            if (inst && (inst.type !== node.type || inst.key !== node.key)) {
                unmountAt(path);
                inst = undefined;
            }
            if (!inst) {
                inst = { type: node.type, key: node.key, hooks: [], pending: [] };
                live.set(path, inst);
            }
            return renderComponent(inst, node.props, path);
        }

        if (node.props && 'children' in node.props) {
            return {
                type: node.type,
                props: { ...node.props, children: renderNode(node.props.children, `${path}.c`) },
            };
        }
        return node;
    }

    function renderComponent(inst, props, path) {
        const savedInst = currentInst;
        const savedIndex = hookIndex;
        currentInst = inst;
        hookIndex = 0;
        const output = inst.type(props);
        currentInst = savedInst;
        hookIndex = savedIndex;
        return renderNode(output, `${path}>0`);
    }

    function renderNow() {
        rendering = true;
        dirty = false;
        rootTree = renderNode(jsxElement(Component, currentProps, null), 'root');
        for (const [path, inst] of [...live]) {
            if (!live.has(path)) continue;
            const pending = inst.pending;
            inst.pending = [];
            for (const p of pending) {
                if (typeof p.prevCleanup === 'function') p.prevCleanup();
                const entry = inst.hooks[p.i] ?? {};
                entry.deps = p.deps;
                entry.cleanup = undefined;
                inst.hooks[p.i] = entry;
                const cleanup = p.fn();
                if (typeof cleanup === 'function') entry.cleanup = cleanup;
            }
        }
        rendering = false;
        if (dirty) {
            dirty = false;
            renderNow();
        }
    }

    const module = { exports: {} };
    function requireModule(name) {
        if (name === 'react') return reactHooks;
        if (name === 'react/jsx-runtime') return jsxRuntime;
        if (name === './feastText') return feastText;
        throw new Error(`FeastLoading 引入了未预期的依赖: ${name}`);
    }
    const loader = new Function(
        'require',
        'module',
        'exports',
        'setInterval',
        'clearInterval',
        'performance',
        'window',
        componentJs,
    );
    loader(requireModule, module, module.exports, fakeSetInterval, fakeClearInterval, { now: () => now }, win);
    Component = module.exports.FeastLoading;
    assert.equal(typeof Component, 'function', '应导出 named export function FeastLoading');

    renderNow();

    return {
        advance,
        setProps(next) {
            currentProps = { ...currentProps, ...next };
            renderNow();
        },
        unmount() {
            unmountAt('root');
        },
        tree: () => rootTree,
        line: () => lineOf(rootTree),
        percent: () => progressNode(rootTree).props['aria-valuenow'],
        barWidth: () => barFill(rootTree).props.style.width,
        barTransition: () => barFill(rootTree).props.style.transition,
        phase: () => rootProps(rootTree)['data-feast-phase'],
        intervalCount: () => intervals.size,
        mediaListenerCount: () => mediaListeners.size,
    };
}

function walk(node, visit) {
    if (node === null || node === undefined || typeof node !== 'object') return;
    if (Array.isArray(node)) {
        for (const child of node) walk(child, visit);
        return;
    }
    if (!node.type && !node.props) return;
    visit(node);
    if (node.props && 'children' in node.props) walk(node.props.children, visit);
}

function textOf(node) {
    if (node === null || node === undefined || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (node.props) {
        if (node.props.style && node.props.style.visibility === 'hidden') return '';
        return textOf(node.props.children);
    }
    return '';
}

function findBy(tree, predicate) {
    let found = null;
    walk(tree, (node) => {
        if (!found && predicate(node)) found = node;
    });
    return found;
}

function rootProps(tree) {
    return findBy(tree, (n) => n.props && n.props['data-feast-phase'] !== undefined).props;
}

function lineOf(tree) {
    const el = findBy(tree, (n) => n.props && n.props['data-feast-line'] !== undefined);
    assert.ok(el, '应渲染 [data-feast-line] 文案节点');
    return textOf(el.props.children);
}

function progressNode(tree) {
    const el = findBy(tree, (n) => n.props && n.props.role === 'progressbar');
    assert.ok(el, '应渲染 role=progressbar');
    return el;
}

function barFill(tree) {
    const bar = progressNode(tree);
    const fill = findBy(bar.props.children, (n) => n.props && n.props.style && 'width' in n.props.style);
    assert.ok(fill, '进度条应有填充层');
    return fill;
}

/** 按 50 ms 节拍推进并断言：逐字只增不减、每次最多多一字，且最终打完整句。 */
function typeOut(harness, expected, ticks = 14) {
    let prev = Array.from(harness.line()).length;
    assert.equal(prev, 0, '逐字应从空句开始');
    for (let i = 0; i < ticks; i++) {
        harness.advance(50);
        const len = Array.from(harness.line()).length;
        const total = Array.from(expected).length;
        assert.ok(len >= prev, `逐字不应回退：${prev} → ${len}`);
        assert.ok(len - prev <= 1, `每个节拍最多多出一个字：${prev} → ${len}`);
        assert.ok(len <= total, `不应超出整句字数：${len} > ${total}`);
        prev = len;
    }
    assert.equal(harness.line(), expected, '700 ms 时整句应已打完');
}

/* ───────────────────────────── 纯逻辑 ───────────────────────────── */

test('文案与顺序：四句主文案严格按指定顺序，最终句/降级提示精确，续编句含琳妮特红茶与菲林斯野花', () => {
    assert.deepEqual([...feastText.FEAST_CORE_LINES], [
        '伊涅芙正在帮忙摆桌子',
        '派蒙正在偷吃蛋糕',
        '荧正在拦住派蒙',
        '芙宁娜正在架设机位',
    ]);
    assert.equal(feastText.FEAST_FINAL_TEXT, '会场已经就绪，大家都在等你');
    assert.equal(feastText.FEAST_DEGRADED_TEXT, '部分内容未就绪，先带你入场');
    assert.ok(feastText.FEAST_EXTRA_LINES.length >= 2);
    assert.ok(feastText.FEAST_EXTRA_LINES.some((line) => line.includes('琳妮特') && line.includes('红茶')));
    assert.ok(feastText.FEAST_EXTRA_LINES.some((line) => line.includes('菲林斯') && line.includes('野花')));
    assert.deepEqual(feastText.FEAST_LINES.slice(0, 4), [...feastText.FEAST_CORE_LINES]);
    assert.deepEqual(feastText.FEAST_LINES.slice(4), [...feastText.FEAST_EXTRA_LINES]);
});

test('节奏：1.45~1.7 s/句、四句约 6 s、逐字 0.7 s 内打完（首句 < 1.2 s 可读完）', () => {
    assert.ok(feastText.FEAST_LINE_MS >= 1450 && feastText.FEAST_LINE_MS <= 1700);
    assert.ok(Math.abs(feastText.FEAST_LINE_MS * 4 - 6000) <= 100);
    assert.ok(feastText.FEAST_TYPE_DONE_MS <= 1200);
    assert.ok(feastText.FEAST_TYPE_DONE_MS < feastText.FEAST_LINE_MS);

    for (const line of [...feastText.FEAST_LINES, feastText.FEAST_FINAL_TEXT, feastText.FEAST_DEGRADED_TEXT]) {
        const total = Array.from(line).length;
        assert.equal(feastText.revealedChars(line, 0, false), 0, `${line} 起始应无字`);
        assert.equal(feastText.revealedChars(line, -100, false), 0, `${line} 负数时间按 0`);
        assert.equal(feastText.revealedChars(line, Number.NaN, false), 0, `${line} NaN 时间按 0`);
        assert.equal(feastText.revealedChars(line, feastText.FEAST_TYPE_DONE_MS, false), total, `${line} 应在 0.68 s 打完全句`);
        assert.equal(feastText.revealedChars(line, feastText.FEAST_LINE_MS, false), total, `${line} 句末仍为整句`);
        assert.equal(feastText.revealedChars(line, 0, true), total, `${line} 减少动效应整句直出`);
        let prev = 0;
        for (let t = 0; t <= feastText.FEAST_LINE_MS; t += 10) {
            const n = feastText.revealedChars(line, t, false);
            assert.ok(n >= prev && n <= total, `${line} 逐字应单调不减且有界 t=${t}`);
            prev = n;
        }
    }
    assert.equal(feastText.revealedChars(feastText.FEAST_CORE_LINES[0], 1200, false), Array.from(feastText.FEAST_CORE_LINES[0]).length);
    // 短句最早在起点后 80 ms 出第一字；单字步进不小于 50 ms（50 ms 节拍不会一次蹦两字）。
    assert.equal(feastText.revealedChars(feastText.FEAST_CORE_LINES[0], feastText.FEAST_TYPE_START_MS, false), 1);
    for (const line of feastText.FEAST_LINES) {
        const n = Array.from(line).length;
        if (n > 1) assert.ok(feastText.charStepMs(n) >= 50, `${line} 步进 ${feastText.charStepMs(n)} 应 ≥ 50 ms`);
    }
});

test('轮换与长等待：每 1.5 s 换句，四句 6 s 顺次播完，第 5 句起续编并在长时间里循环不空场', () => {
    const lines = feastText.FEAST_LINES;
    assert.equal(feastText.lineAt(0), lines[0]);
    assert.equal(feastText.lineAt(1499), lines[0]);
    assert.equal(feastText.lineAt(1500), lines[1]);
    assert.equal(feastText.lineAt(3000), lines[2]);
    assert.equal(feastText.lineAt(4500), lines[3]);
    assert.equal(feastText.lineAt(5999), lines[3]);
    assert.ok(feastText.lineAt(6000).includes('琳妮特'), '6 s 后应轮到续编句');
    assert.ok(feastText.lineAt(7500).includes('菲林斯'));
    assert.equal(feastText.lineAt(-1), lines[0]);
    assert.equal(feastText.lineAt(Number.NaN), lines[0]);

    const cycle = lines.length * feastText.FEAST_LINE_MS;
    assert.equal(feastText.lineAt(cycle), lines[0], '一轮播完回到第一句');
    assert.equal(feastText.lineAt(cycle * 500 + 1500), lines[1], '长等待中持续循环');
    for (let t = 0; t < 120000; t += 500) {
        assert.ok(lines.includes(feastText.lineAt(t)), `t=${t} 应始终有句可播`);
    }
});

test('阶段、最终句与进度语义：仅正常就绪可显示 100%，组件不改写 progress', () => {
    assert.equal(feastText.feastPhase(false, false), 'loading');
    assert.equal(feastText.feastPhase(true, false), 'ready');
    assert.equal(feastText.feastPhase(false, true), 'degraded');
    assert.equal(feastText.feastPhase(true, true), 'degraded', 'degraded 优先于 ready');

    assert.equal(feastText.feastTextAt('ready', 0), feastText.FEAST_FINAL_TEXT);
    assert.equal(feastText.feastTextAt('ready', 1e9), feastText.FEAST_FINAL_TEXT, '最终句不循环');
    assert.equal(feastText.feastTextAt('degraded', 0), feastText.FEAST_DEGRADED_TEXT);
    assert.equal(feastText.feastTextAt('degraded', 60000), feastText.FEAST_DEGRADED_TEXT);
    assert.notEqual(feastText.FEAST_DEGRADED_TEXT, feastText.FEAST_FINAL_TEXT);
    assert.equal(feastText.feastTextAt('loading', 1500), feastText.FEAST_CORE_LINES[1]);

    assert.equal(feastText.progressPercent(0.42, false, false), 42);
    assert.equal(feastText.progressPercent(0.29, false, false), 29, '浮点误差不应少 1%');
    assert.equal(feastText.progressPercent(1, false, false), 99, '加载中即使 progress=1 也不渲染 100%');
    assert.equal(feastText.progressPercent(1, true, true), 99, 'degraded + ready 不渲染 100%');
    assert.equal(feastText.progressPercent(0.6, true, true), 60);
    assert.equal(feastText.progressPercent(0.6, true, false), 60, 'ready 不篡改进度数值，只解除 99 上限');
    assert.equal(feastText.progressPercent(1, true, false), 100);
    assert.equal(feastText.progressPercent(1.5, true, false), 100);
    assert.equal(feastText.progressPercent(-1, false, false), 0);
    assert.equal(feastText.progressPercent(Number.NaN, false, false), 0);
    assert.equal(feastText.progressPercent(0, false, false), 0);

    let last = -1;
    for (let p = 0; p <= 1.0001; p += 0.01) {
        const pct = feastText.progressPercent(p, false, false);
        assert.ok(Number.isInteger(pct) && pct >= 0 && pct <= 99);
        assert.ok(pct >= last, '进度展示应随 progress 单调不减');
        last = pct;
    }
    for (const ready of [false, true]) {
        for (const degraded of [false, true]) {
            for (const p of [-1, 0, 0.5, 0.999, 1, 2, Number.NaN]) {
                const pct = feastText.progressPercent(p, ready, degraded);
                assert.ok(Number.isInteger(pct) && pct >= 0 && pct <= 100);
                if (degraded || !ready) assert.ok(pct <= 99, `非正常就绪不得 100%：ready=${ready} degraded=${degraded} p=${p}`);
            }
        }
    }
});

/* ───────────────────────────── 源码契约 ───────────────────────────── */

test('源码契约：named export 签名、仅依赖 react/feastText、全屏防点击、无外部资源、减少动效、无动画关键帧', () => {
    assert.ok(
        componentSource.includes(
            'export function FeastLoading({ progress, ready, degraded }: { progress: number; ready: boolean; degraded: boolean })',
        ),
        '应保持指定的 named export 签名',
    );
    assert.ok(componentSource.includes("} from './feastText';"));
    assert.ok(
        !/https?:\/\/|url\((?!['"]?#)|\.(?:png|jpe?g|webp|gif|svg|mp3|mp4|woff2?)\b/i.test(componentSource),
        '不应引用外部资源（仅允许 url(#id) 这类内联 SVG 引用）',
    );
    assert.ok(!textSource.includes('http'), 'feastText 不应引用外部资源');
    assert.ok(!/@keyframes|animation\s*:|animationName|transition\s*:.*infinite/i.test(componentSource), '不应有 CSS 关键帧/闪烁动画');
    assert.ok(componentSource.includes("pointerEvents: 'auto'"), '遮罩必须接收点击以挡住底层控件');
    assert.ok(componentSource.includes("position: 'fixed'") && componentSource.includes('inset: 0'), '必须全屏固定覆盖');
    assert.ok(componentSource.includes('zIndex: 10000'), '层级应压过现有 UI（LoadingScreen 9999）');
    assert.ok(componentSource.includes("touchAction: 'none'") && componentSource.includes("userSelect: 'none'"));
    assert.ok(componentSource.includes('overflow: \'hidden\'') || componentSource.includes('overflow: \'hidden\''));
    assert.ok(componentSource.includes('<FeastStage key={phase}'), '阶段切换时内容层应重挂载，计时从 0 开始');
    assert.ok(/return \(\) => clearInterval\(id\)/.test(componentSource), '卸载必须清理定时器');
    assert.ok(/return;[\s\S]*query\.addEventListener\('change', onChange\);[\s\S]*return \(\) => query\.removeEventListener\('change', onChange\);/.test(componentSource), '媒体查询监听必须成对清理');
    assert.ok(componentSource.includes("'(prefers-reduced-motion: reduce)'"), '应尊重减少动效');
    assert.ok(!/<pattern\b|patternUnits|feast-star-tile/.test(componentSource), '背景不得使用平铺重复星纹');
    assert.ok(componentSource.includes('transition: reducedMotion ? \'none\' :'), '减少动效时进度条不应补间');
    assert.ok(!/\bsetTimeout\b/.test(componentSource), '不应用 setTimeout 延迟退出或安排卸载');
    assert.ok(!/\bsetProgress\b|progress\s*\+=\s*1|progress\s*\+\+/.test(componentSource), '不得改写调用方进度');
    assert.ok(!/useGameStore|questStore|blackFade|BlackFade/.test(componentSource), '纯展示组件不应接入 store 或既有 UI');
    assert.ok(/minHeight: '3\.4em'/.test(componentSource), '文案区应预留两行高度，换句不跳动');
    assert.ok(componentSource.includes('env(safe-area-inset-top)'), '应兼容窄屏安全区');
    assert.ok(componentSource.includes('role="progressbar"') && componentSource.includes('aria-valuenow={percent}'));
    assert.ok(componentSource.includes("visibility: i < shown ? 'visible' : 'hidden'"), '逐字用显隐占位而非透明度闪烁');
    assert.ok(textSource.includes('ready && !degraded') || feastText.feastPhase(true, true) === 'degraded');
});

/* ───────────────────────────── 组件行为 ───────────────────────────── */

test('组件行为：逐字打字 → 1.5 s 换句 → 四句播完续编 → 长等待循环 → 进度更新不重置逐字', () => {
    const h = createFeastHarness({ progress: 0.2, ready: false, degraded: false });
    assert.equal(h.phase(), 'loading');
    assert.equal(h.line(), '', '起始不抢先显示任何字');
    assert.equal(h.percent(), 20);
    assert.equal(h.barWidth(), '20%', '进度条宽度与数字同口径');
    assert.equal(h.intervalCount(), 1, '挂载期间只有一支逐字节拍定时器');

    typeOut(h, feastText.FEAST_CORE_LINES[0]);

    h.advance(800); // 1500 ms：换到第二句
    assert.equal(h.line(), '', '换句后从头逐字');
    typeOut(h, feastText.FEAST_CORE_LINES[1]);

    h.advance(2300); // 4500 ms：第四句开头
    assert.equal(h.line(), '');
    typeOut(h, feastText.FEAST_CORE_LINES[3]);

    h.advance(800); // 6000 ms：续编第一句
    assert.equal(h.line(), '');
    typeOut(h, '琳妮特正在沏红茶');

    h.advance(800); // 7500 ms：续编第二句
    assert.equal(h.line(), '');
    typeOut(h, '菲林斯正在摆野花');

    h.advance(60000); // 很长时间后仍正常循环
    assert.ok(feastText.FEAST_LINES.includes(h.line()), `长等待中应仍为合法句子：${h.line()}`);
    assert.equal(h.line(), feastText.lineAt(68200));

    h.advance(800); // 69000 ms = 下一句开头
    h.advance(100); // 出第一个字
    const oneChar = h.line();
    assert.equal(Array.from(oneChar).length, 1);
    h.setProps({ progress: 0.55 }); // 只改进度，不应重置逐字/换句计时
    assert.equal(h.line(), oneChar, 'progress 变化不应重置当前句的逐字进度');
    assert.equal(h.percent(), 55);

    h.unmount();
    assert.equal(h.intervalCount(), 0);
    assert.equal(h.mediaListenerCount(), 0);
});

test('组件行为：ready 后从 0 逐字打最终句、显示 100%、不再循环；卸载后定时器与监听全部清理、文本不再变化', () => {
    const h = createFeastHarness({ progress: 0.9, ready: false, degraded: false });
    h.advance(700);
    assert.equal(h.line(), feastText.FEAST_CORE_LINES[0]);

    h.setProps({ progress: 1, ready: true });
    assert.equal(h.phase(), 'ready');
    assert.equal(h.line(), '', '最终句应从头逐字');
    assert.equal(h.percent(), 100, '正常就绪才渲染 100%');
    assert.equal(h.barWidth(), '100%');
    assert.equal(h.intervalCount(), 1, '阶段切换后旧定时器应已清理，只留新的一支');
    assert.equal(h.mediaListenerCount(), 1, '阶段切换后媒体查询监听应已替换，不应叠加');

    typeOut(h, feastText.FEAST_FINAL_TEXT);
    h.advance(5000);
    assert.equal(h.line(), feastText.FEAST_FINAL_TEXT, '最终句打完不应回绕成加载句');
    assert.equal(h.percent(), 100);
    assert.equal(h.phase(), 'ready');
    assert.equal(h.intervalCount(), 1);

    const before = h.line();
    h.unmount();
    assert.equal(h.intervalCount(), 0, '卸载应 clearInterval');
    assert.equal(h.mediaListenerCount(), 0, '卸载应移除 matchMedia 监听');
    h.advance(10000);
    assert.equal(h.line(), before, '卸载后不再触发任何渲染/变化');
});

test('组件行为：degraded 收尾改为诚实提示且绝不渲染 100%；ready 与 degraded 同时为真时以 degraded 为准', () => {
    const loadingFull = createFeastHarness({ progress: 1, ready: false, degraded: false });
    assert.equal(loadingFull.percent(), 99, '加载中 progress=1 也只到 99%');
    assert.equal(loadingFull.barWidth(), '99%');
    loadingFull.advance(700);
    assert.equal(loadingFull.line(), feastText.FEAST_CORE_LINES[0], '未就绪时继续播加载句而不是最终句');

    const h = createFeastHarness({ progress: 1, ready: false, degraded: true });
    assert.equal(h.phase(), 'degraded');
    assert.equal(h.percent(), 99);
    assert.equal(h.line(), '');
    typeOut(h, feastText.FEAST_DEGRADED_TEXT);
    assert.notEqual(h.line(), feastText.FEAST_FINAL_TEXT);
    h.advance(3000);
    assert.equal(h.line(), feastText.FEAST_DEGRADED_TEXT, '降级提示保持，不换成最终句');
    assert.equal(h.percent(), 99);

    h.setProps({ ready: true });
    assert.equal(h.phase(), 'degraded', 'degraded 优先于 ready');
    assert.equal(h.percent(), 99);
    h.advance(1000);
    assert.equal(h.line(), feastText.FEAST_DEGRADED_TEXT);

    const both = createFeastHarness({ progress: 0.5, ready: true, degraded: true });
    assert.equal(both.phase(), 'degraded');
    assert.equal(both.percent(), 50, 'degraded 时仍诚实展示调用方进度');
    both.advance(700);
    assert.equal(both.line(), feastText.FEAST_DEGRADED_TEXT);
});

test('组件行为：减少动效时整句直出、进度条不补间；换句与最终句仍按时间正常工作', () => {
    const r = createFeastHarness({ progress: 0.4, ready: false, degraded: false }, { reducedMotion: true });
    assert.equal(r.line(), feastText.FEAST_CORE_LINES[0], '减少动效时首句立即整句可读');
    assert.equal(r.barTransition(), 'none', '减少动效时进度条不应补间');
    r.advance(1500);
    assert.equal(r.line(), feastText.FEAST_CORE_LINES[1], '换句立即整句显示');
    r.advance(1500);
    assert.equal(r.line(), feastText.FEAST_CORE_LINES[2]);
    r.setProps({ progress: 1, ready: true });
    assert.equal(r.phase(), 'ready');
    assert.equal(r.line(), feastText.FEAST_FINAL_TEXT, '最终句立即整句显示');
    assert.equal(r.percent(), 100);
    r.advance(2000);
    assert.equal(r.line(), feastText.FEAST_FINAL_TEXT);
    r.unmount();
    assert.equal(r.intervalCount(), 0);
    assert.equal(r.mediaListenerCount(), 0);

    const normal = createFeastHarness({ progress: 0.4, ready: false, degraded: false });
    assert.equal(normal.barTransition(), 'width 280ms linear');
    assert.equal(normal.line(), '', '正常动效下逐字出现');
    normal.unmount();
});
