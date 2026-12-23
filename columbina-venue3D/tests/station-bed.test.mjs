import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { vec2, float } from 'three/tsl';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };

const { TILE, stops, pavingHeight, RAIL_ON } = await import('../src/core/world/railway.ts');
const { WORLD_SIZE, WORLD_DEPTH } = await import('../src/core/worldWrap.ts');
const {
    stationBedDepth,
    stationBedDepthNode,
    stationBedLevel,
    STATION_BED_LEVELS,
    STATION_BED_EDGE_SOFT,
    STATION_BED_CORE_START,
    STATION_BED_CORE_END,
} = await import('../src/components/ground/stationBed.ts');

/* 假设的顶穿压力样例：把 GPU 地表相对 CPU 地面的抬升取 0.13 m（并非实测量；
   主审 2214 条/站射线量到的是砖顶高出 CPU 地表 0.077~0.13 m，GPU 地表海拔未量）。
   以它检查铺装内的渲染下沉是否足以让地砖露出。 */
const SIMULATED_GPU_SURFACE_ABOVE_CPU = 0.13;
/* 铺装内的渲染地形至少要比地砖顶面低这么多（留 2 cm 余量）。 */
const TILE_CLEARANCE = 0.02;

const stations = stops.map((s) => ({ name: s.name, p: s.paving, level: stationBedLevel(s.name) }));
const at = (p, u, v) => ({
    x: p.center.x + p.right.x * u + p.along.x * v,
    z: p.center.z + p.right.z * u + p.along.z * v,
});
const depthAt = (p, u, v) => {
    const q = at(p, u, v);
    return stationBedDepth(q.x, q.z);
};

test('四站铺装内按站分级下沉：基础 ≥0.5 m、边缘归零、矩形内地形低于砖面', () => {
    assert.equal(RAIL_ON, true, '本测试按缺省开启铁路');
    assert.ok(stops.length === 4);
    for (const { name, p, level } of stations) {
        assert.ok(level && level.base >= 0.5, `${name} 基础下沉不足 0.5 m`);
        const center = depthAt(p, 0, 0);
        assert.ok(Math.abs(center - (level.base + level.core)) < 1e-9, `${name} 中部深度 ${center}`);
        assert.ok(center >= 0.5, `${name} 中部深度不足`);

        for (let iu = -20; iu <= 20; iu++) for (let iv = -20; iv <= 20; iv++) {
            const u = (p.halfWidth * iu) / 20, v = (p.halfLength * iv) / 20;
            const s = Math.min(p.halfWidth - Math.abs(u), p.halfLength - Math.abs(v));
            const d = depthAt(p, u, v);
            if (s <= 1e-9) {
                assert.ok(d < 1e-9, `${name} 铺装边界外不应下沉 (${u},${v}) d=${d}`);
                continue;
            }
            assert.ok(d >= 0 && d <= level.base + level.core + 1e-9, `${name} 下沉量越界 ${d}`);
            if (s >= STATION_BED_EDGE_SOFT) {
                assert.ok(d >= level.base - 1e-9, `${name} 离边 ≥${STATION_BED_EDGE_SOFT}m 应达基础深度 ${d}`);
            }
            if (s >= 0.1) {
                const terrainOverTile = SIMULATED_GPU_SURFACE_ABOVE_CPU - d - TILE.height;
                assert.ok(terrainOverTile <= -TILE_CLEARANCE,
                    `${name} (${u.toFixed(2)},${v.toFixed(2)}) 地表仍高于砖面 ${terrainOverTile.toFixed(3)} m`);
                assert.ok(pavingHeight(at(p, u, v).x, at(p, u, v).z) === TILE.height, `${name} CPU 铺装范围被改动`);
            }
        }
    }
});

test('逐站级别可区分，琉璃谷中部最深，基础档全部 ≥0.5 m', () => {
    const centers = stations.map(({ p }) => depthAt(p, 0, 0));
    assert.equal(new Set(centers.map((d) => d.toFixed(9))).size, stations.length, '四站中部下沉量应互不相同');
    for (const { name } of stations) {
        assert.ok(STATION_BED_LEVELS[name], `缺少 ${name} 的站级档位`);
    }
    const liuli = stations.findIndex((s) => s.name === '琉璃谷');
    assert.ok(liuli >= 0, '缺少琉璃谷站');
    assert.equal(centers[liuli], Math.max(...centers), '琉璃谷中部应最深');
    assert.ok(centers[liuli] > 0.7, `琉璃谷中部可更深，当前 ${centers[liuli]}`);
    for (const { name, level } of stations) assert.ok(level.base >= 0.5, `${name} 基础档不足 0.5 m`);
    assert.ok(STATION_BED_CORE_END > STATION_BED_CORE_START);
});

test('铺装外零影响、边缘连续平滑、外沿不露空', () => {
    for (const { name, p, level } of stations) {
        const boundary = [
            [p.halfWidth, 0], [-p.halfWidth, 0], [0, p.halfLength], [0, -p.halfLength],
            [p.halfWidth, p.halfLength], [-p.halfWidth, -p.halfLength],
            [p.halfWidth + 0.01, 0], [0, p.halfLength + 0.01],
            [p.halfWidth + 0.35, p.halfLength + 0.35], [p.halfWidth + 20, 0],
        ];
        for (const [u, v] of boundary) {
            const s = Math.min(p.halfWidth - Math.abs(u), p.halfLength - Math.abs(v));
            const d = depthAt(p, u, v);
            if (s < -1e-9) assert.equal(d, 0, `${name} 铺装外不应下沉 (${u},${v})`);
            else assert.ok(d < 1e-9, `${name} 边界处应无下沉 (${u},${v}) d=${d}`);
        }
        /* 从矩形边沿法向向内扫：深度单调升起、相邻步长有界，到 EDGE_SOFT 正好等于基础深度。 */
        let prev = 0;
        const steps = Math.round(STATION_BED_EDGE_SOFT / 0.005);
        for (let i = 1; i <= steps; i++) {
            const s = i * 0.005;
            const d = depthAt(p, p.halfWidth - s, 0);
            assert.ok(d >= prev - 1e-12, `${name} 边缘下沉应单调（s=${s.toFixed(3)}）`);
            assert.ok(d - prev <= 0.012, `${name} 边缘坡度跳变过大 ${(d - prev).toFixed(4)}`);
            prev = d;
        }
        assert.ok(Math.abs(prev - level.base) < 1e-6, `${name} 基础深度未在边缘缓坡末端到达`);
        /* 外沿深度恒为 0 ⇒ 铺装外的正常地面与草根不受影响，地砖外侧面不会露出空腔。 */
        assert.ok(depthAt(p, p.halfWidth, 0) < 1e-9, `${name} 外沿深度应为 0`);
    }
});

test('CPU 铺装逻辑保持不变，环面副本与原地一致（X/Z 周期）', () => {
    assert.equal(TILE.height, 0.1);
    for (const { name, p } of stations) {
        const q = at(p, 0, 0);
        assert.equal(pavingHeight(q.x, q.z), TILE.height, `${name} CPU 候车铺装高度被改`);
        const inside = at(p, p.halfWidth * 0.55, -p.halfLength * 0.5);
        const d = stationBedDepth(inside.x, inside.z);
        assert.ok(d > 0, `${name} 内部样本应下沉`);
        assert.equal(pavingHeight(inside.x, inside.z), TILE.height);
        for (const [ox, oz] of [[WORLD_SIZE, 0], [0, WORLD_DEPTH], [-WORLD_SIZE, -WORLD_DEPTH]]) {
            assert.ok(Math.abs(stationBedDepth(inside.x + ox, inside.z + oz) - d) < 1e-9,
                `${name} 环面副本下沉不一致 (${ox},${oz})`);
            assert.equal(pavingHeight(inside.x + ox, inside.z + oz), TILE.height,
                `${name} 环面副本 CPU 铺装高度不一致`);
        }
    }
});

test('TSL 顶点下沉节点可在无渲染器环境构建', () => {
    const node = stationBedDepthNode(vec2(float(0), float(0)));
    assert.ok(node && typeof node === 'object', 'stationBedDepthNode 应返回 TSL 节点');
    assert.equal(typeof node.mul, 'function', '返回值应能参与 TSL 运算');
});
