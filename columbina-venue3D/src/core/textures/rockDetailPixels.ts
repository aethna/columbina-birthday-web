/** Procedural fissure field packed into the existing periodic mineral atlas. */
const CELL_COUNT = 96;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (a: number, b: number, v: number) => {
    const t = clamp01((v - a) / (b - a));
    return t * t * (3 - 2 * t);
};
const wrap = (v: number, n: number) => ((v % n) + n) % n;

function hash(x: number, z: number, salt: number): number {
    let n = Math.imul(wrap(x, CELL_COUNT) + salt + 17, 0x45d9f3b);
    n ^= Math.imul(wrap(z, CELL_COUNT) + salt + 29, 0x119de1f3);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
    return ((n ^ (n >>> 16)) >>> 0) / 0xffffffff;
}

// A 96² jitter table means each atlas texel computes distances only;
// don't redo integer hashes for all nine neighboring Voronoi cells per pixel.
const jitterX = new Float32Array(CELL_COUNT * CELL_COUNT);
const jitterZ = new Float32Array(CELL_COUNT * CELL_COUNT);
const crackWidth = new Float32Array(CELL_COUNT * CELL_COUNT);
for (let z = 0; z < CELL_COUNT; z++) {
    for (let x = 0; x < CELL_COUNT; x++) {
        const i = z * CELL_COUNT + x;
        jitterX[i] = .22 + .56 * hash(x, z, 0);
        jitterZ[i] = .22 + .56 * hash(x, z, 1);
        crackWidth[i] = .28 + .10 * hash(x, z, 2);
    }
}

/** Alpha is a grayscale rock mask: dark, broad cell boundaries are fractured seams. */
export function rockDetailAlphaAt(x: number, z: number, worldSize: number, worldDepth = worldSize): number {
    // Keep 8 metre cells on both axes. Wrap neighbours as well as query points.
    const rows = Math.round(CELL_COUNT * worldDepth / worldSize);
    // Wrap in metres first: z=-384 and z=160 must both land on cell 20,
    // not 19.999999999999996 and 20.000000000000004 after normalizing.
    const px = wrap(x, worldSize) * CELL_COUNT / worldSize;
    const pz = wrap(z, worldDepth) * rows / worldDepth;
    const ix = Math.floor(px), iz = Math.floor(pz);
    let nearest = Infinity, second = Infinity;
    for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
            const cx = ix + dx, cz = iz + dz;
            const i = wrap(cz, rows) * CELL_COUNT + wrap(cx, CELL_COUNT);
            const jx = cx + jitterX[i];
            const jz = cz + jitterZ[i];
            const d = (px - jx) ** 2 + (pz - jz) ** 2;
            if (d < nearest) { second = nearest; nearest = d; }
            else if (d < second) second = d;
        }
    }
    const edge = Math.sqrt(second) - Math.sqrt(nearest);
    const width = crackWidth[wrap(iz, rows) * CELL_COUNT + wrap(ix, CELL_COUNT)];
    return Math.round(38 + 217 * smooth(.025, width, edge));
}

/** Modify only alpha, retaining the existing mineral atlas RGB bytes unchanged. */
export function fillRockDetailAlpha(data: Uint8Array, side: number, worldSize: number, worldDepth = worldSize): void {
    const rows = data.length / (4 * side);
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < side; x++) {
            // Match the world's atlas UV: world coordinate 0 addresses texel 0's center.
            const wx = x * worldSize / side;
            const wz = y * worldDepth / rows;
            data[(y * side + x) * 4 + 3] = rockDetailAlphaAt(wx, wz, worldSize, worldDepth);
        }
    }
}

// Eight metres is an integral divisor of the world period. Unlike the 2 m/texel
// atlas, this tile resolves centimetre-scale cracks, and can have its own mips.
export const ROCK_TILE_METRES = 8;
export function makeRockTile(): Uint8Array {
    const side=256, pixels=new Uint8Array(side*side);
    // A small periodic value field warps strata and breaks up straight cell edges.
    const random=new Float32Array(side*side);
    let seed=7823;
    for(let i=0;i<random.length;i++) {
        seed=(Math.imul(seed,1664525)+1013904223)>>>0;
        random[i]=seed/4294967296-.5;
    }
    function noise(x:number,y:number,period:number) {
        const ix=Math.floor(x), iy=Math.floor(y), mask=period-1;
        const a=ix&mask,b=(ix+1)&mask,c=(iy&mask)*side,d=((iy+1)&mask)*side;
        const u=smooth(0,1,x-ix),v=smooth(0,1,y-iy);
        return (random[c+a]*(1-u)+random[c+b]*u)*(1-v)+(random[d+a]*(1-u)+random[d+b]*u)*v;
    }
    for(let j=0;j<side;j++) for(let i=0;i<side;i++) {
        const x=i/side,y=j/side;
        const mass=noise(8*x,8*y,8),chip=noise(32*x,32*y,32),fine=noise(128*x,128*y,128);
        const bend=.45*mass+.14*chip+.045*fine;
        const u=6*x+2*y+bend,v=10*y-x+.46*noise(8*x+2,8*y,8)+.7*bend;
        const ix=Math.floor(u),iy=Math.floor(v);
        let first=4,second=4,plane=0;
        for(let b=iy-1;b<=iy+1;b++) for(let a=ix-1;a<=ix+1;a++) {
            // Wrap in the original tile basis: (6,-1) and (2,10) shift by one tile.
            const key=wrap(a+6*b,62);
            const dx=u-a-.5-random[key]*.83,dy=v-b-.5-random[key+64]*.83;
            const dist=dx*dx+dy*dy;
            if(dist<first) { second=first; first=dist; plane=random[key+128]; }
            else if(dist<second) second=dist;
        }
        const gap=Math.sqrt(second)-Math.sqrt(first);
        // Break up continuous outlines: exposed fissures alternate with worn, filled seams.
        const seam=(1-smooth(.005,.10,gap))*smooth(-.38,.15,chip+.45*mass);
        const lip=smooth(.03,.12,gap)*(1-smooth(.12,.22,gap));
        const bed=noise(16*x,64*y+4*bend,16);
        const shade=154+54*mass+42*chip+59*fine+50*bed+32*plane+40*random[j*side+i];
        pixels[j*side+i]=Math.round(Math.min(255,Math.max(12,shade-seam*104+lip*16)));
    }
    return pixels;
}
