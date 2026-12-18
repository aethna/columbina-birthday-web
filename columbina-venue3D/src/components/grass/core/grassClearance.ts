// A single-channel height field. Even at an 8 m snap offset the outermost
// 59 m roots stay inside. Preserve 25 cm texels across tile changes.
export class GrassClearance {
    readonly size = 576
    readonly extent = 144
    readonly data = new Uint8Array(this.size ** 2)
    x = 0
    z = 0
    private revision: number | null = null

    update(cx: number, cz: number, revision: number, paint: () => void) {
        const x = Math.round(cx / 16) * 16 - this.extent / 2
        const z = Math.round(cz / 16) * 16 - this.extent / 2
        if (x === this.x && z === this.z && revision === this.revision) return false
        this.x = x
        this.z = z
        this.revision = revision
        this.data.fill(255)
        paint()
        return true
    }

    // A segment with round ends; pass the same point twice for a circular footprint.
    stroke([ax, az]: number[], [bx, bz]: number[], inner: number, outer: number, height: number) {
        const dx = bx - ax, dz = bz - az, lenSq = dx * dx + dz * dz || 1
        const px = this.size / this.extent
        const x0 = Math.max(0, Math.floor((Math.min(ax,bx) - outer - this.x) * px))
        const x1 = Math.min(this.size, Math.ceil((Math.max(ax,bx) + outer - this.x) * px))
        const z0 = Math.max(0, Math.floor((Math.min(az,bz) - outer - this.z) * px))
        const z1 = Math.min(this.size, Math.ceil((Math.max(az,bz) + outer - this.z) * px))
        for (let j = z0; j < z1; j++) for (let i = x0; i < x1; i++) {
            const x = this.x + (i + .5) / px - ax, z = this.z + (j + .5) / px - az
            const along = Math.max(0, Math.min(1, (dx*x + dz*z) / lenSq))
            const d = Math.hypot(x - along*dx, z - along*dz)
            const t = Math.max(0, Math.min(1, (d - inner) / (outer - inner)))
            const factor = height + (1-height)*t*t*(3-2*t)
            const index = j * this.size + i
            this.data[index] = Math.min(this.data[index], Math.round(factor * 255))
        }
    }
}
