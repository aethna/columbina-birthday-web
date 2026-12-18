import { createHash } from 'node:crypto';

// three-mmd-loader 0.8.4 + Three r182. Localized adaptation of the supplied trial patch.
// Fail closed on upgrades instead of silently rewriting an unknown implementation.
export function patchMorph(input) {
    const code = input.replaceAll('\r\n','\n');
    if (createHash('sha256').update(code).digest('hex') !== '54b0ff390e5b7be44e8730a670a45a25482502443c2aa5d048c92da6a630309d') {
        throw new Error('MMD sparse morph source changed; review build/mmdCompat.js before upgrading.');
    }
    return code.replace('        replacedAttributes.push(captureSparseMorphAttribute(mesh.geometry', `        const limits = new Float32Array(morphs.length);
        const { morphIndices, values } = packedPosition;
        for (let i = 0; i < morphIndices.length; ++i) {
            const m = morphIndices[i], j = 3*i;
            limits[m] = Math.max(limits[m], Math.abs(values[j]), Math.abs(values[j+1]), Math.abs(values[j+2]));
        }
        output.attribute.mmdPositionMorphLimits = limits;
        replacedAttributes.push(captureSparseMorphAttribute(mesh.geometry`)
    .replace('storageAttribute.dispose();', `if (typeof storageAttribute.dispose === 'function') storageAttribute.dispose();
        else state.renderer?._attributes?.delete?.(storageAttribute);`)
    .replace('    for (let index = 0; index < state.weights.length;', `    const device = renderer.backend.device;
    let dirty = !device || device !== state.device || renderer !== state.renderer || renderer.backend !== state.backend;
    for (let index = 0; index < state.weights.length;`)
    .replace('state.weights[index] = influences?.[index] ?? 0;', `const value = Math.fround(influences?.[index] ?? 0);
        if (!Object.is(value, state.weights[index])) { dirty = true; state.weights[index] = value; }`)
    .replace('    for (const attribute of state.weightsAttributes)', `    if (!dirty) return true;
    state.device = undefined;
    state.renderer = renderer;
    for (const attribute of state.weightsAttributes)`)
    .replace(' : state.computeNodes);', ` : state.computeNodes);
    state.device = device;
    state.backend = renderer.backend;`);
}

export function mmdCompat() {
    return {
        name:'venue-mmd-r182', enforce:'pre',
        transform(code,id) {
            if (id.split('?')[0].endsWith('/@yohawing/three-mmd-loader/dist/webgpu/sparse-morph-runtime.js')) {
                return { code: patchMorph(code), map:null };
            }
        },
    };
}
