import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { Matrix4, PerspectiveCamera, Vector3, Vector4 } from 'three/webgpu';
import { makeProfile } from '../src/core/quality.ts';

const core = new URL('../src/components/grass/core/', import.meta.url);
const load = async (name) => {
    const url = new URL(name + '.ts', core);
    return existsSync(url) ? import(url) : {};
};

test('关草/静止时不提交，恢复、转向、人物移动和区域变更分别刷新', async () => {
    const { GrassDispatch } = await load('grassDispatchBounds');
    const dispatch = new GrassDispatch(768);
    const camera = new PerspectiveCamera(58, 16 / 9, 0.1, 400);
    camera.position.set(0, 2, 0);
    const origin = new Vector3(), player = new Vector3(0, 0, -3);
    const tick = (visible, rev = 1, dynamic = false) => dispatch.update(visible, camera, origin, player, rev, dynamic);
    assert.equal(tick(false), false);
    assert.equal(tick(true), true);
    assert.ok(dispatch.candidates > 0 && dispatch.candidates < 768 ** 2);
    assert.equal(tick(true), false);
    camera.rotation.y += 0.05;
    assert.equal(tick(true), true);
    player.x += 0.1;
    assert.equal(tick(true), true);
    assert.equal(tick(true, 2), true);
    assert.equal(tick(true, 2), false);
    assert.equal(tick(false, 2), false);
    assert.equal(tick(true, 2), true);
    assert.equal(tick(true, 2, true), true);
    assert.equal(tick(false, 2, true), false);
});

test('三档裁剪保住视锥和脚下，包括镜头背后 3m、半格抖动和负世界坐标', async () => {
    const { GrassDispatch } = await load('grassDispatchBounds');
    const {DEFAULT_GRASS_AREA_SIZE:area}=await load('config');
    assert.ok(area >= 120, '最晚退场的中层在 59 m，不能被旧 40 m 盘截断');
    for (const axis of [512, 768, 1024]) {
        const dispatch = new GrassDispatch(axis);
        const camera = new PerspectiveCamera(63, 1.78, 0.1, 500);
        const group = new Vector3(-169, 0, 33);
        camera.position.copy(group).add(new Vector3(0.067, 2.3, 0.077));
        const clip = new Vector4();
        for (const [yaw, pitch] of [[0, 0], [2.32, -0.32], [1.31, 1.17], [-0.43, -1.54]]) {
            camera.rotation.set(pitch, yaw, 0, 'YXZ');
            dispatch.update(true, camera, group, new Vector3(), 1, false);
            const vp = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
            const {x: row, y: col, z: groups, w: rows} = dispatch.rectangle;
            assert.ok(row >= 0 && row + rows <= axis && col >= 0 && col + groups * 64 <= axis);
            assert.equal(dispatch.candidates, groups * 64 * rows);
            for (let i = 0; i < axis; i += 5) for (let j = 0; j < axis; j += 7) {
                if (i >= row && i < row + rows && j >= col && j < col + groups * 64) continue;
                for (const d of [-0.5, 0.5]) {
                    const x = group.x - area/2 + (i + d) * area / axis, z = group.z - area/2 + (j - d) * area / axis;
                    clip.set(x, 0, z, 1).applyMatrix4(vp);
                    const w = clip.w + 1.5;
                    assert.ok(Math.abs(x - camera.position.x) + Math.abs(z - camera.position.z) >= 3);
                    assert.ok(w <= 0 || Math.abs(clip.x) >= w || Math.abs(clip.y) >= w || clip.z >= w);
                }
            }
        }
    }
});

test('高坡平视和俯仰：相机球内可见的移位草根都落入派发窗口',async()=>{
    const {GrassDispatch,packGrass}=await load('grassDispatchBounds');
    const {GRASS_LAYOUT}=await load('config');
    const c=new PerspectiveCamera(45,16/9,.1,448),origin=new Vector3(286,0,136);
    c.position.set(286,23.48933,136);
    const d=new GrassDispatch(768), mid=new Vector4(), near=new Vector4();
    for(const pitch of [0,-.65,.92,-1.4]){
        c.rotation.set(pitch,0,0);d.update(true,c,origin,origin,0,true);
        packGrass(d.rectangle,768,mid,near,origin);
        for(const y of [25.08739,9,35])for(let x=258;x<315;x++)for(let z=106;z<159;z++){
            const p=new Vector3(x,y,z),dist=p.distanceTo(c.position);
            const q=p.project(c); if(Math.max(Math.abs(q.x),Math.abs(q.y),Math.abs(q.z))>1)continue;
            for(const [band,rect] of [[GRASS_LAYOUT.mid,mid],[GRASS_LAYOUT.near,near]]) {
                if(dist>=band.radius)continue;
                const i=Math.floor(x/band.spacing)-rect.x,j=Math.floor(z/band.spacing)-rect.y;
                assert.ok(i>=0&&j>=0&&j<rect.z&&i*rect.z+j<rect.w,`${pitch}: ${x},${y},${z}`);
            }
        }
    }
});

test('三档全视锥都能容纳两层，按每平方米实际叶数减量、加宽；抖动末端不截断', async () => {
    const {grassLayout} = await load('config');
    const {packGrass} = await load('grassDispatchBounds');
    for(const [tier,near,mid,width] of [['high',300000,420000,1],['balanced',150000,210000,1.35],['low',90000,126000,1.6]]) {
        const p=makeProfile(tier,'auto'), layout=grassLayout(p), axis=p.grassAxis;
        assert.ok(layout.near && layout.mid, '需要两套独立的永久草根格子');
        const root=new Vector3(-1.125,0,27.875), a=new Vector4(), b=new Vector4();
        const groups=packGrass(new Vector4(0,0,axis/64,axis),axis,a,b,root,layout);
        assert.ok(groups*64<=layout.capacity && a.w+b.w<=groups*64 && a.w+b.w>(groups-1)*64);
        for(const [band,rect,area,count,edge] of [[layout.mid,a,104**2,mid,59],[layout.near,b,30**2,near,18]]) {
            const perSq=3 / (band.spacing**2);
            assert.ok(Math.abs(perSq*area/count-1)<.015,`${tier}: ${perSq}`);
            assert.ok(rect.x*band.spacing<=root.x-edge && (rect.x+rect.w/rect.z)*band.spacing>=root.x+edge);
            assert.ok(rect.y*band.spacing<=root.z-edge && (rect.y+rect.z)*band.spacing>=root.z+edge);
            for(const period of [768,544])assert.ok(Math.abs(Math.round(period/band.spacing)-period/band.spacing)<1e-6);
        }
        assert.equal(layout.width,width);
    }
});

test('三维草圈以移位后的草根为准：两层交叠，早晚叶分别退场，垂直与斜距同效', async()=>{
    const {float,vec3}=await import('three/tsl');
    const {grassBands}=await load('config');
    assert.equal(typeof grassBands,'function');
    function calc(n) {
        if(n.isConstNode)return n.value;
        if(n.nodes)return n.nodes.map(calc);
        if(n.node)return calc(n.node);
        const a=calc(n.aNode), b=n.bNode&&calc(n.bNode);
        switch(n.op??n.method) {
            case '+':return a+b;
            case '-':return a-b;
            case '*':return a*b;
            case 'length':return Math.hypot(...a);
            case 'smoothstep':{const t=Math.min(1,Math.max(0,(calc(n.cNode)-a)/(b-a)));return t*t*(3-2*t)}
            default:throw Error(n.op??n.method);
        }
    }
    function at(y,rank=.5,x=0) {
        const b=grassBands(vec3(float(x),float(y),float(0)),float(rank),float(.5));
        return [calc(b.near),calc(b.mid)];
    }
    assert.deepEqual(at(3),[1,0]);assert.deepEqual(at(9),[1,.5]);
    assert.deepEqual(at(12.5),[.5,1]);assert.deepEqual(at(18,0),[0,1]);
    assert.deepEqual(at(34),[0,1]);assert.deepEqual(at(43),[0,.5]);
    assert.deepEqual(at(52),[0,0]);assert.ok(at(56,0)[1]>0);
    assert.deepEqual(at(59,0),[0,0]);assert.deepEqual(at(45,1),[0,0]);
    assert.deepEqual(at(36,.5,27),at(45));assert.deepEqual(at(0,.5,43),at(43));
});

test('分档压缩实际 4×vec4 数据及三份可见索引，近景保留曲线，每档都以一簇三叶匹配分层密度', async () => {
    const { grassLayout } = await load('config');
    assert.equal(typeof grassLayout, 'function');
    const geometry = await load('grassGeometry');
    for (const [tier, limit] of [['low', 10], ['balanced', 22], ['high', 39]]) {
        const profile = makeProfile(tier, 'auto');
        const layout = grassLayout(profile);
        const data = geometry.createGrassData(layout.capacity);
        const indices = layout.lods.map(() => geometry.createVisibleIndicesBuffer(layout.capacity));
        const bytes=[data, ...indices].reduce((n, v) => n + v.value.array.byteLength, 0);
        assert.ok(bytes <= limit * 1024 ** 2, `${tier}: ${bytes} bytes, still allocating the full field`);
        assert.equal(bytes,layout.capacity * 76);
        for (const [i, lod] of layout.lods.entries()) {
            const geo = geometry.createBladeGeometry(lod.segments, lod.cluster);
            assert.ok(i || lod.segments >= 7);
            const extra = 6;
            assert.equal(geo.index.count, lod.segments * 6 + extra);
            assert.ok(geo.index.array.every((j) => j < geo.attributes.position.count));
            if (extra) assert.deepEqual([...geo.attributes.fan.array.slice(-6)], [-1,-1,-1,1,1,1]);
            geo.dispose();
        }
    }
});

test('小径、座位与采集点仅压矮并有软边；跨区重定位后同一根草的遮罩不跳变', async () => {
    const { GrassClearance } = await load('grassClearance');
    const field = new GrassClearance();
    const paint = () => {
        field.stroke([0,-5], [0,5], .25, 1.15, .38);
        field.stroke([-8,3], [-8,3], 3, 4, .12);
        field.stroke([5,5], [5,5], .32, 1, .21);
    };
    assert.equal(field.update(0, 0, 1, paint), true);
    assert.equal(field.update(1, 0, 1, paint), false);
    const sample = (x, z) => {
        const i = Math.floor((x - field.x) * field.size / field.extent);
        const j = Math.floor((z - field.z) * field.size / field.extent);
        return field.data[i + j * field.size] / 255;
    };
    const saved = [sample(0,0), sample(.67,0), sample(2,0), sample(-5.2,3), sample(5,5)];
    assert.ok(saved[0] > 0 && saved[0] < saved[1] && saved[1] < saved[2] && saved[2] === 1);
    assert.ok(saved[3] > 0 && saved[3] < saved[0] && saved[4] > 0 && saved[4] < saved[0]);
    assert.equal(field.update(-10, 13, 1, paint), true);
    assert.deepEqual([sample(0,0), sample(.67,0), sample(2,0), sample(-5.2,3), sample(5,5)], saved);
    assert.equal(field.update(-10, 13, 2, () => {}), true);
    assert.equal(sample(-5.2,3), 1);
});

test('草地色调：近景成片明暗幅度受控，15→30 m 收平，远处乘性差异回到 1', async () => {
    const {
        GRASS_TONE_NEAR, GRASS_TONE_FAR, GRASS_PATCH_AMPLITUDE,
        GRASS_FAR_NORMAL_FLATTEN, GRASS_FAR_COLOR_FLATTEN,
        grassToneFade, grassPatch, grassToneFactor,
    } = await load('grassTone');
    assert.equal(typeof grassToneFactor, 'function', '缺少 grassTone 模型');
    assert.equal(GRASS_TONE_NEAR, 15);
    assert.equal(GRASS_TONE_FAR, 30);
    assert.ok(GRASS_PATCH_AMPLITUDE > 0 && GRASS_PATCH_AMPLITUDE <= 0.15);
    assert.ok(GRASS_FAR_NORMAL_FLATTEN >= 0.85 && GRASS_FAR_NORMAL_FLATTEN <= 1, '远处法线收平强度不足');
    assert.ok(GRASS_FAR_COLOR_FLATTEN >= 0.85 && GRASS_FAR_COLOR_FLATTEN <= 1, '远处颜色收平强度不足');
    assert.equal(grassToneFade(GRASS_TONE_NEAR), 0);
    assert.equal(grassToneFade(GRASS_TONE_FAR), 1);
    assert.ok(Math.abs(grassToneFade((GRASS_TONE_NEAR + GRASS_TONE_FAR) / 2) - 0.5) < 1e-9);
    // 远处任何簇/叶/位置差异都被收平到 1；半程只收一半。
    for (const [clump, blade] of [[0.9, 0.95], [1.1, 1.03]]) {
        assert.equal(grassToneFactor(GRASS_TONE_FAR, clump, blade, 3, -7), 1);
        assert.equal(grassToneFactor(80, clump, blade, 3, -7), 1);
        const half = (clump + (1 - clump) * 0.5) * (blade + (1 - blade) * 0.5);
        assert.ok(Math.abs(grassToneFactor(22.5, clump, blade, 0, 0) - half) < 1e-9, '半程只收一半');
        assert.ok(Math.abs(grassToneFactor(0, clump, blade, 0, 0) - clump * blade) < 1e-9, '近处保留簇/叶差异');
    }
    // 成片缓变：近处有明暗簇，但幅度受限；均值≈1（不改整体亮度）。
    let sum = 0, n = 0, min = Infinity, max = -Infinity;
    for (let x = 0; x < 120; x += 0.37) for (let z = 0; z < 120; z += 0.41) {
        const p = grassPatch(x, z);
        assert.ok(p >= -1 && p <= 1, `patch ${p} 越界`);
        const f = grassToneFactor(0, 1, 1, x, z);
        min = Math.min(min, f); max = Math.max(max, f);
        sum += f; n++;
    }
    assert.ok(max - min > 0.1, `近景没有成片明暗：${min}..${max}`);
    assert.ok(max - min <= 2 * GRASS_PATCH_AMPLITUDE + 1e-6, `近景明暗幅度过大：${min}..${max}`);
    assert.ok(Math.abs(sum / n - 1) < 0.02, `整体亮度均值偏移 ${sum / n}`);
});
