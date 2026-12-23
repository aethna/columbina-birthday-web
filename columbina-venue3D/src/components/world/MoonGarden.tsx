/**
 * 月夜花园：开场左右上角的手绘自然花枝 + 近景花丛（人工星灯/吊绳只在显式请求时生成）。
 * 几何/实例全部在 gardenGeometry.ts 内合批，
 * 图集 garden-v3.png 异步载入，不阻塞开场；本文件只负责按画幅/阶段建立一次、在真正卸载时释放。
 * `?garden=0` 可做 A/B。
 */
import { useEffect, useState } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { QNUM } from '../../core/utils/query';
import { useGameStore2 } from '../../core/game/questStore';
import {
    applyGardenBark, buildMoonGarden, disposeMoonGarden, releaseGardenBarkTexture,
    releaseGardenColliders, retainGardenBarkTexture,
} from './gardenGeometry';
import { GARDEN_ATLAS_URL } from './petalCards';

const GARDEN_ON = QNUM('garden', 1)! > 0;

export function MoonGarden() {
    const width = useThree((s) => s.size.width);
    const height = useThree((s) => s.size.height);
    const fov = useThree((s) => (s.camera as THREE.PerspectiveCamera).fov);
    const aspect = width / Math.max(1, height);
    // 按 5% 的画幅粒度重建；普通窗口微调不重建几何。
    const bucket = aspect < 0.9 ? 'portrait' : aspect < 1.45 ? 'square' : 'wide';
    const aspectKey = `${bucket}:${Math.round(aspect * 20)}`;
    // 宴会(feast)与合影(done)时整组隐藏：开场树花（含自然树干碰撞）随实际显示一起停掉。
    // 不再按阶段重建几何/重拉图集，避免切宴瞬间卡一下；重开回到写信阶段直接重新显示。
    const hideGarden = useGameStore2((s) => s.phase === 'feast' || s.phase === 'done');
    const [garden, setGarden] = useState<THREE.Group | null>(null);
    useEffect(() => {
        if (!GARDEN_ON) return;
        let cancelled = false;
        let built: THREE.Group | null = null;
        let texture: THREE.Texture | null = null;
        let bark: THREE.Texture | null = null;
        setGarden(null);
        // 树皮与图集并行请求，不阻塞花园出场；晚到只替换树皮材质贴图，失败保持顶点色。
        retainGardenBarkTexture().then((loaded) => {
            if (cancelled) return;
            bark = loaded;
            if (built && loaded) applyGardenBark(built, loaded);
        });
        // 异步载入图集，不阻塞开场；延迟回调里若已卸载则立即释放。
        new THREE.TextureLoader().load(GARDEN_ATLAS_URL, (tex) => {
            if (cancelled) {
                tex.dispose();
                return;
            }
            texture = tex;
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = 4;
            try {
                const g = buildMoonGarden(aspect, fov, { texture: tex, bark });
                built = g;
                setGarden(g);
            } catch (err) {
                console.warn('[moon-garden] 构建失败，跳过布景：', err);
                tex.dispose();
                texture = null;
                return;
            }
            setGarden(built);
        }, undefined, () => {
            if (!cancelled) console.warn('[moon-garden] 图集加载失败，跳过布景：', GARDEN_ATLAS_URL);
        });
        return () => {
            cancelled = true;
            releaseGardenBarkTexture();
            const g = built;
            built = null;
            if (g) {
                // 碰撞立即注销：不能等下一拍 dispose 时还挡人。
                releaseGardenColliders(g);
                // 等一帧再释放：StrictMode 的「挂载→清理→再挂载」会先建好下一份并替换，
                // 真正卸载时才释放这一份，避免提前 dispose 仍在渲染的 buffer。
                window.setTimeout(() => disposeMoonGarden(g), 0);
            } else if (texture) {
                texture.dispose();
            }
        };
    }, [aspectKey, fov]);

    if (!garden) return null;
    return <primitive object={garden} visible={!hideGarden} />;
}
