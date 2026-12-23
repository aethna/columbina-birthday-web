/**
 * BanquetContact.ts —— 宴会圆桌的**座次几何 + 廉价接触影 / 材质 / 局部暖光**（纯模型层）。
 *
 * 为什么单拆一个文件：`Banquet.tsx` 是 .tsx（含 React/R3F/window 依赖），
 *   Node 测试没法直接 import；把「能算数、能验证」的几何与渲染辅助放这里，
 *   `Banquet.tsx` 只做装配、`tests/banquet-seats.test.mjs` 直接断言：
 *     · 15 席等分（360° / 15 = 24°）、无漏空、主位 k=0 不动、主位索引 14；
 *     · 椅子 / 餐具 / 朝向 / 接触影全部走同一套公式。
 *
 * 依赖纪律：只 import 'three'（与 Banquet.tsx 同一个模块实例），**不碰**
 *   window / document / React / R3F —— Node 里 import 即用。
 *
 * 颜色/阴影都是「廉价合批」：
 *   · `createContactShadows()` 把所有接触影（桌下、15 席 × 椅/脚、60 件餐具、蛋糕）
 *     合并进 **1 个 InstancedMesh、1 次 draw call、1 张 32×32 径向渐变纹理、
 *     1 个 MeshBasicMaterial**；不投真实阴影、不新增全局灯、不改渲染管线。
 *   · `toneChairMaterials()` 只把白漆椅材质压暗/降自发光，不碰其他道具。
 *   · 默认暖意 `applyCakeWarmth()`：只给蛋糕材质一层很轻的暖色 + 极克制的
 *     暖色自发光，**不创建任何动态光源**（不动亮度档/场景灯、不增 draw call）。
 *     显式 `?bwarm=0` 可关；`?bwarm=<正数>` 才额外建旧的调试点光（不投影）。
 */

import * as THREE from 'three';

/* ════════════════════════════════════════════════════════════════════════════
 * 1. 座次几何 —— 15 席等分（24°），主位 k=0，主位在座位表末尾（索引 14）
 * ════════════════════════════════════════════════════════════════════════════ */

/** NPC 席数（14 位 NPC，索引 0..13）。 */
export const BANQUET_SIDE_SEATS = 14;
/** 席数合计 = 14 位 NPC + 主位 1 席（哥伦比娅空椅） = 15。 */
export const BANQUET_SEATS = BANQUET_SIDE_SEATS + 1;
/** 每席间隔角：360° / 15 = **24°**。 */
export const SEAT_STEP_DEG = 360 / BANQUET_SEATS;

const D2R = Math.PI / 180;

export interface SeatSpot {
    x: number;
    z: number;
    /** 面朝桌心的 yaw（yaw=0 ⇒ 面朝 +Z；front = (sin yaw, cos yaw)）。 */
    yaw: number;
}

/** 环位 k（0..14）的角度（度）：-90° + k·24°。
 *  k=0 在桌心正 −z（**主位**），k 增大朝主位左手边（世界 +x）。 */
export function seatDeg(k: number): number {
    return -90 + k * SEAT_STEP_DEG;
}

/** 环位 k 的世界坐标 + 朝桌心的 yaw。座位点 / 餐具 / 椅子 / 碰撞全用这一条公式。 */
export function ringSeatSpot(k: number, cx: number, cz: number, seatR: number): SeatSpot {
    const t = seatDeg(k) * D2R;
    const x = cx + Math.cos(t) * seatR;
    const z = cz + Math.sin(t) * seatR;
    return { x, z, yaw: Math.atan2(cx - x, cz - z) };
}

/**
 * 座位表：`seatSpots()` 的下标 → 环位 k。
 *   · 下标 0..13 = 14 位 NPC，对应 `NpcCrowd.tsx` 的 `SEAT_ORDER`（删掉了原索引 7 之后）；
 *   · **下标 14 = 主位 k=0**（哥伦比娅空椅，追加在末尾，与旧 16 席版同一语义）。
 * 主位相邻关系保留：k 递减方向 = 空(3) — 派蒙(2) — 荧(1) — 主位(0) — 桑多涅(14)。
 */
export function seatRingOrder(): number[] {
    const ks: number[] = [];
    /* 左手边外段：i=0..3 → k7,k6,k5,k4 */
    for (let i = 0; i <= 3; i++) ks.push(7 - i);
    /* 贴主位：i=4,5,6 → k1,k2,k3（荧必须紧贴主位，空退到第三席） */
    ks.push(1, 2, 3);
    /* 右手边：i=7..12 → k9..k14（i=12 最近主位 = 桑多涅） */
    for (let i = 7; i <= 12; i++) ks.push(i + 2);
    /* i=13 主位正对面 */
    ks.push(8);
    /* 索引 14 = 主位 k0（空椅子） */
    ks.push(0);
    return ks;
}

/** 15 席的世界坐标（顺序同上：索引 14 是主位 k=0）。 */
export function seatSpotsAt(cx: number, cz: number, seatR: number): SeatSpot[] {
    return seatRingOrder().map((k) => ringSeatSpot(k, cx, cz, seatR));
}

/** 椅子位置：在座位点（站姿）基础上沿桌心射线退 `back` 米（负 = 朝桌心挪）。 */
export function chairSpotAt(seat: SeatSpot, back: number, yawFix = 0): SeatSpot {
    const yaw = seat.yaw;
    return {
        x: seat.x - Math.sin(yaw) * back,
        z: seat.z - Math.cos(yaw) * back,
        yaw: yaw + yawFix,
    };
}

/** 桌面极坐标 → 桌组局部系（与旧 `onTable()` 同一变换）。r 为基准半径、实际乘 foodK。 */
export function tablePointOnLocal(r: number, deg: number, foodK: number, yaw: number): { x: number; z: number } {
    const t = deg * D2R;
    const dx = Math.cos(t), dz = Math.sin(t);
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const rr = r * foodK;
    return { x: rr * (dx * c - dz * s), z: rr * (dx * s + dz * c) };
}

/** 桌面陈设项（与 Banquet.tsx 的 `PropInst` 结构一致）。 */
export interface BanquetPropInst {
    key: string;
    x: number;
    z: number;
    h: number;
    rot?: number;
    mirror?: boolean;
}

/**
 * 桌面陈设布局（15 席版）：
 *   ① 每席 1 副餐具：15 ×（雕花木盘 @1.42 + 黄铜高脚杯 @1.56 偏 +5.6°）；
 *   ② 蛋糕外侧 4 支蜡烛，落在席间空档（k+0.5）；
 *   ③ 桌心一圈共用菜 12 件（全部移到 15 席的中线，不再压席）；
 *   ④ 两处果盘 @60°/240°。
 * 共 15*2 + 4 + 12 + 2*7 = **60 件**（旧 16 席版 62 件：少 2 盘 2 杯）。
 */
export function buildTableLayout(foodK: number, yaw: number): BanquetPropInst[] {
    const L: BanquetPropInst[] = [];
    const onTable = (r: number, deg: number) => tablePointOnLocal(r, deg, foodK, yaw);

    /* ① 每席一副 */
    for (let k = 0; k < BANQUET_SEATS; k++) {
        const d = seatDeg(k);
        L.push({ key: 'plate_carved', ...onTable(1.42, d), h: 0.045, mirror: false });
        L.push({ key: 'goblets_brass', ...onTable(1.56, d + 5.6), h: 0.22, mirror: false });
    }

    /* ② 蜡烛：席间空档 4 支 */
    for (const k of [1.5, 5.5, 9.5, 13.5]) {
        L.push({ key: 'candle_brass', ...onTable(0.98, seatDeg(k)), h: 0.24, mirror: false });
    }

    /* ③ 桌心共用菜（全部落在 15 席的席间中线，r 1.00~1.22，不压盘、不挤蛋糕） */
    L.push(
        { key: 'bottles_wine', ...onTable(1.04, seatDeg(0.5)), h: 0.32, mirror: false },
        { key: 'bottles_wine', ...onTable(1.04, seatDeg(8.5)), h: 0.32, mirror: false },
        { key: 'jug_metal', ...onTable(1.06, seatDeg(4.5)), h: 0.28, mirror: false },
        { key: 'jug_clay', ...onTable(1.06, seatDeg(12.5)), h: 0.26, mirror: false },
        { key: 'teaset_01', ...onTable(1.12, seatDeg(7.5)), h: 0.21, mirror: false },
        { key: 'teaset_01', ...onTable(1.12, seatDeg(11.5)), h: 0.21, mirror: false },
        { key: 'basket_wicker_02', ...onTable(1.20, seatDeg(6.5)), h: 0.26, mirror: false },
        { key: 'snack_croissant', ...onTable(1.10, seatDeg(6.0)), h: 0.08, mirror: false },
        { key: 'cake_strawberry', ...onTable(1.16, seatDeg(2.5)), h: 0.12, mirror: false },
        { key: 'cake_carrot', ...onTable(1.16, seatDeg(10.5)), h: 0.10, mirror: false },
        { key: 'bowl_wood_02', ...onTable(1.14, seatDeg(14.5)), h: 0.16, mirror: false },
        { key: 'bowl_wood_01', ...onTable(1.14, seatDeg(3.5)), h: 0.095, mirror: false },
    );

    /* ④ 两处果盘 */
    for (const d of [60, 240]) {
        L.push(
            { key: 'plate_carved', ...onTable(1.06, d), h: 0.045, mirror: false },
            { key: 'fruit_apple', ...onTable(1.02, d - 4), h: 0.085, mirror: false },
            { key: 'fruit_pomegranate', ...onTable(1.06, d + 3), h: 0.10, mirror: false },
            { key: 'fruit_pear', ...onTable(1.11, d - 1), h: 0.11, mirror: false },
            { key: 'fruit_lychee', ...onTable(1.00, d + 7), h: 0.045, mirror: false },
            { key: 'fruit_lime', ...onTable(1.04, d - 8), h: 0.055, mirror: false },
            { key: 'fruit_kiwi', ...onTable(1.10, d + 8), h: 0.06, mirror: false },
        );
    }
    return L;
}

/* ════════════════════════════════════════════════════════════════════════════
 * 2. 廉价接触影 —— 1 个 InstancedMesh 合批，全部放 root 子树（随区域平移）
 * ════════════════════════════════════════════════════════════════════════════ */

/** 地面接触影抬起量（米）：场地有起伏，抬 2 cm 避免被地形边缘裁切成锯齿/闪面。 */
export const CONTACT_GROUND_LIFT = 0.02;
/** 桌面接触影抬起量（米）：桌面是平面，5 mm 足够；polygonOffset 再压一层。 */
export const CONTACT_TABLE_LIFT = 0.005;

/** 桌面单件道具的接触影尺寸（米，正方形柔影边长）。 */
const CONTACT_PROP_SIZE: Record<string, number> = {
    plate_carved: 0.36,
    goblets_brass: 0.16,
    candle_brass: 0.14,
    bottles_wine: 0.22,
    jug_metal: 0.26,
    jug_clay: 0.26,
    teaset_01: 0.42,
    basket_wicker_02: 0.38,
    snack_croissant: 0.16,
    cake_strawberry: 0.24,
    cake_carrot: 0.24,
    bowl_wood_02: 0.30,
    bowl_wood_01: 0.22,
    fruit_apple: 0.10,
    fruit_pomegranate: 0.10,
    fruit_pear: 0.10,
    fruit_lychee: 0.08,
    fruit_lime: 0.08,
    fruit_kiwi: 0.08,
};

export function contactSizeForProp(key: string): number {
    return CONTACT_PROP_SIZE[key] ?? 0.2;
}

export interface ContactBlob {
    x: number;
    y: number;
    z: number;
    /** 柔影在 XZ 平面的尺寸（米）。 */
    w: number;
    d: number;
}

export interface ContactShadowInput {
    cx: number;
    cz: number;
    tableR: number;
    tabletopY: number;
    foodK: number;
    yaw: number;
    cakeH: number;
    seats: SeatSpot[];
    chairBack: number;
    hasFood: boolean;
    hasCake: boolean;
    groundAt: (x: number, z: number) => number;
    layout?: BanquetPropInst[];
}

/**
 * 接触影计划（纯函数，便于测试）：
 *   地面 = 桌下大影 ×1 + 每席（椅子影 + 脚/人影）×2 ；
 *   桌面 = 每件陈设 ×1 + 蛋糕 ×1 ；
 *   全部 y 用「该点自己的地面高度 + lift」或「桌面高度 + lift」⇒ 贴地不悬空。
 */
export function planContactShadows(inp: ContactShadowInput): ContactBlob[] {
    const out: ContactBlob[] = [];
    const groundY = (x: number, z: number) => inp.groundAt(x, z) + CONTACT_GROUND_LIFT;

    /* 地面：桌下大柔影（盖住粗柱脚 + 桌沿下的过渡） */
    out.push({
        x: inp.cx, y: groundY(inp.cx, inp.cz), z: inp.cz,
        w: inp.tableR * 1.45, d: inp.tableR * 1.45,
    });
    /* 地面：每席椅子影 + 坐姿/站姿人物脚影 */
    for (const s of inp.seats) {
        const ch = chairSpotAt(s, inp.chairBack);
        out.push({ x: ch.x, y: groundY(ch.x, ch.z), z: ch.z, w: 1.0, d: 1.0 });
        out.push({ x: s.x, y: groundY(s.x, s.z), z: s.z, w: 0.62, d: 0.62 });
    }

    const ty = inp.tabletopY + CONTACT_TABLE_LIFT;
    if (inp.hasFood) {
        const layout = inp.layout ?? buildTableLayout(inp.foodK, inp.yaw);
        const c = Math.cos(inp.yaw), s = Math.sin(inp.yaw);
        for (const it of layout) {
            const sides = it.mirror === false ? [it.z] : [it.z, -it.z];
            const size = contactSizeForProp(it.key);
            for (const lz of sides) {
                out.push({
                    x: inp.cx + it.x * c + lz * s,
                    y: ty,
                    z: inp.cz - it.x * s + lz * c,
                    w: size, d: size,
                });
            }
        }
    }
    if (inp.hasCake) {
        const w = 1.927 * (inp.cakeH / 1.967) * 0.92;
        out.push({ x: inp.cx, y: ty, z: inp.cz, w, d: w });
    }
    return out;
}

const BLOB_TEX_W = 32;

/** 32×32 径向渐变 alpha 纹理（暗暖色，边缘到 0）。整场共用一张。 */
function makeBlobTexture(): THREE.DataTexture {
    const n = BLOB_TEX_W;
    const data = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const dx = ((x + 0.5) / n) * 2 - 1;
            const dy = ((y + 0.5) / n) * 2 - 1;
            const r = Math.min(1, Math.hypot(dx, dy));
            const k = 1 - r;
            const a = k * k * (3 - 2 * k);
            const i = (y * n + x) * 4;
            data[i] = 14;
            data[i + 1] = 11;
            data[i + 2] = 8;
            data[i + 3] = Math.round(255 * a);
        }
    }
    const tex = new THREE.DataTexture(data, n, n, THREE.RGBAFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
}

/**
 * 把 `planContactShadows()` 的结果合并进 **1 个 InstancedMesh**（1 draw call）。
 * 材质：MeshBasicMaterial（无光照、不参与灯光/阴影贴图），透明 + 不写深度 +
 *   polygonOffset；`toneMapped=false` 让暗色不被色调映射抬亮。
 * `castShadow=false / receiveShadow=false`，不新增任何阴影贴图或全局开关。
 */
export function createContactShadows(blobs: ContactBlob[], opacity = 0.42): THREE.InstancedMesh | null {
    if (!blobs.length) return null;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
        map: makeBlobTexture(),
        transparent: true,
        opacity,
        depthWrite: false,
        toneMapped: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, blobs.length);
    mesh.name = 'banquet_contact_shadows';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        pos.set(b.x, b.y, b.z);
        sc.set(b.w, 1, b.d);
        m.compose(pos, q, sc);
        mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
}

/* ════════════════════════════════════════════════════════════════════════════
 * 3. 白椅压暗 + 蛋糕局部暖光
 * ════════════════════════════════════════════════════════════════════════════ */

/** 白漆椅乘色（微暖压暗，别变成灰泥）。 */
export const CHAIR_TINT = new THREE.Color(0.80, 0.78, 0.73);
/** 椅子自发光封顶：`prepMaterials(EMIS=0.34)` 会把白漆椅自亮成一片死白，压到 0.14。 */
export const CHAIR_EMISSIVE_CAP = 0.14;
export const CHAIR_ROUGHNESS_MIN = 0.78;
export const CHAIR_METALNESS_MAX = 0.06;

/**
 * 把椅子根下所有材质压暗 / 降自发光 / 提粗糙度（只作用于传入的椅子模板）。
 * ⚠️ 材质被各把克隆共享 ⇒ 只在**每款椅子首次 prep 后调用一次**，否则颜色会反复相乘。
 */
export function toneChairMaterials(root: THREE.Object3D): number {
    let n = 0;
    root.traverse((o: THREE.Object3D) => {
        const mesh = o as unknown as { isMesh?: boolean; material?: THREE.Material | THREE.Material[] };
        if (!mesh.isMesh || !mesh.material) return;
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of list) {
            const std = mat as unknown as {
                color?: THREE.Color;
                emissiveIntensity?: number;
                roughness?: number;
                metalness?: number;
            };
            if (std.color && typeof std.color.multiply === 'function') std.color.multiply(CHAIR_TINT);
            if (typeof std.emissiveIntensity === 'number') {
                std.emissiveIntensity = Math.min(std.emissiveIntensity, CHAIR_EMISSIVE_CAP);
            }
            if (typeof std.roughness === 'number') {
                std.roughness = Math.min(1, Math.max(std.roughness, CHAIR_ROUGHNESS_MIN));
            }
            if (typeof std.metalness === 'number') {
                std.metalness = Math.min(std.metalness, CHAIR_METALNESS_MAX);
            }
            mat.needsUpdate = true;
            n++;
        }
    });
    return n;
}

/** 蛋糕暖光：琥珀色、短距离衰减、不投影（只给蛋糕与相邻人物一小片暖意）。 */
export const CAKE_WARM_COLOR = 0xffb26b;
export const CAKE_WARM_INTENSITY = 1.6;
export const CAKE_WARM_DISTANCE = 4.6;
export const CAKE_WARM_DECAY = 2;

/* ── 默认材质暖意（替代动态点光）──────────────────────────────────────────
 * 动态 PointLight 会进入灯光 uniform/程序缓存键：进入 feast 后才建 ⇒ 已编译的
 * 大量材质整批重编译卡顿，近景帧率掉；且 4.6 m 短距内 i=1.6 会把浅色蛋糕
 * 中层/上层直接过曝成白片。这里改用纯材质手段：baseColor 乘一层很轻的暖色，
 * 再加极低强度的暖色 emissive（本色 × 暖色底），保留明暗层次、不过曝。 */
export const CAKE_WARM_TINT = new THREE.Color(1.0, 0.965, 0.90);
export const CAKE_WARM_GLOW = new THREE.Color(1.0, 0.78, 0.56);
/** 暖色自发光封顶：4.5% 暖意，远低于会把奶油糊成白片的自发光强度。 */
export const CAKE_WARM_EMISSIVE = 0.045;

export interface BanquetWarmMode {
    /** 是否启用纯材质暖色。 */
    material: boolean;
    /** 额外调试点光倍率；0 = 不创建任何 PointLight。 */
    lightK: number;
}

/**
 * 解析 `?bwarm=`：
 *   · 缺省 / 空串 / 非法值 → 默认材质暖色，**不建点光**（lightK = 0）；
 *   · `0` 或负数 → 暖意全关（A/B 用）；
 *   · 正数 → 保留旧的调试点光倍率（材质暖色同时保留）。
 */
export function resolveBanquetWarm(raw: string | null): BanquetWarmMode {
    if (raw === null || raw.trim() === '') return { material: true, lightK: 0 };
    const v = Number.parseFloat(raw);
    if (!Number.isFinite(v)) return { material: true, lightK: 0 };
    if (v <= 0) return { material: false, lightK: 0 };
    return { material: true, lightK: v };
}

/**
 * 给蛋糕（或任意道具模板）的材质加一层轻暖色 + 克制的暖色自发光。
 * 只改传入 root 下的材质，不碰场景灯/亮度档/阴影/其他对象。
 * 带 map 的材质只乘 baseColor，不给整张贴图再叠 emissive。
 */
export function applyCakeWarmth(root: THREE.Object3D, emissiveFloor = CAKE_WARM_EMISSIVE): number {
    let n = 0;
    root.traverse((o: THREE.Object3D) => {
        const mesh = o as unknown as { isMesh?: boolean; material?: THREE.Material | THREE.Material[] };
        if (!mesh.isMesh || !mesh.material) return;
        const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of list) {
            const s = mat as unknown as {
                color?: THREE.Color;
                emissive?: THREE.Color;
                emissiveIntensity?: number;
                map?: unknown;
                emissiveMap?: unknown;
            };
            if (!s || !(s as unknown as { isMaterial?: boolean }).isMaterial) continue;
            if (s.color && typeof s.color.multiply === 'function') {
                /* 暖色乘色（r 不变、g/b 微降），并夹回 ≤1，避免任何高亮素材被抬过曝。 */
                s.color.multiply(CAKE_WARM_TINT);
                s.color.r = Math.min(1, s.color.r);
                s.color.g = Math.min(1, s.color.g);
                s.color.b = Math.min(1, s.color.b);
            }
            const mapped = !!(s.map || s.emissiveMap);
            if (!mapped && s.emissive) {
                /* 暖色底 × 本色：暗部仍带一点奶油暖意，但强度封顶在 CAKE_WARM_EMISSIVE。 */
                s.emissive.copy(s.color ?? CAKE_WARM_GLOW).multiply(CAKE_WARM_GLOW);
                if (!(typeof s.emissiveIntensity === 'number' && s.emissiveIntensity > 0)) {
                    s.emissiveIntensity = emissiveFloor;
                }
            }
            mat.needsUpdate = true;
            n++;
        }
    });
    return n;
}

export interface CakeWarmLightOptions {
    x: number;
    y: number;
    z: number;
    intensity?: number;
    distance?: number;
    decay?: number;
    color?: number;
}

export function createCakeWarmLight(o: CakeWarmLightOptions): THREE.PointLight {
    const l = new THREE.PointLight(
        o.color ?? CAKE_WARM_COLOR,
        o.intensity ?? CAKE_WARM_INTENSITY,
        o.distance ?? CAKE_WARM_DISTANCE,
        o.decay ?? CAKE_WARM_DECAY,
    );
    l.name = 'banquet_cake_warm';
    l.castShadow = false;
    l.position.set(o.x, o.y, o.z);
    return l;
}

/**
 * 可选的调试点光：`lightK <= 0` 时**直接返回 null，连 0 强度灯也不创建**
 * （避免新灯光进入程序缓存键触发重编译）。只有显式 `?bwarm=<正数>` 才建。
 */
export function createOptionalCakeWarmLight(o: CakeWarmLightOptions, lightK: number): THREE.PointLight | null {
    if (!(lightK > 0)) return null;
    return createCakeWarmLight({
        ...o,
        intensity: (o.intensity ?? CAKE_WARM_INTENSITY) * lightK,
    });
}

/* ── 椅子对高收工判定 ──────────────────────────────────────────────────────
 * 15 把椅子里第 15 把是主位空椅（永远没有 NPC 臀部），旧判定 `n >= total`
 * 实际对齐 14/15 永远不成立 ⇒ 每 12 帧 `scene.traverse()` 全场直到 tick>3000，
 * 恰好落在 feast 近景场景最重的时候。收工目标应取「NPC 席数」而不是椅子数。 */
export function chairFitTarget(): number {
    return BANQUET_SIDE_SEATS;
}

/**
 * ⚠️ 目标必须是**固定的 14 位 NPC 席**，不能拿「当前已加载的骨盆数」当目标：
 *  NPC 是异步逐个加载的，早期可能 3/3 全对上但还有 11 位没加载；按加载数收工
 *  会让后加载的 11 把椅子永远停在初值。未全部加载时靠 tick 3000 兜底收工。
 */
export function isBanquetChairFitDone(matched: number, tick: number, maxTick = 3000): boolean {
    return matched >= chairFitTarget() || tick > maxTick;
}
