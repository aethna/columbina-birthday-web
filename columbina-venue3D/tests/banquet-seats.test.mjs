/**
 * banquet-seats.test.mjs —— 宴会圆桌 **15 席等分（24°）** 座次 / 餐具 / 朝向 / 接触影 的定向测试。
 *
 * 验证对象：路线A-webgpu/src/components/venue/BanquetContact.ts（Banquet.tsx 与 NpcCrowd
 *   共同消费的纯模型层）。只断言几何/合批结构，不启动浏览器、不跑全量测试。
 */
import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { Group, Mesh, MeshStandardMaterial, Color, BoxGeometry } from 'three';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(id, ctx, next) {
        if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
        return next(id, ctx);
    },
});
globalThis.window = { location: { search: '' } };

const { BANQUET_XZ, CAKE_STAND_XZ } = await import('../src/core/game/layout.ts');
const [CX, CZ] = BANQUET_XZ;
const {
    BANQUET_SEATS,
    BANQUET_SIDE_SEATS,
    SEAT_STEP_DEG,
    seatDeg,
    seatRingOrder,
    seatSpotsAt,
    chairSpotAt,
    buildTableLayout,
    planContactShadows,
    createContactShadows,
    toneChairMaterials,
    createCakeWarmLight,
    createOptionalCakeWarmLight,
    resolveBanquetWarm,
    applyCakeWarmth,
    CAKE_WARM_EMISSIVE,
    chairFitTarget,
    isBanquetChairFitDone,
    contactSizeForProp,
    CONTACT_GROUND_LIFT,
    CONTACT_TABLE_LIFT,
} = await import('../src/components/venue/BanquetContact.ts');

const TABLE_R = 2.4;
const SEAT_R = 2.82;
const FOOD_K = 4.8 / 3.4;
const YAW = Math.PI / 2;
const seats = seatSpotsAt(CX, CZ, SEAT_R);
const angleOf = (x, z) => (Math.atan2(z - CZ, x - CX) * 180) / Math.PI;
const mod360 = (a) => ((a % 360) + 360) % 360;
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const toWorld = (lx, lz) => [CX + lx * Math.cos(YAW) + lz * Math.sin(YAW), CZ - lx * Math.sin(YAW) + lz * Math.cos(YAW)];
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test('席数常量：14 位 NPC + 主位 = 15 席，每席 24°', () => {
    assert.equal(BANQUET_SIDE_SEATS, 14);
    assert.equal(BANQUET_SEATS, 15);
    assert.equal(SEAT_STEP_DEG, 24);
    assert.equal(15 * 24, 360);
    near(seatDeg(0), -90);
    near(seatDeg(14), 246);
    near(seatDeg(15), 270, 1e-9);
});

test('座位表：索引 0..13 = 14 位 NPC 连续，索引 14 = 主位 k=0（不变）', () => {
    assert.deepEqual(seatRingOrder(), [7, 6, 5, 4, 1, 2, 3, 9, 10, 11, 12, 13, 14, 8, 0]);
    assert.equal(seatRingOrder().length, 15);
    assert.equal(new Set(seatRingOrder()).size, 15, '15 个环位互不重复');
    assert.equal(seatRingOrder()[14], 0, '主位必须留在末尾索引 14');
    assert.equal(seatRingOrder().slice(0, 14).includes(0), false, 'NPC 段不含主位');
});

test('15 席均匀 24°、无漏空、半径 2.82、主位坐标不动、朝向桌心', () => {
    assert.equal(seats.length, 15);
    // 半径与角度集合
    for (const s of seats) {
        near(Math.hypot(s.x - CX, s.z - CZ), SEAT_R);
    }
    const angles = seats.map((s) => mod360(angleOf(s.x, s.z))).sort((a, b) => a - b);
    const want = Array.from({ length: 15 }, (_, k) => mod360(seatDeg(k))).sort((a, b) => a - b);
    for (let i = 0; i < 15; i++) {
        near(angles[i], want[i], 1e-6);
        near(angles[(i + 1) % 15] - angles[i] + (i === 14 ? 360 : 0), 24, 1e-6); // 相邻间隔整圈 24°
    }
    // 位置互异（无漏空/无重叠）
    for (let i = 0; i < 15; i++) {
        for (let j = i + 1; j < 15; j++) {
            assert.ok(Math.hypot(seats[i].x - seats[j].x, seats[i].z - seats[j].z) > 1.0, `席位 ${i}/${j} 重叠`);
        }
    }
    // 主位（索引 14 → k=0）：该点与改前 16 席版完全一致（桌心正 -z，SEAT_R 2.82）
    const main = seats[14];
    near(main.x, CX);
    near(main.z, CZ - SEAT_R);
    assert.deepEqual(seats[14], seatSpotsAt(CX, CZ, SEAT_R)[14]);
    // yaw = 0（面朝 +Z，即朝桌心）
    near(main.yaw, 0);
    // 全部席位 yaw 的朝向向量指向桌心
    for (const s of seats) {
        const fx = Math.sin(s.yaw), fz = Math.cos(s.yaw);
        const dx = CX - s.x, dz = CZ - s.z;
        const len = Math.hypot(dx, dz);
        near(fx * (dx / len) + fz * (dz / len), 1, 1e-9);
        near(fx * (dz / len) - fz * (dx / len), 0, 1e-9);
    }
});

test('主位相邻关系保留：荧(k1)/桑多涅(k14) 紧邻主位 24°，空(k3) 退到第三席', () => {
    const mainA = angleOf(seats[14].x, seats[14].z);
    const lumineA = angleOf(seats[4].x, seats[4].z);
    const sandroneA = angleOf(seats[12].x, seats[12].z);
    const aetherA = angleOf(seats[6].x, seats[6].z);
    near(angDiff(lumineA, mainA), 24, 1e-6);
    near(angDiff(sandroneA, mainA), 24, 1e-6);
    near(angDiff(aetherA, mainA), 72, 1e-6);
    assert.equal(seatDeg(seatRingOrder()[4]), seatDeg(1));
    assert.equal(seatDeg(seatRingOrder()[12]), seatDeg(14));
    assert.equal(seatDeg(seatRingOrder()[6]), seatDeg(3));
});

test('椅子：15 把（索引 14 是主位空椅），主位椅子坐标不动，整圈 24°', () => {
    const chairs = seats.map((s) => chairSpotAt(s, -0.12));
    assert.equal(chairs.length, 15);
    // 主位椅子：(0, -9.31)，yaw 0（与碰撞测试里 banquet_chair_14 的位置一致）
    near(chairs[14].x, CX);
    near(chairs[14].z, CZ - SEAT_R + 0.12);
    near(chairs[14].yaw, 0);
    // 每把椅子离桌心 2.70 m，角间隔 24°
    const ang = chairs.map((c) => mod360(angleOf(c.x, c.z))).sort((a, b) => a - b);
    for (let i = 0; i < 15; i++) {
        near(Math.hypot(chairs[i].x - CX, chairs[i].z - CZ), 2.70);
        const d = i === 14 ? ang[0] + 360 - ang[i] : ang[i + 1] - ang[i];
        near(d, 24, 1e-6);
    }
    // 无重复
    for (let i = 0; i < 15; i++) {
        for (let j = i + 1; j < 15; j++) {
            assert.ok(Math.hypot(chairs[i].x - chairs[j].x, chairs[i].z - chairs[j].z) > 1.0);
        }
    }
    // 椅子朝向也朝桌心
    for (const c of chairs) {
        const len = Math.hypot(CX - c.x, CZ - c.z);
        near(Math.sin(c.yaw) * ((CX - c.x) / len) + Math.cos(c.yaw) * ((CZ - c.z) / len), 1, 1e-9);
    }
});

test('餐具：每席一副（15 盘 + 15 杯），角度与座次一一对齐，无漏席', () => {
    const L = buildTableLayout(FOOD_K, YAW);
    assert.equal(L.length, 60);
    const plates = L.filter((i) => i.key === 'plate_carved');
    const goblets = L.filter((i) => i.key === 'goblets_brass');
    const candles = L.filter((i) => i.key === 'candle_brass');
    assert.equal(plates.length, 17, '15 个席位盘 + 2 个果盘');
    assert.equal(goblets.length, 15);
    assert.equal(candles.length, 4);

    const seatPlates = plates.filter((p) => Math.abs(Math.hypot(p.x, p.z) - 1.42 * FOOD_K) < 1e-6);
    assert.equal(seatPlates.length, 15, '15 个席位盘一个不少');
    const usedK = new Set();
    for (const p of seatPlates) {
        const [wx, wz] = toWorld(p.x, p.z);
        const a = angleOf(wx, wz);
        let found = -1;
        for (let k = 0; k < 15; k++) {
            if (angDiff(a, seatDeg(k)) < 1e-6) found = k;
        }
        assert.ok(found >= 0, `席位盘角度 ${a} 不在 24° 网格上`);
        assert.equal(usedK.has(found), false, `环位 k=${found} 出现第二个席位盘`);
        usedK.add(found);
    }
    assert.equal(usedK.size, 15, '每个环位 0..14 恰好一个席位盘');

    // 高脚杯：每席一个，落在家席角 +5.6°
    const usedG = new Set();
    for (const g of goblets) {
        const [wx, wz] = toWorld(g.x, g.z);
        const a = angleOf(wx, wz);
        near(Math.hypot(g.x, g.z), 1.56 * FOOD_K);
        let found = -1;
        for (let k = 0; k < 15; k++) {
            if (angDiff(a, seatDeg(k) + 5.6) < 1e-6) found = k;
        }
        assert.ok(found >= 0, `酒杯角度 ${a} 未对齐座位`);
        assert.equal(usedG.has(found), false);
        usedG.add(found);
    }
    assert.equal(usedG.size, 15);

    // 蜡烛/共用菜全部落在席间中线（seatDeg(k+0.5) 的角度 mod 24° = 18°）；
    // 果盘自己是一小组（90..60 等），不参与中线检查。
    const GAP_KEYS = new Set([
        'candle_brass', 'bottles_wine', 'jug_metal', 'jug_clay', 'teaset_01',
        'basket_wicker_02', 'cake_strawberry', 'cake_carrot',
        'bowl_wood_02', 'bowl_wood_01',
    ]);
    for (const it of L) {
        if (!GAP_KEYS.has(it.key)) continue;
        const [wx, wz] = toWorld(it.x, it.z);
        const a = mod360(angleOf(wx, wz) - 18);
        const off = a % 24;
        near(Math.min(off, 24 - off), 0, 1e-6, `${it.key} 不在席间中线（角度 ${angleOf(wx, wz)}）`);
    }
    // 牛角包是旧布局就摆在内圈（r=1.10）的小点心，与 k=6 席位同角度、半径小 0.45 m 不压盘
    const croissant = L.find((i) => i.key === 'snack_croissant');
    const [cwx, cwz] = toWorld(croissant.x, croissant.z);
    near(angDiff(angleOf(cwx, cwz), seatDeg(6)), 0, 1e-6);
    near(Math.hypot(croissant.x, croissant.z), 1.10 * FOOD_K);
    // 所有餐盘/酒杯都在桌面半径内（不悬空到桌外）
    for (const g of goblets) assert.ok(Math.hypot(g.x, g.z) < TABLE_R);
});

test('接触影计划：贴地（用各自地面高度 + lift）、桌面贴合桌面、合批数量正确', () => {
    const tabletopY = 0.83;
    const groundAt = (x, z) => 0.05 + x * 0.01 + z * 0.002;
    const L = buildTableLayout(FOOD_K, YAW);
    const blobs = planContactShadows({
        cx: CX, cz: CZ, tableR: TABLE_R, tabletopY, foodK: FOOD_K, yaw: YAW,
        cakeH: 1.55, seats, chairBack: -0.12, hasFood: true, hasCake: true,
        groundAt, layout: L,
    });
    // 1 桌下 + 15×(椅子+脚) + 60 陈设 + 1 蛋糕 = 92（1 个 InstancedMesh）
    assert.equal(blobs.length, 1 + 30 + 60 + 1);
    for (const b of blobs) {
        assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z));
        assert.ok(b.w > 0 && b.d > 0);
    }
    const ground = blobs.filter((b) => b.y < tabletopY);
    const top = blobs.filter((b) => b.y >= tabletopY);
    assert.equal(ground.length, 31);
    assert.equal(top.length, 61);
    for (const b of ground) {
        near(b.y, groundAt(b.x, b.z) + CONTACT_GROUND_LIFT, 1e-9); // 贴该点自己的地面
    }
    for (const b of top) {
        near(b.y, tabletopY + CONTACT_TABLE_LIFT, 1e-9); // 贴桌面
    }
    // 主位椅子影落在主位椅子下、且与地面贴合
    const mainChair = chairSpotAt(seats[14], -0.12);
    const hit = ground.find((b) => Math.abs(b.x - mainChair.x) < 1e-9 && Math.abs(b.z - mainChair.z) < 1e-9);
    assert.ok(hit, '缺主位椅子接触影');
    assert.equal(hit.w, 1.0);
    // 关掉食物/蛋糕时只剩地面影
    const bare = planContactShadows({
        cx: CX, cz: CZ, tableR: TABLE_R, tabletopY, foodK: FOOD_K, yaw: YAW,
        cakeH: 1.55, seats, chairBack: -0.12, hasFood: false, hasCake: false,
        groundAt,
    });
    assert.equal(bare.length, 31);
});

test('接触影渲染：单个 InstancedMesh、透明不写深度、不投影', () => {
    const blobs = planContactShadows({
        cx: CX, cz: CZ, tableR: TABLE_R, tabletopY: 0.83, foodK: FOOD_K, yaw: YAW,
        cakeH: 1.55, seats, chairBack: -0.12, hasFood: false, hasCake: false,
        groundAt: () => 0.05,
    });
    const mesh = createContactShadows(blobs);
    assert.ok(mesh, '应生成接触影 InstancedMesh');
    assert.equal(mesh.isInstancedMesh, true);
    assert.equal(mesh.name, 'banquet_contact_shadows');
    assert.equal(mesh.count, blobs.length);
    assert.equal(mesh.castShadow, false);
    assert.equal(mesh.receiveShadow, false);
    assert.equal(mesh.material.transparent, true);
    assert.equal(mesh.material.depthWrite, false);
    assert.ok(mesh.material.map, '应带径向渐变纹理');
    assert.equal(contactSizeForProp('plate_carved'), 0.36);
    assert.ok(contactSizeForProp('unknown_prop') > 0);
    mesh.geometry.dispose();
    mesh.material.map.dispose();
    mesh.material.dispose();
    mesh.dispose();
    assert.equal(createContactShadows([]), null);
});

test('白椅压暗与显式蛋糕调试点光：只改椅子材质，点光不投影', () => {
    const g = new Group();
    const mat = new MeshStandardMaterial({ color: new Color(1, 1, 1), roughness: 0.5, metalness: 0.3 });
    mat.emissiveIntensity = 0.34;
    const m = new Mesh(new BoxGeometry(1, 1, 1), mat);
    g.add(m);
    const n = toneChairMaterials(g);
    assert.equal(n, 1);
    near(mat.color.r, 0.80, 1e-6);
    near(mat.color.g, 0.78, 1e-6);
    near(mat.color.b, 0.73, 1e-6);
    assert.equal(mat.emissiveIntensity, 0.14);
    assert.ok(mat.roughness >= 0.78);
    assert.ok(mat.metalness <= 0.06);

    const light = createCakeWarmLight({ x: 0, y: 1.8, z: -7.2 });
    assert.equal(light.isPointLight, true);
    assert.equal(light.castShadow, false);
    assert.equal(light.name, 'banquet_cake_warm');
    assert.equal(light.distance, 4.6);
    assert.equal(light.decay, 2);
    assert.equal(light.color.getHex(), 0xffb26b);
    m.geometry.dispose();
    mat.dispose();
    g.clear();
});

test('默认蛋糕暖意：不创建任何点光，仅材质暖色 + 克制暖自发光', () => {
    // ?bwarm 缺省/空/非法 → 只材质暖意，lightK=0；0/负数 → 全关；正数 → 调试点光
    assert.deepEqual(resolveBanquetWarm(null), { material: true, lightK: 0 });
    assert.deepEqual(resolveBanquetWarm(''), { material: true, lightK: 0 });
    assert.deepEqual(resolveBanquetWarm('abc'), { material: true, lightK: 0 });
    assert.deepEqual(resolveBanquetWarm('0'), { material: false, lightK: 0 });
    assert.deepEqual(resolveBanquetWarm('-1'), { material: false, lightK: 0 });
    assert.deepEqual(resolveBanquetWarm('1.6'), { material: true, lightK: 1.6 });

    // 0 / 负倍率连灯对象都不构造（不是创建 0 强度灯）
    assert.equal(createOptionalCakeWarmLight({ x: 0, y: 1.8, z: -7.2 }, 0), null);
    assert.equal(createOptionalCakeWarmLight({ x: 0, y: 1.8, z: -7.2 }, -0.5), null);
    const dbg = createOptionalCakeWarmLight({ x: 0, y: 1.8, z: -7.2 }, 1.5);
    assert.ok(dbg && dbg.isPointLight);
    near(dbg.intensity, 2.4, 1e-6);
    assert.equal(dbg.castShadow, false);

    // 默认材质暖意：只动传入 root 内材质的 color/emissive，强度极低、不过曝
    const g = new Group();
    const white = new MeshStandardMaterial({ color: new Color(1, 1, 1), roughness: 0.9, metalness: 0 });
    white.emissive.setRGB(0, 0, 0);
    white.emissiveIntensity = 0;
    const pink = new MeshStandardMaterial({ color: new Color(0.94, 0.50, 0.65), roughness: 1, metalness: 0 });
    pink.emissiveIntensity = 0;
    const outside = new MeshStandardMaterial({ color: new Color(1, 1, 1) });
    const m1 = new Mesh(new BoxGeometry(1, 1, 1), white);
    const m2 = new Mesh(new BoxGeometry(1, 1, 1), pink);
    g.add(m1, m2);
    const n = applyCakeWarmth(g);
    assert.equal(n, 2);
    near(white.color.r, 1.0, 1e-6);
    near(white.color.g, 0.965, 1e-6);
    near(white.color.b, 0.90, 1e-6);
    assert.ok(white.color.r <= 1 && white.color.g <= 1 && white.color.b <= 1, '乘色后不应超过 1');
    assert.ok(white.color.r > white.color.g && white.color.g > white.color.b, '应偏暖而不是冷白');
    assert.equal(white.emissiveIntensity, CAKE_WARM_EMISSIVE);
    assert.ok(CAKE_WARM_EMISSIVE > 0 && CAKE_WARM_EMISSIVE <= 0.05, '自发光必须极克制，避免中层糊白');
    assert.ok(white.emissive.r > white.emissive.b, '自发光底色应偏暖');
    assert.ok(pink.color.r > pink.color.b, '粉层仍保留粉/暖层次，不洗成纯白');
    // 不改粗糙度/金属度、不碰 root 外材质
    assert.equal(white.roughness, 0.9);
    assert.equal(white.metalness, 0);
    assert.equal(outside.color.getHex(), 0xffffff);
    assert.equal(outside.emissiveIntensity, 1);
    // 显式自发光档不被压低（保留 ?bemis_cake 调试行为）
    const bright = new MeshStandardMaterial({ color: new Color(1, 1, 1) });
    bright.emissiveIntensity = 0.26;
    const g2 = new Group();
    g2.add(new Mesh(new BoxGeometry(1, 1, 1), bright));
    applyCakeWarmth(g2);
    assert.equal(bright.emissiveIntensity, 0.26);

    m1.geometry.dispose();
    m2.geometry.dispose();
    white.dispose();
    pink.dispose();
    outside.dispose();
    bright.dispose();
    g.clear();
    g2.clear();
    assert.equal(CAKE_STAND_XZ[1] < CZ, true, '哥伦比娅站位在主位外侧');
});

test('Banquet.tsx 接线：默认不建灯，仅显式 ?bwarm=正值 走调试点光', () => {
    const src = readFileSync(new URL('../src/components/venue/Banquet.tsx', import.meta.url), 'utf8');
    assert.match(src, /resolveBanquetWarm\(QSTR\('bwarm'\)\)/);
    assert.match(src, /createOptionalCakeWarmLight\(/);
    assert.match(src, /applyCakeWarmth\(/);
    assert.doesNotMatch(src, /QNUM\('bwarm',\s*1\)/);
    assert.doesNotMatch(src, /\bcreateCakeWarmLight\(/);
    assert.doesNotMatch(src, /<pointLight/);
});

test('椅子对高：14 位 NPC 席配齐即收工，不再 14/15 永久每 12 帧扫全场', () => {
    assert.equal(BANQUET_SIDE_SEATS, 14);
    assert.equal(chairFitTarget(), 14);
    assert.equal(isBanquetChairFitDone(0, 0), false, 'NPC 尚未加载（0/0）不能提前收工');
    assert.equal(isBanquetChairFitDone(3, 0), false, '早期只有 3 位加载不能按加载数收工');
    assert.equal(isBanquetChairFitDone(13, 0), false);
    assert.equal(isBanquetChairFitDone(14, 0), true, '14 位 NPC 席配齐即停（主位空椅不算未完成）');
    assert.equal(isBanquetChairFitDone(14, 3001), true);
    assert.equal(isBanquetChairFitDone(0, 3001), true, '旧 tick 兜底仍保留');
});
