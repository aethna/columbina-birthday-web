import { useFrame } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { Fn, attribute, dot, float, floor, fract, mix, positionWorld, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl';
import { qualityProfile } from '../../core/quality';
import { QNUM } from '../../core/utils/query';
import { buildSlope, meadowAsset } from '../flower/meadowField';
import { useLocalAsset } from './stream';

/**
 * 野花点色：只改花瓣着色，不改布点/密度/几何/测绘范围。
 * 以世界坐标按 ~3 m 一格确定性分簇，在蓝紫与淡金白之间选择：
 * 多数簇保持蓝紫，少数成片淡金白点睛；花瓣原有明暗仍由顶点色给出。
 * 同组近/远网格共享一份材质，只改一次。
 */
export function paintWildflowerClumps<T extends THREE.Object3D>(root: T): T {
    root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!(mesh as unknown as { isInstancedMesh?: boolean }).isInstancedMesh) return;
        if (/grass/i.test(mesh.name)) return; // 月坑花海的草层保持原色
        const mat = mesh.material as THREE.MeshBasicNodeMaterial;
        if (!mat || mat.userData.wildTint) return;
        mat.userData.wildTint = true;
        mat.vertexColors = false; // colorNode 自己乘一次顶点色，避免 NodeMaterial 再乘一遍
        const vc = attribute('color', 'vec3');
        const luma = dot(vc, vec3(0.2126, 0.7152, 0.0722));
        mat.colorNode = Fn(() => {
            const cell = floor(positionWorld.xz.div(vec2(3.1, 3.1)));
            const pick = fract(sin(dot(cell, vec2(12.9898, 78.233))).mul(43758.5453));
            const gold = smoothstep(float(0.66), float(0.90), pick);
            const blueViolet = vec3(0.34, 0.20, 0.80).mul(luma.mul(0.85).add(0.01));
            const paleGold = vec3(1.0, 0.88, 0.66).mul(luma.mul(0.55).add(0.02));
            return vec4(mix(blueViolet, paleGold, gold), float(1.0));
        })();
        mat.needsUpdate = true;
    });
    return root;
}

async function loadSlope(): Promise<THREE.Group | null> {
    if (QNUM('flower', 1) <= 0) return null;
    return paintWildflowerClumps(buildSlope(await meadowAsset(), qualityProfile.tier));
}

export function Wildflowers() {
    const field=useLocalAsset(loadSlope);
    useFrame(({camera})=>field?.userData.update(camera.position.x,camera.position.z));
    return field ? <primitive object={field}/> : null;
}
