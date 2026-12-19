import * as THREE from 'three/webgpu';
import type { ThreeMmdLoader } from '@yohawing/three-mmd-loader';

export type NpcModel = Awaited<ReturnType<ThreeMmdLoader['loadModel']>>;
type Point = { x: number; z: number };
type ImageDimensions = { width: number; height: number };

function imageDimensions(value: unknown): ImageDimensions | null {
    if (typeof value !== 'object' || value === null || !('width' in value) || !('height' in value) ||
        typeof value.width !== 'number' || typeof value.height !== 'number') return null;
    return { width: value.width, height: value.height };
}

function isDrawableImage(value: unknown): value is CanvasImageSource & ImageDimensions {
    return imageDimensions(value) !== null && typeof value === 'object' && value !== null && !('data' in value);
}

function isPerspectiveCamera(camera: THREE.Camera): camera is THREE.PerspectiveCamera {
    return 'isPerspectiveCamera' in camera && camera.isPerspectiveCamera === true;
}

function isWebGPUBackend(value: unknown): value is { isWebGPUBackend: true } {
    return typeof value === 'object' && value !== null && 'isWebGPUBackend' in value && value.isWebGPUBackend === true;
}

function isCompressedTexture(texture: THREE.Texture): texture is THREE.CompressedTexture {
    return 'isCompressedTexture' in texture && texture.isCompressedTexture === true;
}

/** 只挑下一个名册索引，不重排站位、姓名、任务和待机相位；每轮都读最新目标。 */
export function nextNpcIndex(pending: Set<number>, defs: readonly { id: string }[], spots: readonly Point[],
    player: Point | undefined, target: string | null, resident?: ReadonlyMap<string, unknown> | null) {
    let best = -1, distance = Infinity;
    for (const index of pending) {
        const id = defs[index].id;
        if (id === target) return index;
        const dx = spots[index].x - (player?.x ?? 0), dz = spots[index].z - (player?.z ?? 0);
        // 切到宴会时优先把已经能直接坐下的人摆好，别让一次新 PMX 下载挡住整桌。
        const d = resident?.has(id) ? -1 : dx * dx + dz * dz;
        if (best < 0 || d < distance) { best = index; distance = d; }
    }
    return best;
}

export function captureRestPose(model: NpcModel) {
    return {
        bones: model.mesh.skeleton.bones.map((bone: THREE.Bone) => ({
            position: bone.position.clone(), rotation: bone.quaternion.clone(), scale: bone.scale.clone(),
        })),
        weights: model.mesh.morphTargetInfluences?.slice() ?? [],
    };
}

export function restoreRestPose(model: NpcModel, rest: ReturnType<typeof captureRestPose>) {
    model.runtime.reset(0);
    model.root.removeFromParent();
    model.root.scale.setScalar(1);
    model.root.position.y = 0;
    model.mesh.skeleton.bones.forEach((bone: THREE.Bone, index: number) => {
        const base = rest.bones[index];
        bone.position.copy(base.position);
        bone.quaternion.copy(base.rotation);
        bone.scale.copy(base.scale);
        bone.updateMatrix();
    });
    const influences = model.mesh.morphTargetInfluences;
    if (influences) rest.weights.forEach((value, index) => { influences[index] = value; });
}

/** 离屏时保留最后一帧世界矩阵，跳过 Three 的逐骨遍历。绝不把主镜头的结果写进 visible：
 *  合影、辅助视角及快速转镜仍由 MmdViewBounds 按实际渲染相机逐次裁剪。 */
const Group: new () => NpcModel['root'] = THREE.Group;
export class NpcHolder extends Group {
    npcId: string;
    height: number;
    active = true;
    inView = false;
    lastUpdate = -Infinity;

    constructor(id: string, height: number) {
        super();
        this.npcId = id;
        this.height = height;
    }

    updateMatrixWorld(force?: boolean) {
        if (this.active) super.updateMatrixWorld(force);
    }
}

const frustum = new THREE.Frustum(), projection = new THREE.Matrix4(), sphere = new THREE.Sphere();
const eye = new THREE.Vector3();

export function updateNpcActivity(holders: NpcHolder[], camera: THREE.Camera, screenHeight: number,
    time: number, target?: string | null) {
    const perspective = isPerspectiveCamera(camera);
    camera.updateWorldMatrix(true, false);
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projection, camera.coordinateSystem, camera.reversedDepth);
    eye.setFromMatrixPosition(camera.matrixWorld);
    const focalPixels = Math.abs(camera.projectionMatrix.elements[5]) * screenHeight * .5;
    for (const holder of holders) {
        // 站位表是世界坐标。半径保留发饰、悬浮和镜头边缘余量，仅用于 CPU 调度。
        sphere.center.copy(holder.position);
        sphere.center.y += holder.height * .5;
        sphere.radius = Math.max(2, holder.height * 1.5);
        const distance = eye.distanceTo(sphere.center);
        const inView = !perspective || frustum.intersectsSphere(sphere);
        const first = !Number.isFinite(holder.lastUpdate);
        const full = distance < 12 || holder.npcId === target || !perspective;
        const pixels = holder.height * focalPixels / Math.max(distance, .01);
        const period = pixels < 24 ? .125 : pixels < 48 ? .05 : 0;
        holder.active = first || full || (inView && (!holder.inView || time < holder.lastUpdate ||
            time - holder.lastUpdate >= period));
        holder.inView = inView;
        if (holder.active) holder.lastUpdate = time;
    }
}

/** 后台不发新一批请求，也不在切到后台的事件里错误地放行已排队的工作。 */
export function waitForNpcFrame(signal: AbortSignal, doc = document, win = window) {
    return new Promise<void>((resolve) => {
        let frame: number | undefined;
        function finish() {
            if (frame !== undefined) win.cancelAnimationFrame(frame);
            signal.removeEventListener('abort', finish);
            doc.removeEventListener('visibilitychange', schedule);
            resolve();
        }
        function schedule() {
            if (frame !== undefined) win.cancelAnimationFrame(frame);
            frame = doc.hidden ? undefined : win.requestAnimationFrame(() => {
                frame = undefined;
                if (!doc.hidden) finish();
            });
        }
        if (signal.aborted) return resolve();
        signal.addEventListener('abort', finish, { once: true });
        doc.addEventListener('visibilitychange', schedule);
        schedule();
    });
}

/** 只在首次上传前处理本加载器拥有的普通图片；保留纹理对象、色彩空间、采样和透明信息。 */
export function limitNpcTexture(texture: THREE.Texture, maxSize: number,
    makeCanvas = () => document.createElement('canvas')) {
    const img = texture.image;
    const dimensions = imageDimensions(img);
    if (!isDrawableImage(img) || isCompressedTexture(texture) || texture.mipmaps?.length ||
        !(dimensions && dimensions.width > 0 && dimensions.height > 0 && maxSize > 0 &&
            Math.max(dimensions.width, dimensions.height) > maxSize)) return false;
    try {
        const canvas = makeCanvas();
        const factor = maxSize / Math.max(dimensions.width, dimensions.height);
        canvas.width = Math.max(1, Math.round(dimensions.width * factor));
        canvas.height = Math.max(1, Math.round(dimensions.height * factor));
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        texture.image = canvas;
        texture.needsUpdate = true;
        return true;
    } catch { return false; } // 不支持的源图仍走原始上传。
}

type UploadOptions = {
    warm: boolean;
    maxSize: number;
    budgetBytes: number;
    yieldFrame?: (signal: AbortSignal) => Promise<void>;
};

export async function prepareNpcTextures(gl: THREE.WebGPURenderer, textures: Set<THREE.Texture>,
    prepared: WeakSet<THREE.Texture>, signal: AbortSignal, options: UploadOptions) {
    const stats = { batches: 0, resized: 0, bytes: 0, failures: 0 };
    let batchBytes = 0;
    const warm = options.warm && isWebGPUBackend(gl.backend) && typeof gl.initTexture === 'function';
    for (const texture of textures) {
        if (signal.aborted) break;
        if (prepared.has(texture)) continue;
        const image = imageDimensions(texture.image);
        if (!image || !(image.width > 0 && image.height > 0)) continue;
        const size = Math.max(image.width, image.height);
        if (!warm && !(size > options.maxSize)) continue;
        // 压缩图直接拷贝全部 mip；普通图按原始 RGBA 估算拷贝/缩图工作量。
        const compressed = isCompressedTexture(texture) && texture.mipmaps?.length
            ? texture.mipmaps.reduce((n: number, mip: { data: ArrayBufferView }) => n + mip.data.byteLength, 0)
            : 0;
        const bytes = compressed || image.width * image.height * 4;
        if (batchBytes === 0 || batchBytes + bytes > options.budgetBytes) {
            await (options.yieldFrame ?? waitForNpcFrame)(signal);
            if (signal.aborted) break;
            batchBytes = 0;
            stats.batches++;
        }
        if (limitNpcTexture(texture, options.maxSize)) stats.resized++;
        batchBytes += bytes;
        if (!warm) continue;
        try {
            gl.initTexture(texture);
            prepared.add(texture);
            const uploadedImage = imageDimensions(texture.image) ?? image;
            stats.bytes += compressed || uploadedImage.width * uploadedImage.height * 4;
        } catch { stats.failures++; } // 回退到首次绘制时由渲染器上传。
    }
    return stats;
}
