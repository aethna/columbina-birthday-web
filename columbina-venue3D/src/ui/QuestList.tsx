/**
 * QuestList —— 屏幕右侧的任务列表（可点选）。
 *
 * ── 为什么现在能点、能滚（★ 2026-10-18 用户 m00863 任务2/任务3）──────
 * 老版本这里钉死 `pointerEvents: 'none'`，理由是用户更早说过「除明确点名的两处，
 * 其余全走 F 键」。代价是 `overflowY: 'auto'` 成了**死代码**：滚轮事件直接穿透到
 * 画布，玩家根本滚不动这块面板。于是当时用「未完成最多 4 条 + 折一行计数」来兜底，
 * 委托阶段 15 条待办（1 总览 + 14 条委托）被折成 4 条 + 一句「还有 11 项未完成」——
 * 用户看到的正是这行「11 项」，以为后面的委托永远看不到了（任务2 的真实根因）。
 *
 * 本轮用户明确要求「点委托 → 世界里出箭头」，所以**列表行获得点击权**；
 * 既然要点击，就顺手把滚动也打开：整个面板只在**正文区**开放指针事件
 * （`pointerEvents: 'auto'` 只给滚动容器，不覆盖面板四周的空白），
 * 面板之外的画布拖拽照旧不受影响。这是用户本轮点名的例外，不是把 F 键规则作废。
 *
 * ── 为什么取整个 store 而不是选择器切片 ──────────────────────────────
 * 契约里 `questLines(s)` 的入参就是**整个** GameState。如果在选择器里调它，
 * 每次返回的都是新数组，zustand 的 `Object.is` 比较永远不等 —— React 会报
 * "The result of getSnapshot should be cached to avoid an infinite loop" 并疯狂重渲染。
 * 所以这里直接订阅整个 store（对象引用只在 `set` 时变），再用 useMemo 派生。
 * questStore 的变更全是低频玩家操作，这样最省心。
 *
 * ── 为什么从 top: 118px 起 ──────────────────────────────────────────
 * `ui/SideBar.tsx` 占了右上角 `top:10 / right:10` 的两个圆形按钮：
 * 每个约 44px 高（24px 图标 + 10px×2 内边距 + 边），加 10px 间距 → 底边落在 y≈108。
 * 所以从 118 起排，两块面板之间留 10px 呼吸位。
 *
 * ── 高度为什么是 `calc(100dvh - 300px * --hud-k)`（moonHud.css .quest-scroll）
 * 面板要高到能滚 14 条委托，但底边必须让出右下角 PhotoBar（zIndex 55，贴底约 58px）
 * 与它上方的 AudioButton（底 66px + 高 38px ≈ 104px）再加 12px 间隙。
 * 300 = 118(顶部起点) + 约 63(标题/内边距) + 约 119(离底保留)。旧的 240 只算了
 * PhotoBar，AudioButton 挪到拍照栏上方后会在长列表滚动到底时被任务卡片压住。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { questLines, useGameStore2 } from '../core/game/questStore';
import { useGameStore } from '../core/store/gameStore';
import { QUESTS } from '../core/game/copy';
import { setQuestArrow } from './guideState';
import { NAV_ON, cancelNav, navActiveId, navState, subscribeNav, toggleAutowalk } from '../core/game/autowalk';
import { CornerFiligree, MoonCrest } from './HudOrnament';

export function QuestList() {
    // 无选择器订阅整个 store —— 理由见文件头（questLines 的入参就是整个 GameState）
    const s = useGameStore2();
    const lines = useMemo(() => questLines(s), [s]);

    const pending = lines.filter((l) => !l.done);
    const done = lines.filter((l) => l.done);

    /* ★ 2026-10-18 任务2：这里原来有 PENDING_MAX=4 / DONE_MAX=3 的截断。
     * 现在正文区可滚动，**一条都不折**：14 条委托全部列出，靠滚动看，
     * 也不再有「还有 N 项未完成」这种把信息藏起来的写法。
     * 已完成行本来就只有 3 条（委托逐条完成后直接从 lines 里被过滤掉了），不截也不会撑爆。 */

    /* 可点选的只有 `q1~q14`；`q_letter / q_quests / q_cake` 是流程总览行，点了没有意义。 */
    const questIds = useMemo(() => new Set(QUESTS.map((q) => q.id)), []);

    /* 当前箭头指向哪条委托。null = 全部收起。
     * 为什么用 useState 而不是直接读 `questArrowState`：本组件要点亮选中行，
     * 必须触发重渲染；模块级容器是给 `QuestArrow` 每帧读的，两边的用法正好互补。 */
    const [arrowId, setArrowId] = useState<string | null>(null);
    /* ★ 用户 m02037 任务5：正在自动走向哪一条。数据源是 `core/game/autowalk.ts`
     *  的模块容器（每帧被角色 `useFrame` 读），这里只订阅**切换事件** ——
     *  和 `QuestArrow` 读 `questArrowState` 的分工完全一样：每帧量不进 React。 */
    const [walkId, setWalkId] = useState<string | null>(() => navActiveId());
    useEffect(() => subscribeNav(() => setWalkId(navActiveId())), []);
    const [hoverId, setHoverId] = useState<string | null>(null);
    const [canScroll, setCanScroll] = useState(false);
    /** 任务11：手机端允许点标题行收起/展开任务栏（默认展开，CSS 已把它收窄压矮）。 */
    const mobile = useGameStore(state => state.isMobile);
    const [folded, setFolded] = useState(false);
    const scrollRef = useRef<HTMLDivElement | null>(null);

    /* 选中态同步到模块容器 —— `QuestArrow` 在 useFrame 里读它，不经过 React。 */
    useEffect(() => {
        setQuestArrow(arrowId);
    }, [arrowId]);

    /* 组件卸载（例如整块 UI 被换掉）时把箭头收掉，免得留下一个指向空气的箭头。 */
    useEffect(() => () => setQuestArrow(null), []);

    /* 选中的那条交付完成后箭头会自动隐藏（见 QuestArrow），选中高亮也得跟着灭；
     * 这里顺手把本地状态清掉，免得玩家再点同名行时出现「点了却像没点」的错觉。 */
    const deliveredKey = s.delivered.join('|');
    useEffect(() => {
        if (arrowId && s.delivered.includes(arrowId)) setArrowId(null);
        /* 自动寻路同理：目标交付完成后互动点会注销，不能继续朝一个空位走。 */
        if (walkId && s.delivered.includes(walkId)) cancelNav();
    }, [arrowId, walkId, deliveredKey, s.delivered]);

    /* 内容超高才显示「滚动查看全部」。
     * 用 ResizeObserver 会更稳，但这里行数变化必然伴随 re-render（lines 变），
     * 再挂一个 window resize 监听兜住窗口缩放就够了，别为一行提示加观察器。 */
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const measure = () => setCanScroll(el.scrollHeight - el.clientHeight > 4);
        measure();
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
    }, [lines, arrowId, folded]);

    /* ★ 任务5 降级位置：正在寻路的那一行**滚出了列表可视区**没有。
     *   14 条委托必然要滚，玩家点了最下面一条、列表又停在顶部时，行下方那句
     *   「自动寻路中…」他是看不见的 ⇒ 这时改到整栏底部再写一条（用户原话：
     *   「如放不下，提示位置改为整个任务栏下方」）。
     *   用 getBoundingClientRect 与滚动容器矩形比对，不用 offsetTop —— 后者
     *   相对 offsetParent，稍改布局就会量错。 */
    const [walkHidden, setWalkHidden] = useState(false);
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) {
            setWalkHidden(false);
            return;
        }
        const measure = () => {
            if (!walkId) {
                setWalkHidden(false);
                return;
            }
            const row = el.querySelector('[data-walking="1"]') as HTMLElement | null;
            if (!row) {
                setWalkHidden(true);
                return;
            }
            const rr = row.getBoundingClientRect();
            const cr = el.getBoundingClientRect();
            setWalkHidden(rr.top < cr.top - 1 || rr.bottom > cr.bottom + 1);
        };
        measure();
        el.addEventListener('scroll', measure, { passive: true });
        window.addEventListener('resize', measure);
        return () => {
            el.removeEventListener('scroll', measure);
            window.removeEventListener('resize', measure);
        };
    }, [walkId, lines, folded]);

    /** 点同一条 = 收起；点另一条 = 切过去（单选，不是多选）。
     *  ★ 任务5 起，同一个点击顺带启动/取消**自动寻路**（`?autowalk=0` 时只剩箭头）。
     *    两者共用一次点击是刻意的：玩家点一条任务，期望的是「指给我看 + 带我过去」，
     *    而不是两个入口。 */
    const toggleArrow = (id: string) => {
        setArrowId((cur) => (cur === id ? null : id));
        toggleAutowalk(id);
    };

    return (
        <div className="ui-quest">
            {/* 视觉统一在 moonHud.css（.ui-quest / .quest-*）：午夜蓝半透 + 香槟金细线，
                面板四周保持穿透，只有下面的 .quest-scroll 接管指针（见文件头）。 */}
            <div className="quest-card">
                {/* 手工边角饰纹：只点左上/右下两角，低透明度，不压标题与滚动条 */}
                <CornerFiligree pos="tl" inset={5} className="quest-orn" />
                <CornerFiligree pos="br" inset={5} className="quest-orn" />
                {/* 标题 */}
                <div
                    className="quest-head"
                    onClick={mobile ? () => setFolded((f) => !f) : undefined}
                    style={{ pointerEvents: mobile ? 'auto' : 'none' }}
                >
                    <span className="quest-mark" aria-hidden="true" />
                    <MoonCrest size={14} className="quest-crest" />
                    <span className="quest-title">任务</span>
                    {mobile ? (
                        <span className="quest-title quest-fold">
                            {folded ? '展开 ▸' : canScroll ? '上下滑动 · 收起 ▾' : '收起 ▾'}
                        </span>
                    ) : canScroll && (
                        <span className="quest-hint">
                            滚动查看全部 ▾
                        </span>
                    )}
                </div>

                {/* 正文滚动区：唯一开放指针事件的地方 */}
                {!folded && <div
                    ref={scrollRef}
                    className="quest-scroll"
                >
                    {/* 未完成 */}
                    {pending.map((l) => {
                        const clickable = questIds.has(l.id);
                        const selected = arrowId === l.id;
                        const hovered = hoverId === l.id;
                        const walking = walkId === l.id;
                        return (
                            <div
                                key={l.id}
                                className="quest-row"
                                /* `data-quest` / `data-walking`：无头验收要能按任务 id
                                 * 点到具体那一行并读「是否在走」（用户看不到 F12，
                                 * 所以每条验收都得有可复现的选择器）。 */
                                data-quest={clickable ? l.id : undefined}
                                data-walking={walking ? '1' : undefined}
                                onClick={clickable ? () => toggleArrow(l.id) : undefined}
                                onMouseEnter={clickable ? () => setHoverId(l.id) : undefined}
                                onMouseLeave={clickable ? () => setHoverId(null) : undefined}
                                title={clickable
                                    ? (NAV_ON
                                        ? '点击：自动走向目标并在世界里标出位置；再点一次取消'
                                        : '点击在世界中标出目标；再点一次取消')
                                    : undefined}
                                style={{
                                    cursor: clickable ? 'pointer' : 'default',
                                    /* 选中 = 金色左边条 + 淡金色底；和徽章/BADGE 同一支强调色，
                                     * 不再引入新颜色。 */
                                    background: selected
                                        ? 'rgba(236,216,168,0.14)'
                                        : hovered
                                            ? 'rgba(120,165,220,0.10)'
                                            : 'transparent',
                                    boxShadow: selected ? 'inset 2px 0 0 #ecd8a8' : 'none',
                                }}
                            >
                                <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                                    <span
                                        className="quest-row-title"
                                        style={{
                                            color: selected ? '#f5e8c2' : '#d5ddeb',
                                        }}
                                    >
                                        {l.title}
                                    </span>
                                    <span className="quest-badge">{l.progress}</span>
                                </div>
                                <div className="quest-desc">{l.desc}</div>
                                {/* ★ 任务5：「自动寻路中」写在**该行下方**（用户原话），
                                    不再另开浮层 —— 玩家刚点的地方就是他要确认的地方。 */}
                                {walking && (
                                    <div className="quest-walk">
                                        自动寻路中…
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* 已完成：每条压成一行（灰 + 删除线 + ✓）。
                        委托完成后已从 lines 里过滤掉，剩下 q_letter/q_quests/q_cake 三条。 */}
                    {done.length > 0 && (
                        <div className="quest-done">
                            {done.map((l) => (
                                <div
                                    key={l.id}
                                    className="quest-done-row"
                                >
                                    <span className="quest-done-check">✓</span>
                                    <span className="quest-done-title">{l.title}</span>
                                    <span className="quest-done-progress">{l.progress}</span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>}

                {/* ★ 任务5 的**降级位置**（用户原话：「如放不下，提示位置改为整个任务栏下方」）：
                    正在寻路的那一行**滚出可视区**时（14 条委托必然要滚），行下方的提示
                    玩家根本看不见 ⇒ 这时在整栏底部再写一条，带上目标名。
                    判定用 `getBoundingClientRect` 与滚动容器的矩形比对（`offsetTop`
                    会受 `position` 影响，不同浏览器/布局漂移过）。 */}
                {!folded && walkId && walkHidden && (
                    <div className="quest-walk-fallback">
                        自动寻路中…{navState.target ? `（${navState.target.label}）` : ''}
                    </div>
                )}
            </div>
        </div>
    );
}
