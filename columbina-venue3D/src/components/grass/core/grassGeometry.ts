import * as THREE from 'three/webgpu'
import { instancedArray } from 'three/tsl'
import { grassStructure } from './config.ts'

// Re-export IndirectStorageBufferAttribute for convenience
export type IndirectStorageBufferAttribute = THREE.IndirectStorageBufferAttribute

export function createBladeGeometry(segments = 14, cluster = false): THREE.PlaneGeometry {
  const bladeGeometry = new THREE.PlaneGeometry(1, 1, 1, segments)
  bladeGeometry.translate(0, 1 / 2, 0)
  if (!cluster) return bladeGeometry

  // One curved spine + two inexpensive triangular leaves sharing a root and an indirect instance.
  // Keep the main blade first so its degenerate tip triangle can still be skipped at draw time.
  const first = bladeGeometry.attributes.position.count
  const fan = new Float32Array(first + 6)
  fan.set([-1, -1, -1, 1, 1, 1], first)
  bladeGeometry.setAttribute('fan', new THREE.BufferAttribute(fan, 1))
  for (const name of ['position', 'normal', 'uv']) {
    const { array, itemSize } = bladeGeometry.attributes[name]
    const values = new Float32Array((first + 6) * itemSize)
    values.set(array)
    const leaf = name === 'uv' ? [0, 0, 1, 0, .5, 1]
      : name === 'normal' ? [0,0,1, 0,0,1, 0,0,1] : [-.5,0,0, .5,0,0, 0,1,0]
    values.set([...leaf, ...leaf], array.length)
    bladeGeometry.setAttribute(name, new THREE.BufferAttribute(values, itemSize))
  }
  bladeGeometry.setIndex([...bladeGeometry.index!.array, first, first+1, first+2, first+3, first+4, first+5])
  return bladeGeometry
}

export function createGrassData(grassBlades: number) {
  const grassStructSize = 16
  const grassDataArray = new Float32Array(grassBlades * grassStructSize)
  return instancedArray(grassDataArray, grassStructure)
}

/**
 * Creates a buffer to store indices of visible grass blades
 * This buffer is written by the compute shader during culling
 */
export function createVisibleIndicesBuffer(grassBlades: number) {
  const visibleIndicesArray = new Uint32Array(grassBlades)
  return instancedArray(visibleIndicesArray, 'uint')
}
