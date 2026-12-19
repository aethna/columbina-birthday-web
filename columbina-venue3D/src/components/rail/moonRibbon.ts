import {
    AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide,
    Group, Mesh, MeshBasicNodeMaterial, Vector3,
} from 'three/webgpu';
import { attribute, materialOpacity } from 'three/tsl';

export type MoonRibbonPoint = Readonly<{ x: number; y: number; z: number }>;
export type MoonRibbon = {
    root: Group;
    update: (progress: number, opacity: number, seconds: number) => void;
    dispose: () => void;
};

const TRAIL = 18, AHEAD = 68;
const HALF_WIDTH = 3;
const crossSection = [-3, -2.72, -2.34, -2.02, -1.72, -1.26, -.78, -.38, 0, .38, .78, 1.26, 1.72, 2.02, 2.34, 2.72, 3];
const strands = [-2.08, -1.94, -.44, .75, 1.84, 2.11];
const blue = new Color(0x507fff), violet = new Color(0xa856f9);
const glints = [new Color(0x98caff), new Color(0xc69bff), new Color(0xaca8ff)];

function clamp(value: number) {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

function smooth(t: number) {
    const u = clamp(t);
    return u * u * (3 - 2 * u);
}

// One cross-section per input sample. Keep the deck level across the beam even on climbs.
function makePath(points: readonly MoonRibbonPoint[]) {
    const path = points.map(p => new Vector3(p.x, p.y - .09, p.z));
    const laterals: Vector3[] = [];
    const distances = new Float64Array(path.length);
    for (let i = 0; i < path.length; i++) {
        const before = path[Math.max(0, i - 1)], after = path[Math.min(path.length - 1, i + 1)];
        const dx = after.x - before.x, dz = after.z - before.z;
        const length = Math.hypot(dx, dz);
        laterals.push(length > 1e-6 ? new Vector3(dz / length, 0, -dx / length) : laterals[i - 1] ?? new Vector3(1, 0, 0));
        if (i > 0) distances[i] = distances[i - 1] + path[i].distanceTo(path[i - 1]);
    }
    return { path, laterals, distances };
}

function layer(name: string, count: number, indices: number[], order: number) {
    const geometry = new BufferGeometry();
    const position = new BufferAttribute(new Float32Array(count * 3), 3);
    const color = new BufferAttribute(new Float32Array(count * 3), 3);
    const alpha = new BufferAttribute(new Float32Array(count), 1);
    geometry.setAttribute('position', position);
    geometry.setAttribute('color', color);
    geometry.setAttribute('aAlpha', alpha);
    geometry.setIndex(indices);
    const material = new MeshBasicNodeMaterial({
        vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide,
        blending: AdditiveBlending, toneMapped: false, fog: false, forceSinglePass: true,
    });
    material.opacityNode = attribute('aAlpha', 'float').mul(materialOpacity);
    const mesh = new Mesh(geometry, material);
    mesh.name = `moon-ribbon-${name}`;
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    return { mesh, geometry, material, position, color, alpha };
}

// Indices are in path order, with no faces joining separate strands or the open ends.
function strips(rows: number, columns: number, groups = 1) {
    const indices: number[] = [];
    const stride = columns * groups;
    for (let i = 0; i < rows - 1; i++) {
        for (let g = 0; g < groups; g++) {
            for (let j = 0; j < columns - 1; j++) {
                const a = i * stride + g * columns + j, b = a + stride;
                indices.push(a, a + 1, b, a + 1, b + 1, b);
            }
        }
    }
    return indices;
}

function upload(attr: BufferAttribute, start: number, count: number) {
    attr.clearUpdateRanges();
    attr.addUpdateRange(start * attr.itemSize, count * attr.itemSize);
    attr.needsUpdate = true;
}

/** A single open leg of the voyage. Progress is by sample index; all fades are in metres. */
export function makeMoonRibbon(points: readonly MoonRibbonPoint[]): MoonRibbon {
    const root = new Group();
    root.name = 'moon-ribbon';
    if (points.length < 2) return { root, update: () => {}, dispose: () => {} };

    const { path, laterals, distances } = makePath(points);
    const n = path.length, width = crossSection.length, threads = strands.length * 3;
    const surface = layer('surface', n * width, strips(n, width), 7);
    const silk = layer('filaments', n * threads, strips(n, 3, strands.length), 8);
    const profile = new Float32Array(n * width);
    const tint = new Color();
    for (let i = 0; i < n; i++) {
        const p = path[i], side = laterals[i], d = distances[i];
        // Broad patches of periwinkle, breaking into lavender near the rims.
        for (let j = 0; j < width; j++) {
            const v = i * width + j, x = crossSection[j];
            surface.position.setXYZ(v, p.x + side.x * x, p.y, p.z + side.z * x);
            const wave = Math.sin(d * .15 + .85 * x + .5 * Math.sin(d * .24 - x));
            tint.copy(blue).lerp(violet, smooth(.36 + .42 * wave + .19 * Math.abs(x) / HALF_WIDTH));
            surface.color.setXYZ(v, tint.r, tint.g, tint.b);
            const edge = smooth((HALF_WIDTH - Math.abs(x)) / 1.16);
            profile[v] = edge * (.29 + .052 * Math.cos(x * 3.8 + d * .23) + .038 * wave);
        }
        for (let k = 0; k < strands.length; k++) {
            const c = glints[k % glints.length];
            for (let j = 0; j < 3; j++) silk.color.setXYZ(i * threads + k * 3 + j, c.r, c.g, c.b);
        }
    }

    // A few tiny four-point sparks. Their centres use exactly the same fade as the silk.
    const samples: number[] = [], indices: number[] = [];
    const starCount = Math.floor(distances[n - 1] / 5);
    for (let i = 0; i < starCount; i++) {
        samples.push(Math.round((i + .5 + .31 * Math.sin(i * 5.3)) * (n - 1) / starCount));
        const v = i * 9;
        for (let j = 0; j < 8; j++) indices.push(v, v + 1 + j, v + 1 + (j + 1) % 8);
    }
    const stars = layer('microstars', starCount * 9, indices, 9);
    for (let i = 0; i < starCount; i++) {
        const row = samples[i], side = laterals[row], c = glints[i % glints.length];
        const center = path[row].clone().addScaledVector(side, 2.19 * Math.sin(i * 3.88 + 1));
        const size = .066 + .035 * Math.sin(i * 1.35);
        for (let j = 0; j < 9; j++) {
            const angle = j * Math.PI / 4 + i * .72, radius = j === 0 ? 0 : j % 2 ? size : size * .23;
            const x = Math.cos(angle) * radius, z = Math.sin(angle) * radius;
            stars.position.setXYZ(i * 9 + j, center.x + x * side.x - z * side.z, center.y + .025, center.z + x * side.z + z * side.x);
            stars.color.setXYZ(i * 9 + j, c.r, c.g, c.b);
        }
    }
    const layers = [surface, silk, stars];
    for (const {mesh} of layers) root.add(mesh);
    const fade = new Float32Array(n);
    function update(progress: number, opacity: number, seconds: number) {
        const alpha = clamp(opacity);
        root.visible = alpha > 0;
        for (const l of layers) l.material.opacity = alpha;
        if (!root.visible) return;

        const time = Number.isFinite(seconds) ? seconds : 0;
        const center = clamp(progress) * (n - 1), lo = Math.min(n - 2, Math.floor(center));
        const boat = distances[lo] + (distances[lo + 1] - distances[lo]) * (center - lo);
        let first = lo, last = lo + 1;
        while (first > 0 && distances[first] > boat - TRAIL) first--;
        while (last < n - 1 && distances[last] < boat + AHEAD) last++;
        const surfaceStride = (width - 1) * 6, silkStride = strands.length * 12;
        surface.geometry.setDrawRange(first * surfaceStride, (last - first) * surfaceStride);
        silk.geometry.setDrawRange(first * silkStride, (last - first) * silkStride);
        for (let i = first; i <= last; i++) {
            const d = distances[i], ahead = d - boat, p = path[i], side = laterals[i];
            // Fade before the draw-range boundary, including the actual ends at each dock.
            const dock = n > 2 ? smooth(Math.min(d, distances[n - 1] - d) / 3) : 1;
            const gain = fade[i] = dock * smooth((ahead + TRAIL) / 13) * smooth((AHEAD - ahead) / 32);
            for (let v = i * width; v < (i + 1) * width; v++) surface.alpha.setX(v, profile[v] * gain);
            for (let k = 0; k < strands.length; k++) {
                const phase = d * .19 - time * .93 + k * 2.1;
                const offset = strands[k] + .12 * Math.sin(phase) + .045 * Math.cos(.27 * d + k);
                const radius = k % 3 === 0 ? .12 : .031;
                const pulse = .04 + .22 * (.5 + .5 * Math.cos(d * (.32 + .023 * k) - time * 2.8 + k)) ** 2;
                for (let j = 0; j < 3; j++) {
                    const v = i * threads + k * 3 + j, x = offset + (j - 1) * radius;
                    silk.position.setXYZ(v, p.x + x * side.x, p.y + .012, p.z + x * side.z);
                    if (j === 1) silk.alpha.setX(v, pulse * gain);
                }
            }
        }
        const rows = last - first + 1;
        upload(surface.alpha, first * width, rows * width);
        upload(silk.position, first * threads, rows * threads);
        upload(silk.alpha, first * threads, rows * threads);
        let start = 0;
        while (start < starCount && samples[start] < first) start++;
        let end = start;
        while (end < starCount && samples[end] <= last) {
            stars.alpha.setX(end * 9, fade[samples[end]] * (.32 + .16 * Math.sin(end * 4.1 + time * 2.5)));
            end++;
        }
        stars.geometry.setDrawRange(start * 24, (end - start) * 24);
        if (end > start) upload(stars.alpha, start * 9, (end - start) * 9);
    }

    function dispose() {
        for (const {mesh, geometry, material} of layers) {
            root.remove(mesh);
            geometry.dispose();
            material.dispose();
        }
        layers.length = 0;
    }

    update(0, 1, 0);
    return { root, update, dispose };
}
