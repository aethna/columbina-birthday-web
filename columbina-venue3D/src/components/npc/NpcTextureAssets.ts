import * as THREE from 'three/webgpu';
import type { ThreeMmdTextureLoader } from '@yohawing/three-mmd-loader';

type TextureOptions = {
    maxSize: number;
    renderer: THREE.WebGPURenderer;
    assets: Readonly<Record<string, string>>;
    image: ThreeMmdTextureLoader;
    basis: () => { loadAsync(url: string): Promise<THREE.CompressedTexture> };
};

function hasRendererFeature(renderer: THREE.WebGPURenderer, name: string): boolean {
    // @types/three 0.182 incorrectly declares Renderer.hasFeature(): void; r182 source returns boolean.
    const hasFeature = renderer.hasFeature as unknown as ((feature: string) => boolean) | undefined;
    return hasFeature?.call(renderer, name) ?? false;
}

/** 拦截 MMD 已解析的 URL，不替换它的邻接路径、按材质类型的缓存或销毁边界。
 * 生成器只收纯不透明的 2K 主贴图；带透明度的图仍由 MMD 按材质 UV 判断。
 * 共享的 Basis worker 归 renderer 所有，故这里不再建 worker 池、Promise 缓存。 */
export function createNpcTextureLoader({ renderer, maxSize, assets, image, basis }: TextureOptions): ThreeMmdTextureLoader {
    if (maxSize !== 1024 && maxSize !== 2048) return image;
    if (!hasRendererFeature(renderer, 'texture-compression-bc') &&
        !hasRendererFeature(renderer, 'texture-compression-astc')) return image;

    async function compressed(src: string, texture: THREE.CompressedTexture) {
        const decoded = await basis().loadAsync(src);
        const mips = decoded.mipmaps;
        const start = maxSize === 1024 ? 1 : 0;
        if (!decoded.isCompressedTexture || mips?.length !== 12 ||
            (decoded.format !== THREE.RGBA_BPTC_Format && decoded.format !== THREE.RGBA_ASTC_4x4_Format) ||
            mips[start].width !== maxSize || mips[start].height !== maxSize) {
            decoded.dispose();
            throw new Error(`NPC 贴图缺少 ${maxSize} 级 mip: ${src}`);
        }
        // Texture.copy 浅拷贝 mip 数组，不复制像素，满足 MMD 的同步返回契约。
        texture.copy(decoded);
        // 低档直接从第二层开始上传，舍弃第一级的 ArrayBuffer，不保留两份纹理。
        if (start) {
            texture.mipmaps = mips.slice(start);
            texture.image = { width: maxSize, height: maxSize };
        }
        texture.name = src;
        texture.userData.mmdTextureAlphaMode = 'opaque';
        texture.userData.npcMeanAlpha = 255;
        // 仅本会话私有、不可变的主图：r182 已把所有 mip 写入同一台设备。
        // 切换站/坐复用 GPU 纹理；换设备须重建 loader，不能给旧纹理置 needsUpdate。
        texture.onUpdate = () => {
            if (!texture.source.dataReady) return;
            texture.mipmaps = [];
            texture.onUpdate = null;
        };
        return texture;
    }

    return {
        load(url, onLoad, onProgress, onError) {
            const original = () => image.load(url, onLoad, onProgress, onError);
            let src: string;
            try {
                const parsed = new URL(url, globalThis.location?.href ?? 'http://localhost/');
                src = assets[decodeURIComponent(parsed.pathname)];
            } catch { return original(); }
            if (!src) return original();
            // 失败时 MMD 回调接收普通 Texture，不能把原图写进压缩纹理。
            const pending = new THREE.CompressedTexture([], 0, 0);
            compressed(src, pending).then(onLoad, error => {
                console.warn('[npc] 转码失败，使用原图', src, error);
                try { original(); } catch (fallbackError) { onError?.(fallbackError); }
            });
            return pending;
        },
    };
}
