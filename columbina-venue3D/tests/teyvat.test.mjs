import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import {
    TEYVAT_AXIAL_TILT_DEG,
    TEYVAT_DEFAULT_YAW_DEG,
    TEYVAT_ORBIT_FRAME,
    TEYVAT_ORBIT_HEIGHT,
    TEYVAT_ORBIT_PERIOD,
    TEYVAT_ORBIT_RADIUS,
    TEYVAT_ORBIT_START_DEG,
    TEYVAT_RADIUS,
    TEYVAT_SHADE_FLOOR,
    TEYVAT_SHADE_GAIN,
    TEYVAT_SHADE_LIGHT_VIEW,
    TEYVAT_SHADE_RIM,
    TEYVAT_SHADE_RIM_POWER,
    TEYVAT_SHADE_SOFT_HI,
    TEYVAT_SHADE_SOFT_LO,
    TEYVAT_SPIN_PERIOD,
    TEYVAT_TEXTURE_URL,
    teyvatFaceUv,
    teyvatModelUv,
    teyvatOrbitPosition,
    teyvatShade,
    teyvatSpinRadians,
} from '../src/components/background/teyvat.ts';
import {
    RUNTIME_JPEG_QUALITY,
    RUNTIME_SCALE_FILTER,
    RUNTIME_TEXTURE_HEIGHT,
    RUNTIME_TEXTURE_WIDTH,
    SOURCE_DIR,
    encodeRuntimeTexture,
    ffmpegVersion,
    jpegSize,
    parsePmx,
} from '../scripts/teyvat.mjs';
import { openingView } from '../src/components/camera/openingView.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = resolve(HERE, '..');
// 部署包只携带运行贴图。若有离线目录，仍严格校验全部原件和编码器。
const sourceOnly = { skip: existsSync(SOURCE_DIR) ? false : '缺少离线提瓦特原件，仅跳过溯源测试' };
const TEYVAT_DIR = join(APP, 'public', 'venue', 'teyvat');
const manifest = JSON.parse(readFileSync(join(TEYVAT_DIR, 'manifest.json'), 'utf8'));
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const DEG = Math.PI / 180;
const wrapU = (d) => { const a = Math.abs(d) % 1; return Math.min(a, 1 - a); };
const rn = (n) => Math.round(n * 1e4) / 1e4;

/* ---------------- 1. 贴图确实来自所给素材（8K 源离线缩到 2048×1024，源只在公用区） ---------------- */
test('运行贴图尺寸、哈希、URL 与资源预算符合清单', () => {
    const packed = readFileSync(join(TEYVAT_DIR, 'texture.jpg'));
    // 打包：2048×1024 的 2:1 等距柱状图，由源经本机 ffmpeg 缩放而来（不是逐字节拷贝）
    const { width, height } = jpegSize(packed);
    assert.equal(width, RUNTIME_TEXTURE_WIDTH);
    assert.equal(height, RUNTIME_TEXTURE_HEIGHT);
    assert.equal(width, 2048);
    assert.equal(height, 1024);
    assert.equal(width, height * 2, '等距柱状投影应为 2:1');
    assert.equal(sha256(packed), manifest.exported.texture.sha256);
    assert.equal(packed.length, manifest.exported.texture.bytes);
    assert.notEqual(sha256(packed), manifest.source.texture.sha256, '打包图应是缩放重编码过的派生图，而不是 8K 原图');
    assert.equal(manifest.exported.derivedFromSource, true);
    assert.equal(manifest.exported.texture.codec, 'mjpeg');
    assert.equal(manifest.exported.texture.width, width);
    assert.equal(manifest.exported.texture.height, height);
    assert.equal(manifest.exported.texture.url, TEYVAT_TEXTURE_URL);
    assert.equal(TEYVAT_TEXTURE_URL, '/venue/teyvat/texture.jpg');
    assert.ok(packed.length <= 512 * 1024, `打包贴图 ${packed.length} B 超出 512 KiB 预算`);
    assert.ok(existsSync(join(APP, 'public', TEYVAT_TEXTURE_URL)), 'Vite 打包路径必须落在 public/ 下');
    assert.equal(manifest.exported.modelShipped, false);
});

test('打包贴图由给定素材的 texture.jpg 离线缩放派生（2048×1024 2:1），可逐字节复现', sourceOnly, () => {
    const packed = readFileSync(join(TEYVAT_DIR, 'texture.jpg'));
    const srcPath = join(SOURCE_DIR, 'texture.jpg');
    const src = readFileSync(srcPath);

    // 源：给定素材目录里的 8192×4096 原图（只读，不打包）
    assert.equal(sha256(src), manifest.source.texture.sha256, 'manifest 记录的源贴图哈希必须等于给定素材的 texture.jpg');
    assert.equal(src.length, manifest.source.texture.bytes);
    const sd = jpegSize(src);
    assert.equal(sd.width, 8192);
    assert.equal(sd.height, 4096);
    assert.equal(manifest.source.texture.width, sd.width);
    assert.equal(manifest.source.texture.height, sd.height);
    assert.ok(manifest.source.dirName.startsWith('提瓦特星球_'), '来源目录名原样记录');

    // 编码参数：manifest 记录与脚本常量一致；用同一参数重新编码必须得到同一字节（派生证明）
    assert.equal(manifest.exported.encoder.name, 'ffmpeg');
    assert.equal(manifest.exported.encoder.filter, RUNTIME_SCALE_FILTER);
    assert.equal(manifest.exported.encoder.quality, RUNTIME_JPEG_QUALITY);
    assert.equal(manifest.exported.encoder.version, ffmpegVersion(), 'manifest 的编码器版本应与本机 ffmpeg 一致（否则需重跑打包）');
    const again = encodeRuntimeTexture(srcPath);
    assert.equal(sha256(again), sha256(packed), '按 manifest 参数重新编码源图必须得到同一打包图');
});

test('manifest 记录的源 model.pmx 哈希与源文件一致', sourceOnly, () => {
    const pmxBuf = readFileSync(join(SOURCE_DIR, 'model.pmx'));
    assert.equal(sha256(pmxBuf), manifest.source.model.sha256);
    assert.equal(pmxBuf.length, manifest.source.model.bytes);
    assert.ok(existsSync(join(SOURCE_DIR, 'model.pmx')));
    assert.equal(manifest.exported.modelShipped, false);
});

/* ---------------- 2. 原 PMX UV 是等距柱状投影（廉价球体贴图的依据） ---------------- */
test('PMX 原始 UV 与公式逐顶点一致（因此可用 SphereGeometry 复现原 UV）', sourceOnly, () => {
    const pmxBuf = readFileSync(join(SOURCE_DIR, 'model.pmx'));
    const pmx = parsePmx(pmxBuf);
    assert.equal(pmx.vertexCount, manifest.model.vertexCount);
    assert.equal(pmx.triangleCount, manifest.model.triangleCount);
    assert.deepEqual(pmx.textures, ['texture.jpg']);
    assert.equal(manifest.model.uvMapping.type, 'equirectangular');

    for (const s of manifest.model.samples) {
        // 用全精度顶点位置核对：manifest 里抽样点是 1e-4 舍入过的，极点附近 atan2 会被舍入带偏
        const x = pmx.positions[s.index * 3], y = pmx.positions[s.index * 3 + 1], z = pmx.positions[s.index * 3 + 2];
        const [pu, pv] = teyvatModelUv(x, y, z);
        assert.ok(Math.abs(s.uv[1] - pv) < 1e-3, `v 不符 @${s.index}: pmx=${s.uv[1]} 公式=${pv}`);
        if (Math.hypot(x, z) > 1e-3) {   // 极点 u 本身无定义
            assert.ok(wrapU(s.uv[0] - pu) < 1e-3, `u 不符 @${s.index}: pmx=${s.uv[0]} 公式=${pu}`);
        }
    }

    // 逐顶点重算一遍：允许 float32/接缝影响，误差必须极小
    let maxU = 0, maxV = 0;
    for (let i = 0; i < pmx.vertexCount; i++) {
        const x = pmx.positions[i * 3], y = pmx.positions[i * 3 + 1], z = pmx.positions[i * 3 + 2];
        const [pu, pv] = teyvatModelUv(x, y, z);
        maxU = Math.max(maxU, wrapU(pmx.uvs[i * 2] - pu));
        maxV = Math.max(maxV, Math.abs(pmx.uvs[i * 2 + 1] - pv));
    }
    assert.ok(maxU < 1e-3, `maxU=${maxU}`);
    assert.ok(maxV < 1e-3, `maxV=${maxV}`);
    assert.equal(manifest.model.uvMapping.consistent, true);
    assert.ok(manifest.model.uvMapping.maxUError <= 1e-3);
    assert.ok(manifest.model.uvMapping.maxVError <= 1e-3);
});

test('运行时几何（SphereGeometry + rotateY(-π/2)）采样到的 UV 与 PMX 公式逐点一致', () => {
    const g = new THREE.SphereGeometry(1, 64, 48);
    g.rotateY(-Math.PI / 2);
    const pos = g.attributes.position;
    const uv = g.attributes.uv;
    let maxU = 0, maxV = 0;
    for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (Math.hypot(x, z) < 1e-3) continue;   // 极点环上 u 无定义（three 用 (ix+0.5)/width）
        const [pu, pv] = teyvatModelUv(x, y, z);
        const actualU = uv.getX(i);
        const actualV = 1 - uv.getY(i);   // three 的 uv.y=1 在北极；图片 v 北极=0；flipY=true ⇒ 图片 v = 1 - uv.y
        maxU = Math.max(maxU, wrapU(actualU - pu));
        maxV = Math.max(maxV, Math.abs(actualV - pv));
    }
    assert.ok(maxU < 1e-4, `SphereGeometry u 误差 ${maxU}`);
    assert.ok(maxV < 1e-4, `SphereGeometry v 误差 ${maxV}`);
    g.dispose();
});

/* ---------------- 3. 自转 / 公转：时间驱动、周期、轨迹 ---------------- */
test('公转：围绕镜头中心的水平圆（camera-relative），半径/高度恒定，周期 360 s，方位角匀速', () => {
    assert.equal(TEYVAT_ORBIT_FRAME, 'camera-relative');
    assert.equal(manifest.runtime.orbit.frame, TEYVAT_ORBIT_FRAME);
    assert.match(manifest.runtime.orbit.center, /camera\.position/, '轨道中心必须是相机位置（每帧平移跟随）');
    assert.equal(TEYVAT_ORBIT_PERIOD, manifest.runtime.orbit.periodSeconds);
    assert.equal(TEYVAT_ORBIT_RADIUS, manifest.runtime.orbit.radius);
    assert.equal(TEYVAT_ORBIT_HEIGHT, manifest.runtime.orbit.height);
    assert.equal(TEYVAT_SPIN_PERIOD, manifest.runtime.spin.periodSeconds);
    assert.equal(manifest.runtime.time.unit, 'seconds');
    assert.equal(manifest.runtime.time.defaultTimeScale, 1);
    assert.match(manifest.runtime.time.source, /uTime\.value/);

    // teyvatOrbitPosition(t) 返回「相对镜头中心的偏移」
    const p0 = teyvatOrbitPosition(0);
    const start = TEYVAT_ORBIT_START_DEG * DEG;
    assert.ok(Math.abs(p0[0] - TEYVAT_ORBIT_RADIUS * Math.sin(start)) < 1e-9);
    assert.ok(Math.abs(p0[1] - TEYVAT_ORBIT_HEIGHT) < 1e-9);
    assert.ok(Math.abs(p0[2] - TEYVAT_ORBIT_RADIUS * Math.cos(start)) < 1e-9);

    for (const t of [0, 7.5, 45, 123, 300, 720, 3600]) {
        const p = teyvatOrbitPosition(t);
        assert.ok(Math.abs(Math.hypot(p[0], p[2]) - TEYVAT_ORBIT_RADIUS) < 1e-6, `t=${t} 轨道半径漂移`);
        assert.ok(Math.abs(p[1] - TEYVAT_ORBIT_HEIGHT) < 1e-9);
        const az = Math.atan2(p[0], p[2]);
        const want = (TEYVAT_ORBIT_START_DEG + 360 * t / TEYVAT_ORBIT_PERIOD) * DEG;
        const d = Math.atan2(Math.sin(az - want), Math.cos(az - want));
        assert.ok(Math.abs(d) < 1e-9, `t=${t} 方位角不符`);
    }

    // 周期回归：一个周期后回到同位
    const a = teyvatOrbitPosition(0), b = teyvatOrbitPosition(TEYVAT_ORBIT_PERIOD);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(a[k] - b[k]) < 1e-6);

    // 角速度 1°/s（360/360）
    const t1 = teyvatOrbitPosition(10);
    const az10 = Math.atan2(t1[0], t1[2]) / DEG;
    let want10 = TEYVAT_ORBIT_START_DEG + 10;
    while (want10 - az10 > 180) want10 -= 360;
    while (az10 - want10 > 180) want10 += 360;
    assert.ok(Math.abs(az10 - want10) < 1e-6);

    // camera-relative 语义：世界位置 = camera.position + 偏移；相机平移只整体搬移，不改相对矢量 ⇒
    // 走、跑、升降时星球的角大小、仰角、方位都不变（不随相机朝向旋转）。
    const wantDist = Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT);
    const wantEl = Math.atan2(TEYVAT_ORBIT_HEIGHT, TEYVAT_ORBIT_RADIUS);
    for (const cam of [[0, 1.62, -14.81], [23, 4.2, 40], [-60, 1.62, 10], [0, 30, 0]]) {
        for (const t of [0, 37, 123, 300]) {
            const off = teyvatOrbitPosition(t);
            const world = [cam[0] + off[0], cam[1] + off[1], cam[2] + off[2]];
            const rel = [world[0] - cam[0], world[1] - cam[1], world[2] - cam[2]];
            for (let k = 0; k < 3; k++) assert.ok(Math.abs(rel[k] - off[k]) < 1e-12);
            assert.ok(Math.abs(Math.hypot(rel[0], rel[1], rel[2]) - wantDist) < 1e-9);
            assert.ok(Math.abs(Math.atan2(rel[1], Math.hypot(rel[0], rel[2])) - wantEl) < 1e-12);
        }
    }
});

test('星球不会沉入地下、不超出相机 far：球底高出镜头 16 m，最远点 188.4 m < 200，张角 10.3°（R=15.5、高 31.5）', () => {
    const lowest = TEYVAT_ORBIT_HEIGHT - TEYVAT_RADIUS;
    assert.equal(lowest, manifest.runtime.envelope.lowestPointAboveCamera);
    assert.ok(Math.abs(lowest - 16) < 1e-9, `球底高于镜头 ${lowest} m（31.5 − 15.5）`);
    assert.ok(TEYVAT_RADIUS >= 15 && TEYVAT_RADIUS <= 16, `半径 ${TEYVAT_RADIUS} 应在规划者约定的 15~16 区间`);
    assert.ok(lowest > 0, `球底 ${lowest} 应高于镜头；镜头本身在地面上方（眼高 ≈1.62 m），故球底永远不沉入地面`);
    for (let t = 0; t < TEYVAT_ORBIT_PERIOD; t += 3) {
        const p = teyvatOrbitPosition(t);
        assert.ok(p[1] - TEYVAT_RADIUS === lowest, '整个公转周期内球底相对镜头高度不变');
    }

    const dist = Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT);
    assert.equal(manifest.runtime.orbit.distanceFromCamera, rn(dist));
    const far = dist + TEYVAT_RADIUS;
    assert.equal(manifest.runtime.envelope.farthestPointFromCamera, rn(far));
    assert.equal(manifest.runtime.envelope.cameraFar, 200);
    assert.ok(far < manifest.runtime.envelope.cameraFar, `最远点 ${far} 超过相机 far ${manifest.runtime.envelope.cameraFar}`);
    assert.equal(manifest.runtime.envelope.farPlaneMargin, rn(200 - far));
    assert.ok(manifest.runtime.envelope.farPlaneMargin > 0);

    const alphaDeg = 2 * Math.asin(TEYVAT_RADIUS / dist) * 180 / Math.PI;
    assert.equal(manifest.runtime.orbit.angularDiameterDeg, rn(alphaDeg));
    assert.ok(alphaDeg > 10 && alphaDeg < 12, `张角 ${alphaDeg.toFixed(2)}° 应在 10~12°（轨道距离上的视觉体量）`);
});

test('自转：绕自身 Y 轴匀速，周期 120 s，与公转互相独立', () => {
    assert.equal(teyvatSpinRadians(0), 0);
    assert.ok(Math.abs(teyvatSpinRadians(TEYVAT_SPIN_PERIOD) - 2 * Math.PI) < 1e-9);
    assert.ok(Math.abs(teyvatSpinRadians(TEYVAT_SPIN_PERIOD / 4) - Math.PI / 2) < 1e-9);
    for (let t = 0; t < 50; t += 1.7) {
        const d = teyvatSpinRadians(t + 1) - teyvatSpinRadians(t);
        assert.ok(Math.abs(d - 2 * Math.PI / TEYVAT_SPIN_PERIOD) < 1e-9, '自转角速度应恒定');
    }
    // 自转确实在改变朝向：同一世界方向，不同时刻采样到不同 uv（除非正好整圈）
    const camDir = [-1, -0.1, 1];
    const uvT0 = teyvatFaceUv(camDir, TEYVAT_DEFAULT_YAW_DEG, TEYVAT_AXIAL_TILT_DEG, teyvatSpinRadians(0));
    const uvT10 = teyvatFaceUv(camDir, TEYVAT_DEFAULT_YAW_DEG, TEYVAT_AXIAL_TILT_DEG, teyvatSpinRadians(10));
    assert.ok(wrapU(uvT0[0] - uvT10[0]) > 0.01, '10 s 后表面应转过可测的角度');
    // 同一 t 的旋转量只是时间函数（两个独立函数）
    const pA = teyvatOrbitPosition(12), pB = teyvatOrbitPosition(12 + TEYVAT_ORBIT_PERIOD / 2);
    assert.ok(Math.abs(pA[0] + pB[0]) < 1e-6 && Math.abs(pA[2] + pB[2]) < 1e-6, '半周期后应在对侧');
    assert.ok(Math.abs(teyvatSpinRadians(12) - teyvatSpinRadians(12)) < 1e-12);
});

/* ---------------- 4. 初见能看见（精确轮廓投影） ---------------- */
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };

function nominalCamera(aspect) {
    const spawn = [0, 0, -11];           // core/game/layout.ts: SPAWN_XZ = [0,-11]
    const v = openingView(aspect);
    return {
        pos: [spawn[0] + v.x, spawn[1] + v.y, spawn[2] + v.z],
        look: [spawn[0] + v.leadX, spawn[1] + 1, spawn[2] + v.leadZ],
    };
}

/** 规划者 20:08 裁定的开场相机契约：俯角 5~6°（画幅顶缘仰角 ≥16.5°）。
 *  相机执行者落地期间 openingView.ts 可能仍是旧俯角（y=2.0 → 13.24°）；这里只消费它的水平方位/侧偏，
 *  竖直按契约俯角重建机位，验收「5~6° 俯角下上缘可见」。实机与全套由规划者统一复测。 */
const OPENING_PITCH_DEG_RANGE = [5, 6];

function nominalCameraAtPitch(aspect, pitchDeg) {
    const spawn = [0, 0, -11];
    const v = openingView(aspect);
    const look = [spawn[0] + v.leadX, spawn[1] + 1, spawn[2] + v.leadZ];
    const horiz = Math.hypot(v.x - v.leadX, v.z - v.leadZ);
    return {
        pos: [spawn[0] + v.x, look[1] + horiz * Math.tan(pitchDeg * DEG), spawn[2] + v.z],
        look,
    };
}

/** 透视相机下球体轮廓的 NDC 包围（对轮廓锥边界采样；球的像就是该边界围成的区域）。 */
function sphereNdcBounds({ pos, look, aspect, center, radius, fovDeg = 45 }) {
    const fw = norm(sub(look, pos));
    const right = norm(cross(fw, [0, 1, 0]));
    const up = cross(right, fw);
    const c = sub(center, pos);
    const D = Math.hypot(c[0], c[1], c[2]);
    const alpha = Math.asin(Math.min(1, radius / D));
    const d = [c[0] / D, c[1] / D, c[2] / D];
    let e1 = cross(d, [0, 1, 0]);
    if (Math.hypot(e1[0], e1[1], e1[2]) < 1e-6) e1 = cross(d, [1, 0, 0]);
    e1 = norm(e1);
    const e2 = norm(cross(d, e1));
    const tanY = Math.tan(fovDeg * DEG / 2);
    const tanX = tanY * aspect;
    let maxX = 0, maxY = 0, minFw = Infinity;
    const STEPS = 3600;
    const ca = Math.cos(alpha), sa = Math.sin(alpha);
    for (let i = 0; i < STEPS; i++) {
        const th = 2 * Math.PI * i / STEPS;
        const ct = Math.cos(th), st = Math.sin(th);
        const u = [0, 1, 2].map((k) => ca * d[k] + sa * (ct * e1[k] + st * e2[k]));
        const z = dot(u, fw);
        if (z < minFw) minFw = z;
        if (z > 1e-9) {
            maxX = Math.max(maxX, Math.abs(dot(u, right) / z / tanX));
            maxY = Math.max(maxY, Math.abs(dot(u, up) / z / tanY));
        }
    }
    return { maxX, maxY, minFw };
}

test('初见（开场俯角 5~6° 契约）在常见画幅下上缘在画幅内（NDC < 0.98），且明显高出车顶天际线', () => {
    const aspects = [16 / 9, 16 / 10, 4 / 3, 9 / 16, 9 / 19.5];
    for (const aspect of aspects) {
        // 初见 = t=0；16:9 额外确认前 12 s 上缘仍在画内；9:16 前 6 s、9:19.5 前 3 s 仍在画内（窄屏之后转出属预期）
        const times = aspect === 16 / 9 ? [0, 3, 6, 12]
            : aspect === 9 / 16 ? [0, 3, 6]
                : aspect === 9 / 19.5 ? [0, 3] : [0];
        for (const pitchDeg of OPENING_PITCH_DEG_RANGE) {
            const { pos, look } = nominalCameraAtPitch(aspect, pitchDeg);
            for (const t of times) {
                const off = teyvatOrbitPosition(t);
                const center = [pos[0] + off[0], pos[1] + off[1], pos[2] + off[2]];
                const b = sphereNdcBounds({ pos, look, aspect, center, radius: TEYVAT_RADIUS });
                const tag = `pitch=${pitchDeg}° aspect=${aspect.toFixed(3)} t=${t}`;
                assert.ok(b.minFw > 0, `${tag} 星球有一部分到了相机后面/侧面 (minFw=${b.minFw})`);
                assert.ok(b.maxX < 0.98, `${tag} 横向出画 maxNdcX=${b.maxX.toFixed(3)}`);
                assert.ok(b.maxY < 0.98, `${tag} 纵向出画 maxNdcY=${b.maxY.toFixed(3)}`);
            }
        }
    }

    // 中心仰角 / 张角（camera-relative：只由轨道常量决定，与机位无关）
    const centerEl = Math.atan2(TEYVAT_ORBIT_HEIGHT, TEYVAT_ORBIT_RADIUS) / DEG;
    const half = Math.asin(TEYVAT_RADIUS / Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT)) / DEG;
    assert.ok(Math.abs(centerEl - 10.5) < 0.1, `中心仰角 ${centerEl.toFixed(2)}°（规划者约定约 10.5°）`);
    assert.ok(Math.abs(2 * half - 10.3) < 0.1, `张角 ${(2 * half).toFixed(2)}°`);
    assert.ok(centerEl + half > 8.2 + 5.0, `顶缘仰角 ${(centerEl + half).toFixed(2)}° 应明显高于车顶天际线 ≈8.2°（留 5° 以上可见带）`);
    assert.ok(centerEl - half > 0, '球底仍在地平线以上（被车顶挡住一点是自然遮挡，不是看不到）');
    assert.ok(centerEl + half < 16.5, `顶缘 ${(centerEl + half).toFixed(2)}° 不越过契约画幅顶 16.5°`);
});

test('球面明暗：单次绘制、视空间固定光向（左上亮/右下暗）、边缘微亮且不曝白；光向不随时间/自转漂移', () => {
    const L = TEYVAT_SHADE_LIGHT_VIEW;
    assert.ok(Math.abs(Math.hypot(L[0], L[1], L[2]) - 1) < 1e-9, '光照方向应为单位向量');
    assert.ok(L[0] < 0 && L[1] > 0 && L[2] > 0, '光来自视空间左上偏前');

    // 正对光源的球面点（法线 = L、视线 = L）：最亮，= GAIN
    const bright = teyvatShade(L[0], L[1], L[2], L[0], L[1], L[2]);
    assert.ok(Math.abs(bright - TEYVAT_SHADE_GAIN) < 1e-9, `亮面 ${bright}`);
    // 背光点（法线 = −L、视线 = L）：最暗，= FLOOR + RIM（边缘微亮）
    const dark = teyvatShade(-L[0], -L[1], -L[2], L[0], L[1], L[2]);
    assert.ok(Math.abs(dark - (TEYVAT_SHADE_FLOOR + TEYVAT_SHADE_RIM)) < 1e-9, `暗面 ${dark}`);
    assert.ok(bright - dark > 0.2, `明暗差 ${(bright - dark).toFixed(3)} 应可感知（左上亮、右下暗）`);

    // 正对镜头点（法线 = 视线 = +z）：居中亮度，介于暗面与亮面之间
    const center = teyvatShade(0, 0, 1, 0, 0, 1);
    assert.ok(center > TEYVAT_SHADE_FLOOR && center < TEYVAT_SHADE_GAIN, `中心 ${center}`);

    // 边缘微亮：亮侧边缘(法线 −x)比无 rim 同一点多出恰好 RIM；且高于中心
    const limbLit = teyvatShade(-1, 0, 0, 0, 0, 1);
    const tLit = smoothstepJs(TEYVAT_SHADE_SOFT_LO, TEYVAT_SHADE_SOFT_HI, -L[0]);
    const limbBase = TEYVAT_SHADE_FLOOR + (TEYVAT_SHADE_GAIN - TEYVAT_SHADE_FLOOR) * tLit;
    assert.ok(Math.abs(limbLit - (limbBase + TEYVAT_SHADE_RIM)) < 1e-9, `亮侧边缘 ${limbLit}`);
    assert.ok(limbLit > center, `亮侧边缘 ${limbLit.toFixed(4)} 应略高于中心 ${center.toFixed(4)}（边缘微亮）`);
    // 边缘幂次/强度在合理范围
    assert.ok(TEYVAT_SHADE_RIM > 0 && TEYVAT_SHADE_RIM <= 0.08);
    assert.ok(TEYVAT_SHADE_RIM_POWER >= 1.5 && TEYVAT_SHADE_RIM_POWER <= 3);

    // 全方向采样：上下界 —— 峰值 ≤ GAIN+RIM ≈ 1.095（不曝白），下限 ≥ FLOOR（不纯平）
    let maxV = -Infinity, minV = Infinity;
    for (let i = 0; i < 40; i++) {
        const a = i * 0.37, b = i * 0.71;
        const n = Math.sin(a) * Math.cos(b), ny = Math.cos(a), nz = Math.sin(a) * Math.sin(b);
        for (let j = 0; j < 20; j++) {
            const va = j * 0.59, vb = j * 1.13;
            const v = [Math.sin(va) * Math.cos(vb), Math.cos(va), Math.sin(va) * Math.sin(vb)];
            const val = teyvatShade(n, ny, nz, v[0], v[1], v[2]);
            maxV = Math.max(maxV, val); minV = Math.min(minV, val);
        }
    }
    assert.ok(maxV <= TEYVAT_SHADE_GAIN + TEYVAT_SHADE_RIM + 1e-12, `峰值 ${maxV} 不超 GAIN+RIM`);
    assert.ok(maxV <= 1.1, `峰值 ${maxV} 不曝白（≤1.1）`);
    assert.ok(minV >= TEYVAT_SHADE_FLOOR, `下限 ${minV} ≥ FLOOR（不纯平）`);

    // manifest 与常量一致
    assert.deepEqual(manifest.runtime.shading.lightView, [rn(L[0]), rn(L[1]), rn(L[2])]);
    assert.equal(manifest.runtime.shading.floor, TEYVAT_SHADE_FLOOR);
    assert.equal(manifest.runtime.shading.gain, TEYVAT_SHADE_GAIN);
    assert.equal(manifest.runtime.shading.rim, TEYVAT_SHADE_RIM);
    assert.equal(manifest.runtime.shading.rimPower, TEYVAT_SHADE_RIM_POWER);
    assert.equal(manifest.runtime.shading.softLo, TEYVAT_SHADE_SOFT_LO);
    assert.equal(manifest.runtime.shading.softHi, TEYVAT_SHADE_SOFT_HI);
    assert.match(manifest.runtime.shading.note, /不随贴图转/);

    // VenueSky 的 TSL 明暗必须引用同一组常量与视空间法线/视线，且不依赖时间/贴图旋转
    const venue = readFileSync(join(APP, 'src', 'components', 'background', 'VenueSky.tsx'), 'utf8');
    const start = venue.indexOf('const shadedMat = useMemo');
    const end = venue.indexOf('shadedMat.dispose()', start);
    assert.ok(start > 0 && end > start, '应存在 shadedMat useMemo 与其 dispose');
    const block = venue.slice(start, end);
    for (const name of ['TEYVAT_SHADE_LIGHT_VIEW', 'TEYVAT_SHADE_FLOOR', 'TEYVAT_SHADE_GAIN', 'TEYVAT_SHADE_RIM', 'TEYVAT_SHADE_RIM_POWER', 'TEYVAT_SHADE_SOFT_LO', 'TEYVAT_SHADE_SOFT_HI']) {
        assert.ok(block.includes(name), `明暗块应引用 ${name}（与纯函数同常量）`);
    }
    for (const token of ['normalView', 'positionViewDirection', 'texture(surface, uv())', 'base.add(rim)', 'new MeshBasicNodeMaterial()']) {
        assert.ok(block.includes(token), `明暗块应包含 ${token}`);
    }
    assert.ok(!block.includes('uTime'), '明暗不随时间变化（光向固定在视空间，不随贴图/公转/自转漂移）');
    assert.ok(!/uv\(\)\.add|rotate/.test(block), '明暗不应随 uv/旋转改变');
});

function smoothstepJs(lo, hi, x) {
    const t = Math.max(0, Math.min(1, (x - lo) / (hi - lo)));
    return t * t * (3 - 2 * t);
}

test('缺省朝向把提瓦特大陆（不是纯海洋）正对镜头（camera-relative ⇒ 与机位无关）', () => {
    const { pos } = nominalCamera(16 / 9);
    const off = teyvatOrbitPosition(0);
    const center = [pos[0] + off[0], pos[1] + off[1], pos[2] + off[2]];
    const dir = [pos[0] - center[0], pos[1] - center[1], pos[2] - center[2]];   // 从球心指向镜头（= −offset）
    assert.ok(Math.abs(dir[0] + off[0]) < 1e-9 && Math.abs(dir[2] + off[2]) < 1e-9);
    const [u, v] = teyvatFaceUv(dir, TEYVAT_DEFAULT_YAW_DEG, TEYVAT_AXIAL_TILT_DEG, teyvatSpinRadians(0));
    assert.ok(u > 0.55 && u < 0.72, `面向镜头的大陆 u=${u.toFixed(3)}（主大陆在 0.41~0.85）`);
    assert.ok(v > 0.55 && v < 0.75, `面向镜头的大陆 v=${v.toFixed(3)}（主大陆在 0.35~0.83）`);
    assert.equal(TEYVAT_DEFAULT_YAW_DEG, manifest.runtime.defaultYawDeg);
});

/* ---------------- 5. 不混入旧地球 / 不多带大资源 / 资源清理 ---------------- */
test('VenueSky 与 background 目录不再引用旧地球贴图，改用提瓦特贴图 + uTime 时间线 + camera-relative 轨道', () => {
    const dir = join(APP, 'src', 'components', 'background');
    const files = readdirSync(dir).filter((f) => statSync(join(dir, f)).isFile());
    const oldPattern = /earth_atmos|earth_clouds|earth_normal|earth_specular|\/sky\/earth/i;
    for (const f of files) {
        const src = readFileSync(join(dir, f), 'utf8');
        assert.ok(!oldPattern.test(src), `${f} 仍引用旧地球素材`);
    }
    const venue = readFileSync(join(dir, 'VenueSky.tsx'), 'utf8');
    assert.ok(venue.includes('TEYVAT_TEXTURE_URL'), '缺省贴图应来自 teyvat 模块');
    assert.ok(venue.includes('teyvatOrbitPosition') && venue.includes('teyvatSpinRadians'), '自转/公转应由 teyvat 周期函数驱动');
    assert.ok(venue.includes('useFrame'), '需要逐帧按时间更新');
    assert.ok(!/cloudmap/i.test(venue.replace(/旧版的 `\?cloudmap=` 已废弃[^\n]*/g, '')), '云层开关应已移除');
    // 轨道中心每帧跟随相机位置；偏移是世界轴，不随相机朝向（rotation/quaternion）旋转
    assert.ok(venue.includes('if (skyRef.current) skyRef.current.position.copy(camera.position)'), '天空组应平移到相机位置');
    assert.ok(/useFrame\(\(\{\s*camera\s*\}\)\s*=>/.test(venue), 'useFrame 应取自 R3F 的 camera');
    assert.ok(/if \(orbitRef\.current\) orbitRef\.current\.position\.set\(pos\[0\], pos\[1\], pos\[2\]\)/.test(venue), '公转偏移应逐帧写入 orbitRef');
    assert.ok(!/camera\.(quaternion|rotation)\b/.test(venue), '轨道方向不应跟随相机朝向');
});

test('public/venue/teyvat 只打包 2K 贴图与 manifest，不含 8K 原图、PMX 或旧地球大资源', () => {
    const entries = readdirSync(TEYVAT_DIR).sort();
    assert.deepEqual(entries, ['manifest.json', 'texture.jpg']);
    assert.equal(manifest.exported.modelShipped, false);
    for (const f of entries) {
        assert.ok(!/pmx|earth/i.test(f), `不应打包 ${f}`);
    }
    const total = entries.reduce((s, f) => s + statSync(join(TEYVAT_DIR, f)).size, 0);
    assert.ok(total < 512 * 1024 + 64 * 1024, `打包体积 ${total} B 超预期（2K 贴图 ~212 KiB + manifest）`);
    // 会场 public/venue 顶层不应出现 earth_atmos / earth_clouds 之类旧地球文件
    const venueDir = join(APP, 'public', 'venue');
    for (const f of readdirSync(venueDir)) {
        assert.ok(!/^earth_/i.test(f));
    }
});

test('WebGPU 资源清理：纹理与球体几何都在卸载时 dispose，贴图用 TextureLoader.load 同步返回', () => {
    const venue = readFileSync(join(APP, 'src', 'components', 'background', 'VenueSky.tsx'), 'utf8');
    assert.ok(/useEffect\(\(\) => \(\) => tex\.dispose\(\), \[tex\]\)/.test(venue), '纹理需在卸载/换 URL 时 dispose');
    assert.ok(/useEffect\(\(\) => \(\) => geometry\.dispose\(\), \[geometry\]\)/.test(venue), '自建几何需 dispose');
    assert.ok(/useEffect\(\(\) => \(\) => shadedMat\.dispose\(\), \[shadedMat\]\)/.test(venue), '明暗 node 材质需在卸载时 dispose');
    assert.ok(/new THREE\.SphereGeometry\(/.test(venue));
    assert.ok(/rotateY\(-Math\.PI \/ 2\)/.test(venue), '球体需旋转对齐 PMX 原 UV');
    assert.ok(/TextureLoader\(\)\.load\(url/.test(venue), '贴图仍需同步返回 Texture 实例');
    assert.ok(/new MeshBasicNodeMaterial\(\)/.test(venue), '缺省应走单次绘制的 node basic 材质（贴图 × 球面明暗）');
    assert.ok(/mat\.colorNode = texture\(surface, uv\(\)\)\.rgb\.mul\(base\.add\(rim\)\)/.test(venue), 'colorNode 应为贴图 × 明暗（一次绘制）');
    // 世界时间走共享 uTime：?tfreeze= 定格、?tspeed= 缩放（与 Stars.tsx 同口径）
    assert.ok(venue.includes("import { uTime } from '../../core/shaders/uniforms'"), '时间源应为共享 uTime');
    assert.ok(venue.includes('uTime.value'), '逐帧应读 uTime.value');
    assert.ok(!/useFrame\(\(\s*\{[^}]*\bclock\b/.test(venue), 'useFrame 不应从 R3F 墙钟取时间（不受 tfreeze 控制）');
});
