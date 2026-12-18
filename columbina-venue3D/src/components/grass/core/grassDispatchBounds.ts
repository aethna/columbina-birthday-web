import {
    DEFAULT_GRASS_AREA_SIZE as AREA,
    GRASS_CLIP_MARGIN, GRASS_CLOSE_RADIUS, GRASS_WORKGROUP_SIZE, GRASS_LAYOUT, packedGroups,
} from './config.ts'
import { Matrix4, Vector3, Vector4, type Camera } from 'three/webgpu'

const HALF_AREA = AREA * 0.5
const FLOAT_EPSILON = 2 ** -23
const clipPlanes = [[3, 0], [0, 1], [0, -1], [1, 1], [1, -1], [2, -1]] as const

// Intersect the coarse frustum with each layer in metres, then enumerate
// *world* cells (negative starts allowed). No renumbering on camera snaps.
export function packGrass(rect: Vector4, axis: number, base: Vector4, detail: Vector4, origin: Vector3, layout = GRASS_LAYOUT) {
    const step = AREA / axis
    const left = rect.x * step - HALF_AREA, top = rect.y * step - HALF_AREA
    const right = left + rect.w * step, bottom = top + rect.z * GRASS_WORKGROUP_SIZE * step
    function pack(out: Vector4, band: typeof layout.near) {
        const r = band.radius + .5, s = band.spacing
        const x = Math.floor((origin.x + Math.max(-r,left)) / s)
        const z = Math.floor((origin.z + Math.max(-r,top)) / s)
        const nx = Math.max(0, Math.ceil((origin.x + Math.min(r,right)) / s) - x)
        const nz = Math.max(0, Math.ceil((origin.z + Math.min(r,bottom)) / s) - z)
        out.set(x, z, Math.max(1,nz), nx*nz)
    }
    pack(base,layout.mid)
    pack(detail,layout.near)
    return packedGroups(base.w + detail.w)
}

// Adapted from the trial build's half-plane clipping. The original (x,z) grid is preserved:
// the rectangle only reduces dispatch, never re-numbers the world-space random seeds.
export class GrassDispatch {
    readonly rectangle = new Vector4()
    readonly matrix = new Matrix4()
    readonly position = new Vector3()
    private readonly axis: number
    private readonly origin = new Vector3()
    private readonly player = new Vector3()
    private readonly rotation = new Matrix4()
    private readonly projection = new Matrix4()
    private revision: number | null = null
    private readonly polygon = new Float64Array(24)
    private readonly clipped = new Float64Array(24)
    private readonly gpuMatrix = new Float32Array(16)

    constructor(axis: number) { this.axis = axis }

    get candidates() { return this.rectangle.z * GRASS_WORKGROUP_SIZE * this.rectangle.w }

    update(visible: boolean, camera: Camera, group: Vector3, player: Vector3, revision: number, dynamic: boolean) {
        if (!visible) {
            this.revision = null
            return false
        }
        camera.updateMatrixWorld()
        // Compare to the last DISPATCH, not last frame: sub-pixel camera damping can settle,
        // but small steps still accumulate. A snap or lens change always invalidates the cache.
        const world = camera.matrixWorld.elements
        if (!dynamic && this.revision === revision && this.origin.equals(group) &&
            this.projection.equals(camera.projectionMatrix) && this.player.distanceToSquared(player) < 0.0001 &&
            this.rotation.elements.every((v: number, i: number) => Math.abs(v - world[i]) < (i < 12 ? 0.001 : 0.01))) return false
        this.revision = revision
        this.origin.copy(group)
        this.player.copy(player)
        this.rotation.copy(camera.matrixWorld)
        this.projection.copy(camera.projectionMatrix)
        this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        this.position.setFromMatrixPosition(camera.matrixWorld)
        this.clip(group, this.position)
        return true
    }

    private clip(group: Vector3, camera: Vector3) {
        const AXIS = this.axis, SPACING = AREA / AXIS
        const dispatch = this.rectangle
        const gx = Math.fround(group.x), gy = Math.fround(group.y), gz = Math.fround(group.z)
        const cx = Math.fround(camera.x), cz = Math.fround(camera.z)
        const m = this.gpuMatrix
        m.set(this.matrix.elements)
        // Every surviving root is inside the lens-centred sphere. Project its
        // full vertical interval onto each plane, including W for pitched views.
        const radius = GRASS_LAYOUT.mid.radius
        const cy = Math.fround(camera.y)
        if (Math.max(Math.abs(gx), Math.abs(gy), Math.abs(gz)) > 100000 ||
            ![gx, gy, gz, cx, cz].every(Number.isFinite) || !m.every(value => Math.abs(value) < 1e7)) {
            dispatch.set(0, 0, AXIS / GRASS_WORKGROUP_SIZE, AXIS)
            return
        }

        let input = this.polygon, output = this.clipped
        input.set([-HALF_AREA, -HALF_AREA, HALF_AREA, -HALF_AREA, HALF_AREA, HALF_AREA, -HALF_AREA, HALF_AREA])
        let count = 4
        // Round outwards for the float32 matrix multiply and grid jitter.
        const maxX = Math.abs(gx) + HALF_AREA + 1
        const maxZ = Math.abs(gz) + HALF_AREA + 1
        const rootPad = SPACING * 0.5 + 4 * FLOAT_EPSILON * Math.max(maxX, maxZ)
        const clipPad = 16 * FLOAT_EPSILON * (1 + GRASS_CLIP_MARGIN +
            (Math.abs(m[0]) + Math.abs(m[1]) + Math.abs(m[2]) + Math.abs(m[3])) * maxX +
            (Math.abs(m[4]) + Math.abs(m[5]) + Math.abs(m[6]) + Math.abs(m[7])) * (Math.abs(cy)+radius) +
            (Math.abs(m[8]) + Math.abs(m[9]) + Math.abs(m[10]) + Math.abs(m[11])) * maxZ +
            Math.abs(m[12]) + Math.abs(m[13]) + Math.abs(m[14]) + Math.abs(m[15]))

        for (const [row, sign] of clipPlanes) {
            if (count === 0) break
            const x = m[3] + sign * m[row]
            const z = m[11] + sign * m[row + 8]
            const y = m[7] + sign * m[row + 4]
            const c = x * gx + z * gz + y * cy + Math.abs(y) * radius +
                m[15] + sign * m[row + 12] + GRASS_CLIP_MARGIN + clipPad + rootPad * (Math.abs(x) + Math.abs(z))

            let kept = 0
            let lastX = input[(count - 1) * 2], lastZ = input[(count - 1) * 2 + 1]
            let last = x * lastX + z * lastZ + c
            for (let i = 0; i < count; i++) {
                const px = input[i * 2], pz = input[i * 2 + 1]
                const next = x * px + z * pz + c
                if (last * next < 0) {
                    const fraction = last / (last - next)
                    output[kept++] = lastX + (px - lastX) * fraction
                    output[kept++] = lastZ + (pz - lastZ) * fraction
                }
                if (next >= 0) {
                    output[kept++] = px
                    output[kept++] = pz
                }
                lastX = px
                lastZ = pz
                last = next
            }
            count = kept / 2
            const old = input
            input = output
            output = old
        }

        // Close roots pass the original cull independently of the frustum. Their
        // Manhattan radius is contained by this square, even before GPU jitter.
        const close = GRASS_CLOSE_RADIUS + rootPad + 4 * FLOAT_EPSILON * Math.max(1, Math.abs(cx), Math.abs(cz))
        let minX = cx - gx - close, maxXRoot = cx - gx + close
        let minZ = cz - gz - close, maxZRoot = cz - gz + close
        for (let i = 0; i < count * 2; i += 2) {
            minX = Math.min(minX, input[i])
            maxXRoot = Math.max(maxXRoot, input[i])
            minZ = Math.min(minZ, input[i + 1])
            maxZRoot = Math.max(maxZRoot, input[i + 1])
        }

        const x0 = Math.max(0, Math.min(AXIS, Math.floor((minX + HALF_AREA) / SPACING)))
        const x1 = Math.max(0, Math.min(AXIS, Math.floor((maxXRoot + HALF_AREA) / SPACING) + 1))
        const z0 = Math.max(0, Math.min(AXIS, Math.floor((minZ + HALF_AREA) / SPACING)))
        const z1 = Math.max(0, Math.min(AXIS, Math.floor((maxZRoot + HALF_AREA) / SPACING) + 1))
        // Keep each column at its original lane within a workgroup.
        const firstColumn = Math.floor(z0 / GRASS_WORKGROUP_SIZE) * GRASS_WORKGROUP_SIZE
        const lastColumn = Math.ceil(z1 / GRASS_WORKGROUP_SIZE) * GRASS_WORKGROUP_SIZE
        dispatch.set(x0, firstColumn, (lastColumn - firstColumn) / GRASS_WORKGROUP_SIZE, x1 - x0)
    }
}
