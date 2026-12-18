// ============================================================================
// Constants
// ============================================================================
import { float, length, smoothstep, struct } from 'three/tsl'
import { instancedArray, storage } from 'three/tsl'
import * as THREE from 'three/webgpu'
import { qualityProfile, type Tier } from '../../../core/quality.ts'

export const DEFAULT_BLADES_PER_AXIS = qualityProfile.grassAxis;
// The coarse window only clips work. The furthest root can be 52+7 m away.
export const DEFAULT_GRASS_AREA_SIZE = 120;
export const GRASS_WORKGROUP_SIZE = 64;
export const GRASS_CLIP_MARGIN = 1.5;
export const GRASS_CLOSE_RADIUS = 3;
/** Number of blade spacings per grid snap step. gridCellSize = BLADE_SPACING * this. */
export const DEFAULT_BLADE_STEPS_PER_CELL = 1;

export const packedGroups = (cells: number) => Math.ceil(cells / GRASS_WORKGROUP_SIZE);

// Each root carries a curved centre leaf and two short side leaves. Quantise
// roots per 32 m, the common divisor of both world periods. The extra cells
// cover a coarse-grid snap, a jittered root, and rounding at either end.
function band(leaves: number, side: number, start: number, end: number, jitter: number) {
  const spacing = 32 / Math.round(32 * Math.sqrt(leaves / (3 * side * side)));
  const radius = end + jitter;
  const capacity = (Math.ceil((2 * radius + 1) / spacing) + 2) ** 2;
  return {spacing, start, end, jitter, radius, capacity};
}

// The shared grid snap, storage allocation, compute kernel and draw all use the same startup tier.
export function grassLayout({ tier }: {tier: Tier, grassAxis: number}) {
  const reference = tier === 'high';
  const fraction = reference ? 1 : tier === 'low' ? .3 : .5;
  const near = band(300000*fraction, 30, 10, 15, 3);
  const mid = band(420000*fraction, 104, 34, 52, 7);
  return {
    capacity: packedGroups(near.capacity + mid.capacity) * GRASS_WORKGROUP_SIZE,
    near, mid, width: reference ? 1 : tier === 'low' ? 1.6 : 1.35,
    reference,
    sparse: tier === 'low',
    lods: [
      {segments: reference ? 9 : 7, minDistance: 0, maxDistance: 4, cluster: true},
      {segments: 4, minDistance: 4, maxDistance: near.radius, cluster: true},
      {segments: 2, minDistance: 5.5, maxDistance: mid.radius, cluster: true},
    ],
  };
}
export const GRASS_LAYOUT = grassLayout(qualityProfile);

/** Root-to-eye vector includes the displaced ground height. Each clump keeps
 * its own fade thresholds even when the camera passes over a cell boundary. */
export function grassBands(toEye: any, rank: any, arrival: any) {
  const {near,mid} = GRASS_LAYOUT;
  const distance = length(toEye);
  const fade = (layer: typeof near) => float(1).sub(smoothstep(layer.start, layer.end,
    distance.add(rank.sub(.5).mul(2 * layer.jitter))));
  return { distance, near: fade(near), mid: fade(mid).mul(smoothstep(7,11,distance.add(arrival.sub(.5).mul(3)))) };
}

// Color presets for tipColor
export const TIP_COLOR_PRESETS = [
  '#2e698c',
  '#3e8d2f', // Default green
  '#4b4b4b', // Default gray
  '#8c502e', // Brown
  '#21546c', // Blue
  '#7c7c22', // Yellow
]

// (4x vec4 = 64 bytes)
export const grassStructure = struct({
  // Data 0: Position(xyz) + discrete type + 0.5 * craterWeight (w)
  data0: 'vec4',
  // Data 1: Width(x), Height(y), Bend(z), forestWeight (high: live wind strength)
  data1: 'vec4',
  // Data 2: base angle, wind delta (high: sin/cos), ClumpSeed(z), BladeSeed(w)
  data2: 'vec4',
  // Data 3: Compressed Normal(xz) + Push Vector(xy); vertex reconstructs tn.y from tn.x, tn.z
  data3: 'vec4',
})

// drawIndexedIndirect: the fourth entry is a signed vertex offset, not firstInstance.
export const drawIndirectStructure = struct({
  indexCount: 'uint',
  instanceCount: { type: 'uint', atomic: true }, // Atomic counter for visible instances
  firstIndex: 'uint',
  baseVertex: 'int',
  firstInstance: 'uint',
})

// ============================================================================
// Types
// ============================================================================
export interface TerrainParams {
  amplitude: number
  frequency: number
  seed: number
  color: string
}

export interface GrassProps {
  cullCamera?: THREE.PerspectiveCamera; // Camera used for culling calculation (separate from render camera)
  trailTexture?: THREE.StorageTexture | null; // Character trail texture for flattening grass
  visible?: boolean; // Toggle visibility without remounting
}

export interface LODSegmentsConfig {
  segments: number
  minDistance: number
  maxDistance: number
}

export interface LODBufferConfig extends LODSegmentsConfig {
  cluster: boolean
  indices: ReturnType<typeof instancedArray>
  drawBuffer: THREE.IndirectStorageBufferAttribute
  drawStorage: ReturnType<typeof storage>
  indexCount: number
}
