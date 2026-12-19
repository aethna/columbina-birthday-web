import * as THREE from 'three/webgpu';
import { positionLocal } from 'three/tsl';

// r182 common/Renderer.js calls Scene hooks with four arguments, unlike Object3D's mesh hooks.
type SceneRenderHook = (this: THREE.Scene, renderer: THREE.WebGPURenderer, object: THREE.Object3D,
    camera: THREE.Camera, target: THREE.RenderTarget | null) => void;
type BoundsMaterial = THREE.Material & Partial<Pick<THREE.MeshToonNodeMaterial, 'vertexNode' | 'positionNode' | 'displacementMap'>>;
type BoundsAttribute = (THREE.BufferAttribute | THREE.InterleavedBufferAttribute) & {
    readonly version?: number; // The loader uses non-interleaved attributes; interleaved views have no own version.
    readonly mmdPositionMorphLimits?: Float32Array; // Added to sparse positions by build/mmdCompat.js.
};

type BoneBounds = {
    bone: THREE.Bone;
    center: THREE.Vector3;
    half: THREE.Vector3;
    inverseScale: number;
};
type PreparedBounds = { bones: BoneBounds[]; bindMagnitude: number; weightError: number };
type RenderBounds = {
    begin(renderer: THREE.WebGPURenderer, camera: THREE.Camera, target: THREE.RenderTarget | null): void;
    end(): void;
};

const IDENTITY = new THREE.Matrix4();
const MAX_COORDINATE = 100000;
const sceneBounds = new WeakMap<THREE.Scene, { entries: Set<RenderBounds>; restore: () => void }>();

function registerBounds(scene: THREE.Scene, entry: RenderBounds): () => void {
    let registry = sceneBounds.get(scene);
    if (!registry) {
        const entries = new Set<RenderBounds>();
        const hooks = scene as unknown as Record<'onBeforeRender' | 'onAfterRender', SceneRenderHook>;
        const previousBefore = hooks.onBeforeRender;
        const previousAfter = hooks.onAfterRender;
        function before(this: THREE.Scene, renderer: THREE.WebGPURenderer, object: THREE.Object3D,
            camera: THREE.Camera, target: THREE.RenderTarget | null) {
            for (const bounds of entries) bounds.end();
            previousBefore.call(this, renderer, object, camera, target);
            if (object !== scene || !renderer.isWebGPURenderer || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
            for (const bounds of entries) bounds.begin(renderer, camera, target);
        }
        function after(this: THREE.Scene, ...args: Parameters<SceneRenderHook>) {
            for (const bounds of entries) bounds.end();
            previousAfter.apply(this, args);
        }
        hooks.onBeforeRender = before;
        hooks.onAfterRender = after;
        registry = { entries, restore: () => {
            if (hooks.onBeforeRender === before) hooks.onBeforeRender = previousBefore;
            if (hooks.onAfterRender === after) hooks.onAfterRender = previousAfter;
        } };
        sceneBounds.set(scene, registry);
    }
    const active = registry;
    active.entries.add(entry);
    return () => {
        entry.end();
        if (!active.entries.delete(entry) || active.entries.size > 0) return;
        active.restore();
        sceneBounds.delete(scene);
    };
}

function isAffine(m: THREE.Matrix4): boolean {
    const e = m.elements;
    return e[3] === 0 && e[7] === 0 && e[11] === 0 && Math.abs(e[15] - 1) < 1e-10;
}

function affineMagnitude(matrix: THREE.Matrix4, input: number): number {
    const m = matrix.elements;
    return Math.max(
        (Math.abs(m[0]) + Math.abs(m[4]) + Math.abs(m[8])) * input + Math.abs(m[12]),
        (Math.abs(m[1]) + Math.abs(m[5]) + Math.abs(m[9])) * input + Math.abs(m[13]),
        (Math.abs(m[2]) + Math.abs(m[6]) + Math.abs(m[10])) * input + Math.abs(m[14]),
    );
}

// Copy only per-bone bounds while the loader still exposes the dense base positions.
// 正权重归一化后的点处于各骨变换点的凸包内。原始权重和的误差另行外扩，不修改顶点。
export function buildMmdBoneBounds(mesh: THREE.SkinnedMesh): PreparedBounds | null {
    if (!mesh.isSkinnedMesh || !mesh.skeleton || mesh.bindMode !== 'attached' || !mesh.bindMatrix.equals(IDENTITY)) return null;
    const position = mesh.geometry.getAttribute('position');
    const indices = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const { bones, boneInverses } = mesh.skeleton;
    if (!position || !indices || !weights || position.itemSize !== 3 || indices.itemSize !== 4 || weights.itemSize !== 4 ||
        position.count !== indices.count || position.count !== weights.count || bones.length !== boneInverses.length) return null;
    if (boneInverses.some((m: THREE.Matrix4) => !isAffine(m) || !m.elements.every(Number.isFinite))) return null;

    const boxes: THREE.Box3[] = bones.map(() => new THREE.Box3());
    const base = new THREE.Vector3();
    const local = new THREE.Vector3();
    let maxBase = 0;
    let weightError = 0;
    for (let i = 0; i < position.count; i++) {
        base.fromBufferAttribute(position, i);
        maxBase = Math.max(maxBase, Math.abs(base.x), Math.abs(base.y), Math.abs(base.z));
        if (!(maxBase <= MAX_COORDINATE)) return null;
        let sum = 0;
        for (let j = 0; j < 4; j++) {
            const weight = weights.getComponent(i, j);
            if (!Number.isFinite(weight) || weight < 0) return null;
            sum += weight;
            if (weight === 0) continue;
            const index = indices.getComponent(i, j);
            if (!Number.isInteger(index) || !boxes[index]) return null;
            boxes[index].expandByPoint(local.copy(base).applyMatrix4(boneInverses[index]));
        }
        if (Math.abs(sum - 1) > .02) return null;
        weightError = Math.max(weightError, Math.abs(sum - 1));
    }
    let bindMagnitude = 0;
    const populated: BoneBounds[] = [];
    for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.isEmpty()) continue;
        bindMagnitude = Math.max(bindMagnitude, affineMagnitude(boneInverses[i], maxBase));
        populated.push({ bone: bones[i], center: box.getCenter(new THREE.Vector3()),
            half: box.getSize(new THREE.Vector3()).multiplyScalar(0.5),
            inverseScale: linearMagnitude(boneInverses[i]) });
    }
    return { bones: populated, bindMagnitude, weightError };
}

function linearMagnitude(matrix: THREE.Matrix4): number {
    const m = matrix.elements;
    return Math.max(Math.abs(m[0]) + Math.abs(m[4]) + Math.abs(m[8]),
        Math.abs(m[1]) + Math.abs(m[5]) + Math.abs(m[9]), Math.abs(m[2]) + Math.abs(m[6]) + Math.abs(m[10]));
}

export function attachMmdViewBounds(scene: THREE.Scene, mesh: THREE.SkinnedMesh, prepared: PreparedBounds | null,
    allowPositionMorphs = false): () => void {
    if (!prepared?.bones.length || mesh.frustumCulled || mesh.castShadow) return () => {};
    const { bones, bindMagnitude, weightError } = prepared;
    const geometry = mesh.geometry;
    const skeleton = mesh.skeleton;
    const boneInverses = skeleton.boneInverses;
    const position: BoundsAttribute = geometry.getAttribute('position');
    const indices: BoundsAttribute = geometry.getAttribute('skinIndex');
    const weights: BoundsAttribute = geometry.getAttribute('skinWeight');
    const morphLimits: Float32Array | undefined = allowPositionMorphs ? position.mmdPositionMorphLimits : undefined;
    const originalMaterial = mesh.material;
    const materials: BoundsMaterial[] = Array.isArray(originalMaterial) ? originalMaterial : [originalMaterial];
    const vertexNodes = materials.map(m => m.vertexNode);
    const positionNodes = materials.map(m => m.positionNode);

    const outlineWidth = () => {
        let width = 0;
        for (let i = 0; i < materials.length; i++) {
            const m = materials[i];
            const outline = m.userData.mmdTslOutlineMaterial;
            if (m.vertexNode !== vertexNodes[i] || m.positionNode !== positionNodes[i] || m.displacementMap) return NaN;
            if (m.positionNode && m.positionNode !== positionLocal) return NaN;
            if (!m.vertexNode) continue;
            if (!outline?.shaderApplied || !Number.isFinite(outline.uniforms?.width?.value)) return NaN;
            width = Math.max(width, Math.abs(outline.uniforms.width.value));
        }
        return width;
    };
    if (!Number.isFinite(outlineWidth())) return () => {};

    const sphere = new THREE.Sphere();
    const clip = new THREE.Vector4();
    const viewport = new THREE.Vector4();
    const bound = new THREE.Box3();
    const inverseCheck = new THREE.Matrix4();
    const positionVersion = position.version, indexVersion = indices.version, weightVersion = weights.version;
    const previousMeshAfter = mesh.onAfterRender;
    let warmed = false;
    // SkinnedMesh.js initializes this to null in r182, though @types/three declares only Sphere.
    const sphereSlot: { boundingSphere: THREE.Sphere | null } = mesh;
    let originalSphere: THREE.Sphere | null = null;
    let operating = false;

    function warm(this: THREE.SkinnedMesh, ...args: Parameters<typeof previousMeshAfter>) {
        previousMeshAfter.apply(this, args);
        warmed = true;
        if (mesh.onAfterRender === warm) mesh.onAfterRender = previousMeshAfter;
    }

    function restore() {
        if (!operating) return;
        sphereSlot.boundingSphere = originalSphere;
        mesh.frustumCulled = false;
        operating = false;
    }

    function before(renderer: THREE.WebGPURenderer, camera: THREE.Camera, target: THREE.RenderTarget | null) {
        if (!warmed || mesh.frustumCulled || mesh.castShadow || !mesh.visible ||
            !camera.layers.test(mesh.layers)) return;
        const modelMatrix = mesh.matrixWorld.elements;
        const projection = camera.projectionMatrix.elements;
        clip.set(modelMatrix[12], modelMatrix[13], modelMatrix[14], 1)
            .applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
        // Skip the bound calculation in the usual case where the actor is clearly in view.
        if (clip.w > 0 && Math.abs(clip.x) < clip.w * 1.1 && Math.abs(clip.y) < clip.w * 1.1 &&
            clip.z > 0 && clip.z < clip.w) return;

        if (mesh.geometry !== geometry || mesh.material !== originalMaterial || mesh.skeleton !== skeleton ||
            skeleton.boneInverses !== boneInverses || mesh.bindMode !== 'attached' ||
            !mesh.bindMatrix.equals(IDENTITY) || geometry.getAttribute('position') !== position ||
            geometry.getAttribute('skinIndex') !== indices || geometry.getAttribute('skinWeight') !== weights ||
            position.version !== positionVersion || indices.version !== indexVersion || weights.version !== weightVersion) return;
        const influences = mesh.morphTargetInfluences;
        if (!influences) return;
        let morphMagnitude = 0;
        if (morphLimits && morphLimits.length === influences.length && position.mmdPositionMorphLimits === morphLimits) {
            for (let i = 0; i < influences.length; i++) morphMagnitude += Math.abs(Math.fround(influences[i])) * morphLimits[i];
            // Keep enough room for float32 multiplication and accumulation in the sparse compute pass.
            morphMagnitude *= 1.001;
            if (!(morphMagnitude <= MAX_COORDINATE)) return;
        } else if (influences.some((w: number) => w !== 0)) return;
        if (!isAffine(mesh.matrixWorld) || !isAffine(mesh.bindMatrixInverse)) return;
        inverseCheck.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse);
        if (!inverseCheck.elements.every((value: number, i: number) => Math.abs(value - IDENTITY.elements[i]) < 1e-6)) return;

        // Only the perspective form used by the original outline shader is needed here.
        if (projection[1] !== 0 || projection[2] !== 0 || projection[3] !== 0 || projection[4] !== 0 ||
            projection[6] !== 0 || projection[7] !== 0 ||
            projection[11] !== -1 || projection[15] !== 0) return;
        if (!isAffine(camera.matrixWorld) || !isAffine(camera.matrixWorldInverse)) return;
        const width = outlineWidth();
        const pixelRatio = renderer.getPixelRatio();
        if (target) viewport.copy(target.viewport);
        else renderer.getViewport(viewport).multiplyScalar(pixelRatio);
        const screenX = Math.abs(projection[0]) * viewport.z;
        const screenY = Math.abs(projection[5]) * viewport.w;
        const actorScale = mesh.matrixWorld.getMaxScaleOnAxis();
        if (!Number.isFinite(width) || !(screenX > 0) || !(screenY > 0) || !(actorScale > 0)) return;

        bound.makeEmpty();
        let magnitude = 0;
        let skinningMagnitude = 0;
        let morphScale = 0;
        for (const { bone, center, half, inverseScale } of bones) {
            const m = bone.matrixWorld.elements;
            if (!isAffine(bone.matrixWorld)) return;
            const x = m[0] * center.x + m[4] * center.y + m[8] * center.z + m[12];
            const y = m[1] * center.x + m[5] * center.y + m[9] * center.z + m[13];
            const z = m[2] * center.x + m[6] * center.y + m[10] * center.z + m[14];
            const rx = Math.abs(m[0]) * half.x + Math.abs(m[4]) * half.y + Math.abs(m[8]) * half.z;
            const ry = Math.abs(m[1]) * half.x + Math.abs(m[5]) * half.y + Math.abs(m[9]) * half.z;
            const rz = Math.abs(m[2]) * half.x + Math.abs(m[6]) * half.y + Math.abs(m[10]) * half.z;
            magnitude = Math.max(magnitude, Math.abs(x) + rx, Math.abs(y) + ry, Math.abs(z) + rz);
            if (!(magnitude <= MAX_COORDINATE)) return;
            skinningMagnitude = Math.max(skinningMagnitude, affineMagnitude(bone.matrixWorld, bindMagnitude));
            if (morphMagnitude > 0) morphScale = Math.max(morphScale, linearMagnitude(bone.matrixWorld) * inverseScale);
            bound.min.set(Math.min(bound.min.x, x - rx), Math.min(bound.min.y, y - ry), Math.min(bound.min.z, z - rz));
            bound.max.set(Math.max(bound.max.x, x + rx), Math.max(bound.max.y, y + ry), Math.max(bound.max.z, z + rz));
        }
        bound.getBoundingSphere(sphere);
        sphere.radius += Math.sqrt(3) * morphMagnitude * morphScale;
        // 爱诺和菲米尼有少量权重和略大于 1 的顶点。r182 的 CPU 蒙皮在世界空间加权，
        // TSL 在局部空间丢弃 w；两条路径都要包住，取相对世界原点与模型原点的距离上界。
        if (weightError > 0) {
            const c = sphere.center;
            const localRadius = Math.hypot(c.x - modelMatrix[12], c.y - modelMatrix[13], c.z - modelMatrix[14]);
            sphere.radius += weightError * (sphere.radius + Math.max(c.length(), localRadius));
        }
        const view = camera.matrixWorldInverse.elements;
        const cam = camera.matrixWorld.elements;
        // Allow float32 error in the skin-weight sum, skinning matrices and clip transform.
        const coordinate = Math.max(magnitude, Math.abs(cam[12]), Math.abs(cam[13]), Math.abs(cam[14]));
        if (!(coordinate <= MAX_COORDINATE)) return;
        const worldMagnitude = affineMagnitude(mesh.matrixWorld, affineMagnitude(mesh.bindMatrixInverse, skinningMagnitude));
        sphere.radius += 0.02 + Math.max(coordinate, worldMagnitude) * 0.0002;
        const depth = Math.abs(view[2] * sphere.center.x + view[6] * sphere.center.y + view[10] * sphere.center.z + view[14]);
        const maxClipW = depth + sphere.radius * Math.hypot(view[2], view[6], view[10]);
        const pixelToWorld = Math.hypot(Math.hypot(cam[0], cam[1], cam[2]) / screenX,
            Math.hypot(cam[4], cam[5], cam[6]) / screenY);
        // The loader expands outlines in clip space by at most this many screen pixels.
        sphere.radius += 2 * (width + 0.01) * pixelRatio * maxClipW * pixelToWorld;
        if (!Number.isFinite(sphere.radius)) return;

        sphere.center.applyMatrix4(mesh.bindMatrixInverse);
        sphere.radius /= actorScale;
        originalSphere = sphereSlot.boundingSphere;
        operating = true;
        sphereSlot.boundingSphere = sphere;
        mesh.frustumCulled = true;
    }

    mesh.onAfterRender = warm;
    const disconnect = registerBounds(scene, { begin: before, end: restore });
    return () => {
        disconnect();
        if (mesh.onAfterRender === warm) mesh.onAfterRender = previousMeshAfter;
    };
}
