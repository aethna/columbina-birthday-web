// @ts-ignore 本项目默认未映射 three/webgpu 的声明；附带 @types/three 时此行有类型。
import * as T from 'three/webgpu';
import type { ThreeMmdModel } from '@yohawing/three-mmd-loader';
import type { Locomotion } from '../../core/world/locomotion';

type Bone = ThreeMmdModel['mesh']['skeleton']['bones'][number];
type GroundHeight = (x: number, z: number) => number;

// G5 实模：鞋底低点在 walk 第 32/67 帧（70 帧循环）、dash 第 30/63 帧（65 帧循环）。
// 提前约 1 帧亮起，靠近低点时达到峰值。不能以鞋底 Y=0 判定：飘步本身有离地量。
const STEP_PHASE = 0.445;
const RISE = 0.075, LIFE = 0.46;

/** 光圈挂在世界而非角色上；只在落脚时读一次双脚、地高与坡向。 */
export function createFootLight(scene: T.Scene, bones: Bone[], height: number, ground: GroundHeight) {
    const find = (name: string) => bones.find(b => (b.userData.mmdBoneName ?? b.name) === name);
    const toe = (side: string) => find(side + '足先EX') ?? find(side + 'つま先')
        ?? find(side + '足首D') ?? find(side + '足首');
    const left = toe('左'), right = toe('右');
    const a = new T.Vector3(), b = new T.Vector3();
    const normal = new T.Vector3(), front = new T.Vector3(0, 0, 1);
    const size = height / 1.62;

    // 用户原图为不透明黑底，主环中心 (1072, 488)，长短轴约 1008:336。
    // 用 UV 还原俯视圆形，再由实际相机投影一次；黑色加算为零，不残留矩形底板。
    const map = new T.TextureLoader().load('/rail/foot-light.png');
    map.colorSpace = T.SRGBColorSpace;
    map.repeat.set(1800 / 2144, 600 / 1088);
    map.offset.set(172 / 2144, 300 / 1088);
    const geometry = new T.PlaneGeometry(1, 1);
    const material = new T.MeshBasicNodeMaterial({
        map, transparent: true, opacity: 0, depthWrite: false, fog: false, blending: T.AdditiveBlending,
    });
    material.color.setScalar(2.5);
    const root = new T.Mesh(geometry, material);
    root.name = 'FootLight';
    root.renderOrder = 3; // 涉水时在半透明湖面之后合成；仍由深度测试挡住前景。
    root.visible = false;
    scene.add(root);

    let age = LIFE, previous = NaN, airborne = false;

    function stamp(s: Locomotion, support?: 1 | -1) {
        if (!left || !right) return;
        left.getWorldPosition(a);
        right.getWorldPosition(b);
        const { x, z } = (support ? support === 1 : a.y < b.y) ? a : b;
        const y = ground(x, z);
        if (s.mode === 'wade' && s.waterY > y) {
            root.position.set(x, s.waterY + 0.015, z);
            normal.set(0, 1, 0);
        } else {
            const r = size * 0.3;
            root.position.set(x, y + 0.065 * size, z);
            normal.set(ground(x - r, z) - ground(x + r, z), 2 * r,
                ground(x, z - r) - ground(x, z + r)).normalize();
        }
        root.quaternion.setFromUnitVectors(front, normal);
        s.footprint.x = x;
        s.footprint.z = z;
        age = 0;
    }

    /** cycles 为实际 VMD 时间 / 单循环时长；即使播放头回绕也只响应向前跨越。 */
    function update(s: Locomotion, dt: number, cycles: number, moving: number, blocked: boolean, support?: 1 | -1) {
        if (blocked || s.teleport || s.pendingTeleport || s.mode === 'swim') {
            airborne = false;
            previous = NaN;
            age = LIFE;
            s.footprint.strength = 0;
            root.visible = false;
            return;
        }
        if (dt <= 0) return;
        // 左右脚相隔半圈，直接比较相邻两帧在单步中的位置。禁止用「前相位 + 取模后增量」
        // 回算当前相位，否则浮点舍入可能吞掉恰好落在边沿的那帧。
        const phase = (cycles - (support ? 0 : STEP_PHASE) + 1) % 0.5;
        const step = previous - phase > 0.25 && moving > 0.05 && s.canInteract;
        // 落地优先，过滤滑翔收腿期间紧随其后的步态边沿，不要求按着方向键。
        if (s.contact && (airborne || (step && age >= 0.24))) stamp(s, airborne ? undefined : support);
        airborne = !s.contact;
        previous = phase;

        age += dt;
        root.visible = age < LIFE && !!map.image;
        // 只在落点短暂压低草尖，保留深度遮挡。脚抬起后草和光圈都留在原位。
        s.footprint.strength = root.visible ? T.MathUtils.smoothstep(age, 0, .055)
            * (1 - T.MathUtils.smoothstep(age, .21, LIFE)) : 0;
        if (!root.visible) return;
        material.opacity = T.MathUtils.smoothstep(age, 0, RISE) * (1 - T.MathUtils.smoothstep(age, RISE, LIFE));
        const expansion = 1 - (1 - age / LIFE) ** 2;
        root.scale.setScalar(size * (0.74 + 1.05 * expansion));
    }

    function dispose() {
        root.removeFromParent();
        geometry.dispose();
        material.dispose();
        map.dispose();
    }

    return { root, update, dispose };
}
