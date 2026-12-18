// Wings of First Flight（用户提供，随便起个名），UV0 与原图导出见 build/flightMesh.py。
// 保留 Aurelia 的转向侧倾思路（ammosu, MIT，见 public/licenses/Aurelia-MIT.txt）。
// @ts-expect-error the installed WebGPU entry point has no declarations.
import * as T from 'three/webgpu';
import type { ThreeMmdModel } from '@yohawing/three-mmd-loader';
import type { Locomotion } from '../../core/world/locomotion';
import flight from '../../../build/flightMesh.json' with { type: 'json' };

type Bone = ThreeMmdModel['mesh']['skeleton']['bones'][number];
const rad = Math.PI / 180;

// 在本帧次级解算之后校正原 PMX 的两束后发（各有一条分叉）和披风七列。
// 不用骨骼显示名：载入后 Skirt_* 有重名。转角相对于角色，不能跟着前倾的上半身再转一遍。
function flightLayers(player: T.Group, bones: Bone[]) {
    const links = bones.flatMap(bone => {
        const name = bone.userData.mmdBoneName ?? bone.name;
        const match = /^(?:[左右](F2?|x|pj|qd)|(pf))_(\d+)_\d+$/.exec(name);
        if (!match || !bone.parent) return [];
        return [{bone, hair: match[1]?.startsWith('F'), fork: match[1] === 'F2', part: match[1] ?? 'pf',
            sleeve: match[1] === 'x' ? (name.startsWith('左') ? 1 : -1) : 0, level: Number(match[3])}];
    });
    const q = new T.Quaternion(), axis = new T.Vector3(1,0,0), roll = new T.Vector3(0,0,1);
    const inv = new T.Quaternion(), body = new T.Quaternion(), head = new T.Quaternion(), drag = new T.Quaternion();
    const sway = new T.Quaternion();
    const hairRoot = links.find(l=>l.hair && !l.fork && !l.level)?.bone.parent;
    const coatRoot = links.find(l=>l.part === 'pf' && !l.level)?.bone.parent;
    return (weight:number, pitch:number, time:number) => {
        if (!weight || !hairRoot || !coatRoot) return;
        player.getWorldQuaternion(inv);
        hairRoot.getWorldQuaternion(head).invert().multiply(inv);
        coatRoot.getWorldQuaternion(body).invert().multiply(inv);
        // 头发先越过翼扣，末端自然下垂；披风由肩往后拖，不让解算惯性把它翻上去。
        const hair = pitch + (15 + 1.6*Math.sin(time*4.2)) * rad;
        const coat = pitch - (28 + 1.4*Math.sin(time*4.2-.7)) * rad;
        // The old wind only pitched with the wing: almost invisible from behind.
        // Sweep across its plane, travelling from the roots down the loose ends.
        // Use one phase per material, not per column, to keep the panels together.
        const gust = time * 7.6;
        for (const {bone,hair:isHair,fork,level,sleeve,part} of links) {
            if (sleeve) {
                // 袖子继承手臂的开合；约束抬袖惯性，避免袖梢越过翼面。
                q.setFromAxisAngle(roll, sleeve * rad * (level ? 0 : -6 + 1.2*Math.sin(time*4.2)));
            } else if (part === 'qd' || part === 'pj') {
                // 腰带由裙后左右两列驱动，不能再吃一次沿途累积的裙摆转角。
                if (!level) {
                    const angle = (part === 'qd' ? 18 : 13) + 1.4*Math.sin(time*4.2-.9);
                    bone.parent!.getWorldQuaternion(q).invert().multiply(inv);
                    q.multiply(drag.setFromAxisAngle(axis, angle * rad));
                } else q.setFromAxisAngle(axis, .24 * rad * Math.sin(time*4.2 - level*.34));
            } else if (!level && !fork) {
                q.setFromAxisAngle(axis, isHair ? hair : coat).premultiply(isHair ? head : body);
            } else {
                // 分叉已继承主链第三节的角度。沿链延迟风相，不改变任何骨长。
                const angle = isHair ? (fork && !level ? -8 : level===3 && !fork ? -12 : level===7 ? -7 : 0)
                    : (level===4 ? -5 : 0);
                q.setFromAxisAngle(axis, (angle + .23*Math.sin(time*4.2 - level*.38)) * rad);
            }
            // Keep the clasp and the rigid sleeve shoulders fixed. Distal links
            // trail the same gust with a phase delay; never feed it back next frame.
            const depth = level + (fork ? 4 : 0);
            const free = depth - (isHair ? 3 : sleeve ? 2 : 1);
            if (free >= 0) {
                const lag = isHair ? 0 : sleeve ? .4 : part==='pf' ? .8 : part==='pj' ? .95 : 1.15;
                const amount = !free ? 3.5 : isHair ? .60 : .76;
                q.multiply(sway.setFromAxisAngle(roll,amount * rad * Math.sin(gust - lag - free * .22)));
            }
            bone.quaternion.slerp(q,weight);
            bone.updateMatrix();
        }
    };
}

export function createGlider(player: T.Group, bones: Bone[], height: number) {
    const strap = bones.find(b => (b.userData.mmdBoneName ?? b.name) === 'pf_0_3');
    const neck = bones.find(b => (b.userData.mmdBoneName ?? b.name) === '首');
    const scale = height / 1.62;
    const layers = flightLayers(player, bones);
    const geometry = new T.BufferGeometry();
    geometry.setAttribute('position', new T.Float32BufferAttribute(flight.position, 3));
    geometry.setAttribute('uv', new T.Float32BufferAttribute(flight.uv, 2));
    geometry.setIndex(flight.index);
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!; // computeBoundingBox 已对固定顶点集生成包围盒。
    const radius = Math.max(-box.min.x, box.max.x) + .22*Math.max(-box.min.y,box.max.y);
    const map = new T.TextureLoader().load('/rail/flight.png');
    map.colorSpace = T.SRGBColorSpace;
    const material = new T.MeshBasicNodeMaterial({ map, side: T.DoubleSide, alphaTest: 0.45 });
    // 从背心同时向左右揭开。原贴图保持原 UV，不写顶点、不在收放时缩放。
    const { uniform, positionGeometry } = T.TSL;
    const edge = uniform(0);
    material.maskNode = positionGeometry.x.abs().add(positionGeometry.y.abs().mul(.22)).lessThanEqual(edge);
    const root = new T.Mesh(geometry, material);
    root.name = 'WingsOfFirstFlight';
    root.visible = false;
    root.scale.setScalar(.93 * scale);
    player.add(root);

    let bank = 0, previous = player.rotation.y, time = 0, wind = 0, pitch = 0;
    function update(motion: Locomotion, dt: number, held = false) {
        const open = motion.glideWeight, yaw = player.rotation.y;
        const delta = Math.atan2(Math.sin(yaw - previous), Math.cos(yaw - previous));
        previous = yaw;
        // 长按越过最高点前先起风。触地时翼可立即隐藏，发梢/衣摆则延迟落回原解算。
        const rising = held && motion.mode === 'jump';
        const landing = motion.landingTime >= 0 || (motion.mode === 'fall' && motion.glideTime > 0);
        if (motion.teleport || (!open && !rising && !landing)) wind = pitch = 0;
        else if (open) wind = 1;
        else if (rising) wind = 1 - T.MathUtils.smoothstep(motion.vy,0,2.45);
        else wind = Math.max(0, wind - dt / .36);
        if (wind) {
            time += dt;
            const angle = (34 + 26 * T.MathUtils.smoothstep(open,0,1) + 1.25 * Math.sin(time * 3.1)) * rad;
            pitch = landing && !open ? T.MathUtils.damp(pitch, 0, 4, dt) : angle;
            layers(T.MathUtils.smoothstep(wind,0,1),pitch,time);
        }
        root.visible = !motion.teleport && open > .015 && !!map.image;
        if (!root.visible) {
            bank = 0;
            if (!wind) time = 0;
            return;
        }
        edge.value = radius * T.MathUtils.smoothstep(open, 0, 1);
        const target = dt ? -T.MathUtils.clamp(delta / dt * .052, -.083, .083) : 0;
        bank = T.MathUtils.damp(bank, target, 8, dt);
        root.rotation.set(pitch, 0, bank, 'ZXY');
        if (strap) {
            player.worldToLocal(strap.getWorldPosition(root.position));
            root.position.y += .014 * scale;
            root.position.z -= .016 * scale;
        } else {
            if (neck) player.worldToLocal(neck.getWorldPosition(root.position));
            else root.position.set(0, 1.30 * scale, 0);
            root.position.y -= .045 * scale;
            root.position.z -= .12 * scale;
        }
    }
    function dispose() {
        root.removeFromParent();
        geometry.dispose();
        material.dispose();
        map.dispose();
    }
    return { root, update, dispose };
}
