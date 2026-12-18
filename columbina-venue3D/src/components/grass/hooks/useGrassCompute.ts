import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three/webgpu'
import { useEffect, useRef, useState } from 'react'
import { storage } from 'three/tsl'
import { GRASS_LAYOUT, GRASS_WORKGROUP_SIZE, drawIndirectStructure, DEFAULT_BLADES_PER_AXIS, type LODBufferConfig } from '../core/config'
import { createBladeGeometry, createGrassData, createVisibleIndicesBuffer } from '../core/grassGeometry'
import { createGrassCompute, createResetDrawBufferCompute } from '../core/grassCompute'
import { GrassDispatch, packGrass } from '../core/grassDispatchBounds'
import { venueClearance } from '../core/venueClearance'
import { keepOutRevision } from './useGrassUniforms'
import { uTerrainAmp, uTerrainFreq, uTerrainSeed, uWindDir } from '../../../core/shaders/uniforms'
import { QFLAG } from '../../../core/utils/query'
import { qualityProfile } from '../../../core/quality'

const perf = QFLAG('perf')

export function createGrassResources(uniforms: any) {
    const { capacity, lods, reference } = GRASS_LAYOUT
    const grassData = createGrassData(capacity)
    const lodBuffers: LODBufferConfig[] = lods.map((cfg) => {
        const geo = createBladeGeometry(cfg.segments, cfg.cluster)
        const indexCount = geo.index!.count
        geo.dispose()
        const drawBuffer = new THREE.IndirectStorageBufferAttribute(new Uint32Array(5), 5)
        return {
            ...cfg, indexCount, drawBuffer,
            indices: createVisibleIndicesBuffer(capacity),
            drawStorage: storage(drawBuffer, drawIndirectStructure, 1),
        }
    })
    const field = reference ? null : venueClearance()
    const u = uniforms.compute
    const { computeFn } = createGrassCompute(grassData, lodBuffers, { ...u, clearanceTexture: field?.texture })
    const main = computeFn().computeKernel([GRASS_WORKGROUP_SIZE]).setName('GrassUpdate')
    const reset = createResetDrawBufferCompute(lodBuffers, uniforms.material.uTipThin).setName('GrassReset')
    const dispatch = new GrassDispatch(DEFAULT_BLADES_PER_AXIS)
    const wind = new THREE.Vector2()
    const terrain = new THREE.Vector3()
    let revision = 0
    const stats = {
        tier: qualityProfile.tier, axis: DEFAULT_BLADES_PER_AXIS, capacity,
        bufferBytes: grassData.value.array.byteLength + lodBuffers.reduce((n, l) => n + l.indices.value.array.byteLength, 0),
        visible: false, updates: 0, dispatches: 0, candidates: 0, totalCandidates: 0, frames: 0,
    }
    const snapshot = () => ({ ...stats, rectangle: dispatch.rectangle.toArray(),
        middle: stats.candidates ? u.uDispatchRectangle.value.w : 0,
        detail: stats.candidates ? u.uDetailRectangle.value.w : 0 })
    if (perf) (window as any).__grassPerf = snapshot
    function tick(renderer: THREE.WebGPURenderer, visible: boolean, camera: THREE.Camera) {
        stats.visible = visible
        stats.frames++
        stats.candidates = 0
        const group = u.uGroupOffset.value
        const player = u.uCharacterWorldPos.value
        if (!visible) {
            dispatch.update(false, camera, group, player, 0, false)
            return
        }
        if (!wind.equals(uWindDir.value) || terrain.x !== uTerrainAmp.value ||
            terrain.y !== uTerrainFreq.value || terrain.z !== uTerrainSeed.value) {
            wind.copy(uWindDir.value)
            terrain.set(uTerrainAmp.value, uTerrainFreq.value, uTerrainSeed.value)
            revision++
        }
        const maskRevision = field?.update(group, u.uClearanceMap.value) ?? 0
        if (!dispatch.update(true, camera, group, player, revision + u.revision + maskRevision + keepOutRevision, reference)) return
        u.uViewProjectionMatrix.value.copy(dispatch.matrix)
        u.uCameraPosition.value.copy(dispatch.position)
        const groups = packGrass(dispatch.rectangle, DEFAULT_BLADES_PER_AXIS, u.uDispatchRectangle.value, u.uDetailRectangle.value, group)
        renderer.compute(reset)
        stats.dispatches++
        if (!groups) return
        renderer.compute(main, [groups, 1, 1])
        stats.dispatches++
        stats.updates++
        stats.candidates = groups * GRASS_WORKGROUP_SIZE
        stats.totalCandidates += stats.candidates
    }
    function dispose() {
        main.dispose()
        reset.dispose()
        field?.texture.dispose()
        if (perf && (window as any).__grassPerf === snapshot) delete (window as any).__grassPerf
    }
    return { grassData, lodBuffers, tick, dispose }
}

export function useGrassCompute(uniforms: any, camera: THREE.Camera, visible: boolean) {
    const { gl } = useThree()
    const resources = useRef<ReturnType<typeof createGrassResources> | null>(null)
    const [lodBuffers, setLodBuffers] = useState<LODBufferConfig[]>([])
    useEffect(() => {
        const current = createGrassResources(uniforms)
        resources.current = current
        setLodBuffers(current.lodBuffers)
        return () => {
            resources.current = null
            current.dispose()
        }
    }, [uniforms])
    useFrame(() => resources.current?.tick(gl as unknown as THREE.WebGPURenderer, visible, camera))
    return { lodBuffers, grassData: resources.current?.grassData ?? null }
}
