// @ts-expect-error Three r182 ships these runtime entry points without declarations.
import {DataTexture, LinearFilter, RepeatWrapping, SRGBColorSpace, type Texture} from 'three/webgpu';
// @ts-expect-error See above.
import {texture, uniform} from 'three/tsl';

type Scan = {albedo:Texture; normal:Texture};
export const DUST_MEAN:[number,number,number]=[.4950,.4686,.4295];

/** Keep the graph stable across region boundaries. Each base node must start
 * with a DISTINCT texture: Three deduplicates bindings by texture UUID. */
export function createMoonSlots() {
    const reset: (()=>void)[]=[];
    const placeholders:Texture[]=[];
    function slot(rgb:number[], srgb:boolean, repeat=true) {
        const pixel=new DataTexture(new Uint8Array([...rgb,255]),1,1);
        // Nearest/nearest makes r182 bake textureLoad instead of the filtered sampler.
        pixel.minFilter=pixel.magFilter=LinearFilter;
        if(srgb) pixel.colorSpace=SRGBColorSpace;
        if(repeat) pixel.wrapS=pixel.wrapT=RepeatWrapping;
        pixel.needsUpdate=true;
        const node=texture(pixel);
        placeholders.push(pixel);
        reset.push(()=>{node.value=pixel});
        return node;
    }
    const scan=()=>({albedo:slot([126,119,110],true),normal:slot([128,128,255],false)});
    const dust={...scan(),mean:DUST_MEAN}, meteor=scan(), floor=slot([29,38,54],true,false);
    const ready=uniform(0);
    let generation=0;
    function clear(){ready.value=0; for(const resetSlot of reset) resetSlot()}
    function begin(){
        const id=++generation;
        clear();
        return {
            dust(m:Scan){if(id===generation){dust.albedo.value=m.albedo;dust.normal.value=m.normal;ready.value=1}},
            meteor(m:Scan){if(id===generation){meteor.albedo.value=m.albedo;meteor.normal.value=m.normal}},
            floor(t:Texture){if(id===generation) floor.value=t},
            close(){if(id===generation){generation++;clear()}},
        };
    }
    // The region loader, not this material, owns the shared full-size maps.
    return {dust,meteor,floor,ready,begin,dispose(){generation++;clear();for(const t of placeholders)t.dispose()}};
}
