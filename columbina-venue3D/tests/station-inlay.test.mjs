import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
import { Color, MeshBasicMaterial, Vector3 } from 'three/webgpu';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };

const { buildViaduct } = await import('../src/components/rail/viaduct.ts');
const { STATION_INLAYS, STATION_INLAY_SHARED, addStationInlay } = await import('../src/components/rail/stationInlay.ts');
const { TILE, railPose, SCALE, stops } = await import('../src/core/world/railway.ts');
const { worldHeightCPU } = await import('../src/core/worldRegions.ts');
const { Facets } = await import('../src/components/rail/sceneryMesh.ts');

const line = buildViaduct();
const tri = mesh => (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
const platform = line.getObjectByName('站台');
const stations = stops.map(({ name }) => line.getObjectByName(name));
const bells = stops.map(({ name }) => line.getObjectByName(name + '·召车铃'));

function frameFor(d) {
    const center = new Vector3(), forward = new Vector3();
    railPose(d, center, forward, 4 * SCALE);
    const right = new Vector3(forward.z, 0, -forward.x).normalize();
    const up = forward.clone().cross(right);
    const point = (x, y, z) => center.clone().addScaledVector(right, x).addScaledVector(up, y).addScaledVector(forward, z);
    const ground = (x, z, offset) => {
        const p = point(x, 2.01, z);
        return p.setY(worldHeightCPU(p.x, p.z) + offset);
    };
    const local = p => {
        const v = p.clone().sub(center);
        return { x: v.dot(right), y: v.dot(up), z: v.dot(forward) };
    };
    // Ground vertices have their world Y replaced by terrain height, so undo
    // that vertical edit before reading the station-frame XZ of a tile.
    const plan = p => {
        const x = p.clone().sub(center).dot(right);
        const hx = p.x - center.x - right.x * x - up.x * 2.01;
        const hz = p.z - center.z - right.z * x - up.z * 2.01;
        return { x, z: (hx * forward.x + hz * forward.z) / (forward.x * forward.x + forward.z * forward.z) };
    };
    return { point, ground, local, plan };
}

const inset = .004;
function tileCell(x, z) {
    const i = Math.floor((x - TILE.x) / TILE.width), j = Math.floor((z - TILE.z) / TILE.length);
    assert.ok(i >= 0 && i < TILE.cols && j >= 0 && j < TILE.rows, `镶嵌越出候车铺装 ${x.toFixed(3)},${z.toFixed(3)}`);
    const x0 = TILE.x + TILE.width * i + .012, x1 = TILE.x + TILE.width * i + .738;
    const z0 = TILE.z + TILE.length * j + .012, z1 = TILE.z + TILE.length * j + .743;
    assert.ok(x >= x0 + inset - 1e-5 && x <= x1 - inset + 1e-5, `镶嵌跨入砖缝 x=${x.toFixed(4)}`);
    assert.ok(z >= z0 + inset - 1e-5 && z <= z1 - inset + 1e-5, `镶嵌跨入砖缝 z=${z.toFixed(4)}`);
    return { i, j, x0, x1, z0, z1 };
}
function tileY(frame, cell, x, z) {
    const h00 = frame.ground(cell.x0, cell.z0, TILE.height).y;
    const h10 = frame.ground(cell.x1, cell.z0, TILE.height).y;
    const h11 = frame.ground(cell.x1, cell.z1, TILE.height).y;
    const h01 = frame.ground(cell.x0, cell.z1, TILE.height).y;
    const u = (x - cell.x0) / (cell.x1 - cell.x0), v = (z - cell.z0) / (cell.z1 - cell.z0);
    return u >= v
        ? (1 - u) * h00 + (u - v) * h10 + v * h11
        : (1 - v) * h00 + u * h11 + (v - u) * h01;
}

const built = stops.map((stop, i) => {
    const frame = frameFor(stop.d), f = new Facets();
    addStationInlay(f, frame.point, frame.ground, i);
    const mesh = f.mesh('inlay-probe', new MeshBasicMaterial(), 1 / 3);
    f.mesh('inlay-probe-raw', new MeshBasicMaterial());
    return { frame, mesh, raw: f.mesh('inlay-probe-raw', new MeshBasicMaterial()) };
});

const vec = (attr, i) => new Vector3(attr.getX(i), attr.getY(i), attr.getZ(i));

test('镶嵌追加面数受控，站台/铃批次与两套全线面数原样不变', () => {
    assert.equal(platform.children.length, 8, '不应新增站台批次或 draw');
    assert.equal(new Set(stations.map(m => m.material)).size, 1, '四站应共用原站台材质');
    assert.equal(new Set(bells.map(m => m.material)).size, 1, '四铃应共用原召车铃材质');
    for (const m of stations) assert.equal(tri(m), 714, `${m.name} 站台批面数未守恒`);
    for (const m of bells) assert.equal(tri(m), 558, `${m.name} 召车铃面数未守恒`);

    const added = built.map(({ raw }) => tri(raw));
    assert.deepEqual(added, [194, 180, 188, 174], '四站镶嵌净追加面数');
    assert.ok(added.reduce((a, b) => a + b, 0) <= 900, '全线额外三角面超 900');

    let total = 0, tree = 0;
    line.traverse(o => {
        if (!o.isMesh) return;
        const n = tri(o);
        if (o.name === '霜林西坡' || o.name === '霜林东坡') tree += n;
        total += n;
    });
    assert.equal(total - tree, 65588, '非林地总三角数不应改变（旧测试硬约束）');
    assert.ok(total < 85000, `回退总三角 ${total}`);
});

test('四站镶嵌全部落在真实地砖平面与站台立面内，不跨砖缝、不浮空、不穿模', () => {
    for (const [si, { frame, raw }] of built.entries()) {
        const g = raw.geometry, pos = g.attributes.position, col = g.attributes.color, idx = g.index;
        assert.ok(pos && col && idx, '镶嵌缺少顶点色或索引');
        assert.equal(col.count, pos.count, '顶点色数量与顶点不一致');
        let groundTris = 0, faceTris = 0;
        for (let t = 0; t < idx.count; t += 3) {
            const ids = [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)];
            const pts = ids.map(i => vec(pos, i));
            for (const p of pts) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), '出现非有限坐标');
            const px = pts[1].clone().sub(pts[0]).cross(pts[2].clone().sub(pts[0]));
            assert.ok(px.length() > 1e-7, `退化三角 ${t / 3}`);
            const ground = pts.every(p => p.y - worldHeightCPU(p.x, p.z) < .5);
            if (ground) {
                groundTris++;
                const cells = pts.map(p => {
                    const l = frame.plan(p);
                    const cell = tileCell(l.x, l.z);
                    const lift = p.y - (tileY(frame, cell, l.x, l.z) + TILE.height);
                    assert.ok(lift >= .0055 - 1e-4 && lift <= .0125 + 1e-4, `镶嵌离砖面 ${lift.toFixed(4)} m（${stops[si].name}）`);
                    return cell;
                });
                assert.ok(cells.every(c => c.i === cells[0].i && c.j === cells[0].j), '同一三角跨了砖缝');
            } else {
                faceTris++;
                for (const p of pts) {
                    const l = frame.local(p);
                    assert.ok(l.x >= -6.65 && l.x <= -3.55 && l.z >= -10.05 && l.z <= -3.15, `立面装饰越出站台 ${l.x.toFixed(3)},${l.z.toFixed(3)}`);
                    assert.ok(l.y >= 1.57 && l.y <= 1.84, `立面装饰越出石台立面 y=${l.y.toFixed(3)}`);
                    // The stone course leans inward 5 cm; ornaments must sit on
                    // that plane (5–6 mm proud), not float at a fixed X/Z.
                    const lean = .05 * (1.83 - l.y) / .26;
                    const dWest = Math.abs(l.x - (-6.6 + lean - .006));
                    const dNorth = Math.abs(l.z - (-3.2 - lean + .006));
                    const dSouth = Math.abs(l.z - (-10 + lean - .006));
                    assert.ok(Math.min(dWest, dNorth, dSouth) <= .0015, `立面装饰离开石台表面 ${Math.min(dWest, dNorth, dSouth).toFixed(4)} m`);
                }
            }
        }
        assert.ok(groundTris > 100 && faceTris >= 16, `${stops[si].name} 铺装/立面镶嵌不足 ${groundTris}/${faceTris}`);
        assert.equal(groundTris + faceTris, tri(raw));
    }
});

test('四站主题配色互不相同且都出现，共有香槟金月环与蓝琉璃嵌条', () => {
    assert.equal(new Set(STATION_INLAYS.map(t => t.label)).size, 4);
    const hexes = new Set(STATION_INLAYS.flatMap(t => [t.accent, t.accentLight, t.accentDeep, t.jewel]));
    assert.equal(hexes.size, 16, '四站主题色应互不重复');
    const shared = Object.values(STATION_INLAY_SHARED).map(hex => new Color(hex));

    for (const [si, { mesh }] of built.entries()) {
        const { position, color } = mesh.geometry.attributes;
        const counts = new Map();
        for (let i = 0; i < position.count; i++) {
            const key = `${color.getX(i).toFixed(5)},${color.getY(i).toFixed(5)},${color.getZ(i).toFixed(5)}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        const count = c => counts.get(`${c.r.toFixed(5)},${c.g.toFixed(5)},${c.b.toFixed(5)}`) ?? 0;
        for (const c of shared) assert.ok(count(c) > 0, `${stops[si].name} 缺少共有香槟金/蓝琉璃色`);
        const theme = STATION_INLAYS[si];
        for (const [key, hex] of Object.entries({ accent: theme.accent, accentLight: theme.accentLight, accentDeep: theme.accentDeep, jewel: theme.jewel })) {
            assert.ok(count(new Color(hex)) >= 3, `${stops[si].name} 缺少主题色 ${key}`);
        }
        for (const [other, t] of STATION_INLAYS.entries()) {
            if (other === si) continue;
            for (const hex of [t.accent, t.accentLight, t.accentDeep, t.jewel]) {
                if (Object.values(STATION_INLAY_SHARED).includes(hex)) continue;
                assert.equal(count(new Color(hex)), 0, `${stops[si].name} 混入了 ${t.label} 的主题色`);
            }
        }
    }
});

test('四站铺装主题徽记几何确实不同，且站牌/材质路径未改', () => {
    const signatures = built.map(({ raw }) => {
        const pos = raw.geometry.attributes.position;
        let sum = 0;
        for (let i = 0; i < pos.count; i++) sum += Math.abs(pos.getX(i)) * 1.31 + Math.abs(pos.getZ(i)) * 1.73 + pos.getY(i) * .91;
        return sum.toFixed(4);
    });
    assert.equal(new Set(signatures).size, 4, '四站镶嵌几何签名不应相同');
    for (const name of ['霜月原', '残月峡', '花海湖', '琉璃谷']) {
        const m = line.getObjectByName(name);
        assert.ok(m && m.material === line.getObjectByName('桥面与枕木 0').material, `${name} 站台材质路径被改`);
    }
    for (const m of bells) {
        assert.ok(m.material && !m.material.colorNode && !m.material.map, '召车铃材质路径被改');
    }
    const bell = bells[0];
    assert.ok(bell.geometry.index.count / 3 === 558, '召车铃原几何被改动');
});
