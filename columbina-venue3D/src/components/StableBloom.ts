// @ts-expect-error the installed WebGPU entry point has no declarations.
import { QuadMesh, RendererUtils, Vector2, type NodeMaterial, type RenderTarget, type WebGPURenderer } from 'three/webgpu';
// @ts-expect-error the installed TSL entry point has no declarations.
import { nodeObject } from 'three/tsl';
// @ts-expect-error three/addons is shipped without types for this node.
import BloomNode from 'three/addons/tsl/display/BloomNode.js';

type BlurMaterial = NodeMaterial & {
    colorTexture: { value: RenderTarget['texture'] };
    direction: { value: Vector2 };
    invSize: { value: Vector2 };
};

class StableBloomNode extends BloomNode {
    declare _nMips: number;
    declare _renderTargetBright: RenderTarget;
    declare _renderTargetsHorizontal: RenderTarget[];
    declare _renderTargetsVertical: RenderTarget[];
    declare _separableBlurMaterials: BlurMaterial[];
    declare _highPassFilterMaterial: NodeMaterial;
    declare _compositeMaterial: NodeMaterial;
    declare setSize: (width: number, height: number) => void;

    private readonly quad = new QuadMesh();
    private readonly size = new Vector2();
    private readonly lastSize = new Vector2(-1, -1);
    private readonly verticalMaterials: NodeMaterial[] = [];
    private savedState?: ReturnType<typeof RendererUtils.resetRendererState>;

    private readonly scale: number;
    constructor(input: any, scale: number) {
        super(input);
        this.scale = scale;
    }

    _getSeparableBlurMaterial(builder: any, kernelRadius: number) {
        const horizontal = super._getSeparableBlurMaterial(builder, kernelRadius) as BlurMaterial;
        const i = this._separableBlurMaterials.length;
        if (i >= this._nMips) return horizontal;

        // Keep the r182 kernels and shader. Each direction has a fixed input texture.
        const vertical = super._getSeparableBlurMaterial(builder, kernelRadius) as BlurMaterial;
        horizontal.colorTexture.value = (i === 0 ? this._renderTargetBright : this._renderTargetsVertical[i - 1]).texture;
        horizontal.direction.value.set(1, 0);
        vertical.colorTexture.value = this._renderTargetsHorizontal[i].texture;
        vertical.direction.value.set(0, 1);
        vertical.invSize.value = horizontal.invSize.value;
        this.verticalMaterials.push(vertical);
        return horizontal;
    }

    updateBefore({ renderer }: { renderer: WebGPURenderer }) {
        this.savedState = RendererUtils.resetRendererState(renderer, this.savedState);
        try {
            renderer.getDrawingBufferSize(this.size);
            if (!this.size.equals(this.lastSize)) {
                this.setSize(Math.max(32, Math.round(this.size.x * this.scale)), Math.max(32, Math.round(this.size.y * this.scale)));
                this.lastSize.copy(this.size);
            }
            this.draw(renderer, this._renderTargetBright, this._highPassFilterMaterial);
            for (let i = 0; i < this._nMips; i++) {
                this.draw(renderer, this._renderTargetsHorizontal[i], this._separableBlurMaterials[i]);
                this.draw(renderer, this._renderTargetsVertical[i], this.verticalMaterials[i]);
            }
            this.draw(renderer, this._renderTargetsHorizontal[0], this._compositeMaterial);
        } finally {
            RendererUtils.restoreRendererState(renderer, this.savedState);
        }
    }

    private draw(renderer: WebGPURenderer, target: RenderTarget, material: NodeMaterial) {
        renderer.setRenderTarget(target);
        this.quad.material = material;
        this.quad.render(renderer);
    }

    dispose() {
        for (const material of this.verticalMaterials) material.dispose();
        super.dispose();
    }
}

export const stableBloom = (input: any, scale: number) => nodeObject(new StableBloomNode(nodeObject(input), scale));
