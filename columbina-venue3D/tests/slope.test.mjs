import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ThreeMmdLoader } from '@yohawing/three-mmd-loader';
import { Box3, Group, Vector3 } from 'three';
import * as slope from '../src/components/columbina/slope.ts';

test('terrain follows the two PlaneGeometry triangles rather than the analytic curve between vertices', () => {
    assert.equal(typeof slope.terrainTriangles, 'function');
    const ground = slope.terrainTriangles((x,z) => x*z, 1);
    assert.equal(ground(.2,.3), 0);
    assert.ok(Math.abs(ground(-.2,-.3)) < 1e-8);
    assert.ok(Math.abs(ground(.8,.7)-.5) < 1e-8);
});

const loader = new ThreeMmdLoader();
const model = await loader.loadModel(readFileSync(new URL('../public/columbina/少女.pmx', import.meta.url)));
const clip = await loader.loadAnimation(readFileSync(new URL('../public/columbina/g5/walk_loop.vmd', import.meta.url)));
const root = new Group(), mesh = model.mesh, bones = mesh.skeleton.bones;
const bounds = new Box3().setFromObject(model.root), scale = 1.62 / (bounds.max.y - bounds.min.y);
model.root.scale.setScalar(scale);
model.root.position.y = -bounds.min.y * scale;
root.add(model.root);
model.setAnimation(clip.animation);
const opts = { ik: false, morphOverrides: { indices: new Int32Array([0]), weights: new Float32Array([0]) } };
const bone = name => bones.find(b => b.userData.mmdBoneName === name);
const pose = (x,y,z,phase) => {
    root.position.set(x,y,z);
    model.update(phase*70/30,opts);
    root.updateMatrixWorld(true);
};

// Independently skin ALL ankle / toe vertices, not the solver's handful of support points.
const attrs = mesh.geometry.attributes, soles = ['左','右'].map(name => {
    const ids = ['足首D','足先EX'].map(s => bones.indexOf(bone(name+s)));
    const idsOut = [];
    for (let i=0;i<attrs.position.count;i++) {
        let weight = 0;
        for (let j=0;j<4;j++) if (ids.includes(attrs.skinIndex.getComponent(i,j))) weight += attrs.skinWeight.getComponent(i,j);
        if (weight > .2) idsOut.push(i);
    }
    assert.ok(idsOut.length > 5000);
    return idsOut;
});
function shoeGaps(ground) {
    root.updateMatrixWorld(true);
    const p = new Vector3();
    return soles.map(ids => {
        let gap = Infinity;
        for (const i of ids) {
            mesh.getVertexPosition(i,p).applyMatrix4(mesh.matrixWorld);
            gap = Math.min(gap,p.y-ground(p.x,p.z));
        }
        return gap;
    });
}

test('flat ground preserves the original full-body PMX/VMD pose', () => {
    assert.equal(typeof slope.bindSlopePose, 'function');
    const solve = slope.bindSlopePose(mesh, () => 4, 1.62);
    pose(0,4.1,0,.65);
    const original = bones.map(b => b.quaternion.toArray());
    assert.equal(solve(root, .8, 2, 1/60), null);
    assert.deepEqual(bones.map(b => b.quaternion.toArray()), original);
    assert.equal(root.position.y, 4.1);
});

for (const grade of [.65, -.65, 0]) test(`real G5 cycle: both shoes clear slope, alternate supports, then settle (${grade || 'cross slope'})`, () => {
    assert.equal(typeof slope.bindSlopePose, 'function');
    const ground = (x,z) => 4 + (grade ? grade*z : .5*x);
    const solve = slope.bindSlopePose(mesh,ground,1.62), sides = new Set();
    for (let i=0;i<180;i++) {
        const d = i / 30, h = ground(0,d);
        pose(0,h+.11,d,d/6);
        const result = solve(root,d/6,2,1/60);
        assert.ok(Math.abs(result.grade-grade)<1e-5);
        assert.equal(result.pitch,0,'坡向只改根高度，不附加躯干前倾');
        const gaps = shoeGaps(ground);
        // G5 intentionally has a floating exchange. Keep that arc; don't pull an
        // airborne pair of shoes down just to claim a planted foot on every frame.
        assert.ok(root.position.y>=h+.11,`frame ${i}: root pulled below authored gait`);
        assert.ok(Math.min(...gaps)>-.001 && Math.min(...gaps)<.56, `frame ${i}: ${gaps}`);
        if (Math.abs(gaps[0]-gaps[1])>.045) sides.add(gaps[0]<gaps[1]?1:-1);
    }
    assert.equal(sides.size,2);
    for(let i=0;i<20;i++) {
        pose(0,ground(0,2.4),2.4,.5);
        solve(root,2.4,0,1/60);
    }
    assert.ok(shoeGaps(ground).every(v=>v>=-.001 && v<.025));
});

test('turning around does not twist the thighs 180 degrees or reverse a knee', () => {
    const apply = slope.bindSlopePose(mesh,(_,z)=>4+.55*z,1.62);
    root.rotation.y = Math.PI;
    pose(0,4,0,.5);
    apply(root,.3,1.8,.1);
    for (const side of ['左','右']) {
        assert.ok(bone(side+'ひざD').rotation.x > 0, 'knee coil should remain forward in character space');
        assert.ok(Math.abs(bone(side+'足D').rotation.y) < .5);
    }
    root.rotation.y = 0;
});

test('hip does not drop and spring back every time the swinging leg goes past the support foot', () => {
    const apply = slope.bindSlopePose(mesh,(_,z)=>4+.65*z,1.62);
    const hip = bone('左足D'), p = new Vector3(), h=[];
    for (let i=0;i<54;i++) {
        const z = i/30;
        pose(0,4+.65*z,z,.2);
        apply(root,z,2,1/60);
        if(i>15) h.push(hip.getWorldPosition(p).y-(4+.65*z));
    }
    assert.ok(Math.max(...h)-Math.min(...h)<.12, `hip excursion: ${Math.max(...h)-Math.min(...h)}`);
});

test('summit: opposing gradients do not cancel foot placement on turning around', () => {
    const ground = (x,z) => 4-.24*Math.abs(z)-.10*Math.abs(x);
    const apply = slope.bindSlopePose(mesh, ground, 1.62);
    for (let i=0;i<=15;i++) {
        root.rotation.y = i * Math.PI / 15;
        pose(0,4.15,0,.25);
        apply(root,.6,1,1/60);
        const g = Math.min(...shoeGaps(ground));
        assert.ok(g>0 && g<.5 && root.position.y>=4.15, `turn frame ${i}: ${g}`);
    }
    root.rotation.y = 0;
});
