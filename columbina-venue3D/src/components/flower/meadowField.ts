import * as THREE from 'three/webgpu';
import { attribute, cameraPosition, length, modelWorldMatrix, smoothstep, uv, vec3, vec4 } from 'three/tsl';
import { CRATERS, nearestRegionCenter } from '../../core/worldRegions';
import { FLOWER_STEP, flowersInTile } from '../../core/world/wildflowers';
import type { Tier } from '../../core/quality';
import { meadowLod, planMeadow, type Plant } from './meadow';

type Kind = 'flower' | 'grass' | 'flowerFar' | 'grassFar';
type Model = {position:number[]; color:number[]; index:number[]};
type Asset = Record<Kind, Model> & {license:string};
const c = CRATERS[0];

// 仅共享原始数组。各区的 GPU 资源必须独立，月坑卸载不能释放南坡正在用的网格。
let source:Promise<Asset>|undefined;
async function loadAsset():Promise<Asset> {
    const url='/rail/meadow.json';
    let response=await fetch(url).catch((error:unknown)=>{
        if(!(error instanceof TypeError))throw error;
        return null;
    });
    // 南坡常驻，错过首次加载不会靠离区重挂恢复。暂时离线或服务端异常补一次即可。
    if(!response || response.status>=500 || response.status===408){
        await new Promise(resolve=>setTimeout(resolve,350));
        response=await fetch(url);
    }
    if(!response.ok)throw new Error(`月夜花海 ${response.status}`);
    return response.json();
}
export function meadowAsset():Promise<Asset> {
    return source ??= loadAsset().catch(error=>{source=undefined;throw error});
}

function petalMaterial() {
    const mat=new THREE.MeshBasicNodeMaterial({vertexColors:true,side:THREE.DoubleSide});
    // 线性烘焙值曾接近白光。先收红、绿高光，保留花瓣的蓝色层次，不动全景曝光。
    mat.color.setRGB(.12,.29,.49);
    return mat;
}

function geometry(data: Model) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(data.position,3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(data.color,3));
    geo.setIndex(data.index);
    return geo;
}

function flowerGeometry(data:Model) {
    const geo=geometry(data), colors=geo.getAttribute('color');
    // V4 的花心小圆盘两档都烘成同一暗色。单独托起到花瓣内圈，避免降光后留下黑洞。
    // 只改本地浮点副本，不改源素材、草或公用缓存。外缘向青色过渡，花尖保留深浅。
    for(let i=0;i<colors.count;i++) {
        const [r,g,b]=data.color.slice(3*i,3*i+3);
        if(r===.142961 && g===.243044 && b===.491667) colors.setXYZ(i,.92,1.37,1.81);
        else if(data.position[3*i+1]>.218) colors.setY(i,g+.22*Math.max(0,b-1.15*g));
    }
    return geo;
}

// 原场景的合成器在花心铺一层雾光。只用一批屏幕朝向的实例，深度测试挡住船背面的光，
// 低档不依赖全屏 bloom；不把灯光洒到角色和其它区域。用 Mesh 让区域卸载同时释放几何和材质。
function glowMesh(plants: Plant[]) {
    const centers = new THREE.InstancedBufferAttribute(new Float32Array(plants.length * 4),4);
    const head = new THREE.Vector3();
    const up = new THREE.Vector3(0,1,0);
    plants.forEach((p,i) => {
        // 原花瓣集合原点 (0.0091,0.0307,0.2224)，换成 Y-up 后随整株转动。
        head.set(.0091,.228,-.0307).applyAxisAngle(up,p.yaw).multiplyScalar(p.scale);
        centers.setXYZW(i,p.x+head.x,p.y+head.y,p.z+head.z,p.scale);
    });
    const plane = new THREE.PlaneGeometry(), geo = new THREE.InstancedBufferGeometry();
    geo.setIndex(plane.index);
    for (const key of ['position','normal','uv']) geo.setAttribute(key,plane.getAttribute(key));
    geo.instanceCount = plants.length;
    geo.setAttribute('bloomCenter',centers);
    const mat = new THREE.SpriteNodeMaterial({ transparent:true, depthWrite:false, blending:THREE.AdditiveBlending });
    const headNode = attribute('bloomCenter','vec4');
    const world = modelWorldMatrix.mul(vec4(headNode.xyz,1)).xyz;
    const d = length(world.sub(cameraPosition));
    mat.positionNode = headNode.xyz;
    mat.scaleNode = headNode.w.mul(.4).mul(smoothstep(.1,.55,d)).mul(smoothstep(16,36,d).oneMinus());
    mat.colorNode = vec3(.009,.040,.115);
    mat.opacityNode = length(uv().sub(.5)).mul(2).oneMinus().max(0).pow(3);
    const mesh = new THREE.Mesh(geo,mat);
    mesh.name = 'glow';
    mesh.frustumCulled = false;
    return mesh;
}

export function buildField(data: Asset, tier: Tier, seed: number) {
    const geometries = {
        flower: flowerGeometry(data.flower), flowerFar: flowerGeometry(data.flowerFar),
        grass: geometry(data.grass), grassFar: geometry(data.grassFar),
    };
    // 原材质为纯发光，不作为反照率再乘一次场景灯。草仍用原值。
    const petals=petalMaterial();
    const blades=new THREE.MeshBasicNodeMaterial({vertexColors:true, side:THREE.DoubleSide});
    const root = new THREE.Group();
    root.name = '月夜花海场景V4 · 白枝Siraeda';
    root.userData = {tier, seed, license:data.license};
    const transform = new THREE.Object3D();
    // r182 emits the instanceMatrix capacity as a literal WGSL array length.
    // Keep one layout per species across tiles; draw only the actual plants.
    const patches = planMeadow(tier,seed);
    const capacity = {
        flower: Math.max(0,...patches.map(p=>p.flowers.length)),
        grass: Math.max(0,...patches.map(p=>p.grass.length)),
    };
    function batch(plants: Plant[], high: THREE.Group, low: THREE.Group, kind: 'flower'|'grass') {
        if (!plants.length) return;
        const farKind = `${kind}Far` as const;
        const mat=kind==='flower' ? petals : blades;
        const near = new THREE.InstancedMesh(geometries[kind], mat, capacity[kind]);
        near.count = plants.length;
        const far = new THREE.InstancedMesh(geometries[farKind], mat, plants.length);
        near.name = kind;
        far.name = farKind;
        for (let i=0; i<plants.length; i++) {
            const p=plants[i];
            transform.position.set(p.x,p.y,p.z);
            transform.rotation.y=p.yaw;
            transform.scale.setScalar(p.scale);
            transform.updateMatrix();
            near.setMatrixAt(i,transform.matrix);
        }
        // 同一块两档同生共死，只共享静态矩阵，不在 WebGPU 绘制时替换几何或重传实例。
        far.instanceMatrix = near.instanceMatrix;
        high.add(near);
        low.add(far);
    }
    for (const p of patches) {
        const tile = new THREE.Group(), high = new THREE.Group(), low = new THREE.Group();
        tile.userData.center = {x:p.x, z:p.z};
        batch(p.flowers,high,low,'flower');
        batch(p.grass,high,low,'grass');
        tile.add(high,low);
        root.add(tile);
    }
    if (patches.length) root.add(glowMesh(patches.flatMap(p=>p.flowers)));
    return root;
}

export function updateField(root: THREE.Group, camX:number, camZ:number, visibility:number) {
    nearestRegionCenter(camX,camZ,c.x,c.z,root.position);
    const x=camX-root.position.x, z=camZ-root.position.z;
    for (const tile of root.children) {
        if (tile.name==='glow') {
            tile.visible = Math.hypot(x,z) < c.r + Math.min(36,visibility);
            continue;
        }
        const lod=meadowLod(tile.userData.center, x, z, root.userData.tier, visibility);
        tile.visible=lod!=='hidden';
        tile.children[0].visible=lod==='near';
        tile.children[1].visible=lod==='far';
    }
}

// 南坡以两批实例绘制。近远只换花模，不改根位，远处不额外叠花心光片。
export function buildSlope(data:Asset,tier:Tier,generate=flowersInTile) {
    const root=new THREE.Group(), mat=petalMaterial(), t=new THREE.Object3D();
    const [near,far]={low:[8,40],balanced:[12,52],high:[16,64]}[tier];
    const cache=new Map<string,Plant[]>();
    function batch(model:Model,r:number,name:string) {
        // 每个 .4m 格至多一株。整格都落在扩一个对角线的圆内，即使花带铺满也不会越界。
        const max=Math.ceil(Math.PI*(r/FLOWER_STEP+Math.SQRT2)**2);
        const mesh=new THREE.InstancedMesh(flowerGeometry(model),mat,max);
        mesh.name=`南坡·月夜花海·${name}`;
        mesh.visible=false;
        mesh.count=0;
        root.add(mesh);
        return mesh;
    }
    const close=batch(data.flower,near,'近'), distant=batch(data.flowerFar,far,'远');
    let lastX=Infinity,lastZ=Infinity;
    const pending:[number,number][]=[];
    function update(camX:number,camZ:number) {
        const x=Math.round(camX/2)*2,z=Math.round(camZ/2)*2;
        if(x===lastX&&z===lastZ){
            // 只在不更新实例矩阵的帧预热一块，避免同帧生成整列。
            const next=pending.pop();
            if(next)cache.set(next.join('/'),generate(...next));
            return;
        }
        lastX=x;lastZ=z;
        close.count=distant.count=0;
        pending.length=0;
        const live=new Set<string>();
        const left=Math.floor((x-far)/32),right=Math.floor((x+far)/32);
        const top=Math.floor((z-far)/32),bottom=Math.floor((z+far)/32);
        for(let i=left-1;i<=right+1;i++){
            for(let j=top-1;j<=bottom+1;j++){
                const key=`${i}/${j}`;
                live.add(key);
                let tile=cache.get(key);
                // 边界保留一圈已生成的块，只预取 8m 内将进入视野的块，不扩大绘制范围。
                if(i<left||i>right||j<top||j>bottom){
                    if(!tile && Math.max(Math.abs(i*32+16-x),Math.abs(j*32+16-z))<=far+16+8)pending.push([i,j]);
                    continue;
                }
                if(!tile)cache.set(key,tile=generate(i,j));
                for(const p of tile){
                    const d2=(p.x-x)**2+(p.z-z)**2;
                    if(d2>far*far)continue;
                    const m=d2<near*near?close:distant;
                    t.position.set(p.x,p.y-.025,p.z);
                    t.rotation.y=p.yaw;t.scale.set(p.scale*1.16,p.scale,p.scale*1.16);t.updateMatrix();
                    m.setMatrixAt(m.count++,t.matrix);
                }
            }
        }
        for(const key of cache.keys())if(!live.has(key))cache.delete(key);
        for(const m of [close,distant]){
            m.visible=m.count>0;
            if(!m.visible)continue;
            m.instanceMatrix.clearUpdateRanges();
            m.instanceMatrix.addUpdateRange(0,m.count*16);
            m.instanceMatrix.needsUpdate=true;
            m.computeBoundingSphere();
        }
    }
    root.userData={license:data.license,update};
    return root;
}
