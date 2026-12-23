import * as THREE from 'three/webgpu';
import { disposeMmdModel, ThreeMmdLoader, type ThreeMmdModel } from '@yohawing/three-mmd-loader';
import { createMmdTslPipeline } from '@yohawing/three-mmd-loader/webgpu';
import { applyCharacterRenderLayers, tagCharacterRenderLayers } from '../../core/characterRenderLayer';
import { registerCharacterBrightnessLight } from '../../core/characterBrightness';

export type MoonSisterSpot = Readonly<{ name: string; x: number; z: number }>;
type Renderer = Parameters<typeof createMmdTslPipeline>[0];
type Pipeline = Awaited<ReturnType<typeof createMmdTslPipeline>>;
type SisterDefinition = Readonly<{ name: string; path: string }>;
type AttachedSister = { model: ThreeMmdModel; standing?: THREE.Mesh };

const SISTERS: readonly SisterDefinition[] = [
    { name: '卡侬', path: '/moon-sisters/kanon/卡侬.pmx' },
    { name: '艾莉亚', path: '/moon-sisters/aliya/艾莉亚.pmx' },
    { name: '桑娜妲', path: '/moon-sisters/sannada/桑娜妲.pmx' },
];
const STANDING_MOTION = '/columbina/miao/05_standard_loop.vmd';
const MODEL_SCALE = 1.62 / 20.52;
const STANDING_SAMPLES = 8;
const LEG_BONE_NAMES = new Set([
    '左足', '左足D', '右足', '右足D',
    '左ひざ', '左ひざD', '右ひざ', '右ひざD',
    '左足首', '左足首D', '右足首', '右足首D',
    '左つま先', '左足先EX', '右つま先', '右足先EX',
]);

const boneName = (bone: THREE.Bone) =>
    (bone.userData as { mmdBoneName?: string } | undefined)?.mmdBoneName ?? bone.name;

function releaseSafely(action: () => void, context: string) {
    try { action(); }
    catch (error) { console.warn(`[moon-sisters] ${context} cleanup failed`, error); }
}

async function loadStandingMotion(loader: ThreeMmdLoader) {
    try {
        const response = await fetch(STANDING_MOTION);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const motion = await loader.loadAnimation(new Uint8Array(await response.arrayBuffer()));
        const clip = motion?.animation ?? motion;
        const maxFrame = clip?.metadata?.maxFrame;
        const duration = typeof maxFrame === 'number' && maxFrame > 0 ? (maxFrame + 1) / 30 : 1.5;
        return { clip, duration };
    } catch (error) {
        console.warn(`[moon-sisters] standing motion unavailable; using PMX bind pose: ${String(error)}`);
        return null;
    }
}

function bakeStandingPose(model: ThreeMmdModel, clip: unknown, duration: number) {
    const bones = (model.mesh?.skeleton?.bones ?? []) as THREE.Bone[];
    if (!bones.length || !clip) return;

    model.setAnimation(clip as Parameters<ThreeMmdModel['setAnimation']>[0]);
    const bindPositions = bones.map(bone => bone.position.clone());
    const sums = bones.map(() => new THREE.Quaternion(0, 0, 0, 0));
    for (let sample = 0; sample < STANDING_SAMPLES; sample++) {
        model.update((sample / STANDING_SAMPLES) * duration, {
            ik: false,
            morphOverrides: { indices: new Uint32Array([0]), weights: new Float32Array([0]) },
        });
        for (let i = 0; i < bones.length; i++) {
            const q = bones[i].quaternion;
            const sum = sums[i];
            const sign = sum.x * q.x + sum.y * q.y + sum.z * q.z + sum.w * q.w < 0 ? -1 : 1;
            sum.x += sign * q.x;
            sum.y += sign * q.y;
            sum.z += sign * q.z;
            sum.w += sign * q.w;
        }
    }

    for (let i = 0; i < bones.length; i++) {
        const bone = bones[i];
        const sum = sums[i];
        const length = Math.hypot(sum.x, sum.y, sum.z, sum.w);
        if (LEG_BONE_NAMES.has(boneName(bone)) || length < 1e-6) bone.quaternion.identity();
        else bone.quaternion.set(sum.x / length, sum.y / length, sum.z / length, sum.w / length);
        // VMD root translations describe motion through space, not a per-character offset.
        bone.position.copy(bindPositions[i]);
        bone.updateMatrix();
    }
    model.root.updateMatrixWorld(true);
    model.mesh.skeleton?.update();
}

// r182 SkinningNode sends boneCount * 64 bytes as one uniform. Our largest
// rig takes 81,344 bytes. Bake the fixed pose once, keeping the TSL materials
// and group ranges, without touching the original PMX or the player's rig.
function staticPose(mesh: THREE.SkinnedMesh) {
    if (!mesh.isSkinnedMesh || !mesh.parent) return;
    const source = mesh.geometry;
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(source.index);
    for (const [name, attr] of Object.entries(source.attributes)) {
        if (name !== 'skinIndex' && name !== 'skinWeight') geometry.setAttribute(name, attr);
    }
    for (const group of source.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
    const position = source.attributes.position.clone(), normal = source.attributes.normal.clone();
    const v = new THREE.Vector3(), tip = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
        v.fromBufferAttribute(position, i);
        tip.fromBufferAttribute(normal, i).add(v);
        mesh.applyBoneTransform(i, v);
        mesh.applyBoneTransform(i, tip).sub(v).normalize();
        position.setXYZ(i, v.x, v.y, v.z);
        normal.setXYZ(i, tip.x, tip.y, tip.z);
    }
    geometry.setAttribute('position', position); geometry.setAttribute('normal', normal);
    const standing = new THREE.Mesh(geometry, mesh.material);
    standing.position.copy(mesh.position); standing.quaternion.copy(mesh.quaternion); standing.scale.copy(mesh.scale);
    standing.renderOrder = mesh.renderOrder;
    mesh.parent.add(standing); mesh.visible = false;
    return standing;
}

function meanTextureAlpha(texture: THREE.Texture | undefined): number | null {
    if (!texture) return null;
    const cached = texture.userData.moonSistersMeanAlpha;
    if (typeof cached === 'number') return cached;
    if (typeof document === 'undefined') return null;

    const image = texture.image as CanvasImageSource & { width?: number } | undefined;
    if (!image?.width) return null;
    try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return null;
        context.drawImage(image, 0, 0, 32, 32);
        const pixels = context.getImageData(0, 0, 32, 32).data;
        let alpha = 0;
        for (let i = 3; i < pixels.length; i += 4) alpha += pixels[i];
        const mean = alpha / (pixels.length / 4);
        texture.userData.moonSistersMeanAlpha = mean;
        return mean;
    } catch {
        return null;
    }
}

type MaterialLike = {
    userData?: {
        mmdMaterial?: { name?: string; sphereMode?: string; transparencyMode?: string };
        mmdTslTextureReferences?: { diffuseMap?: THREE.Texture };
    };
    map?: THREE.Texture;
    transparent?: boolean;
    blending?: number;
    depthWrite?: boolean;
    alphaTest?: number;
    needsUpdate?: boolean;
};

function tuneMaterials(root: THREE.Object3D) {
    root.traverse((object: THREE.Object3D) => {
        if (!(object instanceof THREE.Mesh)) return;
        const materials: MaterialLike[] = Array.isArray(object.material) ? object.material : [object.material];
        for (const material of materials) {
            if (!material) continue;
            const metadata = material.userData?.mmdMaterial;
            const diffuse = material.map ?? material.userData?.mmdTslTextureReferences?.diffuseMap;
            // 服、裙共用高平均 alpha 的图集。裙缝的透明像素必须丢弃，
            // 否则会写入黑色和深度，挡住后面的腿、鞋和内裙。
            if (diffuse && (metadata?.name === '服' || metadata?.name === '裙')) {
                material.alphaTest = 0.5;
                material.needsUpdate = true;
                continue;
            }
            const alpha = meanTextureAlpha(diffuse);
            if (metadata?.sphereMode === 'add'
                && (!metadata.transparencyMode || metadata.transparencyMode === 'opaque')
                && (alpha === null || alpha < 200)) {
                material.transparent = true;
                material.blending = THREE.AdditiveBlending;
                material.depthWrite = false;
                material.needsUpdate = true;
            } else if (alpha !== null && alpha < 200 && material.blending !== THREE.AdditiveBlending) {
                material.alphaTest = Math.max(material.alphaTest ?? 0, 0.5);
                material.needsUpdate = true;
            }
        }
    });
}

/** Load the three locally bundled MMD characters through the app's native WebGPU TSL pipeline. */
export async function loadMoonSisters(
    renderer: Renderer,
    spots: readonly MoonSisterSpot[],
): Promise<{ root: THREE.Group; dispose: () => void; prepareRender: (scene: THREE.Scene) => void }> {
    const root = new THREE.Group();
    root.name = '月之女神';
    const light = new THREE.DirectionalLight(new THREE.Color(0.604, 0.604, 0.604), 1);
    light.position.set(4, 10, 6);
    light.target.position.set(0, 0, 0);
    light.updateMatrixWorld(true);
    light.target.updateMatrixWorld(true);
    const releaseBrightness = registerCharacterBrightnessLight(light, 1, 'sisters');

    const pipeline: Pipeline = await createMmdTslPipeline(renderer, {
        light,
        selfShadowEnabled: false,
        appendOutlineGroups: false,
    });
    const loader = new ThreeMmdLoader();
    const motion = await loadStandingMotion(loader);
    const attached: AttachedSister[] = [];
    const definitions = new Map(SISTERS.map(sister => [sister.name, sister]));
    const seen = new Set<string>();

    for (const spot of spots) {
        const definition = definitions.get(spot.name);
        if (!definition || seen.has(spot.name)) {
            console.warn(`[moon-sisters] skipping unknown or duplicate spot: ${spot.name}`);
            continue;
        }
        seen.add(spot.name);

        let model: ThreeMmdModel | null = null;
        try {
            model = await loader.loadModel(definition.path, {
                ...pipeline.createModelLoadOptions(),
                outline: false,
            });
            // Sparse morphs replace position with a GPU-only output before first draw.
            // The one-time CPU skinning needs the actual PMX positions instead.
            if (!pipeline.attach(model, { light, sparseMorphs: false })) throw new Error('MMD TSL pipeline rejected model');
            for (const child of [...(model.mesh?.children ?? [])]) {
                if (child.userData?.mmdTslShadowCaster) model.mesh.remove(child);
            }
            tuneMaterials(model.root);
            // 人物渲染层级：头发永远在背部衣物之上（用户 任务7）。
            tagCharacterRenderLayers(model.mesh);
            applyCharacterRenderLayers(model.mesh);
            if (motion) bakeStandingPose(model, motion.clip, motion.duration);

            const holder = new THREE.Group();
            holder.name = spot.name;
            holder.position.set(spot.x, 0, spot.z);
            // MMD characters face their local +Z direction at zero yaw.
            holder.rotation.y = 0;
            holder.add(model.root);

            const bounds = new THREE.Box3().setFromObject(model.root);
            attached.push({ model, standing: staticPose(model.mesh) });
            model.root.scale.setScalar(MODEL_SCALE);
            model.root.position.y = bounds.isEmpty() ? 0 : -bounds.min.y * MODEL_SCALE;
            model.root.updateMatrixWorld(true);
            root.add(holder);
        } catch (error) {
            console.warn(`[moon-sisters] failed to load ${spot.name}; continuing with remaining sisters`, error);
            if (model) {
                releaseSafely(() => pipeline.detach(model!), `${spot.name} detach`);
                releaseSafely(() => disposeMmdModel(model!), `${spot.name} model`);
            }
            const index = attached.findIndex(entry => entry.model === model);
            if (index >= 0) attached.splice(index, 1);
        }
    }

    let disposed = false;
    return {
        root,
        prepareRender(scene) {
            if (!disposed) {
                pipeline.prepareRender(scene);
                for (const entry of attached) applyCharacterRenderLayers(entry.model.mesh);
            }
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            releaseBrightness();
            for (const entry of attached) {
                entry.standing?.removeFromParent();
                entry.standing?.geometry.dispose();
                releaseSafely(() => pipeline.detach(entry.model), 'pipeline detach');
                releaseSafely(() => disposeMmdModel(entry.model), 'MMD model');
            }
            attached.length = 0;
            root.clear();
            releaseSafely(() => pipeline.dispose(), 'pipeline');
        },
    };
}
