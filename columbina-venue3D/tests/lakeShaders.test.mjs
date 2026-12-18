// 仅让 Three 的节点编译器生成 WGSL 文本，不创建 WebGPU 设备、不打开窗口。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';
import * as T from 'three/webgpu';
import { lights, Fn, positionWorld, vec3 } from 'three/tsl';

const src = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(name, ctx, next) {
        if (!ctx.parentURL?.startsWith(src) || !name.startsWith('.')) return next(name, ctx);
        const url = new URL(name, ctx.parentURL);
        if (!/\.\w+$/.test(url.pathname)) url.pathname += name === './LakeGround' ? '.tsx' : '.ts';
        url.search = new URL(ctx.parentURL).search;
        return next(url.href, ctx);
    },
    load(url, ctx, next) {
        if (!url.startsWith(src) || !new URL(url).pathname.endsWith('.tsx')) return next(url, ctx);
        const source = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
            compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
        }).outputText;
        return { format: 'module', source, shortCircuit: true };
    },
});

const renderer = new T.WebGPURenderer({ canvas: { width: 1, height: 1 } });
renderer.hasFeature = () => false;
function build(geometry, material, mesh = new T.Mesh(geometry, material), fogNode = null) {
    const builder = renderer.backend.createNodeBuilder(mesh, renderer);
    builder.camera = new T.PerspectiveCamera();
    builder.scene = new T.Scene();
    builder.fogNode = fogNode;
    builder.lightsNode = lights([new T.DirectionalLight()]);
    builder.context.material = material;
    builder.build();
    assert.match(builder.vertexShader, /@vertex/);
    assert.match(builder.fragmentShader, /@fragment/);
    return builder;
}

test('月湖材质三档生成 WGSL；单面朝上、无额外反射图、低档减少常驻纹理采样', async (t) => {
    t.mock.method(T.TextureLoader.prototype, 'load', () => new T.Texture());
    for (const [tier, samples] of [['low', 2], ['balanced', 4], ['high', 5]]) {
        const search = `?tier=${tier}`;
        globalThis.window = { location: { search } };
        const { selectProfile } = await import(`${src}core/quality.ts${search}`);
        selectProfile(tier, 'auto');
        const { buildMaterial, buildSurface } = await import(`${src}components/water/CraterWater.tsx${search}`);
        const geometry = buildSurface();
        assert.ok(geometry.attributes.normal.getY(0) > 0.99);
        const pos = geometry.attributes.position;
        let inner = Infinity;
        for (let i=0; i<pos.count; i++) inner = Math.min(inner, Math.hypot(pos.getX(i),pos.getZ(i)));
        assert.ok(inner >= 27.19, `${tier}: 水面的透明余量也不能铺到花海或船上 r=${inner}`);
        const material = buildMaterial();
        assert.ok(material.forceSinglePass);
        const { fragmentShader: wgsl } = build(geometry, material);
        assert.equal(wgsl.match(/\btextureSample\(/g)?.length, samples, tier);
        assert.equal(wgsl.match(/:\s*texture_2d</g)?.length, 1, tier);
    }
});

test('远岸补片在顶点阶段生成地形与底色，片元阶段只保留光照和裁剪', async () => {
    globalThis.window = { location: { search: '' } };
    const { distantGround } = await import(`${src}components/water/LakeGround.tsx`);
    const { mat } = distantGround();
    const b = build(new T.PlaneGeometry(144, 144), mat);
    assert.match(b.fragmentShader, /discard/);
    assert.equal(/mx_(perlin|cell)_noise/.test(b.fragmentShader), false, '远岸应只逐顶点采样地表噪声');
    assert.match(b.vertexShader, /mx_perlin_noise/);
});

test('高架远景补足 40m 以外并共用双线性山脊高度图，片元不调用地形噪声',async()=>{
    globalThis.window={location:{search:''}};
    const w=await import(`${src}core/shaders/worldHeight.ts`);
    assert.equal(w.rangeTexture?.image?.width,384);
    assert.equal(w.rangeTexture.magFilter,T.LinearFilter);
    assert.equal(w.rangeTexture.wrapS,T.RepeatWrapping);
    const {distantGround}=await import(`${src}components/water/LakeGround.tsx`);
    const {mat}=distantGround(true);
    const b=build(new T.PlaneGeometry(384,384),mat);
    assert.match(b.vertexShader,/textureSampleLevel/);
    assert.doesNotMatch(b.fragmentShader,/mx_(perlin|cell)_noise/);
});

test('近远山地片元共用滤波纹理，不再跨过地形交界后只剩顶点色',async()=>{
    globalThis.window={location:{search:''}};
    const {regionGroundColorNode,rockTile}=await import(`${src}core/shaders/worldHeight.ts`);
    const {distantGround}=await import(`${src}components/water/LakeGround.tsx`);
    const m=new T.MeshBasicNodeMaterial();
    m.colorNode=Fn(()=>regionGroundColorNode(positionWorld.xz,vec3(.2)))();
    const b=build(new T.PlaneGeometry(8,8),m);
    const far=build(new T.PlaneGeometry(384,384),distantGround(true).mat);
    const {uSunDir}=await import(`${src}core/shaders/uniforms.ts`);
    for(const builder of [b,far])assert.ok(['vertex','fragment'].some(stage=>builder.uniforms[stage].some(u=>u.node===uSunDir)),'近远地面必须共享日照场');
    // Standard materials also sample Three's BRDF LUT: compare the actual texture binding.
    const usesTile=builder=>['vertex','fragment'].some(stage=>builder.uniforms[stage].some(u=>u.value===rockTile));
    assert.equal(usesTile(b),true);
    for(const builder of [b,far]) {
        const tile=builder.uniforms.fragment.find(u=>u.value===rockTile);
        assert.ok(tile,'缺少片元纹理绑定');
        assert.ok(builder.fragmentShader.split('\n').filter(s=>s.includes('textureSample( '+tile.name+',')).length>=2,'山地高低频必须在同一纹理的不同尺度上采样');
    }
    const legacy=new T.MeshBasicNodeMaterial();
    legacy.colorNode=Fn(()=>regionGroundColorNode(positionWorld.xz,vec3(.2),true,null))();
    assert.equal(usesTile(build(new T.PlaneGeometry(),legacy)),false,'旧 PBR 调试组合不能再占贴图槽');
    const {buildProcAsset}=await import(`${src}core/forestProc.ts`);
    const [slab]=buildProcAsset('slab');
    const instance=new T.InstancedMesh(slab.geometry,slab.material,1);
    instance.setMatrixAt(0,new T.Matrix4().makeScale(.13,.13,.13).setPosition(-4,0,96));
    const path=build(slab.geometry,slab.material,instance);
    assert.ok(path.vertexShader.includes(' uv : vec2<f32>'),'石板侧壁须有连续的圆柱 UV');
    assert.equal(usesTile(path),true,'石板没有复用近景岩面纹理');
    const sample=path.fragmentShader.split('\n').find(s=>s.includes('textureSample( '+path.uniforms.fragment.find(u=>u.value===rockTile).name+','));
    assert.ok(sample?.includes('0.62'),`实例已换算成米，应每 0.62 米重复一次：${sample}`);
});

test('广域网格保留近岸步距，外圈覆盖远裁面；换格时两级顶点都落在相同世界网格',async()=>{
    globalThis.window={location:{search:''}};
    const {vistaGeometry}=await import(`${src}components/water/LakeGround.tsx`);
    const {VISTA_CLIP}=await import(`${src}core/world/visRadius.ts`);
    for(const low of [false,true]){
        const {geometry,step}=vistaGeometry(low),p=geometry.attributes.position;
        const xs=[...new Set(Array.from({length:p.count},(_,i)=>p.getX(i)))].sort((a,b)=>a-b);
        assert.ok(xs[0]<-VISTA_CLIP && xs.at(-1)>VISTA_CLIP);
        assert.ok(p.count<(low?32000:65000));
        for(let i=1;i<xs.length;i++){
            let dx=xs[i]-xs[i-1];assert.ok(dx>0 && step%dx===0);
            if(Math.abs(xs[i])<110)assert.equal(dx,low?3:2);
        }
        geometry.dispose();
    }
});

test('轻量与标准远景：相机沿两轴平移整圈，每个世界采样点仍在同一位置',async()=>{
    globalThis.window={location:{search:''}};
    const {vistaGeometry}=await import(`${src}components/water/LakeGround.tsx`);
    const {WORLD_SIZE,WORLD_DEPTH}=await import(`${src}core/worldWrap.ts`);
    for(const low of [true,false]){
        const {geometry,step,stepZ=step}=vistaGeometry(low),p=geometry.attributes.position;
        const snap=(x,s)=>Math.round(x/s)*s;
        for(const [x,z] of [[168,-96],[0,-6],[-147.125,159.8]])for(let i=0;i<p.count;i++){
            assert.equal(snap(x+WORLD_SIZE,step)+p.getX(i)-WORLD_SIZE,snap(x,step)+p.getX(i));
            assert.equal(snap(z+WORLD_DEPTH,stepZ)-p.getY(i)-WORLD_DEPTH,snap(z,stepZ)-p.getY(i));
        }
        const zs=[...new Set(Array.from({length:p.count},(_,i)=>-p.getY(i)))].sort((a,b)=>a-b);
        for(let j=1;j<zs.length;j++){
            const dz=zs[j]-zs[j-1];assert.equal(stepZ%dz,0);
            if(Math.abs(zs[j])<88)assert.ok(dz<=3);
        }
        assert.ok(zs.at(-1)>=448+stepZ/2);
        geometry.dispose();
    }
});

test('月区流入流出只换 5 个纹理绑定，原地形图和每个不同 UV 采样保持有效',async()=>{
    const {createMoonSlots}=await import(`${src}core/textures/moonSlots.ts`);
    const {texture,vec2}=await import('three/tsl');
    const slots=createMoonSlots();
    const nodes=[slots.dust.albedo,slots.dust.normal,slots.meteor.albedo,slots.meteor.normal,slots.floor];
    const idle=nodes.map(n=>n.value);
    assert.equal(new Set(idle).size,5,'不能让编译器将分离的纹理槽合并');
    const m=new T.MeshBasicNodeMaterial();
    const samples=nodes.map(n=>texture(n,vec2(.1,.2)));
    m.colorNode=samples.map(v=>v.rgb).reduce((a,b)=>a.add(b)).add(texture(nodes[0],vec2(.5,.2)).rgb);
    const b=build(new T.PlaneGeometry(),m);
    const uniforms=b.uniforms.fragment.filter(u=>idle.includes(u.value));
    assert.equal(uniforms.length,5);
    assert.equal(b.fragmentShader.match(/textureSample\(/g).length,6);
    const maps=idle.map(t=>t.clone());
    const old=slots.begin();
    old.close();const session=slots.begin();
    old.dust({albedo:maps[1],normal:maps[0]});assert.equal(slots.ready.value,0);
    session.dust({albedo:maps[0],normal:maps[1]});session.meteor({albedo:maps[2],normal:maps[3]});session.floor(maps[4]);
    assert.equal(slots.ready.value,1);
    for(let i=0;i<5;i++){ assert.equal(samples[i].value,maps[i]);assert.ok(uniforms.some(u=>u.value===maps[i])); }
    session.close();session.floor(maps[0]);
    assert.equal(slots.ready.value,0);
    assert.ok(nodes.every((n,i)=>n.value===idle[i]));slots.dispose();
});

test('真实线性雾的输入仍包含花床，不能让近盘丢掉蓝岸、退回亮色月壤',async()=>{
    globalThis.window={location:{search:''}};
    const {fog,rangeFogFactor,uniform}=await import('three/tsl');
    const {meadowOutputNode,solidTerrainMaterial}=await import(`${src}components/flower/meadowGround.ts`);
    const edge=new T.MeshStandardNodeMaterial();
    edge.fog=false;
    edge.outputNode=meadowOutputNode(new T.Texture());
    const mat=solidTerrainMaterial(edge);
    const layer=fog(vec3(.1234,.3141,.7182),rangeFogFactor(uniform(5),uniform(410)));
    const {fragmentShader:s}=build(new T.PlaneGeometry(),mat,undefined,layer);
    const color=s.slice(s.indexOf('@fragment'));
    assert.ok(color.includes('textureSample(') && color.includes('0.01229') && color.indexOf('0.01229')<color.lastIndexOf('0.1234'),color.slice(-1550));
});

test('满雾输出不能被未雾化的远处花床蓝盘覆盖',async()=>{
    globalThis.window={location:{search:''}};
    const {vec4}=await import('three/tsl');
    const {distantGround}=await import(`${src}components/water/LakeGround.tsx`);
    const b=build(new T.PlaneGeometry(144,144),distantGround(true).mat,undefined,vec4(.1234,.3141,.7182,1));
    const tail=b.fragmentShader.slice(b.fragmentShader.lastIndexOf('0.1234'));
    assert.ok(tail.includes('0.1234'));
    assert.ok(!tail.includes('0.01229'),tail);
});

test('月坑近远盘接缝两侧都保留花海底色，远盘不加载或采样花海贴图', async()=>{
    globalThis.window={location:{search:''}};
    const {distantGround}=await import(`${src}components/water/LakeGround.tsx`);
    const {meadowOutputNode}=await import(`${src}components/flower/meadowGround.ts`);
    const samples=(mat)=>{
        const b=build(new T.PlaneGeometry(144,144),mat);
        return b.fragmentShader.match(/\btextureSample\(/g)?.length ?? 0;
    };
    const search='?meadow=0';
    globalThis.window={location:{search}};
    const off=await import(`${src}components/water/LakeGround.tsx${search}`);
    for (const wide of [false,true]) {
        const {mat}=distantGround(wide);
        assert.ok(mat.outputNode, '远盘不能在 40m 处切回受光的蓝色湖底');
        const baseline = off.distantGround(wide).mat;
        assert.equal(baseline.outputNode,null);
        // MeshStandard 自带 BRDF 采样；以真实未启用花海的远盘作对照，不把它算作草地纹理。
        assert.equal(samples(mat),samples(baseline));
        const near = distantGround(wide).mat;
        near.outputNode = meadowOutputNode(new T.Texture());
        assert.equal(samples(near),samples(mat)+1);
    }
});
