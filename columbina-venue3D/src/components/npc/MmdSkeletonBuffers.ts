import * as THREE from 'three/webgpu';

type Palette = {
    matrices: Float32Array;
    revision: number;
    uploaded: number;
    buffer?: GPUBuffer;
};
type Binding = {
    isUniformBuffer?: boolean;
    isNodeUniformBuffer?: boolean;
    nodeUniform?: { bufferType: string };
    buffer: Float32Array;
    byteLength: number;
    updateRanges: unknown[];
    clearUpdateRanges?(): void;
};
type Group = { name: string; bindings: Binding[] };
type LinkedBinding = { palette: Palette; group: Group; layout: GPUBindGroupLayout };
type BackendData = {
    buffer?: GPUBuffer;
    groups?: GPUBindGroup[];
    versions?: number[];
    group?: GPUBindGroup;
};
type BindingUtils = {
    createBindGroup(group: Group, layout: GPUBindGroupLayout): GPUBindGroup;
    updateBinding(binding: Binding): void;
};
type WebGPUBackendAccess = THREE.WebGPURenderer['backend'] & {
    isWebGPUBackend: true;
    device: GPUDevice;
    bindingUtils: BindingUtils;
    get(object: object): BackendData;
};
type RenderObjectFunction = NonNullable<ReturnType<THREE.WebGPURenderer['getRenderObjectFunction']>>;
type RenderObjectArgs = Parameters<RenderObjectFunction>;

function isWebGPUBackend(value: unknown): value is WebGPUBackendAccess {
    return typeof value === 'object' && value !== null && 'isWebGPUBackend' in value &&
        value.isWebGPUBackend === true && 'device' in value && 'bindingUtils' in value && 'get' in value;
}

const registries = new WeakMap<THREE.WebGPURenderer, {
    meshes: WeakMap<THREE.SkinnedMesh, Palette>;
    size: number;
    restore(): void;
}>();

function install(gl: THREE.WebGPURenderer) {
    // Three r182 allocates and uploads one bone uniform buffer per material binding.
    const rawBackend = gl.backend;
    if (!isWebGPUBackend(rawBackend)) return null;
    // Keep the runtime-validated private API narrowed inside the replacement callbacks.
    const backend: THREE.WebGPURenderer['backend'] & WebGPUBackendAccess = rawBackend;
    const utils = backend.bindingUtils;
    // 私有 bindingUtils 只对照过 r182。后端、设备或入口不符合即沿用 Three 默认路径。
    if (THREE.REVISION !== '182' || !gl.isWebGPURenderer ||
        typeof gl.getRenderObjectFunction !== 'function' || typeof gl.setRenderObjectFunction !== 'function' ||
        typeof gl.renderObject !== 'function' || typeof backend.get !== 'function' ||
        typeof backend.device?.queue?.writeBuffer !== 'function' || typeof utils?.createBindGroup !== 'function' ||
        typeof utils.updateBinding !== 'function' || !Object.isExtensible(utils) || Object.isFrozen(gl)) return null;
    const device = backend.device;

    const meshes = new WeakMap<THREE.SkinnedMesh, Palette>();
    const links = new WeakMap<Binding, LinkedBinding>();
    const previousDraw = gl.getRenderObjectFunction();
    const renderObject = previousDraw ?? gl.renderObject;
    const previousCreate = utils.createBindGroup;
    const previousUpload = utils.updateBinding;
    let active: Palette | undefined;

    function draw(
        this: THREE.WebGPURenderer,
        object: RenderObjectArgs[0],
        scene: RenderObjectArgs[1],
        camera: RenderObjectArgs[2],
        geometry: RenderObjectArgs[3],
        material: RenderObjectArgs[4],
        group: RenderObjectArgs[5],
        lightsNode: RenderObjectArgs[6],
        clippingContext: RenderObjectArgs[7] = null,
        passId: RenderObjectArgs[8] = null,
    ) {
        const previous = active;
        active = meshes.get(object as THREE.SkinnedMesh);
        try { return renderObject.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId); }
        finally { active = previous; }
    }

    function create(this: BindingUtils, group: Group, layout: GPUBindGroupLayout) {
        const palette = active;
        if (!palette || !Array.isArray(group.bindings) || backend.device !== device || gl.backend !== backend) {
            return previousCreate.call(this, group, layout);
        }

        // Buffer identity leaves unrelated mat4 uniforms and other objects on Three's default path.
        const newBindings: Binding[] = [];
        for (const binding of group.bindings) {
            if (!binding.isUniformBuffer || !binding.isNodeUniformBuffer || binding.nodeUniform?.bufferType !== 'mat4' ||
                binding.buffer !== palette.matrices || binding.byteLength !== palette.matrices.byteLength ||
                binding.updateRanges?.length !== 0) continue;
            const raw = backend.get(binding);
            if (raw.buffer !== undefined) continue;
            if (palette.buffer) {
                raw.buffer = palette.buffer;
                links.set(binding, { palette, group, layout });
            } else {
                newBindings.push(binding);
            }
        }
        const result = previousCreate.call(this, group, layout);
        for (const binding of newBindings) {
            const raw = backend.get(binding);
            if (!raw.buffer) continue;
            if (palette.buffer === undefined) palette.buffer = raw.buffer;
            if (raw.buffer === palette.buffer) links.set(binding, { palette, group, layout });
        }
        return result;
    }

    function upload(this: BindingUtils, binding: Binding) {
        const link = links.get(binding);
        if (!link) return previousUpload.call(this, binding);
        const { palette, group, layout } = link;
        if (backend.device !== device || gl.backend !== backend || backend.get(binding).buffer !== palette.buffer) {
            links.delete(binding);
            return previousUpload.call(this, binding);
        }
        if (binding.buffer !== palette.matrices || binding.updateRanges?.length !== 0) {
            // Rebind privately before an unrelated array or partial update can touch the shared data.
            links.delete(binding);
            const raw = backend.get(binding);
            delete raw.buffer;
            const cached = backend.get(group);
            delete cached.groups;
            delete cached.versions;
            cached.group = previousCreate.call(this, group, layout);
            // The preceding r182 createBindGroup call allocates this uniform buffer.
            backend.device.queue.writeBuffer(raw.buffer!, 0, binding.buffer, 0);
            binding.clearUpdateRanges?.();
            return;
        }
        if (palette.uploaded === palette.revision) return;
        previousUpload.call(this, binding);
        palette.uploaded = palette.revision;
    }

    function restore() {
        if (gl.getRenderObjectFunction() === draw) {
            // r182 getter returns the 9-argument runtime callback, while the d.ts setter is typed as 7-argument.
            gl.setRenderObjectFunction(previousDraw as Parameters<THREE.WebGPURenderer['setRenderObjectFunction']>[0]);
        }
        if (utils.createBindGroup === create) utils.createBindGroup = previousCreate;
        if (utils.updateBinding === upload) utils.updateBinding = previousUpload;
    }
    try {
        utils.createBindGroup = create;
        utils.updateBinding = upload;
        gl.setRenderObjectFunction(draw);
    } catch {
        restore();
        return null;
    }
    return { meshes, size: 0, restore };
}

export function attachMmdSkeletonBuffers(gl: THREE.WebGPURenderer, mesh: THREE.SkinnedMesh): () => void {
    const skeleton = mesh.skeleton;
    const matrices = skeleton?.boneMatrices;
    if (!(matrices instanceof Float32Array) || !matrices.length || matrices.length !== 16 * skeleton.bones.length ||
        typeof skeleton.update !== 'function' || !Object.isExtensible(skeleton)) return () => {};
    let registry = registries.get(gl);
    if (registry?.meshes.has(mesh)) return () => {};
    if (!registry) {
        const next = install(gl);
        if (!next) return () => {};
        registries.set(gl, next);
        registry = next;
    }
    const owner = registry;
    const previousUpdate = skeleton.update;
    const palette: Palette = { matrices, revision: 0, uploaded: -1 };
    function update(this: THREE.Skeleton) {
        previousUpdate.call(this);
        palette.revision++;
    }
    skeleton.update = update;
    owner.meshes.set(mesh, palette);
    owner.size++;
    return () => {
        if (owner.meshes.get(mesh) !== palette) return;
        if (skeleton.update === update) skeleton.update = previousUpdate;
        if (!owner.meshes.delete(mesh) || --owner.size > 0) return;
        owner.restore();
        registries.delete(gl);
    };
}
