/**
 * SeatedLod —— 宴会坐姿「中景材质 LOD」的运行时装配（Three r182 WebGPU / TSL）。
 *
 * 目的（P1）：party2 高画质 14 人距相机 7~12m、投影 160~380px 时，描边壳已裁，
 * 原 MMD 全材质管线仍约 765 draws。这里 **不改几何代理**，而是：
 *   · 仍用同一份完整原型几何（同一个 SkinnedMesh 的 position/normal/uv/
 *     skinIndex/skinWeight 等 BufferAttribute 全部共享，不重复上传）；
 *   · 共享同一个 Skeleton（原骨骼姿势 + 待机微动 + 相位复用后的坐姿都在原骨上）；
 *   · 只新建一份「按材质桶连续排列」的索引（索引归轻量网格所有，随它释放）；
 *   · 每个 bucket 一个低变体 MeshBasicNodeMaterial：保留 diffuse 贴图、alphaTest、
 *     transparent/AdditiveBlending、depthWrite、side、原 diffuse/ambient 推出的
 *     柔和冷暖色调；跳过描边壳、隐藏材质、全透明组；不跑 MMD 复杂材质节点。
 *   · 本轮美术重构：在原有冷/暖月光分层之上再叠「宴会蜂蜜暖烛反光（迎桌法线）+ 下部渐暗」，
 *     不改材质桶划分、draw 数、顶点属性共享、骨骼共享与预热流程；?feastlight=0 回退。
 *
 * 切换只改可见性：light 档隐藏原 MMD 网格、显示轻量网格；full 档反过来。
 * 原管线 prepareRender / 焦点近景恢复 / 远景 proxy / hidden 都不变。
 * 本模块不负责距离判定（见 seatTier.ts 的 resolveNpcSeatMaterialTier）。
 */
import * as THREE from 'three/webgpu';
import { dot, float, mix, normalWorld, smoothstep, texture, uv, vec3, vec4 } from 'three/tsl';
import {
    buildSeatLodIndex, planSeatMaterialLod, seatSoftTint,
    type NpcSeatMaterialTier, type SeatLodBucket, type SeatSourceMaterial,
} from './seatTier.ts';
import {
    buildFeastLightRgb, createFeastUniforms, FEAST_LIGHT_GAIN, readFeastLightEnabled, setFeastBase,
    type FeastUniforms,
} from '../columbina/feastLight.ts';

/** 宴会融景总闸（由 NpcCrowd 每帧按 sit 写入）：站姿阶段驻留材质不残留烛光/下部渐暗。 */
export { setFeastActive } from '../columbina/feastLight.ts';

const finiteOr = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/* 轻档柔和月光：固定世界方向（不引入灯/uniform/新贴图），normalWorld 点乘后
 * 在冷暗部(cool)与暖亮部(warm)之间平滑两段着色。亮部约原 0.78、暗部 0.52~0.60，
 * 把浅色头发从接近纯白压回来，同时保留贴图原色与透明通道（alphaTest 仍生效）。 */
const SEAT_MOON_DIR = [0.28, 0.78, 0.56] as const;
const SEAT_SHADE_COOL = [0.52, 0.56, 0.60] as const;
const SEAT_SHADE_WARM = [0.80, 0.785, 0.75] as const;

function readSourceMaterial(material: any, index: number): SeatSourceMaterial {
    const ud = material?.userData ?? {};
    const meta = ud.mmdMaterial ?? {};
    const refs = ud.mmdTslTextureReferences ?? {};
    const rawMap = material?.map ?? refs?.diffuseMap ?? null;
    const map = rawMap && rawMap.isTexture === true ? rawMap as object : null;
    return {
        index,
        visible: material?.visible !== false,
        outline: !!ud.mmdTslOutlineMaterial,
        colorWrite: material?.colorWrite !== false,
        map,
        transparent: material?.transparent === true,
        blending: finiteOr(material?.blending, THREE.NormalBlending),
        alphaTest: finiteOr(material?.alphaTest, 0),
        opacity: finiteOr(material?.opacity, 1),
        side: finiteOr(material?.side, THREE.FrontSide),
        depthWrite: material?.depthWrite !== false,
        depthTest: material?.depthTest !== false,
        forceSinglePass: material?.forceSinglePass === true,
        charLayer: finiteOr(ud.charLayer, 0),
        tint: seatSoftTint(meta.diffuse, meta.ambient),
    };
}

type FeastBucketOptions = {
    enabled: boolean;
    uniforms: FeastUniforms;
    tableX?: number;
    tableZ?: number;
};

function createBucketMaterial(bucket: SeatLodBucket, feast: FeastBucketOptions): THREE.MeshBasicNodeMaterial {
    const mat = new THREE.MeshBasicNodeMaterial();
    mat.name = `npc-seat-lod ${bucket.state.charLayer}`;
    if (bucket.map) mat.map = bucket.map as THREE.Texture;
    mat.color.setRGB(bucket.tint[0], bucket.tint[1], bucket.tint[2]);
    mat.alphaTest = bucket.state.alphaTest;
    mat.transparent = bucket.state.transparent;
    mat.opacity = bucket.state.opacity;
    mat.side = bucket.state.side as THREE.Side;
    mat.blending = bucket.state.blending as THREE.Blending;
    mat.depthWrite = bucket.state.depthWrite;
    mat.depthTest = bucket.state.depthTest;
    mat.forceSinglePass = bucket.state.forceSinglePass;
    mat.colorWrite = true;
    // 不参与灯光/阴影/色调映射：固定月光方向的两段冷/暖乘色足够柔和，且不引入灯。
    mat.toneMapped = false;
    mat.fog = false;
    mat.visible = true;
    mat.userData.charLayer = bucket.state.charLayer;
    mat.userData.npcSeatLodMaterial = { bucket: bucket.key, sources: bucket.sourceMaterials.slice() };
    const tint = vec3(bucket.tint[0], bucket.tint[1], bucket.tint[2]);
    const lit = dot(normalWorld, vec3(SEAT_MOON_DIR[0], SEAT_MOON_DIR[1], SEAT_MOON_DIR[2])).mul(0.5).add(0.5);
    const soft = smoothstep(float(0.18), float(0.82), lit);
    const shade = mix(
        vec3(SEAT_SHADE_COOL[0], SEAT_SHADE_COOL[1], SEAT_SHADE_COOL[2]),
        vec3(SEAT_SHADE_WARM[0], SEAT_SHADE_WARM[1], SEAT_SHADE_WARM[2]),
        soft,
    );
    // colorNode 会整个替换 color × map：贴图只采样一次，rgb 乘色调/月光分层，a 原样交回。
    // 无贴图材质同样走分层，不产出纯白大块。
    const sampled = bucket.map ? texture(bucket.map as THREE.Texture, uv()) : vec4(1, 1, 1, 1);
    const moonShaded = sampled.rgb.mul(tint).mul(shade);
    // 本轮：蜂蜜暖烛反光 + 下部渐暗。原有冷月光分层（shade）保留为基底，只叠增量。
    const feastRgb = feast.enabled
        ? buildFeastLightRgb(moonShaded, FEAST_LIGHT_GAIN.seat, feast.uniforms, { x: feast.tableX, z: feast.tableZ })
        : moonShaded;
    mat.colorNode = vec4(feastRgb, sampled.a);
    return mat;
}

export interface SeatLodRig {
    /** 轻量蒙皮网格（与 original 同父、同局部变换、同 Skeleton）。 */
    readonly mesh: THREE.SkinnedMesh;
    /** 原 MMD 全材质蒙皮网格。 */
    readonly original: THREE.SkinnedMesh;
    /** 轻量网格的 draw 数（= bucket 数）。 */
    readonly bucketCount: number;
    /** 原几何的 group 总数（未筛选前）。 */
    readonly sourceGroups: number;
    readonly bucketMaterials: THREE.MeshBasicNodeMaterial[];
    /** 宴会烛光的高度基准 uniform（每帧由 NpcCrowd 用 holder 脚底/身高更新）。 */
    readonly feastUniforms: FeastUniforms;
    /** 更新世界高度基准：脚底世界 y 与角色身高（米），用于下部渐暗。 */
    setFeastBase(baseY: number, height: number): void;
    tier: NpcSeatMaterialTier;
    /** 切换 full/light：只改两份网格的可见性并同步矩阵/图层。返回档位是否变化。 */
    setTier(tier: NpcSeatMaterialTier): boolean;
    /** 把原网格的局部变换 / 图层复制到轻量网格（原网格若被重新摆放也能跟上）。 */
    sync(): void;
    /** 移除轻量网格并释放它独占的索引几何与材质；绝不释放共享贴图/共享顶点属性/骨骼。 */
    dispose(): void;
}

export interface SeatLodOptions {
    /**
     * 释放轻量网格「独占的新索引属性」的 GPU 缓冲（由调用方用 renderer 的
     * Attributes 管理器注入）。不传时索引随几何对象交给 GC。
     * ⚠️ 绝不能在这里调用 geometry.dispose()：three r182 的 geometry dispose 会
     * 把该几何上所有（与原型网格共享的）BufferAttribute 的 GPU 缓冲一起删除，
     * 导致原 MMD 下一次渲染重新上传。
     */
    releaseIndex?: (attribute: THREE.BufferAttribute) => void;
    /** 宴会桌心（世界 x/z）——用于蜂蜜烛光方向；缺省走 feastLight 的 BANQUET_XZ 同值。 */
    feastTableX?: number;
    feastTableZ?: number;
}

/**
 * 为坐姿 full 档 NPC 建轻量蒙皮网格。返回 null 表示这份模型不适合做材质 LOD
 * （非 SkinnedMesh、缺蒙皮属性、或没有任何可用材质组）；构造异常向上抛，
 * 由调用方计数并回退原 MMD。
 */
export function createSeatLodRig(original: THREE.SkinnedMesh, options: SeatLodOptions = {}): SeatLodRig | null {
    if (!original || (original as any).isSkinnedMesh !== true) return null;
    const srcGeo = original.geometry as THREE.BufferGeometry | undefined;
    const skeleton = (original as any).skeleton as THREE.Skeleton | undefined;
    if (!srcGeo || !skeleton) return null;
    if (!srcGeo.getAttribute('position') || !srcGeo.getAttribute('skinIndex') || !srcGeo.getAttribute('skinWeight')) return null;

    const sourceMaterials = Array.isArray(original.material) ? original.material : [original.material];
    const sources = sourceMaterials.map((m, i) => readSourceMaterial(m, i));
    const srcGroups = srcGeo.groups ?? [];
    const plan = planSeatMaterialLod(srcGroups, sources);
    if (!plan.buckets.length || plan.totalCount <= 0) return null;

    // 轻量几何：顶点属性全部引用原 BufferAttribute（同一个对象 → 同一份 GPU 缓冲），
    // 只新建 bucket 连续的索引，索引与 groups 由轻量几何独有。
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(srcGeo.attributes)) {
        if (attribute) geometry.setAttribute(name, attribute as THREE.BufferAttribute);
    }
    const srcIndex = srcGeo.index;
    const posAttr = srcGeo.getAttribute('position');
    const built = buildSeatLodIndex(
        plan,
        (offset) => (srcIndex ? srcIndex.getX(offset) : offset),
        posAttr.count,
    );
    const indexAttribute = new THREE.BufferAttribute(built.index, 1);
    geometry.setIndex(indexAttribute);
    for (const g of built.groups) {
        geometry.addGroup(g.start, g.count, g.materialIndex ?? 0);
    }
    // 包围盒/球沿用原几何的只读结果（frustumCulled 与原网格一致）。
    if (srcGeo.boundingBox) geometry.boundingBox = srcGeo.boundingBox;
    if (srcGeo.boundingSphere) geometry.boundingSphere = srcGeo.boundingSphere;

    const feastUniforms = createFeastUniforms(0, 1.62);
    const feast: FeastBucketOptions = {
        enabled: readFeastLightEnabled(), uniforms: feastUniforms,
        tableX: options.feastTableX, tableZ: options.feastTableZ,
    };
    const bucketMaterials = plan.buckets.map((bucket) => createBucketMaterial(bucket, feast));
    let mesh: THREE.SkinnedMesh | null = null;
    try {
        const material = bucketMaterials.length === 1 ? bucketMaterials[0] : bucketMaterials;
        mesh = new THREE.SkinnedMesh(geometry, material);
        mesh.name = `${original.name || 'npc'} seat-lod`;
        mesh.bindMode = original.bindMode;
        // 共享同一个 Skeleton 对象：boneMatrices/boneTexture 只有一份，微动写一次两边都动。
        mesh.bind(skeleton, original.bindMatrix);
        mesh.frustumCulled = original.frustumCulled;
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.renderOrder = original.renderOrder;
        mesh.layers.mask = original.layers.mask;
        mesh.matrixAutoUpdate = false;
        mesh.position.copy(original.position);
        mesh.quaternion.copy(original.quaternion);
        mesh.scale.copy(original.scale);
        mesh.updateMatrix();
        mesh.visible = false;
        mesh.userData.npcSeatLod = {
            buckets: plan.buckets.length,
            groups: built.groups.length,
            sourceGroups: plan.sourceGroups,
            skippedGroups: plan.skippedGroups,
        };
        const parent = original.parent;
        if (!parent) throw new Error('NPC_SEAT_LOD_ORIGINAL_UNPARENTED');
        parent.add(mesh);
    } catch (error) {
        try { mesh?.removeFromParent(); } catch { /* ignore */ }
        try { geometry.dispose(); } catch { /* ignore */ }
        for (const m of bucketMaterials) { try { m.dispose(); } catch { /* ignore */ } }
        throw error;
    }

    const lightMesh = mesh;
    let disposed = false;
    let tier: NpcSeatMaterialTier = 'full';

    function sync(): void {
        if (disposed) return;
        lightMesh.position.copy(original.position);
        lightMesh.quaternion.copy(original.quaternion);
        lightMesh.scale.copy(original.scale);
        lightMesh.updateMatrix();
        lightMesh.matrixWorld.copy(original.matrixWorld);
        lightMesh.renderOrder = original.renderOrder;
        lightMesh.layers.mask = original.layers.mask;
        lightMesh.frustumCulled = original.frustumCulled;
    }

    function setTier(next: NpcSeatMaterialTier): boolean {
        if (disposed) return false;
        const want: NpcSeatMaterialTier = next === 'light' ? 'light' : 'full';
        const changed = want !== tier;
        tier = want;
        sync();
        const light = want === 'light';
        if (lightMesh.visible !== light) lightMesh.visible = light;
        // 原 MMD 网格在 light 档整棵隐藏（含它的 TSL 描边壳与影子代理子节点）。
        if (original.visible !== !light) original.visible = !light;
        return changed;
    }

    function dispose(): void {
        if (disposed) return;
        disposed = true;
        lightMesh.removeFromParent();
        lightMesh.visible = false;
        original.visible = true;
        // 先释放轻量材质（触发 renderer 移除轻量网格的 RenderObject / pipeline），
        // 再只释放索引；几何本身不 dispose（见 SeatLodOptions.releaseIndex 注释）。
        for (const m of bucketMaterials) {
            try { m.dispose(); } catch { /* ignore */ }
        }
        bucketMaterials.length = 0;
        try { options.releaseIndex?.(indexAttribute); } catch { /* ignore */ }
        try { geometry.setIndex(null); } catch { /* ignore */ }
    }

    sync();
    return {
        mesh: lightMesh,
        original,
        bucketCount: plan.buckets.length,
        sourceGroups: plan.sourceGroups,
        bucketMaterials,
        feastUniforms,
        setFeastBase: (baseY: number, height: number) => setFeastBase(feastUniforms, baseY, height),
        get tier() { return tier; },
        set tier(v: NpcSeatMaterialTier) { tier = v === 'light' ? 'light' : 'full'; },
        setTier,
        sync,
        dispose,
    };
}
