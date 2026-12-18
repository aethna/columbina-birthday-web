// @ts-ignore The workspace installs the runtime without @types/three (as for footLight.ts).
import { MathUtils, Quaternion, Vector3, type Bone, type Object3D, type SkinnedMesh } from 'three';

type Height = (x: number, z: number) => number;
type Side = 1 | -1;

/** Terrain.tsx displaces the vertices, not the fragments. PlaneGeometry's diagonal is b–d,
 *  even at negative world coordinates. Cache the nearby vertices for both soles. */
export function terrainTriangles(height: Height, cell: number, offset = 0): Height {
    const cache = new Map<number, number>();
    function vertex(i: number, j: number) {
        const key = i * 1048576 + j;
        let h = cache.get(key);
        if (h === undefined) {
            if (cache.size >= 128) cache.clear();
            h = height(i * cell + offset, j * cell + offset);
            cache.set(key, h);
        }
        return h;
    }
    return (x, z) => {
        const u = (x - offset) / cell, v = (z - offset) / cell;
        const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j;
        const east = vertex(i + 1, j), south = vertex(i, j + 1);
        return a + b <= 1
            ? (1 - a - b) * vertex(i, j) + a * east + b * south
            : (a + b - 1) * vertex(i + 1, j + 1) + (1 - b) * east + (1 - a) * south;
    };
}

/** The actual mesh is driven by the PMX D chain, not the similarly named IK controls.
 *  Solve in world metres after VMD + stance, leaving the original channels intact on flat ground. */
export function bindSlopePose(mesh: SkinnedMesh, ground: Height, height: number) {
    const find = (n: string) => mesh.skeleton.bones.find((b: Bone) => (b.userData.mmdBoneName ?? b.name) === n);
    const scale = height / 1.62;
    const up = new Vector3(0, 1, 0), forward = new Vector3(), normal = new Vector3();
    const a = new Vector3(), b = new Vector3(), q = new Quaternion(), parent = new Quaternion();
    const legs = ([1, -1] as const).map(side => {
        const name = side === 1 ? '左' : '右';
        const thigh = find(name+'足D'), knee = find(name+'ひざD'), ankle = find(name+'足首D');
        if (!thigh || !knee || !ankle) return null;
        return { thigh, knee, ankle, side, hip: new Vector3(), target: new Vector3(), foot: new Quaternion(),
            upper: 0, lower: 0, bend: new Vector3(), direction: new Vector3() };
    });
    const gradient = (x: number, z: number, r: number) => normal.set(
        ground(x-r,z)-ground(x+r,z), 2*r, ground(x,z-r)-ground(x,z+r),
    ).normalize();
    const toLocal = (bone: Bone, rotation: Quaternion, blend: number) => {
        bone.parent!.getWorldQuaternion(parent);
        bone.quaternion.slerp(parent.invert().multiply(rotation), blend);
        bone.updateMatrix();
    };
    // Original PMX walk (including the D chain) is the only walking animation.
    // Sample the shoes in their actual pose; on a slope only root Y may change.
    const support = (ankle: Bone) => {
        ankle.getWorldPosition(b);
        ankle.getWorldQuaternion(q);
        let gap = Infinity;
        for (const point of sole) {
            a.copy(point).multiplyScalar(scale).applyQuaternion(q).add(b);
            gap = Math.min(gap, a.y-ground(a.x,a.z));
        }
        return gap;
    };
    return (root: Object3D, cycle: number, speed: number, _dt: number, standing = speed > .05 ? 0 : 1) => {
        const { x, z } = root.position;
        const left = legs[0], right = legs[1];
        if (!left || !right) return null;
        // At a crest the signed derivative may vanish even though either foot is on a slope.
        // Use one-sided relief for activation, the signed central gradient for posture only.
        const radius = .38 * scale, center = ground(x,z);
        const relief = Math.max(Math.abs(ground(x-radius,z)-center), Math.abs(ground(x+radius,z)-center),
            Math.abs(ground(x,z-radius)-center), Math.abs(ground(x,z+radius)-center)) / radius;
        const n = gradient(x, z, radius);
        const blend = MathUtils.smoothstep(relief, .02, .08);
        if (!blend) return null;
        forward.set(Math.sin(root.rotation.y), 0, Math.cos(root.rotation.y));
        const grade = -n.dot(forward) / n.y;
        const stand = MathUtils.smoothstep(standing,0,1);
        const originalY = root.position.y;
        if (!stand) {
            const l = support(left.ankle), r = support(right.ankle);
            const side: Side = l <= r ? 1 : -1;
            // A float-step may lift both shoes. Only lift the root if a shoe or a
            // bent knee would penetrate; never force the lower foot to land early.
            let shift = Math.max(0,.009*scale-Math.min(l,r));
            for (const leg of legs) {
                if (!leg) continue;
                leg.knee.getWorldPosition(a);
                shift = Math.max(shift,ground(a.x,a.z)+.065*scale-a.y);
            }
            root.position.y += shift;
            return { grade, pitch:0, blend, side, cycle, shift, stand };
        }
        // At rest two feet must reach different heights, so retain the stand-only IK.
        const cross = Math.abs((n.x * forward.z - n.z * forward.x) / n.y);
        const hipLevel = center + (.878 - .072 * cross) * scale;
        let shift = Infinity;
        for (const leg of legs) {
            if (!leg) continue;
            const { hip, thigh, knee, ankle, target, side, foot } = leg;
            thigh.getWorldPosition(hip);
            leg.upper = hip.distanceTo(knee.getWorldPosition(a));
            leg.lower = a.distanceTo(ankle.getWorldPosition(b));
            const across = side * .072 * scale;
            target.set(x + forward.z*across, 0, z - forward.x*across);
            // Align the sole, not the torso. Use a local normal at each ankle (also handles traverses).
            foot.setFromUnitVectors(up, gradient(target.x, target.z, .10 * scale)).multiply(root.quaternion);
            // Measured ankle-relative support points on 少女.pmx: heel, ball, toe and both sides.
            let floor = -Infinity;
            for (const point of sole) {
                a.copy(point).multiplyScalar(scale).applyQuaternion(foot);
                floor = Math.max(floor, ground(target.x + a.x, target.z + a.z) - a.y);
            }
            target.y = floor + .008 * scale;
            const reach = (leg.upper + leg.lower) * .994;
            const horizontal = (hip.x-target.x)**2 + (hip.z-target.z)**2;
            shift = Math.min(shift, Math.min(hipLevel, target.y + Math.sqrt(Math.max(0, reach*reach-horizontal))) - hip.y);
        }
        shift -= .016 * scale;
        const weight = blend * stand;
        root.position.y += shift * weight;
        for (const leg of legs) {
            if (!leg) continue;
            const { hip, thigh, knee, ankle, upper, lower, direction, bend, target, foot } = leg;
            hip.y += shift;
            direction.subVectors(target, hip);
            const length = Math.max(.001,direction.length());
            direction.divideScalar(length);
            const run = (upper*upper + length*length - lower*lower) / (2*length);
            const rise = Math.sqrt(Math.max(0, upper*upper - run*run));
            // Pole points forward: the knee cannot invert even near extension.
            bend.copy(forward).addScaledVector(direction,-direction.dot(forward)).normalize();
            bend.multiplyScalar(rise).addScaledVector(direction,run).add(hip);
            // Preserve yaw around the leg axis: a direction alone cannot encode axial twist.
            q.setFromUnitVectors(a.copy(knee.position).normalize().applyQuaternion(root.quaternion), b.subVectors(bend,hip).normalize()).multiply(root.quaternion);
            toLocal(thigh,q,weight);
            q.setFromUnitVectors(a.copy(ankle.position).normalize().applyQuaternion(root.quaternion), b.subVectors(target,bend).normalize()).multiply(root.quaternion);
            toLocal(knee,q,weight);
            toLocal(ankle,foot,weight);
            thigh.updateWorldMatrix(true,true);
        }
        const side: Side = cycle % 1 < .5 ? 1 : -1;
        if (stand < 1) root.position.y += Math.max(0,.008*scale-Math.min(support(left.ankle),support(right.ankle)));
        return { grade, pitch:0, blend, side, cycle, shift: root.position.y-originalY, stand };
    };
}

const sole = [new Vector3(0,-.104,-.025), new Vector3(0,-.099,.123), new Vector3(0,-.093,.133),
    new Vector3(-.032,-.098,.082), new Vector3(.032,-.098,.082),
    new Vector3(-.042,-.097,.10), new Vector3(.042,-.097,.10),
    new Vector3(-.007,-.103,-.027), new Vector3(.007,-.103,-.027),
    new Vector3(-.026,-.096,.119), new Vector3(.026,-.096,.119)];
