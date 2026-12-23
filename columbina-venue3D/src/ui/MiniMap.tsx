/**
 * MiniMap —— 左上角小地图 + 方向指示。
 *
 * ── 为什么是「纯 DOM canvas + 每帧重画」──────────────────────────────
 * 世界是无限的（草和地面都是跟着相机跳格的跑步机），但**分区是有限的圆盘**：
 * 会场 r=62、月球 r=120@(0,-170)、浅海 r=120@(170,0)。
 * 所以小地图只要画「三个圆盘 + 玩家点 + 朝向」就够了 —— 不需要瓦片、不需要流式。
 *
 * 数据从 `ui/minimapState.ts` 读（由 `components/MiniMapProbe.tsx` 在 Canvas 内每帧写）。
 * 用 rAF 自己驱动，30 fps 够了：小地图比主画面慢一半，肉眼完全看不出来，CPU 省一半。
 *
 * ── 坐标系 ──────────────────────────────────────────────────────────
 * **北朝上、世界固定**（不是跟着玩家转）。玩家永远是画布正中的白点，
 * 外加一个扇形视锥表示相机朝向。这样「月球在哪个方向」一眼就能读出来 ——
 * 这是「方向指示」真正要回答的问题。世界 -Z = 北，世界 +X = 东。
 *
 * ── 任务指引（用户追加需求）────────────────────────────────────────
 * 用户原话：「（这里应有指引。可以在小地图指引书桌位置，书桌可以有发光点标识，后续委托指引同样）」。
 * 所以除了「我在哪」，小地图还要回答「**接下来该往哪走**」：
 * 目标在视野内就画一个脉动的金环（发光点标识），超出视野就把金三角夹在圆边指着它，
 * 再在下方补一行「→ 书桌」。目标从 `ui/guideState.ts` 读 ——
 * 同样走纯模块对象，因为它也是被 rAF 每帧读的，进 React store 只会白白重渲染。
 * 由 `components/game/GameLayer.tsx` 决定当前目标是哪个并调用 `setGuide(...)`，
 * 小地图不认识任务系统，只负责「给我一个坐标，我把它画出来」。
 */
import { useEffect, useRef } from 'react';
import { REGIONS } from '../core/worldRegions';
import { COASTS, coastAt } from '../core/world/coasts';
import { southWeight } from '../core/world/south';
import { paintLakeOverlay } from '../core/worldMapBake';
import { POND_CX, POND_CZ, POND_R_OUT, WATER_ON } from '../core/world/waterState';
import { skiff } from '../core/world/moonSites';
import { tdiff, tdiffZ, wrapZ } from '../core/worldWrap';
import { minimapState } from './minimapState';
import { guideState } from './guideState';

const SIZE = 168;          // 圆形地图的 CSS 边长
const HUD_H = 30;          // 下面那两行字的预留高度
const GUIDE_H = 20;        // 第三行「→ 书桌」单独占的高度
const VIEW_R = 90;         // 圆边代表的世界半径（米）—— 站在会场刚好能看见月球边缘
const PAD = 6;
/** 任务指引专用色：跟 HUD 的冷白/浅蓝刻意拉开，扫一眼就知道「这是任务，不是背景信息」 */
const GUIDE_GOLD = '#e8d8a8';

/**
 * 桌面大屏放大系数：与 moonHud.css 的 --hud-k 断点保持一致。
 * 画布分辨率同步放大（而不是 CSS 拉伸），保证 2560×1440 下小地图文字不糊。
 * Node 单测里 window.innerWidth 无定义 → 恒为 1，画布尺寸断言保持 168×218。
 */
function minimapScale(): number {
    if (typeof window === 'undefined') return 1;
    if (window.innerWidth >= 2300 && window.innerHeight >= 1200) return 1.25;
    if (window.innerWidth >= 1900 && window.innerHeight >= 950) return 1.18;
    return 1;
}

const REGION_LABEL: Record<string, string> = {
    venue: '会场',
    moon: '月球',
};

/** `#rrggbb` → `rgba(...)`。小地图的颜色直接借区域自己的地面色，天然对得上主画面。 */
function hexA(hex: string, a: number): string {
    const h = hex.replace('#', '');
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(full, 16);
    if (!Number.isFinite(n)) return `rgba(255,255,255,${a})`;
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function MiniMap() {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const K = minimapScale();

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2) * K;
        // 总高 = 圆盘 SIZE + 原有两行读数 HUD_H + 指引行 GUIDE_H。
        // 加高只加在**最下面**：圆形地图仍在 (0,0)-(SIZE,SIZE) 内，
        // 所以上面的「会场/月球」区域标签、四向刻度、玩家点全部不受影响，
        // 原来 HUD_H 那两行的 y 也一个字没动 —— 只是 canvas 底部多出 20px。
        const H = SIZE + HUD_H + GUIDE_H;
        canvas.width = SIZE * dpr;
        canvas.height = H * dpr;

        const cx = SIZE / 2;
        const cy = SIZE / 2;
        const R = SIZE / 2 - PAD;
        const s = R / VIEW_R;

        let raf = 0;
        let last = -1e9;
        const areas = [
            ...(WATER_ON ? [{cx:POND_CX,cz:POND_CZ,r:POND_R_OUT}] : []),
            ...COASTS.map(c=>({...c,r:62})),
        ].map(a=>({...a, canvas:undefined as HTMLCanvasElement|undefined}));

        const draw = () => {
            raf = requestAnimationFrame(draw);
            const now = performance.now();
            if (now - last < 33) return;   // ~30 fps
            last = now;

            const st = minimapState;
            if (!st.ready) return;
            const px = st.x;
            const pz = st.z;

            // 世界 → 画布：北（世界 -Z）朝上 ⇒ z 越大越靠下
            const mx = (wx: number) => cx + tdiff(wx, px) * s;
            const my = (wz: number) => cy + tdiffZ(wz, pz) * s;

            // ── 任务指引的几何，先算一次 ──────────────────────────────
            // 两个绘制点（环在 clip 内、箭头在 clip 外）都要用，所以在这里统一算好。
            // 投影**直接复用上面那套 mx/my**，不另推一套公式 —— 否则小地图上
            // 的指引点和地形会慢慢对不上（两套换算迟早会写歪）。
            const gt = guideState.target;
            let gtx = 0;
            let gty = 0;
            let gdist = 0;
            let gpulse = 0;
            if (gt) {
                gtx = mx(gt.x);
                gty = my(gt.z);
                gdist = Math.hypot(gtx - cx, gty - cy);
                // 相位 0~1：半径 5~9 px 呼吸。用 performance.now() 而不是帧计数，
                // 这样掉帧时脉动也不会变慢，节奏始终一致。
                gpulse = 0.5 + 0.5 * Math.sin(now * 0.004);
            }
            // 留 3px 余量：环本身有半径，贴边会被圆裁掉一半，看着像画错了
            const gInView = !!gt && gdist <= R - 3;

            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, SIZE, H);

            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, R, 0, Math.PI * 2);
            ctx.clip();

            ctx.fillStyle = 'rgba(6, 10, 16, 0.78)';
            ctx.fillRect(0, 0, SIZE, SIZE);

            // 50 米网格：给「走多远」一个尺子
            ctx.strokeStyle = 'rgba(150, 185, 220, 0.11)';
            ctx.lineWidth = 1;
            const G = 50;
            for (let x = Math.floor((px - VIEW_R) / G) * G; x <= px + VIEW_R; x += G) {
                const gx = Math.round(mx(x)) + 0.5;
                ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, SIZE); ctx.stroke();
            }
            for (let z = Math.floor((pz - VIEW_R) / G) * G; z <= pz + VIEW_R; z += G) {
                const gy = Math.round(my(z)) + 0.5;
                ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(SIZE, gy); ctx.stroke();
            }

            // 三个区域圆盘
            for (const d of REGIONS) {
                const rx = mx(d.cx);
                const ry = my(d.cz);
                const rr = d.r * s;
                ctx.beginPath();
                ctx.arc(rx, ry, rr, 0, Math.PI * 2);
                ctx.fillStyle = hexA(d.ground, 0.32);
                ctx.fill();
                ctx.strokeStyle = hexA(d.ground, 0.85);
                ctx.lineWidth = 1.4;
                ctx.stroke();

                // 圆心在视野里才写名字，免得贴着边缘糊一半
                if (rx > 16 && rx < SIZE - 16 && ry > 12 && ry < SIZE - 12) {
                    ctx.font = '600 10px system-ui, "Microsoft YaHei", sans-serif';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    const label = REGION_LABEL[d.id] ?? d.id;
                    ctx.fillStyle = 'rgba(0,0,0,0.55)';
                    ctx.fillText(label, rx + 0.7, ry + 0.7);
                    ctx.fillStyle = 'rgba(235,245,255,0.95)';
                    ctx.fillText(label, rx, ry);
                }
            }

            // 单次烘焙，平移复用；金色任务点和朝向扇形仍在上层。
            for (const area of areas) {
                const dx=tdiff(area.cx,px), dz=tdiffZ(area.cz,pz);
                if(dx*dx+dz*dz >= (VIEW_R + area.r)**2) continue;
                const diameter = 2 * area.r;
                if (!area.canvas) {
                    const lake = area.canvas = document.createElement('canvas');
                    lake.width = lake.height = diameter;
                    const g = lake.getContext('2d');
                    if (g) {
                        const img = g.createImageData(diameter, diameter);
                        paintLakeOverlay(img.data, diameter,area.cx,area.cz,area.r);
                        g.putImageData(img, 0, 0);
                    }
                }
                ctx.drawImage(area.canvas, cx + (dx - area.r) * s, cy + (dz - area.r) * s,
                    diameter * s, diameter * s);
            }

            // 边缘暗角：让「世界还没走到」这件事有观感
            const vig = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
            vig.addColorStop(0, 'rgba(0,0,0,0)');
            vig.addColorStop(1, 'rgba(0,0,0,0.55)');
            ctx.fillStyle = vig;
            ctx.fillRect(0, 0, SIZE, SIZE);

            // ── 月亮船地标（任务4）：停泊点在 skiff，视野内画金色月牙舟徽 ──
            const boatX = mx(skiff.x), boatY = my(skiff.z);
            if (Math.hypot(boatX - cx, boatY - cy) <= R - 11) {
                ctx.save();
                ctx.translate(boatX, boatY);
                const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, 12);
                halo.addColorStop(0, 'rgba(255,233,189,0.32)');
                halo.addColorStop(1, 'rgba(255,233,189,0)');
                ctx.fillStyle = halo;
                ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI * 2); ctx.fill();
                ctx.beginPath(); ctx.arc(0, 0, 8, 0, Math.PI * 2);
                ctx.fillStyle = 'rgba(18,26,44,0.84)'; ctx.fill();
                ctx.strokeStyle = '#ffe9bd'; ctx.lineWidth = 1.2; ctx.stroke();
                // 月牙：外弧 + 反向内弧
                ctx.beginPath();
                ctx.arc(0, 0, 4.8, Math.PI * 0.32, Math.PI * 1.68, false);
                ctx.arc(2.0, 0, 4.0, Math.PI * 1.55, Math.PI * 0.45, true);
                ctx.closePath();
                ctx.fillStyle = '#ffe9bd'; ctx.fill();
                ctx.font = '700 9px system-ui, "Microsoft YaHei", sans-serif';
                ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
                ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillText('月亮船', 0.7, -8.2);
                ctx.fillStyle = '#ffe9bd'; ctx.fillText('月亮船', 0, -8.9);
                ctx.restore();
            }

            // ── 任务目标：在视野内 → 脉动金环（发光点标识）──────────────
            // 放在暗角**之后**画：暗角会把靠近圆边的目标压暗，而任务点恰恰
            // 经常在边上 —— 先画就白画了。所以指引永远是最亮的一层。
            if (gt && gInView) {
                // 外圈光晕：给「发光」一点体积，不然只是个几何圆
                ctx.beginPath();
                ctx.arc(gtx, gty, 9 + gpulse * 5, 0, Math.PI * 2);
                ctx.fillStyle = hexA(GUIDE_GOLD, 0.10 + 0.10 * gpulse);
                ctx.fill();

                // 脉动环：半径 5~9 呼吸
                ctx.beginPath();
                ctx.arc(gtx, gty, 5 + gpulse * 4, 0, Math.PI * 2);
                ctx.strokeStyle = GUIDE_GOLD;
                ctx.lineWidth = 2;
                ctx.stroke();

                // 内点：环心实心，保证在任何地形色上都读得出「这里有个点」
                ctx.beginPath();
                ctx.arc(gtx, gty, 2.2, 0, Math.PI * 2);
                ctx.fillStyle = GUIDE_GOLD;
                ctx.fill();
                ctx.strokeStyle = 'rgba(20,26,38,0.85)';
                ctx.lineWidth = 1;
                ctx.stroke();
            }

            // 视锥（相机朝向）：yaw 的零点是北，画布角度零点是东 ⇒ 减 90°
            const a0 = st.yaw - Math.PI / 2;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.arc(cx, cy, R * 0.42, a0 - 0.55, a0 + 0.55);
            ctx.closePath();
            ctx.fillStyle = 'rgba(255,255,255,0.16)';
            ctx.fill();
            ctx.strokeStyle = 'rgba(255,255,255,0.30)';
            ctx.lineWidth = 1;
            ctx.stroke();

            // 玩家
            ctx.beginPath();
            ctx.arc(cx, cy, 3.4, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.strokeStyle = 'rgba(20,30,45,0.9)';
            ctx.lineWidth = 1.2;
            ctx.stroke();

            ctx.restore();

            // 读数铭牌：三行读数（区域/坐标、邻区距离、任务指引）垫一层午夜蓝半透底，
            // 避免亮场景（月球、水面）上银青/金色文字发虚。只垫文字区，不动圆盘地图内容。
            // 两次纯色叠出上浅下深，避免依赖 createLinearGradient（Node 单测的 ctx 桩只模拟了
            // 旧代码用到的 createRadialGradient）。
            ctx.fillStyle = 'rgba(9, 15, 32, 0.6)';
            ctx.fillRect(0, SIZE + 1, SIZE, HUD_H + GUIDE_H - 2);
            ctx.fillStyle = 'rgba(6, 10, 22, 0.34)';
            ctx.fillRect(0, SIZE + 12, SIZE, HUD_H + GUIDE_H - 13);
            ctx.fillStyle = 'rgba(236, 216, 168, 0.34)';
            ctx.fillRect(0, SIZE + 1, SIZE, 1);

            // 外圈 + 四向刻度
            ctx.beginPath();
            ctx.arc(cx, cy, R, 0, Math.PI * 2);
            ctx.strokeStyle = 'rgba(180, 212, 245, 0.55)';
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.font = '700 9px system-ui, "Microsoft YaHei", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            const marks: [string, number, number, string][] = [
                ['北', cx, PAD + 7, '#ff7d6b'],
                ['南', cx, SIZE - PAD - 7, 'rgba(210,228,250,0.75)'],
                ['东', SIZE - PAD - 7, cy, 'rgba(210,228,250,0.75)'],
                ['西', PAD + 7, cy, 'rgba(210,228,250,0.75)'],
            ];
            for (const [t, tx, ty, col] of marks) {
                ctx.fillStyle = col;
                ctx.fillText(t, tx, ty);
            }

            // ── 任务目标：在视野外 → 夹在圆边上的金色三角箭头 ──────────
            // 为什么不用「脉动环 + 裁切」：目标离得远时环会被圆裁掉，只剩一道弧，
            // 看不出方向。箭头是「目标在那个方位、还要走很远」的正确表达。
            // 画在 clip 之外（已经 restore），否则贴在边缘的三角会被圆切平。
            if (gt && !gInView) {
                // 从玩家指向目标的方向 —— 和视锥用同一套画布角度（东为 0、顺时针为正）
                const ang = Math.atan2(gty - cy, gtx - cx);
                // 半径再收 11px：让 9px 的三角完整落在圆内，不压到外圈刻度
                const ar = R - 11;
                const ax = cx + Math.cos(ang) * ar;
                const ay = cy + Math.sin(ang) * ar;
                const dx = Math.cos(ang);
                const dy = Math.sin(ang);
                // 垂直方向，用来张开三角的两个后角（后角间距正好 9px）
                const ox = -dy;
                const oy = dx;

                ctx.beginPath();
                ctx.moveTo(ax + dx * 5.5, ay + dy * 5.5);
                ctx.lineTo(ax - dx * 3.5 + ox * 4.5, ay - dy * 3.5 + oy * 4.5);
                ctx.lineTo(ax - dx * 3.5 - ox * 4.5, ay - dy * 3.5 - oy * 4.5);
                ctx.closePath();
                // 先描深色边：浅色地形（月球灰白、会场亮地砖）上纯金色会糊掉
                ctx.strokeStyle = 'rgba(20,26,38,0.9)';
                ctx.lineWidth = 1.6;
                ctx.stroke();
                ctx.fillStyle = GUIDE_GOLD;
                ctx.fill();
            }

            // ── 下面两行读数 ──
            const label = coastAt(px,pz)?.name ?? (southWeight(px,pz) > .5 ? '草原' : REGION_LABEL[st.region] ?? st.region);
            const hh = Math.floor(st.hour) % 24;
            const mm = Math.floor((st.hour % 1) * 60);
            const clock = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;

            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.font = '600 11px system-ui, "Microsoft YaHei", sans-serif';
            ctx.fillStyle = 'rgba(235,245,255,0.95)';
            ctx.fillText(`${label}  x${Math.floor(tdiff(px,0))} z${Math.floor(wrapZ(pz))}`, 2, SIZE + 2);

            // 另外两个区域还有多远 —— 「方向指示」真正要回答的问题
            const others = REGIONS
                .filter((d) => d.id !== st.region)
                .map((d) => ({ d, dist: Math.hypot(tdiff(d.cx, px), tdiffZ(d.cz, pz)) - d.r }))
                .sort((a, b) => a.dist - b.dist);
            const hint = others
                .map((o) => `${REGION_LABEL[o.d.id]}${o.dist <= 0 ? '到了' : `${o.dist.toFixed(0)}m`}`)
                .join(' · ');
            ctx.font = '500 10px system-ui, "Microsoft YaHei", sans-serif';
            ctx.fillStyle = 'rgba(180,208,238,0.85)';
            ctx.fillText(hint, 2, SIZE + 15);

            ctx.textAlign = 'right';
            ctx.font = '600 11px system-ui, "Microsoft YaHei", sans-serif';
            ctx.fillStyle = st.dayness > 0.35 ? '#ffd884' : '#9fc4f0';
            ctx.fillText(clock, SIZE - 2, SIZE + 2);

            // ── 第三行：任务指引文字 ─────────────────────────────────
            // 画在 HUD_H 之下（y = SIZE + HUD_H + 2 = 200），**单独占 20px 的条**，
            // 和上面「会场 x0 z0」/「月球 170m」两行完全错开，不抢位置。
            // 居中：文字是这一行的主角，左对齐会跟上面的坐标读数连成一片。
            if (gt) {
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.font = '12px system-ui, "Microsoft YaHei", sans-serif';
                const gtext = `→ ${gt.label}`;
                // 先描深色边再填色：小地图下方的背景是 3D 场景（可能很亮），
                // 纯金色文字直接填会看不清 —— 描边保证任何背景上都读得出来。
                ctx.strokeStyle = 'rgba(0,0,0,0.85)';
                ctx.lineWidth = 3;
                ctx.lineJoin = 'round';
                ctx.strokeText(gtext, cx, SIZE + HUD_H + 2);
                ctx.fillStyle = GUIDE_GOLD;
                ctx.fillText(gtext, cx, SIZE + HUD_H + 2);
            }
        };

        draw();
        return () => cancelAnimationFrame(raf);
    }, []);

    return (
        <div
            className="ui-minimap"
            onClick={() => window.dispatchEvent(new Event('open-world-map'))}
            style={{
            position: 'absolute',
            left: 16,
            top: 16,
            pointerEvents: 'none',
            userSelect: 'none',
        }}>
            <div
                className="ui-minimap-wrap"
                style={{ width: SIZE * K, height: (SIZE + HUD_H + GUIDE_H) * K }}
            >
                <canvas
                    ref={canvasRef}
                    style={{ width: SIZE * K, height: (SIZE + HUD_H + GUIDE_H) * K }}
                />
                {/* 指南针外框：香槟金/银青细环 + 刻度 + 两粒小星，叠在圆盘边缘但不遮地图 */}
                <svg className="minimap-ring" viewBox="0 0 168 168" fill="none" aria-hidden="true">
                    <circle cx="84" cy="84" r="80" stroke="rgba(236,216,168,0.28)" strokeWidth="0.7" />
                    <circle cx="84" cy="84" r="78" stroke="rgba(176,222,234,0.55)" strokeWidth="1.1" />
                    <circle cx="84" cy="84" r="74.5" stroke="rgba(150,184,232,0.18)" strokeWidth="0.6" strokeDasharray="1.5 5" />
                    {Array.from({ length: 16 }, (_, i) => {
                        if (i % 4 === 0) return null; // 四个正方向留给「北/南/东/西」文字
                        const a = (i * Math.PI) / 8;
                        const r0 = i % 2 === 0 ? 72 : 75;
                        return (
                            <line
                                key={i}
                                x1={84 + Math.cos(a) * r0}
                                y1={84 + Math.sin(a) * r0}
                                x2={84 + Math.cos(a) * 78}
                                y2={84 + Math.sin(a) * 78}
                                stroke="rgba(236,216,168,0.55)"
                                strokeWidth="0.7"
                            />
                        );
                    })}
                    {/* 东北玫瑰红星芒 + 西南金芒：手工饰纹，克制地点两处 */}
                    <path
                        transform="translate(140.6 27.4) scale(0.9)"
                        d="M0 -4L1.1 -1.1L4 0L1.1 1.1L0 4L-1.1 1.1L-4 0L-1.1 -1.1Z"
                        fill="#e08aa2"
                        opacity="0.78"
                    />
                    <path
                        transform="translate(27.4 140.6) scale(0.7)"
                        d="M0 -4L1.1 -1.1L4 0L1.1 1.1L0 4L-1.1 1.1L-4 0L-1.1 -1.1Z"
                        fill="#ecd8a8"
                        opacity="0.62"
                    />
                </svg>
            </div>
        </div>
    );
}
