#!/usr/bin/env node
/* ===== 提瓦特星球素材打包 / 核验脚本 =====
 *
 * 用法（在 路线A-webgpu 目录）：
 *   node scripts/teyvat.mjs          重新打包并写 manifest
 *   node scripts/teyvat.mjs --check  只核验，不写文件（文件不一致 ⇒ 退出码 1）
 *
 * 做什么：
 *   1. 读 `公用区/素材/提瓦特星球_第二版_轻修边缘_模之屋PMX_by_白令令_109d2b05fe574006bb63b29726d1d270/`
 *      下的 `model.pmx` 与 `texture.jpg`（原始素材，只读不删）。
 *   2. 解析 PMX：确认它是一颗球、原始 UV 是标准等距柱状投影（v=acos(y/r)/π，
 *      u=0.75−atan2(z,x)/2π），并记录顶点/面数、包围盒、UV 误差与抽样点。
 *   3. 用本机已有的 ffmpeg（不安装新依赖）把源 `texture.jpg`（8192×4096）离线缩到
 *      2048×1024 写到 `public/venue/teyvat/texture.jpg`（lanczos，mjpeg q:v 2）：
 *      8K 原图 + mip 在运行时约 171 MiB 显存，2048×1024 约 11 MiB；原图只留在公用区素材目录。
 *      PMX 本身**不打包**：运行时用 three 的 SphereGeometry + rotateY(-π/2) 对齐原 UV，
 *      2.1 MB 的模型网格是多余资源。
 *   4. 写 `public/venue/teyvat/manifest.json`：来源、哈希、尺寸、UV 核验结论、编码参数、运行时周期。
 *   5. runtime.shading 记录球面明暗常量（视空间固定光向 + 边缘微亮；一次绘制，光向不随贴图自转）。
 *
 * 幂等：同一 ffmpeg + 同一参数输出逐字节一致（manifest 记录 ffmpeg 版本）；manifest 不含时间戳。
 * ffmpeg 可用环境变量 TEYVAT_FFMPEG 指定路径，缺省走 PATH 里的 `ffmpeg`。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    TEYVAT_AXIAL_TILT_DEG,
    TEYVAT_DEFAULT_YAW_DEG,
    TEYVAT_MODEL_UV_FORMULA,
    TEYVAT_ORBIT_HEIGHT,
    TEYVAT_ORBIT_FRAME,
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
    teyvatModelUv,
} from '../src/components/background/teyvat.ts';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(SCRIPT_DIR, '..');
const REPO_DIR = resolve(APP_DIR, '..');
export const SOURCE_DIR_NAME = '提瓦特星球_第二版_轻修边缘_模之屋PMX_by_白令令_109d2b05fe574006bb63b29726d1d270';
export const SOURCE_DIR = join(REPO_DIR, '公用区', '素材', SOURCE_DIR_NAME);
export const OUT_DIR = join(APP_DIR, 'public', 'venue', 'teyvat');

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/* ---------------- 运行时贴图：本机 ffmpeg 离线缩放 ---------------- */
export const RUNTIME_TEXTURE_WIDTH = 2048;
export const RUNTIME_TEXTURE_HEIGHT = 1024;
export const RUNTIME_JPEG_QUALITY = 2;
export const RUNTIME_SCALE_FILTER = `scale=${RUNTIME_TEXTURE_WIDTH}:${RUNTIME_TEXTURE_HEIGHT}:flags=lanczos`;
const FFMPEG = process.env.TEYVAT_FFMPEG || 'ffmpeg';

/** ffmpeg 版本串（写进 manifest；换 ffmpeg 版本后输出可能有差异，需重跑打包）。 */
export function ffmpegVersion() {
    const res = spawnSync(FFMPEG, ['-hide_banner', '-version'], { encoding: 'utf8' });
    if (res.error) {
        throw new Error(`找不到 ffmpeg（${res.error.message}）：请装 ffmpeg 或用 TEYVAT_FFMPEG 指向可执行文件`);
    }
    if (res.status !== 0) throw new Error('ffmpeg -version 失败：' + (res.stderr || '').trim());
    return (res.stdout || '').split(/\r?\n/)[0].split(' Copyright')[0].trim();
}

/** 离线缩放：源 texture.jpg（8192×4096）→ 2048×1024 mjpeg（q:v 2）。纯内存管道，不落中间文件。 */
export function encodeRuntimeTexture(srcPath) {
    const args = [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', srcPath,
        '-vf', RUNTIME_SCALE_FILTER,
        '-map_metadata', '-1', '-an', '-sn', '-dn', '-frames:v', '1',
        '-q:v', String(RUNTIME_JPEG_QUALITY),
        '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
    ];
    const res = spawnSync(FFMPEG, args, { maxBuffer: 64 * 1024 * 1024 });
    if (res.error) {
        throw new Error(`找不到 ffmpeg（${res.error.message}）：请装 ffmpeg 或用 TEYVAT_FFMPEG 指向可执行文件`);
    }
    if (res.status !== 0) throw new Error('ffmpeg 缩放失败：' + String(res.stderr || '').trim());
    const out = res.stdout;
    if (!out || out.length < 1024) throw new Error('ffmpeg 没有输出有效 JPEG');
    const dim = jpegSize(out);
    if (dim.width !== RUNTIME_TEXTURE_WIDTH || dim.height !== RUNTIME_TEXTURE_HEIGHT) {
        throw new Error(`ffmpeg 输出尺寸 ${dim.width}x${dim.height}，期望 ${RUNTIME_TEXTURE_WIDTH}x${RUNTIME_TEXTURE_HEIGHT}`);
    }
    return out;
}

/* ---------------- PMX 2.0/2.1 解析（只取需要的前半段） ---------------- */
export function parsePmx(buf) {
    if (buf.toString('latin1', 0, 4) !== 'PMX ') throw new Error('不是 PMX 文件（缺 PMX 魔数）');
    const version = buf.readFloatLE(4);
    let off = 8;
    const globalsCount = buf.readUInt8(off); off += 1;
    const g = [...buf.subarray(off, off + globalsCount)]; off += globalsCount;
    const encoding = g[0];                    // 0 = UTF-16LE, 1 = UTF-8
    const extraUv = g[1];
    const vertexIndexSize = g[2];
    const textureIndexSize = g[3];
    const materialIndexSize = g[4];
    const textEncoding = encoding === 0 ? 'utf16le' : 'utf8';
    const readText = () => {
        const len = buf.readInt32LE(off); off += 4;
        const s = buf.subarray(off, off + len).toString(textEncoding);
        off += len;
        return s;
    };
    const readIndex = (size) => {
        if (size === 1) { const v = buf.readUInt8(off); off += 1; return v; }
        if (size === 2) { const v = buf.readUInt16LE(off); off += 2; return v; }
        if (size === 4) { const v = buf.readInt32LE(off); off += 4; return v; }
        throw new Error('未知索引宽度 ' + size);
    };
    const info = {
        version,
        encoding: textEncoding,
        name: readText(),
        nameEn: readText(),
        comment: readText(),
        commentEn: readText(),
    };

    const vertexCount = buf.readInt32LE(off); off += 4;
    const positions = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const normals = new Float32Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
        positions[i * 3] = buf.readFloatLE(off);
        positions[i * 3 + 1] = buf.readFloatLE(off + 4);
        positions[i * 3 + 2] = buf.readFloatLE(off + 8); off += 12;
        normals[i * 3] = buf.readFloatLE(off);
        normals[i * 3 + 1] = buf.readFloatLE(off + 4);
        normals[i * 3 + 2] = buf.readFloatLE(off + 8); off += 12;
        uvs[i * 2] = buf.readFloatLE(off);
        uvs[i * 2 + 1] = buf.readFloatLE(off + 4); off += 8;
        off += extraUv * 16;
        const weightType = buf.readUInt8(off); off += 1;
        if (weightType === 0) off += vertexIndexSize;                                   // BDEF1
        else if (weightType === 1) off += vertexIndexSize * 2 + 4;                      // BDEF2
        else if (weightType === 2) off += vertexIndexSize * 4 + 16;                     // BDEF4
        else if (weightType === 3) off += vertexIndexSize * 2 + 4 + 36;                 // SDEF
        else if (weightType === 4) off += vertexIndexSize * 4 + 16;                     // QDEF
        else throw new Error('未知权重类型 ' + weightType);
        off += 4; // 边缩放
    }

    const indexCount = buf.readInt32LE(off); off += 4;
    const indices = new Array(indexCount);
    for (let i = 0; i < indexCount; i++) indices[i] = readIndex(vertexIndexSize);

    const textureCount = buf.readInt32LE(off); off += 4;
    const textures = [];
    for (let i = 0; i < textureCount; i++) textures.push(readText());

    const materialCount = buf.readInt32LE(off); off += 4;
    const materials = [];
    for (let i = 0; i < materialCount; i++) {
        const name = readText(); readText(); // 名称 + 英文名
        const diffuse = [0, 0, 0, 0].map((_, k) => buf.readFloatLE(off + k * 4)); off += 16;
        off += 12 + 4 + 12;                 // 高光 3 + 强度 + 环境光 3
        const flags = buf.readUInt8(off); off += 1;
        off += 16 + 4;                      // 边缘色 + 边缘宽
        const textureIndex = readIndex(textureIndexSize);
        const sphereTextureIndex = readIndex(textureIndexSize);
        const sphereMode = buf.readUInt8(off); off += 1;
        const sharedToon = buf.readUInt8(off); off += 1;
        const toonIndex = sharedToon === 1 ? buf.readUInt8(off++) : readIndex(textureIndexSize);
        const memo = readText();
        const faceVertexCount = buf.readInt32LE(off); off += 4;
        materials.push({ name, diffuse, flags, textureIndex, sphereTextureIndex, sphereMode, toonIndex, memo, faceVertexCount });
    }

    return {
        info,
        vertexCount,
        positions,
        normals,
        uvs,
        indexCount,
        triangleCount: indexCount / 3,
        textures,
        materials,
        indexWidth: vertexIndexSize,
        textureIndexWidth: textureIndexSize,
        materialIndexWidth: materialIndexSize,
    };
}

/** UV 反推：PMX 的 UV 是否就是等距柱状投影？逐顶点算误差。 */
export function analyzePmx(pmx) {
    const { positions, uvs, vertexCount } = pmx;
    const bbox = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    const radius = { min: Infinity, max: -Infinity };
    const uvRange = { uMin: Infinity, uMax: -Infinity, vMin: Infinity, vMax: -Infinity };
    let maxU = 0, maxV = 0, sumU = 0, sumV = 0, nearU = 0, nearV = 0;
    for (let i = 0; i < vertexCount; i++) {
        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
        const u = uvs[i * 2], v = uvs[i * 2 + 1];
        for (let k = 0; k < 3; k++) {
            bbox.min[k] = Math.min(bbox.min[k], [x, y, z][k]);
            bbox.max[k] = Math.max(bbox.max[k], [x, y, z][k]);
        }
        const r = Math.hypot(x, y, z);
        radius.min = Math.min(radius.min, r); radius.max = Math.max(radius.max, r);
        uvRange.uMin = Math.min(uvRange.uMin, u); uvRange.uMax = Math.max(uvRange.uMax, u);
        uvRange.vMin = Math.min(uvRange.vMin, v); uvRange.vMax = Math.max(uvRange.vMax, v);
        const [pu, pv] = teyvatModelUv(x, y, z);
        const du = Math.abs(u - pu); const duWrap = Math.min(du, 1 - du);
        const dv = Math.abs(v - pv);
        maxU = Math.max(maxU, duWrap); maxV = Math.max(maxV, dv);
        sumU += duWrap; sumV += dv;
        if (duWrap < 0.02) nearU += 1;
        if (dv < 0.02) nearV += 1;
    }
    const r = (n) => Math.round(n * 1e5) / 1e5;
    const samples = pickSamples(pmx);
    return {
        vertexCount,
        triangleCount: pmx.triangleCount,
        bbox: { min: bbox.min.map(r), max: bbox.max.map(r) },
        radius: { min: r(radius.min), max: r(radius.max) },
        uvRange: { uMin: r(uvRange.uMin), uMax: r(uvRange.uMax), vMin: r(uvRange.vMin), vMax: r(uvRange.vMax) },
        uvMapping: {
            type: 'equirectangular',
            formula: TEYVAT_MODEL_UV_FORMULA,
            maxUError: r(maxU),
            maxVError: r(maxV),
            meanUError: r(sumU / vertexCount),
            meanVError: r(sumV / vertexCount),
            within002U: r(nearU / vertexCount),
            within002V: r(nearV / vertexCount),
            consistent: maxU < 0.05 && maxV < 0.05,
            note: 'u 在 0/1 接缝处按环形距离比较；PMX 接缝顶点成对重复（u=0 与 u=1）。',
        },
        samples,
    };
}

/** 固定抽 14 个顶点（南北极 / 赤道四向 / 接缝对 / 若干等距样本），供测试逐点核对 UV。 */
function pickSamples(pmx) {
    const { positions, uvs, vertexCount } = pmx;
    const idxs = [0, Math.floor(vertexCount / 7), Math.floor(vertexCount / 5), Math.floor(vertexCount / 3),
        Math.floor(vertexCount / 2), Math.floor(vertexCount * 0.61), Math.floor(vertexCount * 0.73),
        Math.floor(vertexCount * 0.87), vertexCount - 1];
    // 南北极
    let north = 0, south = 0;
    for (let i = 1; i < vertexCount; i++) {
        if (positions[i * 3 + 1] > positions[north * 3 + 1]) north = i;
        if (positions[i * 3 + 1] < positions[south * 3 + 1]) south = i;
    }
    idxs.push(north, south);
    return idxs.map((i) => ({
        index: i,
        position: [0, 1, 2].map((k) => Math.round(positions[i * 3 + k] * 1e4) / 1e4),
        uv: [Math.round(uvs[i * 2] * 1e5) / 1e5, Math.round(uvs[i * 2 + 1] * 1e5) / 1e5],
    }));
}

/* ---------------- JPEG 尺寸（只读 SOF 段） ---------------- */
export function jpegSize(buf) {
    if (buf[0] !== 0xff || buf[1] !== 0xd8) throw new Error('不是 JPEG');
    let off = 2;
    while (off < buf.length) {
        if (buf[off] !== 0xff) { off++; continue; }
        const marker = buf[off + 1];
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
        const len = buf.readUInt16BE(off + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
        }
        off += 2 + len;
    }
    throw new Error('JPEG 里找不到 SOF 段');
}

/* ---------------- 组合 manifest ---------------- */
export function buildManifest() {
    const pmxBuf = readFileSync(join(SOURCE_DIR, 'model.pmx'));
    const srcTexPath = join(SOURCE_DIR, 'texture.jpg');
    const srcTexBuf = readFileSync(srcTexPath);
    const pmx = parsePmx(pmxBuf);
    const analysis = analyzePmx(pmx);
    const srcTex = jpegSize(srcTexBuf);
    // 运行时贴图：离线缩到 2048×1024（原 8K 只在公用区）
    const texBuf = encodeRuntimeTexture(srcTexPath);
    const tex = jpegSize(texBuf);
    const encoder = {
        name: 'ffmpeg',
        version: ffmpegVersion(),
        filter: RUNTIME_SCALE_FILTER,
        quality: RUNTIME_JPEG_QUALITY,
        args: [
            '-vf', RUNTIME_SCALE_FILTER, '-map_metadata', '-1', '-frames:v', '1',
            '-q:v', String(RUNTIME_JPEG_QUALITY), '-f', 'image2pipe', '-vcodec', 'mjpeg',
        ],
    };
    if (!analysis.uvMapping.consistent) {
        throw new Error(`PMX UV 不符合等距柱状投影（maxU=${analysis.uvMapping.maxUError}, maxV=${analysis.uvMapping.maxVError}），需要改用原网格 UV 方案`);
    }
    if (pmx.textures.length !== 1 || pmx.textures[0] !== 'texture.jpg') {
        throw new Error('PMX 贴图引用不是单一的 texture.jpg：' + JSON.stringify(pmx.textures));
    }
    const dist = Math.hypot(TEYVAT_ORBIT_RADIUS, TEYVAT_ORBIT_HEIGHT);
    const rn = (n) => Math.round(n * 1e4) / 1e4;
    const manifest = {
        schema: 'teyvat-planet-manifest@3',
        builtBy: '路线A-webgpu/scripts/teyvat.mjs',
        source: {
            dirName: SOURCE_DIR_NAME,
            dir: '公用区/素材/' + SOURCE_DIR_NAME,
            model: { file: 'model.pmx', bytes: pmxBuf.length, sha256: sha256(pmxBuf) },
            texture: {
                file: 'texture.jpg', bytes: srcTexBuf.length, sha256: sha256(srcTexBuf),
                width: srcTex.width, height: srcTex.height,
            },
            credit: '模之屋 PMX 模型，作者：白令令（素材目录名原样保留）',
            license: '素材目录内没有附带许可文件；公开分发前需向作者确认授权。',
        },
        exported: {
            texture: {
                url: TEYVAT_TEXTURE_URL, file: 'texture.jpg', bytes: texBuf.length, sha256: sha256(texBuf),
                width: tex.width, height: tex.height, codec: 'mjpeg',
            },
            encoder,
            derivedFromSource: true,
            modelShipped: false,
            note: `由源 texture.jpg（${srcTex.width}×${srcTex.height}）经本机 ffmpeg 离线缩放（lanczos → ${RUNTIME_TEXTURE_WIDTH}×${RUNTIME_TEXTURE_HEIGHT}，mjpeg q:v ${RUNTIME_JPEG_QUALITY}）；8K 原图只留公用区素材目录，不打包。model.pmx 不打包，运行时由 three SphereGeometry 复现原 UV。`,
        },
        model: {
            name: pmx.info.name,
            comment: pmx.info.comment,
            version: pmx.info.version,
            vertexCount: pmx.vertexCount,
            triangleCount: pmx.triangleCount,
            textures: pmx.textures,
            materials: pmx.materials.map((m) => ({ name: m.name, textureIndex: m.textureIndex, faceVertexCount: m.faceVertexCount })),
            ...analysis,
        },
        runtime: {
            geometry: 'THREE.SphereGeometry(TEYVAT_RADIUS, 64, 48) + geometry.rotateY(-PI/2)',
            material: 'MeshBasicNodeMaterial（TSL colorNode = texture(surface, uv()).rgb × 明暗；缺省不受光，?earthlit=1 换 standard 对照）',
            textureUrl: TEYVAT_TEXTURE_URL,
            textureColorSpace: 'srgb',
            radius: TEYVAT_RADIUS,
            axialTiltDeg: TEYVAT_AXIAL_TILT_DEG,
            defaultYawDeg: TEYVAT_DEFAULT_YAW_DEG,
            shading: {
                model: 'single-draw sphere shading in view space: diffuse smoothstep + rim',
                lightView: [rn(TEYVAT_SHADE_LIGHT_VIEW[0]), rn(TEYVAT_SHADE_LIGHT_VIEW[1]), rn(TEYVAT_SHADE_LIGHT_VIEW[2])],
                floor: TEYVAT_SHADE_FLOOR,
                gain: TEYVAT_SHADE_GAIN,
                rim: TEYVAT_SHADE_RIM,
                rimPower: TEYVAT_SHADE_RIM_POWER,
                softLo: TEYVAT_SHADE_SOFT_LO,
                softHi: TEYVAT_SHADE_SOFT_HI,
                note: '光向固定在视空间（左上亮 −x/+y/+z、右下暗），法线场对球体不随自转改变 ⇒ 自转时光向不随贴图转；乘数上限 gain+rim < 1.1，不曝白。与 teyvat.ts 的纯函数 teyvatShade 同常量。',
            },
            orbit: {
                frame: TEYVAT_ORBIT_FRAME,
                center: 'camera.position（每帧平移跟随镜头；偏移用世界轴，不随相机朝向旋转）',
                radius: TEYVAT_ORBIT_RADIUS,
                height: TEYVAT_ORBIT_HEIGHT,
                periodSeconds: TEYVAT_ORBIT_PERIOD,
                startAzimuthDeg: TEYVAT_ORBIT_START_DEG,
                direction: '方位角随时间增大（+Z→+X，顺时针俯看），角速度 360/period 度/秒；方向只由时间决定，不随相机朝向改变',
                distanceFromCamera: rn(dist),
                angularDiameterDeg: rn(2 * Math.asin(TEYVAT_RADIUS / dist) * 180 / Math.PI),
            },
            spin: { axis: 'local Y（叠加轴向倾角 R_z(tilt)）', periodSeconds: TEYVAT_SPIN_PERIOD, direction: '正角度（右手系绕 +Y）' },
            time: {
                source: 'uTime.value（core/shaders/uniforms；WorldController 每帧更新）',
                unit: 'seconds',
                defaultTimeScale: 1,
                frameDeltaCapSeconds: 0.1,
                note: 'uTime.value += min(rawDelta, 0.1) * (tspeed ?? timeScale)；缺省 timeScale=1 ⇒ 1:1 世界秒（周期按秒计）。?tfreeze=<秒> 把 uTime.value 钉成常数（公转/自转同时定格），?tspeed=<倍数> 缩放。',
            },
            envelope: {
                lowestPointAboveCamera: rn(TEYVAT_ORBIT_HEIGHT - TEYVAT_RADIUS),
                cameraFar: 200,
                farthestPointFromCamera: rn(dist + TEYVAT_RADIUS),
                farPlaneMargin: rn(200 - (dist + TEYVAT_RADIUS)),
                openingView: '相机开场俯角 5~6°（画幅顶缘仰角 ≥16.5°，规划者 20:08 约定的相机执行者目标）：16:9 / 16:10 / 4:3 / 9:16 / 9:19.5 下 t=0 星球上缘仍在画幅内（NDC ≤ 0.98）；中心仰角 10.50°、顶缘 15.64°、张角 10.29°，底缘 5.36° 被前景列车顶部（≈8.2°）自然遮挡约 22% 面积。见 tests/teyvat.test.mjs（用 openingView 的水平方位 + 契约俯角 5°/6° 验收）。',
            },
        },
    };
    return { manifest, texBuf };
}

export function run({ check = false } = {}) {
    const { manifest, texBuf } = buildManifest();
    const manifestText = JSON.stringify(manifest, null, 2) + '\n';
    const texPath = join(OUT_DIR, 'texture.jpg');
    const manifestPath = join(OUT_DIR, 'manifest.json');
    const stale = [];
    if (!existsSync(OUT_DIR)) {
        if (check) { stale.push('目录不存在：' + OUT_DIR); }
        else mkdirSync(OUT_DIR, { recursive: true });
    }
    if (existsSync(texPath)) {
        if (sha256(readFileSync(texPath)) !== manifest.exported.texture.sha256) stale.push('texture.jpg 与运行时编码结果/源文件不一致（需重跑打包）');
    } else stale.push('缺 texture.jpg');
    if (existsSync(manifestPath)) {
        if (readFileSync(manifestPath, 'utf8') !== manifestText) stale.push('manifest.json 过期');
    } else stale.push('缺 manifest.json');
    if (check) {
        return { ok: stale.length === 0, stale, manifest };
    }
    writeFileSync(texPath, texBuf);
    writeFileSync(manifestPath, manifestText);
    return { ok: true, stale, manifest };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const check = process.argv.includes('--check');
    const res = run({ check });
    const m = res.manifest;
    console.log(JSON.stringify({
        ok: res.ok, stale: res.stale,
        source: m.source.model.sha256.slice(0, 12) + ' / ' + m.source.texture.sha256.slice(0, 12),
        texture: `${m.exported.texture.width}x${m.exported.texture.height} ${m.exported.texture.bytes} B (src ${m.source.texture.width}x${m.source.texture.height})`,
        encoder: `${m.exported.encoder.name} | ${m.exported.encoder.version} | q:v ${m.exported.encoder.quality}`,
        orbit: `${m.runtime.orbit.frame} radius=${m.runtime.orbit.radius} height=${m.runtime.orbit.height} period=${m.runtime.orbit.periodSeconds}s diam=${m.runtime.orbit.angularDiameterDeg}deg`,
        model: `${m.model.vertexCount} verts / ${m.model.triangleCount} tris`,
        uv: { maxUError: m.model.uvMapping.maxUError, maxVError: m.model.uvMapping.maxVError, consistent: m.model.uvMapping.consistent },
    }, null, 1));
    if (!res.ok) process.exitCode = 1;
}
