import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// 与 tests/forestVista.test.mjs 相同：无浏览器也能加载森林纯数据模块。
const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '' } };

const collide = await import('../src/core/world/treeCollide.ts');
const forest = await import('../src/core/forest.ts');
const layout = await import('../src/core/game/layout.ts');

const forestSrc = readFileSync(new URL('../src/components/world/Forest.tsx', import.meta.url), 'utf8');
const mmdSrc = readFileSync(new URL('../src/components/columbina/MmdCharacter.tsx', import.meta.url), 'utf8');

/* ── 读取真实 GLB：节点 TRS + 指定材质 + POSITION（与 treeCollide 表同一量具） ── */
const mul = (a, b) => {
    const o = new Array(16).fill(0);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
    }
    return o;
};
const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function nodeMatrix(n) {
    if (n.matrix) return n.matrix;
    const t = n.translation || [0, 0, 0], q = n.rotation || [0, 0, 0, 1], s = n.scale || [1, 1, 1];
    const [x, y, z, w] = q;
    const r = [
        1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w), 0,
        2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w), 0,
        2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y), 0,
        0, 0, 0, 1,
    ];
    const sm = [s[0], 0, 0, 0, 0, s[1], 0, 0, 0, 0, s[2], 0, 0, 0, 0, 1];
    const tm = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0], t[1], t[2], 1];
    return mul(mul(tm, r), sm);
}
function glbPoints(asset, material) {
    const buf = readFileSync(new URL(`../public/forest/real/${asset}.glb`, import.meta.url));
    const jl = buf.readUInt32LE(12);
    const doc = JSON.parse(buf.slice(20, 20 + jl).toString('utf8'));
    const bin = buf.slice(20 + jl + 8);
    const pts = [];
    const walk = (ni, pm) => {
        const n = doc.nodes[ni], m = mul(pm, nodeMatrix(n));
        if (n.mesh !== undefined) {
            for (const pr of doc.meshes[n.mesh].primitives) {
                if (doc.materials[pr.material].name !== material) continue;
                const a = doc.accessors[pr.attributes.POSITION], bv = doc.bufferViews[a.bufferView];
                assert.equal(a.componentType, 5126);
                const base = (bv.byteOffset || 0) + (a.byteOffset || 0), stride = bv.byteStride || 12;
                for (let i = 0; i < a.count; i++) {
                    const o = base + i * stride;
                    const x = bin.readFloatLE(o), y = bin.readFloatLE(o + 4), z = bin.readFloatLE(o + 8);
                    pts.push([
                        m[0] * x + m[4] * y + m[8] * z + m[12],
                        m[1] * x + m[5] * y + m[9] * z + m[13],
                        m[2] * x + m[6] * y + m[10] * z + m[14],
                    ]);
                }
            }
        }
        for (const c of n.children || []) walk(c, m);
    };
    for (const ni of doc.scenes[doc.scene ?? 0].nodes) walk(ni, IDENT);
    return pts;
}

const snap = (p) => `${p.key}|${p.x}|${p.z}|${p.h}|${p.sxz}|${p.rot}`;
/** 在默认种子下按相机收集一遍，按对象去重（与 Forest.refill 每次收集的口径一致）。 */
function collectNear(x, z, seed = forest.ACTIVE_FOREST_SEED) {
    const map = new Map();
    forest.collectForest(x, z, seed, (p) => map.set(snap(p), p));
    return [...map.values()];
}
const distToCollider = (list, x, z) => Math.min(...list.map((c) => Math.hypot(x - c.x, z - c.z) - c.r));
const inCapsule = (list, x, z) => list.some((c) => Math.hypot(x - c.x, z - c.z) < c.r);

/* ════════════════════════════════════════════════════════════════════════
 * 1. 旧漏撞：巨石 / 较大岩石 / 树桩
 * ════════════════════════════════════════════════════════════════════════ */
test('V16 旧漏撞：0.6m 以上巨石、较大岩石、树桩有硬碰撞；低石、苔石、灌木、草花放行', () => {
    const samples = [
        ['f_boulder', -235.985, 39.751], // V16 实体核查样本一
        ['f_boulder', -36.663, -115.868], // V16 实体核查样本二
        ['f_boulder', -376.462, -329.631], // V16 实体核查样本三
        ['f_rock_a', 207.275, 107.321],  // 各模型默认种子最大实例附近
        ['f_rock_b', 366.854, 12.273],
        ['f_rock_c', -33.067, 105.149],
        ['f_stump', 217.310, 56.089],
    ];
    for (const [key, x, z] of samples) {
        const prop = collectNear(x, z).filter((p) => p.key === key)
            .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
        assert.ok(prop, `默认种子附近找不到 ${key}`);
        assert.ok(prop.h >= 0.60, `${key} 样本露出高度 ${prop.h}`);
        collide.resetTreeColliders();
        collide.addTreeCollider(prop.key, prop.x, prop.z, prop.h, prop.sxz, prop.rot);
        const list = collide.treeColliderList();
        assert.equal(list.length, 2, `${key} 应为沿长轴的两圆胶囊`);
        assert.ok(inCapsule(list, prop.x, prop.z), `${key} 放置点应被硬实体覆盖，不再能走进内部`);
        for (const c of list) assert.ok(c.r > 0 && Number.isFinite(c.x) && Number.isFinite(c.z));
        // 胶囊整体不超过实测石身包围盒（旋转后），也不能缩小成一个小点。
        const halfLong = key === 'f_boulder' ? 0.9099 : key === 'f_rock_a' ? 1.1227
            : key === 'f_rock_b' ? 2.2217 : key === 'f_rock_c' ? 1.0234 : 1.3906;
        const halfShort = key === 'f_boulder' ? 0.6314 : key === 'f_rock_a' ? 0.5938
            : key === 'f_rock_b' ? 1.1355 : key === 'f_rock_c' ? 0.6191 : 1.2445;
        for (const c of list) {
            const off = Math.hypot(c.x - prop.x, c.z - prop.z) / (prop.h * prop.sxz);
            assert.ok(off <= halfLong - halfShort + 1e-3, `${key} 胶囊圆心越界 ${off}`);
            assert.ok(Math.abs(c.r / (prop.h * prop.sxz) - halfShort) < 1e-3, `${key} 半径不对`);
        }
    }

    // 低石：默认种子中 0.6m 以下的 rock_a/b/c 不注册；苔石套装整体不注册。
    const low = new Map();
    for (const [x, z] of [[207.275, 107.321], [366.854, 12.273], [-33.067, 105.149], [-47.713, -73.759]])
        for (const p of collectNear(x, z)) if (/^f_(rock|stump)/.test(p.key)) low.set(snap(p), p);
    const lows = [...low.values()].filter((p) => p.key !== 'f_rockmoss' && p.h < 0.60);
    assert.ok(lows.length > 0, '抽样区缺少低石');
    for (const p of lows) {
        collide.resetTreeColliders();
        collide.addTreeCollider(p.key, p.x, p.z, p.h, p.sxz, p.rot);
        assert.equal(collide.treeColliderCount(), 0, `${p.key} h=${p.h} 低石应放行`);
    }
    for (const key of ['f_rockmoss', 'f_bushy', 'f_shrub_a', 'f_shrub_b', 'f_shrub_c', 'f_grass_a', 'f_grass_b', 'f_flower_a', 'f_moss', 'f_pebbles', 'f_slab']) {
        collide.resetTreeColliders();
        collide.addTreeCollider(key, 300, -300, 0.9, 1, 0.7);
        assert.equal(collide.treeColliderCount(), 0, `${key} 应保持自由通行`);
    }
});

/* ════════════════════════════════════════════════════════════════════════
 * 2. 普通树脚：实测木质覆盖 + 团冠/伞形校准 + 旋转 + 不挡悬空叶
 * ════════════════════════════════════════════════════════════════════════ */
test('橡树/高树/团冠/伞形：碰撞覆盖 1.62m 头线内真实木质，团冠明显收窄，圆心随旋转', () => {
    const trees = [
        { key: 'f_oak', asset: 'p_oak', mat: 'bark', hs: [7.5, 12, 18.5] },
        { key: 'f_tall', asset: 'p_tall', mat: 'bark', hs: [10, 16, 24.7] },
        { key: 'f_umbrella', asset: 'ph_umbrella', mat: 'jacaranda_tree_trunk', hs: [7, 11, 16] },
        { key: 'f_blob', asset: 'ph_blob', mat: 'tree_small_02_trunk', hs: [3.4, 5.5, 8.3] },
    ];
    for (const { key, asset, mat, hs } of trees) {
        const wood = glbPoints(asset, mat);
        for (const h of hs) {
            for (const rot of [0, 1.1]) {
                collide.resetTreeColliders();
                collide.addTreeCollider(key, 0, 0, h, 1, rot);
                const list = collide.treeColliderList();
                assert.equal(list.length, 1, `${key} 单圆`);
                const c = list[0];
                const B = 1.62 / h;
                for (const [px, py, pz] of wood) {
                    if (py > B) continue;
                    const wx = (px * Math.cos(rot) + pz * Math.sin(rot)) * h;
                    const wz = (-px * Math.sin(rot) + pz * Math.cos(rot)) * h;
                    assert.ok(Math.hypot(wx - c.x, wz - c.z) <= c.r + 0.01,
                        `${key} h=${h} rot=${rot} 漏了头线内木质 (${px.toFixed(3)},${py.toFixed(3)},${pz.toFixed(3)})`);
                }
            }
        }
    }

    // 团冠树：旧口径 0.1914·h（封顶 1.05）把斜干和叶团算在一起 ⇒ 新半径应显著收窄。
    for (const h of [3.4, 5.5, 8.3]) {
        collide.resetTreeColliders();
        collide.addTreeCollider('f_blob', 0, 0, h, 1, 0);
        const c = collide.treeColliderList()[0];
        const oldR = Math.min(1.05, 0.1914 * h);
        assert.ok(c.r < oldR * 0.55, `团冠 h=${h} 半径 ${c.r.toFixed(3)} 仍偏宽（旧 ${oldR.toFixed(3)}）`);
        // 木心不在放置点：局部 (-0.02,-0.16) 附近，必须一起旋转（上面覆盖已验证）。
        assert.ok(Math.hypot(c.x, c.z) > 0.1 * h * 0.5, '团冠圆心应跟随真实斜干偏移');
    }
    // 伞形：旧圆固定在放置点并封顶 1.05m；新圆按实测粗干偏移，且不包含叶材质。
    collide.resetTreeColliders();
    collide.addTreeCollider('f_umbrella', 0, 0, 11, 1, 0);
    const u = collide.treeColliderList()[0];
    assert.ok(u.r < 1.05, `伞形 h=11 半径 ${u.r} 仍被旧上限钳宽`);
    assert.ok(Math.hypot(u.x, u.z) > 0.2, '伞形粗干偏移应体现在圆心');
    const leaves = glbPoints('ph_umbrella', 'jacaranda_tree_leaves');
    const lowLeaf = leaves.filter((p) => p[1] <= 1.62 / 11 && Math.hypot(p[0], p[2]) > 0.2);
    assert.ok(lowLeaf.length > 0);
    for (const [px, py, pz] of lowLeaf) {
        assert.ok(Math.hypot(px * 11 - u.x, pz * 11 - u.z) > u.r + 0.01, '悬空/下垂叶片不应进入碰撞');
    }
    // 团冠同样不含叶片：头线内最外侧叶片应在碰撞圆外。
    const blobLeaves = glbPoints('ph_blob', 'tree_small_02_leaves');
    collide.resetTreeColliders();
    collide.addTreeCollider('f_blob', 0, 0, 4, 1, 0);
    const b = collide.treeColliderList()[0];
    const outerLeaf = blobLeaves.filter((p) => p[1] <= 1.62 / 4 && Math.hypot(p[0], p[2]) > 0.3);
    assert.ok(outerLeaf.length > 0);
    for (const [px, py, pz] of outerLeaf) {
        assert.ok(Math.hypot(px * 4 - b.x, pz * 4 - b.z) > b.r + 0.01, '团冠叶片不应进入碰撞');
    }
});

/* ════════════════════════════════════════════════════════════════════════
 * 3. 垂枝树主干
 * ════════════════════════════════════════════════════════════════════════ */
test('垂枝树：只在可见主干/粗干处补撞，根点被挡、垂叶与悬空枝不挡，偏移随旋转', () => {
    const h = 5, sxz = 1, rot = 0;
    collide.resetTreeColliders();
    collide.addTreeCollider('f_weeping', 0, 0, h, sxz, rot);
    const list = collide.treeColliderList();
    assert.equal(list.length, 5, '五根着地粗干');
    assert.ok(inCapsule(list, 0, 0), '名义根点应被主干挡住（旧版整类放行）');
    for (const c of list) {
        assert.ok(c.r > 0.07 * h * sxz && c.r < 0.09 * h * sxz, `粗干半径 ${c.r}`);
        assert.ok(Math.hypot(c.x, c.z) < 0.36 * h * sxz, '不应退化成旧 0.607·h 的大圈');
    }
    // 实际主干材质点（每根粗干附近、头线内）必须落在碰撞圆里。
    const trunk = glbPoints('ph_weeping', 'island_tree_03');
    for (const c of list) {
        const lx = c.x / (h * sxz), lz = c.z / (h * sxz);
        const near = trunk.filter((p) => p[1] <= 1.62 / h && Math.hypot(p[0] - lx, p[2] - lz) < 0.085);
        assert.ok(near.length > 0, '粗干附近缺少主干顶点');
        for (const [px, py, pz] of near) {
            assert.ok(Math.hypot(px * h - c.x, pz * h - c.z) <= c.r + 0.01, '主干木质漏撞');
        }
    }
    // 垂叶与侧枝材质不进入碰撞：取头线内、距任何圆 0.5m 以上的叶片/枝条点存在。
    const leaves = glbPoints('ph_weeping', 'island_tree_03_leaves');
    const branches = glbPoints('ph_weeping', 'island_tree_03_branches');
    const freeLeaf = leaves.filter((p) => p[1] <= 1.62 / h &&
        list.every((c) => Math.hypot(p[0] * h - c.x, p[2] * h - c.z) > c.r + 0.30));
    const freeBranch = branches.filter((p) => p[1] <= 1.62 / h &&
        list.every((c) => Math.hypot(p[0] * h - c.x, p[2] * h - c.z) > c.r + 0.30));
    assert.ok(freeLeaf.length > 0, '垂叶不应被判成碰撞体');
    assert.ok(freeBranch.length > 0, '侧枝不应被判成碰撞体');
    // 旋转 90° 后圆心按 three.js Y 轴旋转：x'=z，z'=-x
    collide.addTreeCollider('f_weeping', 100, 100, h, sxz, Math.PI / 2);
    const all = collide.treeColliderList();
    const rotated = all.slice(5);
    assert.equal(rotated.length, 5);
    for (let i = 0; i < 5; i++) {
        const a = list[i];
        assert.ok(Math.abs(rotated[i].x - (100 + a.z)) < 1e-6 && Math.abs(rotated[i].z - (100 - a.x)) < 1e-6,
            '垂枝粗干偏移未随实例旋转');
    }
});

/* ════════════════════════════════════════════════════════════════════════
 * 4. 兼容 / 去重 / 无每帧扫描 / 调用方半径未变
 * ════════════════════════════════════════════════════════════════════════ */
test('treeColliderList / addTreeCollider 兼容，同件重复登记去重，refill 只登记一次且 useFrame 不扫全图', () => {
    collide.resetTreeColliders();
    // 旧 5 参数调用
    collide.addTreeCollider('f_oak', 300, -300, 12, 1);
    assert.equal(collide.treeColliderCount(), 1);
    const first = collide.treeColliderList()[0];
    assert.deepEqual(Object.keys(first).sort(), ['r', 'x', 'z']);
    for (const k of Object.keys(first)) assert.ok(Number.isFinite(first[k]));
    // 同一件重复调用（例如将来有人按材质槽重复发布）不再追加
    collide.addTreeCollider('f_oak', 300, -300, 12, 1);
    collide.addTreeCollider('f_oak', 300, -300, 12, 1, 0);
    assert.equal(collide.treeColliderCount(), 1, '同一件不应重复装载');
    // 旋转不同是另一件
    collide.addTreeCollider('f_oak', 300, -300, 12, 1, 0.5);
    assert.equal(collide.treeColliderCount(), 2);
    collide.resetTreeColliders();
    assert.equal(collide.treeColliderCount(), 0);

    // Forest.refill：一次 reset + 逐 prop 一次 add（在材质槽循环之外）
    const a = forestSrc.indexOf('function refill(');
    const b = forestSrc.indexOf('const WARM_ON', a);
    assert.ok(a > 0 && b > a, '找不到 refill 函数');
    const refill = forestSrc.slice(a, b);
    assert.equal((refill.match(/resetTreeColliders\(\)/g) || []).length, 1, 'refill 应整表重建一次');
    assert.equal((refill.match(/addTreeCollider\(/g) || []).length, 1, '每件只发布一次');
    assert.equal((refill.match(/collectForest\(camX, camZ, seed,/g) || []).length, 1, 'refill 只收集一次');
    assert.ok(refill.indexOf('addTreeCollider(') < refill.search(/for \(const slot of list\) \{/),
        '碰撞必须在材质槽循环外发布，避免重复');
    assert.ok(/addTreeCollider\(p\.key, p\.x, p\.z, p\.h, p\.sxz, p\.rot\)/.test(refill), '需把实例旋转传入');
    // 主 useFrame（refill 的调用处）不额外 collect / add；只有换格才 refill。
    const frame = forestSrc.slice(forestSrc.indexOf('useFrame((_state, delta) => {'));
    assert.ok(!/addTreeCollider\(|collectForest\(|resetTreeColliders\(/.test(frame), 'useFrame 不应全图扫描/登记碰撞');
    assert.ok(/if \(!moved\) return;/.test(frame), '仅换格时 refill');
    // 调用方仍以人物半径 0.30 推出，未因本次改动改变半径口径
    assert.ok(/QNUM\('charr', 0\.30\)/.test(mmdSrc), '人物半径 0.30 必须保留');
    assert.ok(/t\.r \* FOREST_R_SCALE \+ CHAR_R/.test(mmdSrc), '调用方应继续加 CHAR_R');
});

/* ════════════════════════════════════════════════════════════════════════
 * 5. NPC 落点 / 互动任务走路安全 + 默认种子规模
 * ════════════════════════════════════════════════════════════════════════ */
test('NPC 站位与互动点不被新碰撞压住；默认种子下低石/苔石全部放行且无重复条', () => {
    const spots = [
        ...Object.values(layout.NPC_STAND_XZ),
        ...Object.keys(layout.POINT_SPOTS).flatMap((id) => layout.pointXZ(id)),
    ];
    assert.ok(spots.length >= 10);
    // 合成：把巨石放到 NPC 站位 / 互动点上 → 该圆不登记，角色能站到落点。
    for (const [x, z] of spots) {
        collide.resetTreeColliders();
        collide.addTreeCollider('f_boulder', x, z, 2.2, 1.2, 0.3);
        for (const c of collide.treeColliderList()) {
            assert.ok(Math.hypot(c.x - x, c.z - z) >= c.r + 0.30, '碰撞不得压住 NPC/互动落点');
        }
    }

    // 默认种子：在多个森林相机位收集，按去重后的 prop 发布，检查：
    //  · 低石 / 苔石 / 灌木 / 草花一律不产生圆；
    //  · 所有已登记圆都不压任何落点；
    //  · 同一 prop 不会被登记两次（坐标+半径指纹唯一）。
    const cams = [[207.3, 107.3], [-235.9, 39.8], [217.3, 56.1], [366.8, 12.3], [-47.7, -73.8]];
    let totalProps = 0, totalCircles = 0, solidProps = 0;
    for (const [cx, cz] of cams) {
        const props = collectNear(cx, cz);
        collide.resetTreeColliders();
        const seen = new Set();
        for (const p of props) {
            totalProps++;
            const before = collide.treeColliderCount();
            collide.addTreeCollider(p.key, p.x, p.z, p.h, p.sxz, p.rot);
            const added = collide.treeColliderCount() - before;
            if (/^f_(rock|stump|boulder)/.test(p.key) && p.h < 0.60) {
                assert.equal(added, 0, `${p.key} h=${p.h} 低石不应有碰撞`);
            }
            if (added > 0) {
                solidProps++;
                totalCircles += added;
                for (const c of collide.treeColliderList().slice(before)) {
                    const fp = `${c.x.toFixed(4)}|${c.z.toFixed(4)}|${c.r.toFixed(4)}`;
                    assert.ok(!seen.has(fp), `重复登记 ${p.key}@${p.x.toFixed(1)},${p.z.toFixed(1)}`);
                    seen.add(fp);
                }
            }
        }
        for (const c of collide.treeColliderList()) {
            for (const [x, z] of spots) {
                assert.ok(Math.hypot(c.x - x, c.z - z) >= c.r + 0.30,
                    `默认种子碰撞压住落点 (${x.toFixed(1)},${z.toFixed(1)})`);
            }
        }
    }
    assert.ok(totalProps > 500 && solidProps > 0 && totalCircles > solidProps, '样本不足以覆盖碰撞路径');
});

/* ════════════════════════════════════════════════════════════════════════
 * 6. V16 实走样本同线复核（沿 +Z 靠近，固定 x；只算碰撞圆，不替代实机走路）
 * ════════════════════════════════════════════════════════════════════════ */
test('V16 抽测的五类树：同线停止距离不倒退，垂枝/团冠原漏撞位置修复', () => {
    // auditExtra16.log：起点在 z-2.3 沿 +Z 走，closest 给出旧接触距离。
    const samples = [
        { key: 'f_oak', x: -236.69112512189895, z: -25.924540611331935, oldStop: 0.626 },
        { key: 'f_tall', x: -117.54837609641254, z: 67.31622415920208, oldStop: 0.578 },
        { key: 'f_umbrella', x: -185.77294492721558, z: 86.71964734432461, oldStop: 1.220 },
        { key: 'f_blob', x: -220.35886730393395, z: 48.52469449916056, oldStop: 1.350 },
        { key: 'f_weeping', x: -290.5444008372724, z: 83.13161863419381, oldStop: null },
    ];
    const stop = (list, x, z) => {
        for (let zz = z - 3; zz < z + 3; zz += 0.001) {
            if (list.some((c) => Math.hypot(x - c.x, zz - c.z) < c.r + 0.30)) return z - zz;
        }
        return null;
    };
    for (const { key, x, z, oldStop } of samples) {
        const prop = collectNear(x, z).filter((p) => p.key === key)
            .sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z))[0];
        assert.ok(prop && Math.hypot(prop.x - x, prop.z - z) < 0.01, `V16 样本 ${key} 未找到`);
        collide.resetTreeColliders();
        collide.addTreeCollider(prop.key, prop.x, prop.z, prop.h, prop.sxz, prop.rot);
        const list = collide.treeColliderList();
        const d = stop(list, x, z);
        if (key === 'f_weeping') {
            assert.ok(d !== null && d > 0.5 && d < 2.0, `垂枝应挡住原可穿过的路线（d=${d}）`);
        } else if (key === 'f_blob') {
            // 旧接触点与名义放置点都在真实斜干之外 → 沿旧线不再被宽圈挡住。
            assert.ok(d === null || d > oldStop, `团冠同线停止距离 ${d} 不应比旧 ${oldStop} 更早`);
            assert.equal(d, null, '团冠旧宽圈挡住的空位应恢复通行');
        } else if (key === 'f_umbrella') {
            assert.ok(d !== null && d < oldStop, `伞形同线停止距离 ${d} 应小于旧 ${oldStop}`);
        } else {
            assert.ok(d !== null && d > 0.3 && d < oldStop + 0.15, `${key} 同线停止距离 ${d} 倒退`);
        }
    }
});
