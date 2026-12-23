import { Facets, Vector3, Color } from './sceneryMesh';
import { TILE } from '../../core/world/railway';

/**
 * Four station crests. The shared paving motif is a champagne-gold moon ring
 * with four diamond stars and blue-glass bars; only the crest and its accent
 * family change from station to station, so the waiting aprons read as one set.
 */
export type StationInlayTheme = Readonly<{
    label: string;
    accent: number;
    accentLight: number;
    accentDeep: number;
    jewel: number;
}>;

export const STATION_INLAYS: readonly StationInlayTheme[] = [
    { label: '蓝青霜月', accent: 0x2aa8dc, accentLight: 0x9feaff, accentDeep: 0x155f8c, jewel: 0xf1fbff },
    { label: '暖金残月', accent: 0xffb95c, accentLight: 0xffe3a8, accentDeep: 0xa25a22, jewel: 0xfff1c9 },
    { label: '冰蓝花瓣', accent: 0x7fd4ff, accentLight: 0xe6f8ff, accentDeep: 0x347fb0, jewel: 0xffffff },
    { label: '紫晶菱形', accent: 0xa97bff, accentLight: 0xdcc5ff, accentDeep: 0x4d2c96, jewel: 0xf0e4ff },
];

export type InlayPoint = (x: number, y: number, z: number) => Vector3;
export type InlayGround = (x: number, z: number, offset: number) => Vector3;

type V2 = readonly [number, number];
type P3 = readonly [number, number, number];

const TAU = Math.PI * 2;
/** Sit 6 mm above the local tile plane: clear of the stone at every viewing distance, without a visible lip. */
const PAVE_LIFT = 0.006;
const TILE_INSET = 0.004;
/** Bell centre in the station frame; matches stationBell()'s -7.65 / -4.7 offsets. */
const BELL_X = -7.65, BELL_Z = -4.7;
/** Crest sits on the open tiles east of the bell, clear of the lift tray footprint. */
const CREST_X = -5.75, CREST_Z = -4.7;

/** Shared palette: champagne gold ring/edging and blue-glass inlay bars. */
export const STATION_INLAY_SHARED = {
    gold: 0xf0cf8e, goldLight: 0xffe9b8, goldDeep: 0xc0914f,
    glass: 0x2f97d2, glassLight: 0x8fe6ff, glassDeep: 0x1a5c8f,
} as const;

const gold = new Color(STATION_INLAY_SHARED.gold);
const goldLight = new Color(STATION_INLAY_SHARED.goldLight);
const goldDeep = new Color(STATION_INLAY_SHARED.goldDeep);
const glass = new Color(STATION_INLAY_SHARED.glass);
const glassLight = new Color(STATION_INLAY_SHARED.glassLight);
const glassDeep = new Color(STATION_INLAY_SHARED.glassDeep);

const paints = STATION_INLAYS.map(theme => ({
    accent: new Color(theme.accent),
    accentLight: new Color(theme.accentLight),
    accentDeep: new Color(theme.accentDeep),
    jewel: new Color(theme.jewel),
}));

type Cell = {
    x0: number; x1: number; z0: number; z1: number;
    h00: number; h10: number; h11: number; h01: number;
};

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;
const clampInt = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v;
const at = (cx: number, cz: number, a: number, r: number): V2 => [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
const from = (cx: number, cz: number, ux: number, uz: number, vx: number, vz: number, s: number, t: number): V2 =>
    [cx + ux * s + vx * t, cz + uz * s + vz * t];

function signedArea(poly: readonly V2[]) {
    let sum = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i], b = poly[(i + 1) % poly.length];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    return sum * .5;
}

// The four tile-top corners are sampled exactly where station() builds them. A
// quad top is the fan (00,10,11) + (00,11,01), so sample that same broken plane.
function cellAt(ground: InlayGround, i: number, j: number): Cell {
    const x = TILE.x + TILE.width * i, z = TILE.z + TILE.length * j;
    const x0 = x + .012, x1 = x + .738, z0 = z + .012, z1 = z + .743;
    return {
        x0, x1, z0, z1,
        h00: ground(x0, z0, TILE.height).y,
        h10: ground(x1, z0, TILE.height).y,
        h11: ground(x1, z1, TILE.height).y,
        h01: ground(x0, z1, TILE.height).y,
    };
}

function surfaceY(cell: Cell, x: number, z: number) {
    const u = clamp01((x - cell.x0) / (cell.x1 - cell.x0));
    const v = clamp01((z - cell.z0) / (cell.z1 - cell.z0));
    return u >= v
        ? (1 - u) * cell.h00 + (u - v) * cell.h10 + v * cell.h11
        : (1 - v) * cell.h00 + u * cell.h11 + (v - u) * cell.h01;
}

function clean(poly: readonly V2[]) {
    const out: V2[] = [];
    for (const p of poly) {
        const q = out[out.length - 1];
        if (!q || Math.abs(p[0] - q[0]) > 1e-6 || Math.abs(p[1] - q[1]) > 1e-6) out.push(p);
    }
    if (out.length > 1) {
        const a = out[0], b = out[out.length - 1];
        if (Math.abs(a[0] - b[0]) <= 1e-6 && Math.abs(a[1] - b[1]) <= 1e-6) out.pop();
    }
    return out;
}

/** Sutherland–Hodgman against one tile, keeping every piece a convex polygon. */
function clipRect(poly: readonly V2[], x0: number, x1: number, z0: number, z1: number) {
    let p = poly.slice() as V2[];
    const sides: [(v: V2) => boolean, (a: V2, b: V2) => V2][] = [
        [v => v[0] >= x0, (a, b) => [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])]],
        [v => v[0] <= x1, (a, b) => [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])]],
        [v => v[1] >= z0, (a, b) => [a[0] + (b[0] - a[0]) * (z0 - a[1]) / (b[1] - a[1]), z0]],
        [v => v[1] <= z1, (a, b) => [a[0] + (b[0] - a[0]) * (z1 - a[1]) / (b[1] - a[1]), z1]],
    ];
    for (const [inside, cross] of sides) {
        const next: V2[] = [];
        for (let i = 0; i < p.length; i++) {
            const a = p[i], b = p[(i + 1) % p.length];
            const ia = inside(a), ib = inside(b);
            if (ia) next.push(a);
            if (ia !== ib) next.push(cross(a, b));
        }
        p = clean(next);
        if (p.length < 3) return [];
    }
    return p;
}

/**
 * Conform one convex patch to the real tile tops. The patch is cut at every
 * tile joint, so no triangle bridges a 24 mm gap or floats over a lower course.
 */
function pave(batch: Facets, ground: InlayGround, poly: readonly V2[], color: Color, lift = 0) {
    if (poly.length < 3) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of poly) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const i0 = clampInt(Math.floor((minX - TILE.x) / TILE.width), 0, TILE.cols - 1);
    const i1 = clampInt(Math.floor((maxX - TILE.x) / TILE.width), 0, TILE.cols - 1);
    const j0 = clampInt(Math.floor((minZ - TILE.z) / TILE.length), 0, TILE.rows - 1);
    const j1 = clampInt(Math.floor((maxZ - TILE.z) / TILE.length), 0, TILE.rows - 1);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const cell = cellAt(ground, i, j);
        const piece = clipRect(poly, cell.x0 + TILE_INSET, cell.x1 - TILE_INSET, cell.z0 + TILE_INSET, cell.z1 - TILE_INSET);
        if (piece.length < 3 || Math.abs(signedArea(piece)) < 2e-5) continue;
        const vertex = (p: V2) => {
            const w = ground(p[0], p[1], 0);
            w.y = surfaceY(cell, p[0], p[1]) + TILE.height + PAVE_LIFT + lift;
            return w;
        };
        for (let k = 1; k < piece.length - 1; k++) {
            let a = piece[0], b = piece[k], c = piece[k + 1];
            const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if (Math.abs(cross) < 2e-5) continue;
            if (cross > 0) [b, c] = [c, b];
            batch.tri(vertex(a), vertex(b), vertex(c), color);
        }
    }
}

/** One outward-facing façade triangle, with winding fixed from the local frame. */
function faceTri(batch: Facets, point: InlayPoint, tri: readonly [P3, P3, P3], color: Color, out: P3) {
    const [a, b, c] = tri;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const pa = point(a[0], a[1], a[2]), pb = point(b[0], b[1], b[2]), pc = point(c[0], c[1], c[2]);
    if (nx * out[0] + ny * out[1] + nz * out[2] < 0) batch.tri(pa, pc, pb, color);
    else batch.tri(pa, pb, pc, color);
}

// Lozenge carved just proud of a platform face. Two facets keep the hand-painted
// light/shadow split; the whole piece is only two triangles.
function westLozenge(batch: Facets, point: InlayPoint, z: number, halfZ: number, halfY: number, y: number, a: Color, b: Color) {
    const top: P3 = [westX(y + halfY) - .006, y + halfY, z], right: P3 = [westX(y) - .006, y, z + halfZ];
    const bottom: P3 = [westX(y - halfY) - .006, y - halfY, z], left: P3 = [westX(y) - .006, y, z - halfZ];
    faceTri(batch, point, [top, right, bottom], a, [-1, 0, 0]);
    faceTri(batch, point, [top, bottom, left], b, [-1, 0, 0]);
}
function endLozenge(batch: Facets, point: InlayPoint, north: boolean, x: number, halfX: number, halfY: number, y: number, a: Color, b: Color) {
    const face = (h: number) => north ? northZ(h) + .006 : southZ(h) - .006;
    const out: P3 = [0, 0, north ? 1 : -1];
    const top: P3 = [x, y + halfY, face(y + halfY)], right: P3 = [x + halfX, y, face(y)];
    const bottom: P3 = [x, y - halfY, face(y - halfY)], left: P3 = [x - halfX, y, face(y)];
    faceTri(batch, point, [top, right, bottom], a, out);
    faceTri(batch, point, [top, bottom, left], b, out);
}
function westBand(batch: Facets, point: InlayPoint, y0: number, y1: number, z0: number, z1: number, color: Color) {
    const x0 = westX(y0) - .005, x1 = westX(y1) - .005;
    faceTri(batch, point, [[x0, y0, z0], [x1, y1, z0], [x1, y1, z1]], color, [-1, 0, 0]);
    faceTri(batch, point, [[x0, y0, z0], [x1, y1, z1], [x0, y0, z1]], color, [-1, 0, 0]);
}

// The stone course between plinth and rim leans 5 cm over 26 cm. Every façade
// ornament follows that same plane, offset just 5–6 mm outward so it is an inlay
// on the stone rather than a plate hovering in front of it.
const westX = (y: number) => -6.6 + .05 * (1.83 - y) / .26;
const northZ = (y: number) => -3.2 - .05 * (1.83 - y) / .26;
const southZ = (y: number) => -10 + .05 * (1.83 - y) / .26;

function star(batch: Facets, ground: InlayGround, cx: number, cz: number, ux: number, uz: number, R: number, r: number, rayA: Color, rayB: Color, gem: Color, lift: number) {
    const vx = -uz, vz = ux;
    const p = (s: number, t: number): V2 => from(cx, cz, ux, uz, vx, vz, s, t);
    const o = p(0, 0), n = p(R, 0), e = p(0, R), s = p(-R, 0), w = p(0, -R);
    const ne = p(r, r), se = p(r, -r), sw = p(-r, -r), nw = p(-r, r);
    const rays: V2[][] = [[o, n, ne], [o, ne, e], [o, e, se], [o, se, s], [o, s, sw], [o, sw, w], [o, w, nw], [o, nw, n]];
    rays.forEach((tri, k) => pave(batch, ground, tri, k % 2 ? rayB : rayA, lift));
    const g = R * .2;
    pave(batch, ground, [p(g, 0), p(0, g), p(-g, 0), p(0, -g)], gem, lift + .002);
}

function cornerGems(batch: Facets, ground: InlayGround, cx: number, cz: number, radius: number, size: number, a: Color, b: Color) {
    for (let k = 0; k < 4; k++) {
        const ang = Math.PI / 4 + k * Math.PI / 2;
        const ux = Math.cos(ang), uz = Math.sin(ang), vx = -uz, vz = ux;
        const x = cx + ux * radius, z = cz + uz * radius;
        const p = (s: number, t: number): V2 => from(x, z, ux, uz, vx, vz, s, t);
        // four-facet gem: two triangles, split along the radial seam
        pave(batch, ground, [p(size, 0), p(0, size * .72), p(-size, 0), p(0, -size * .72)], k % 2 ? b : a, .002);
    }
}

function frostMoon(batch: Facets, ground: InlayGround, p: typeof paints[number]) {
    const disc: V2[] = Array.from({ length: 8 }, (_, k) => at(CREST_X, CREST_Z, TAU * k / 8, .3));
    for (let k = 0; k < 8; k++) {
        const c = k % 5 === 0 ? p.accentDeep : k % 3 === 0 ? p.jewel : k % 2 ? p.accentLight : p.accent;
        pave(batch, ground, [[CREST_X, CREST_Z], disc[k], disc[(k + 1) % 8]], c, .001);
    }
    const ux = 1, uz = 0;
    star(batch, ground, CREST_X, CREST_Z, ux, uz, .2, .06, goldLight, gold, p.jewel, .004);
}

function waningMoon(batch: Facets, ground: InlayGround, p: typeof paints[number]) {
    // Two circles cut a true crescent: the tips are their real intersections, so
    // both horns close to a point instead of ending as a blunt arc.
    const R = .34, r = .28, d = .12, n = 6;
    const xI = (R * R - r * r + d * d) / (2 * d), zI = Math.sqrt(R * R - xI * xI);
    const aOut = Math.atan2(zI, xI), aIn = Math.atan2(zI, xI - d);
    const outer = (k: number) => at(CREST_X, CREST_Z, aOut + (TAU - 2 * aOut) * k / n, R);
    const inner = (k: number) => at(CREST_X + d, CREST_Z, aIn + (TAU - 2 * aIn) * k / n, r);
    for (let k = 0; k < n; k++) {
        const c = k % 2 ? p.accentLight : k % 3 ? gold : p.accent;
        pave(batch, ground, [outer(k), outer(k + 1), inner(k + 1)], c, .001);
        pave(batch, ground, [outer(k), inner(k + 1), inner(k)], k % 2 ? goldLight : c, .001);
    }
    // jewel drop resting in the hollow of the waning crescent
    const ux = 1, uz = 0, vx = 0, vz = 1;
    const c = (s: number, t: number): V2 => from(CREST_X + .25, CREST_Z, ux, uz, vx, vz, s, t);
    pave(batch, ground, [c(.08, 0), c(0, .06), c(-.08, 0), c(0, -.06)], p.jewel, .003);
}

function petals(batch: Facets, ground: InlayGround, p: typeof paints[number]) {
    for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + k * TAU / 5;
        const ux = Math.cos(a), uz = Math.sin(a), vx = -uz, vz = ux;
        const base = .1, tip = .34;
        const petal: V2[] = [
            [CREST_X, CREST_Z],
            from(CREST_X, CREST_Z, ux, uz, vx, vz, base * Math.cos(.34), base * Math.sin(.34)),
            from(CREST_X, CREST_Z, ux, uz, vx, vz, tip, 0),
            from(CREST_X, CREST_Z, ux, uz, vx, vz, base * Math.cos(.34), -base * Math.sin(.34)),
        ];
        pave(batch, ground, petal, k % 5 === 3 ? p.accentDeep : k % 2 ? p.accentLight : k % 3 ? p.jewel : p.accent, .001);
        // gold stamen between petals
        const sa = a + TAU / 10;
        const sx = Math.cos(sa), sz = Math.sin(sa), tx = -sz, tz = sx;
        const dx = CREST_X + sx * .39, dz = CREST_Z + sz * .39;
        const q = (u: number, v: number): V2 => from(dx, dz, sx, sz, tx, tz, u, v);
        pave(batch, ground, [q(.045, 0), q(0, .03), q(-.045, 0), q(0, -.03)], k % 2 ? gold : goldLight, .002);
    }
    const q = (s: number, t: number): V2 => [CREST_X + s, CREST_Z + t];
    pave(batch, ground, [q(.075, 0), q(0, .075), q(-.075, 0), q(0, -.075)], goldLight, .003);
    pave(batch, ground, [q(0, .05), q(.055, .11), q(-.055, .11)], p.jewel, .005);
}

function crystalDiamond(batch: Facets, ground: InlayGround, p: typeof paints[number]) {
    const c = (x: number, z: number): V2 => [CREST_X + x, CREST_Z + z];
    const n = c(0, -.34), e = c(.38, 0), s = c(0, .30), w = c(-.38, 0), o = c(0, 0);
    const facets: [V2, V2, Color][] = [
        [n, e, p.accentLight], [e, s, p.accent], [s, w, p.accentDeep], [w, n, p.accentLight],
    ];
    for (const [a, b, color] of facets) pave(batch, ground, [o, a, b], color, .001);
    const ni = c(0, -.15), ei = c(.16, 0), si = c(0, .13), wi = c(-.16, 0);
    pave(batch, ground, [ni, ei, si], p.jewel, .003);
    pave(batch, ground, [ni, si, wi], p.accentLight, .003);
}

function addPaving(batch: Facets, ground: InlayGround, index: number) {
    const p = paints[index];
    // champagne moon ring around the call bell
    const seg = 16, r0 = .555, r1 = .715;
    for (let k = 0; k < seg; k++) {
        const a0 = TAU * k / seg, a1 = TAU * (k + 1) / seg;
        const c = k % 4 === 0 ? goldDeep : k % 2 ? goldLight : gold;
        pave(batch, ground, [at(BELL_X, BELL_Z, a0, r0), at(BELL_X, BELL_Z, a0, r1), at(BELL_X, BELL_Z, a1, r1), at(BELL_X, BELL_Z, a1, r0)], c, 0);
    }
    for (let d = 0; d < 4; d++) {
        // Diagonal glass bars sit between the four cardinal stars, so no bar
        // overlaps a star foot and there is nothing to z-fight at the joints.
        const a = Math.PI / 4 + TAU * d / 4, ux = Math.cos(a), uz = Math.sin(a), vx = -uz, vz = ux;
        const bar = (ra: number, rb: number, half: number, offset: number, color: Color) => pave(batch, ground, [
            from(BELL_X, BELL_Z, ux, uz, vx, vz, ra, offset - half),
            from(BELL_X, BELL_Z, ux, uz, vx, vz, rb, offset - half),
            from(BELL_X, BELL_Z, ux, uz, vx, vz, rb, offset + half),
            from(BELL_X, BELL_Z, ux, uz, vx, vz, ra, offset + half),
        ], color, .001);
        bar(.738, .865, .036, 0, d % 2 ? glassLight : glass);
        bar(.865, .95, .03, 0, d % 2 ? glassDeep : glassLight);
        bar(.738, .95, .008, -.048, gold);
        bar(.738, .95, .008, .048, goldLight);
        const sa = TAU * d / 4, sx = Math.cos(sa), sz = Math.sin(sa);
        star(batch, ground, BELL_X + sx * .96, BELL_Z + sz * .96, sx, sz, .18, .052, gold, goldLight, d % 2 ? p.jewel : p.accent, .001);
    }
    cornerGems(batch, ground, CREST_X, CREST_Z, .44, .07, goldLight, p.accent);
    if (index === 0) frostMoon(batch, ground, p);
    else if (index === 1) waningMoon(batch, ground, p);
    else if (index === 2) petals(batch, ground, p);
    else crystalDiamond(batch, ground, p);
}

function addFacade(batch: Facets, point: InlayPoint, index: number) {
    const p = paints[index];
    const cool = index === 1 ? glassLight : p.accentLight;
    // Rhythm along the waiting-side stone face: warm gold alternating with the
    // station's blue/theme accent, sitting under the existing narrow gold rim.
    for (let k = 0; k < 6; k++) {
        westLozenge(batch, point, -9.05 + k * 1.08, .15, .062, 1.7, k % 2 ? cool : goldLight, k % 2 ? p.accent : gold);
    }
    endLozenge(batch, point, true, -5.35, .21, .062, 1.7, goldLight, cool);
    endLozenge(batch, point, false, -5.35, .21, .062, 1.7, goldLight, p.accent);
    westBand(batch, point, 1.795, 1.817, -9.55, -3.65, index === 1 ? p.accentDeep : glassDeep);
    westBand(batch, point, 1.585, 1.607, -9.55, -3.65, gold);
}

/**
 * Add the station's waiting-apron inlay and façade rhythm into the existing
 * station batch. No new Mesh/Material is created; the geometry stays in the
 * same draw and the same material path as the surrounding stone.
 */
export function addStationInlay(batch: Facets, point: InlayPoint, ground: InlayGround, index: number) {
    const theme = Math.max(0, Math.min(STATION_INLAYS.length - 1, index));
    addPaving(batch, ground, theme);
    addFacade(batch, point, theme);
}
