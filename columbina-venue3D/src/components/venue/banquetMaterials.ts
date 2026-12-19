type BanquetWoodMaterial = {
    metalness: number;
    metalnessMap: unknown;
    roughness: number;
    roughnessMap: unknown;
    emissiveMap: unknown;
    emissive: {setRGB(r:number,g:number,b:number): unknown};
    emissiveIntensity: number;
    needsUpdate: boolean;
};

/** A GLTF packed ORM texture belongs to natural wood but must not make it glossy metal. */
export function normalizeBanquetWood(material: BanquetWoodMaterial): void {
    material.metalness = 0;
    material.metalnessMap = null;
    material.roughness = 0.86;
    material.roughnessMap = null;
    material.emissiveMap = null;
    material.emissive.setRGB(0, 0, 0);
    material.emissiveIntensity = 0;
    material.needsUpdate = true;
}
