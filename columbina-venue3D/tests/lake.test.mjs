import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// 项目用 Vite 的无后缀 import。仅给项目源文件补后缀，把不同 URL 的模块快照隔离。
const src = new URL('../src/', import.meta.url).href;
registerHooks({
    resolve(name, ctx, next) {
        if (!ctx.parentURL?.startsWith(src) || !name.startsWith('.')) return next(name, ctx);
        const url = new URL(name, ctx.parentURL);
        if (!/\.\w+$/.test(url.pathname)) url.pathname += '.ts';
        url.search = new URL(ctx.parentURL).search;
        return next(url.href, ctx);
    },
});

async function load(search) {
    globalThis.window = { location: { search } };
    const core = (path) => import(`${src}core/${path}.ts${search}`);
    const wr = await core('worldRegions');
    const water = await core('world/waterState');
    return { wr, water, core };
}

const { wr, water, core } = await load('');
const { pointXZ1, polar } = await core('game/layout');
const { collectForest } = await core('forest');
const { bakeHeights, paintRows, MAP_WIDTH, MAP_HEIGHT, toMapPx } = await core('worldMapBake');
const { WORLD_SIZE, WORLD_DEPTH } = await core('worldWrap');
const { x: cx, z: cz } = wr.CRATERS[0];
const at = (r, a = 0) => polar(a, r, cx, cz);
const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);

test('月湖保留飞船干岛和四个任务点的膝下浅水，深水实际到 2~3 m', () => {
    for (const r of [0, 15, 22, 24, 25, 61, 70]) {
        assert.equal(water.pondDepthAt(...at(r)), 0, `r=${r}`);
        assert.equal(water.inPond(...at(r)), false);
    }
    for (const name of ['lamp', 'spring', 'fish', 'water']) {
        const p = pointXZ1(name);
        close(water.pondRadiusAt(...p), 29);
        close(water.pondDepthAt(...p), 0.30);
    }
    close(water.POND_R_OUT, 60);
    for (const r of [41, 45, 49]) {
        const p = at(r);
        const depth = water.pondDepthAt(...p);
        assert.ok(depth >= 2 && depth <= 3, `r=${r}: ${depth}m`);
        close(wr.worldHeightCPU(...p) + depth, water.waterYAt(...p));
        close(water.pondDepthAt(p[0] + WORLD_SIZE, p[1] - WORLD_DEPTH), depth);
    }
});

test('沿灯所在方向能全程涉水过湖，内外岸和深浅过渡没有跳阶', () => {
    for (const a of [0, 20, 110, 200, 290]) {
        let last = wr.worldHeightCPU(...at(25.5, a));
        for (let r = 25.6; r < 61; r += 0.1) {
            const p = at(r, a);
            const h = wr.worldHeightCPU(...p);
            assert.ok(Math.abs(h - last) < 0.07, `a=${a}, r=${r}, step=${h - last}`);
            last = h;
            if (a === 20) assert.ok(water.pondDepthAt(...p) <= 0.42, `r=${r}`);
            if (r <= wr.POND_R_IN) assert.equal(water.pondDepthAt(...p), 0, `干岸 r=${r}`);
            if (r > wr.POND_R_IN + .5 && r < 59.5) assert.ok(water.pondDepthAt(...p) > 0, `r=${r}`);
        }
    }
});

test('湿区和岸边不出森林道具、月岩，外部林地仍能出件', () => {
    for (const r of [29, 40, 50, 59, 61]) {
        assert.equal(wr.forestWeight(...at(r)), 0, `r=${r}`);
        assert.ok(wr.craterRockClear(...at(r)), `r=${r}`);
    }
    let outside = 0;
    collectForest(...at(59), 137, ({ x, z }) => {
        assert.ok(water.pondRadiusAt(x, z) > 62, `(${x}, ${z})`);
        outside++;
    });
    assert.ok(outside > 0);
});

test('整图原点与 UI 一致，月湖深浅、浅滩和中心岛分别着色', () => {
    const img = { data: new Uint8ClampedArray(4 * MAP_WIDTH * MAP_HEIGHT) };
    paintRows(bakeHeights(), img, 0, MAP_HEIGHT);
    function color([x, z]) {
        const k = (Math.floor(toMapPx(z,'z')) * MAP_WIDTH + Math.floor(toMapPx(x,'x'))) * 4;
        return img.data.slice(k, k + 3);
    }
    const deep = color(at(45));
    assert.ok(deep[2] > deep[0] + 50, `深水 ${deep}`);
    for (const p of [pointXZ1('spring'), at(45, 20)]) {
        const shallow = color(p);
        assert.ok(shallow[1] > deep[1] + 35 && shallow[2] > shallow[0] + 50, `浅滩 ${shallow}`);
    }
    const center = color([cx, cz]);
    assert.ok(Math.abs(center[2] - center[0]) < 30, `干岛 ${center}`);
});

test('大地图与小地图的区域文字都覆盖月湖深水及其环面副本，不扩大月壤着色范围', async () => {
    const old = await load('?lake=0');
    for (const r of [45, 59]) {
        const [x, z] = at(r);
        assert.equal(wr.dominantRegion(x, z), 'moon');
        assert.equal(wr.dominantRegion(x - WORLD_SIZE, z + WORLD_DEPTH), 'moon');
        assert.equal(wr.regionMask(x, z), 0);
        assert.equal(old.wr.dominantRegion(x, z), 'venue');
    }
    assert.equal(wr.dominantRegion(0, 0), 'venue');
    assert.equal(wr.dominantRegion(...at(61)), 'venue');
});

test('小地图水层保留透明干岛、浅滩方向、深水与关水开关', async () => {
    const { paintLakeOverlay } = await core('worldMapBake');
    const side = 2 * wr.POND_R_OUT;
    const data = new Uint8ClampedArray(4 * side * side);
    paintLakeOverlay(data, side);
    const pixel = ([x, z]) => {
        const i = Math.floor(x - cx + side / 2), j = Math.floor(z - cz + side / 2);
        return data.slice(4 * (j * side + i), 4 * (j * side + i + 1));
    };
    assert.equal(pixel(at(22))[3], 0);
    assert.equal(pixel(at(26))[3], 0, '内岸干地不该在小地图涂成海面');
    assert.equal(pixel(at(29))[3], 255);
    assert.equal(pixel(at(71, 45))[3], 0);
    const deep = pixel(at(45));
    assert.equal(deep[3], 255);
    assert.ok(deep[2] > deep[0] + 50);
    for (const p of [pointXZ1('lamp'), at(45, 20)]) {
        assert.ok(pixel(p)[1] > deep[1] + 35);
    }
    const off = await load('?craterwater=0');
    const noLake = await off.core('worldMapBake');
    data.fill(0);
    noLake.paintLakeOverlay(data, side);
    assert.ok(!data.some(Boolean));
});

test('空中和传送不遗留涟漪或尾迹；传送到水面重新建立接触', () => {
    water.setPlayerWaterState(...at(29), 3, 1 / 60);
    assert.ok(water.getRipples().strength > 0);
    water.setPlayerWaterState(...at(29.1), 3, 1 / 60, false);
    assert.equal(water.getRipples().contact, 0);
    assert.equal(water.getRipples().strength, 0);
    water.setPlayerWaterState(...at(29), 3, 1 / 60);
    water.setPlayerWaterState(...at(45), 5, 1 / 60, true, true);
    const state = water.getRipples();
    assert.equal(state.contact, 1);
    assert.ok(state.contactDepth >= 2);
    assert.equal(state.playerSpeed, 0);
    assert.equal(state.strength, 0);
    assert.deepEqual(state.vel, [0, 0]);
});

test('?lake=0 退回原环，保留船位；?craterwater=0 关闭水深、接触和减速', async () => {
    const old = await load('?lake=0');
    close(old.water.POND_R_IN, 25.5);
    close(old.water.POND_R_OUT, 33);
    close(old.water.pondDepthAt(...at(29)), 0.30);
    assert.equal(old.water.pondDepthAt(...at(45)), 0);
    for (const r of [0, 15, 20, 24, 80, 120]) {
        close(old.wr.worldHeightCPU(...at(r)), wr.worldHeightCPU(...at(r)));
    }
    const off = await load('?craterwater=0');
    for (const r of [29, 45]) {
        const p = at(r);
        assert.equal(off.water.pondDepthAt(...p), 0);
        assert.equal(off.water.waterPaceAt(...p), 1);
        off.water.setPlayerWaterState(...p, 2, 1 / 60);
        assert.equal(off.water.getRipples().contact, 0);
    }
});

// 仅在离线测试求纯 TSL 算术节点的值，不把 JS 浮点精度当成实机 GPU 读回。
function calc(node) {
    if (node.isConstNode) return node.value;
    if (node.isSplitNode) {
        const v=calc(node.node);
        return Array.isArray(v) ? v['xyzw'.indexOf(node.components)] : v[node.components];
    }
    if (node.nodes) return node.nodes.map(calc);
    if (node.node) return calc(node.node);
    const a = calc(node.aNode), b = node.bNode && calc(node.bNode), c = node.cNode && calc(node.cNode);
    switch (node.op ?? node.method) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return a / b;
        case 'round': return Math.round(a);
        case 'floor': return Math.floor(a);
        case 'abs': return Math.abs(a);
        case 'length': return Math.hypot(...a);
        case 'smoothstep': return wr.smoothstep01(a, b, c);
        case 'mix': return a * (1 - c) + b * c;
        case 'max': return Math.max(a,b);
        case 'min': return Math.min(a,b);
        case 'step': return b < a ? 0 : 1;
        case 'clamp': return Math.min(Math.max(a, b), c);
        default: throw Error(node.op ?? node.method ?? node.constructor.name);
    }
}

test('月壤和微地貌按 TSL 折回原坐标取样，只有非周期细节在接缝前平滑退净',async()=>{
    const {vec2}=await import('three/tsl');
    const {localWorldNode,baseDetailWeightNode}=await core('shaders/worldHeight');
    assert.equal(typeof localWorldNode,'function');
    assert.equal(typeof baseDetailWeightNode,'function');
    for(const [x,z,weight] of [[0,0,1],[0,-196,1],[280,-300,1],[-384,0,0],[376,10,.5],[0,152,.5],[0,-384,0],[0,-376,.5]]) {
        const local=localWorldNode(vec2(x+768,z-1088));
        close(calc(local.x),x);close(calc(local.y),z);
        close(calc(baseDetailWeightNode(local)),weight);
    }
});

test('远岸粗网格插值高于坛面的位置不再出片，保留外缘和真实山坡',async()=>{
    const {vec2}=await import('three/tsl');
    const {courtTerrainMask}=await core('shaders/worldHeight');
    for(const [x,z,v] of [[-237.8,-98.6,0],[-234.4,-87.8,0],[230.8,-88,0],[-356,-75,1],[351,-70,1],[0,0,1]]){
        for(const shift of [-1,0,1]){
            const mask=courtTerrainMask?calc(courtTerrainMask(vec2(x+shift*768,z-shift*544))):1;
            close(mask,v);
        }
    }
});

test('湖底真实 TSL 节点与 CPU 同高，水、岸、浅滩、折返坐标共享禁草/林遮罩', async () => {
    const { vec2, float } = await import('three/tsl');
    const { pondRingNode, regionGrassMaskNode, forestWeightNode } = await core('shaders/worldHeight');
    for (const a of [0, 18, 20, 24, 200, 314]) {
        for (const r of [24.6, 25.6, 26, 29, 33, 35, 42, 47, 52, 56, 59.7, 60, 64, 68]) {
            const [x,z] = at(r, a);
            const xz = vec2(x - WORLD_SIZE, z + WORLD_DEPTH);
            close(calc(pondRingNode(xz, float(.813))), wr.pondRingShape(x, z, .813));
            close(calc(forestWeightNode(xz)), wr.forestWeight(x, z));
            if (r > 25.5 && r <= 60) close(calc(regionGrassMaskNode(xz)), 0);
            if (r >= 64) close(calc(regionGrassMaskNode(xz)), 1);
        }
    }
});

test('地块色调不依赖镜头投影，俯看和平视共用坡地交接曲线', async()=>{
    const {float}=await import('three/tsl');
    const {turfDetailNode}=await core('shaders/worldHeight');
    const {vec3}=await import('three/tsl');
    const at=(x,y,z)=>calc(turfDetailNode(vec3(float(x),float(y),float(z))));
    close(at(0,66,0),1);close(at(10,66,0),1);close(at(0,1,0),0);
    close(at(0,21,0),at(21,0,0));
});

test('地表在中景抽稀时接上草色；远端不再变化，俯拍与平视使用同一段距离', async () => {
    const { turfDetailNode } = await core('shaders/worldHeight');
    const { vec3, float } = await import('three/tsl');
    const weight = (x,h) => calc(turfDetailNode(vec3(float(x),float(h),float(0))));
    close(weight(4,0),0);
    assert.ok(weight(10,0) > .04 && weight(14,0) > .2,'细草开始退场时，地表不能还接近原土色');
    close(weight(24,0),weight(0,24));
    close(weight(32,0),1);
    close(weight(0,75),1);
});

test('俯瞰时地面不在月湖内单独淡成白天际线，蓝色花床连续经过干岸并在水下淡出', async () => {
    const {vec2, float} = await import('three/tsl');
    const {groundFadeCPU,lakeGroundFadeMaskNode} = await core('shaders/worldHeight');
    const {meadowCoverNode} = await import(`${src}components/flower/meadowGround.ts`);
    // 固定机位 (0,72,-173)，原单层主地形的天空淡化已到满值。
    close(groundFadeCPU(72),1);
    for (const r of [0,12,20,24,26,27,28,29,33,41,45,60,68,80]) {
        const [x,z]=at(r);
        close(calc(lakeGroundFadeMaskNode(vec2(x+WORLD_SIZE,z-WORLD_DEPTH))),r<=60 ? 0 : 1);
        close(calc(meadowCoverNode(float(r))),r<=33 ? 1 : 0);
    }
    close(calc(meadowCoverNode(float(37))),.5);
});

test('花床细纹在近远盘重叠之前退净，列车视距不能提前抽干湖水',async()=>{
    const {lakeFade}=await core('world/lakeView');
    close(lakeFade(150,true),1); close(lakeFade(196,true),1);
    close(lakeFade(272,true),0); close(lakeFade(150,false),0);
    const {float}=await import('three/tsl');
    const {meadowDetailNode}=await import(`${src}components/flower/meadowGround.ts`);
    assert.ok(meadowDetailNode);
    const at=d=>calc(meadowDetailNode(float(d),40));
    close(at(15),1);assert.ok(at(28)>at(32)&&at(32)>0);close(at(37.5),0);close(at(40),0);
});

test('船与花海外保留连续、可步行的干坑缘，内岸之外再入水，深水游泳区仍完整', async () => {
    const dryRimOuter = wr.POND_R_IN;
    assert.ok(dryRimOuter > wr.CRATERS[0].r + 2, `干坑缘太窄：${dryRimOuter - wr.CRATERS[0].r}m`);
    close(wr.CRATERS[0].r, 24);
    for (const r of [0, 5, 10, 14.9, 15.1]) assert.equal(water.pondDepthAt(...at(r)), 0, `干坑 r=${r}`);

    const sampleStep = 0.05;
    for (let a = 0; a < 360; a += 5) {
        let previous = wr.worldHeightCPU(...at(24, a));
        let peakSlope = 0;
        for (let i = 0; i <= Math.round((dryRimOuter - 24) / sampleStep); i++) {
            const r = 24 + i * sampleStep;
            const p = at(r, a);
            const h = wr.worldHeightCPU(...p);
            peakSlope = Math.max(peakSlope, Math.abs(h - previous) / sampleStep);
            previous = h;
            assert.equal(water.pondDepthAt(...p), 0, `干坑缘 a=${a} r=${r}`);
            close(water.pondMaskAt(...p), 0);
        }
        const crest = wr.worldHeightCPU(...at(dryRimOuter - .8, a));
        assert.ok(crest > water.pondWaterY() + 0.15, `坑缘没有从水面标高抬起：a=${a} h=${crest}`);
        assert.ok(peakSlope <= 0.36, `坑缘不可步行：a=${a} 最大坡度=${peakSlope}`);
    }
    assert.ok(water.pondDepthAt(...at(29)) > 0, '原 r29 任务点仍需落入浅水');
    assert.ok(water.pondDepthAt(...at(45)) >= 2, '深水区必须保留游泳深度');

    const { vec2, float } = await import('three/tsl');
    const { pondRingNode } = await core('shaders/worldHeight');
    for (const r of [23.95, 24, 24.5, 25, 26, 27, 27.2, 27.6, dryRimOuter, 28.5, 29, 33, 45]) {
        const [x, z] = at(r);
        close(calc(pondRingNode(vec2(x, z), float(.813))), wr.pondRingShape(x, z, .813));
    }
});

test('湖岸正视不在 40m 闪断；俯看干岛、背向湖岸或仰望天空不提交水面', async () => {
    const { PerspectiveCamera } = await import('three/webgpu');
    const { lakeFade, createLakeFrustum } = await core('world/lakeView');
    const camera = new PerspectiveCamera(56, 16/9, 0.1, 200);
    const intersectsWater = createLakeFrustum(water.pondWaterY(), water.pondWaterY());
    for (const r of [38, 40, 41, 50, 60, 62, 80]) {
        camera.position.set(cx, 3, cz + r);
        camera.lookAt(cx, 0, cz);
        close(lakeFade(r), 1);
        assert.ok(intersectsWater(camera), `r=${r}`);
        camera.lookAt(cx, 40, camera.position.z - 0.1);
        assert.ok(!intersectsWater(camera), `仰望 r=${r}`);
    }
    camera.lookAt(cx, 0, cz+100);
    assert.ok(!intersectsWater(camera));
    camera.position.set(cx, 3, cz);
    camera.lookAt(cx, -1, cz);
    assert.ok(!intersectsWater(camera));
    assert.ok(lakeFade(110) > 0 && lakeFade(110) < 1);
    close(lakeFade(196), 0);
});

test('相同月湖在 (45,-196)、(813,-196) 及任意环面副本向下看均可见', async () => {
    const { PerspectiveCamera } = await import('three/webgpu');
    const { createLakeFrustum } = await core('world/lakeView');
    const camera = new PerspectiveCamera(56, 16/9, 0.1, 200);
    const visible = createLakeFrustum(water.pondWaterY(), water.pondWaterY());
    for (const [i, j] of [[0,0], [1,0], [0,-1], [-2,3]]) {
        const x = cx + i * WORLD_SIZE + 45, z = cz + j * WORLD_DEPTH;
        close(water.pondDepthAt(x, z), 2.5);
        camera.position.set(x, 3, z);
        camera.lookAt(x, 0, z);
        assert.ok(visible(camera), `看水 (${x},${z})`);
        camera.lookAt(x, 9, z);
        assert.ok(!visible(camera), `背水 (${x},${z})`);
    }
});

test('环面最近副本中心复用 mesh.position 且不改 y；地图百分比与烘焙、浅滩一致', async () => {
    const { mapPercent } = await core('worldMapBake');
    const center = { x: 0, y: 3.1, z: 0 };
    for (const [x,z] of [at(45), at(45, 20), at(58, 270)]) {
        const a = x + WORLD_SIZE, b = z - 2 * WORLD_DEPTH;
        assert.equal(wr.nearestRegionCenter(a, b, cx, cz, center), center);
        assert.deepEqual(center, { x: cx + WORLD_SIZE, y: 3.1, z: cz - 2 * WORLD_DEPTH });
        close(mapPercent(a,'x'), 100 * toMapPx(x,'x') / MAP_WIDTH);
        close(mapPercent(b,'z'), 100 * toMapPx(z,'z') / MAP_HEIGHT);
        close(mapPercent(a,'x',80), mapPercent(x,'x',80));
        close(mapPercent(b,'z',80), mapPercent(z,'z',80));
    }
});

test('环面各副本的飞船、干岛地面与母本同高，水与补片跟随相机而不偏移 Y', async () => {
    const { PerspectiveCamera, Group, Mesh } = await import('three/webgpu');
    const { alignLake } = await core('world/lakeView');
    const camera = new PerspectiveCamera(), parent = new Group(), mesh = new Mesh();
    parent.add(camera);
    camera.position.set(45, 3, cz);
    for (const [dx, dz] of [[WORLD_SIZE,0], [0,-WORLD_DEPTH], [-2 * WORLD_SIZE,3 * WORLD_DEPTH]]) {
        for (const r of [0, 15, 20, 24, 25, 29, 45, 58]) {
            const [x, z] = at(r, 108);
            close(wr.worldHeightCPU(x + dx, z + dz), wr.worldHeightCPU(x, z));
        }
        parent.position.set(dx, 20, dz);
        close(alignLake(mesh, camera), 45);
        assert.deepEqual(mesh.position.toArray(), [cx + dx, 0, cz + dz]);
    }
});
