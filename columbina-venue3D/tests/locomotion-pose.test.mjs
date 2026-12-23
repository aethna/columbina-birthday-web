import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { ThreeMmdLoader } from '@yohawing/three-mmd-loader';
import { createHash } from 'node:crypto';
import { Box3, DoubleSide, Group, ImageLoader, SRGBColorSpace, Vector3 } from 'three';
import { createGlider } from '../src/components/columbina/glider.ts';
import { createLocomotion, stepLocomotion } from '../src/core/world/locomotion.ts';

const loader = new ThreeMmdLoader();
const m = await loader.loadModel(readFileSync(new URL('../public/columbina/少女.pmx', import.meta.url)));
const a = await loader.loadAnimation(readFileSync(new URL('../public/columbina/g5/walk_loop.vmd', import.meta.url)));
const box = new Box3().setFromObject(m.root);
const scale = 1.62 / (box.max.y - box.min.y);
m.root.scale.setScalar(scale);
m.root.position.y = -box.min.y * scale;
m.setAnimation(a.animation);
const bones = m.mesh.skeleton.bones;
const bone = n => bones.find(b => b.userData.mmdBoneName === n);
const world = n => bone(n).getWorldPosition(new Vector3());
const source = new URL('../src/components/columbina/locomotionPose.ts', import.meta.url);
const { bindLocomotionPose } = existsSync(source) ? await import(source) : {};

test('实际 PMX + VMD：地面不改原骨架；滑翔双手展开，双腿含 D 蒙皮链同步', () => {
    m.update(0);
    const normal = bones.map(b => b.quaternion.clone());
    const apply = bindLocomotionPose(bones);
    const s = createLocomotion();
    apply(s);
    assert.ok(bones.every((b, i) => b.quaternion.equals(normal[i])));
    const width = () => world('左手首').x - world('右手首').x;
    const baseWidth = width();
    apply({ ...s, airWeight: 0.25 });
    assert.ok(width() > baseWidth);
    const takeoffWidth = width();
    m.update(0);
    apply({ ...s, airWeight: 1, glideWeight: 1 });
    assert.ok(width() > takeoffWidth + 0.3 && width() > 0.76);
    for (const side of ['左', '右']) {
        for (const joint of ['足', 'ひざ', '足首']) {
            const n = side + joint;
            assert.ok(bone(n).quaternion.angleTo(bone(n + 'D').quaternion) < 1e-5, n);
        }
    }
});

test('实际 PMX：划水时头部向前且保持露出，腕与脚的前后位置随划水周期变化', () => {
    const apply = bindLocomotionPose(bones);
    const s = { ...createLocomotion(), swimWeight: 1, effort: 1 };
    const wrists = [], kicks = [];
    for (let i = 0; i < 12; ++i) {
        m.update(i / 30);
        apply({ ...s, stroke: i * Math.PI / 6 });
        const head = world('頭');
        assert.ok(head.y > 1.12, `头骨相对脚底 ${head.y} m，要高于浮深`);
        assert.ok(head.z > world('腰').z + 0.08, '游动时上身应前探');
        wrists.push(world('左手首').z);
        kicks.push(world('左足首D').z);
    }
    assert.ok(Math.max(...wrists) - Math.min(...wrists) > 0.18, '手腕需要明显划水');
    assert.ok(Math.max(...kicks) - Math.min(...kicks) > 0.12, '蒙皮腿需要打水');
});

test('蛙泳：双腕同步外划、前伸；原地不空抡', () => {
    const apply = bindLocomotionPose(bones);
    const samples = effort => Array.from({ length: 32 }, (_, i) => {
        m.update(i / 30);
        apply({ ...createLocomotion(), swimWeight: 1, effort, stroke: i * Math.PI / 16 });
        const left = world('左手首'), right = world('右手首');
        return { delta: left.z - right.z, width:left.x-right.x, head: world('頭').z - world('腰').z };
    });
    const swim = samples(1);
    assert.ok(swim.every(p => Math.abs(p.delta)<.015), '前后手不能轮换');
    assert.ok(swim.some(p=>p.width>.7) && swim.some(p=>p.width<.25),'两手应从前伸到外划');
    assert.ok(swim.every(p => p.head > 0.20), '上身应前趴而不是直立走路');
    assert.ok(samples(0).every(p => Math.abs(p.delta) < 0.19), '浮水时小幅拨水');
});

test('深水行进：按实际浮深与起伏检查双腕同时下划，头部保持在水面以上', () => {
    const s = createLocomotion(), apply = bindLocomotionPose(bones);
    const lake = { groundY: -2, walkY: -2, waterY: 0.5, depth: 2.5, speed: 1.3,
        dt: 1 / 60, held: false, pressed: false, teleport: false };
    const stroke = [[], []];
    for (let i = 0; i < 220; i++) {
        stepLocomotion(s, { ...lake, teleport: i === 0 });
        m.update(i / 60);
        apply(s);
        if (i < 45) continue;
        const relative = name => world(name).y + s.y - s.waterY;
        assert.ok(relative('頭') > 0.1);
        stroke[0].push(relative('左手首'));
        stroke[1].push(relative('右手首'));
    }
    assert.ok(stroke[0].some((y,j)=>y<-.02&&stroke[1][j]<-.02),'划水必须实际接触水面');
    assert.ok(stroke[0].every((y,j)=>Math.abs(y-stroke[1][j])<.015),'双手应同时下划');
});

test('滑翔：上身前倾、两臂外展、一脚伸长一脚后收；接地后缓冲再直立', () => {
    const apply = bindLocomotionPose(bones);
    for (let i = 0; i < 30; i++) {
        m.update(i / 30);
        apply({ ...createLocomotion(), airWeight: 1, glideWeight: 1, glideTime: 1+i/30 });
        assert.ok(world('首').z-world('下半身').z > .11, '前倾不能只是低头');
        assert.ok(world('左足首D').y-world('右足首D').y > .075, '一脚伸长、一脚拖后');
        for (const side of ['左', '右']) {
            const arm = world(side + '手首').sub(world(side + '腕'));
            assert.ok(arm.y < .075 && arm.y > -.14, `腕相对肩高 ${arm.y} m`);
            assert.ok(arm.x * (side === '左' ? 1 : -1) > 0.30, `腕向外伸 ${arm.x} m`);
            assert.ok(Math.abs(bone(side + '中指２').rotation.z) < 0.4, '滑翔不再握杆');
            assert.ok(world(side + '足首D').z < world(side + 'ひざD').z - .09, '脚尖向后');
        }
    }
    const kneeAt=t=>{
        m.update(.2);
        // 站定时 MmdCharacter 会先把腿链混到单位四元数，不能用走路抬膝 93° 充当站姿。
        bone('右ひざD').quaternion.identity();
        apply({...createLocomotion(),landingTime:t});return bone('右ひざD').rotation.x;
    };
    assert.ok(kneeAt(.09)>kneeAt(0)+.15 && kneeAt(.09)>kneeAt(.38)+.13, '支撑腿先屈膝再恢复');
    for(const t of [.2,.7,1.2]) {
        m.update(t);const q=bone('右ひざD').quaternion.clone();
        apply({...createLocomotion(),landingTime:.44});
        // 零权重必须逐分量不变；VMD 的四元数并非精确单位长，angleTo 自身也可能非零。
        assert.ok(q.equals(bone('右ひざD').quaternion),'按住方向落地必须交还当前步态');
    }
});

test('干地滑翔以实际离地高度判断收腿，不受海拔零点影响；有水时仍看水面', () => {
    const apply = bindLocomotionPose(bones);
    const pitch = (groundY, y, depth = 0) => {
        m.update(.2);
        apply({ ...createLocomotion(), mode:'glide', contact:false, groundY, y, depth,
            glideTime:.37, airWeight:1, glideWeight:1 });
        return world('首').z - world('下半身').z;
    };
    const level = pitch(0,.677);
    assert.ok(Math.abs(pitch(-1.843,-1.166) - level) < 1e-6, '负海拔干地不应提前放下双臂');
    assert.ok(pitch(-1.843,.03,1.843) < level - .05, '接近水面时提前放下支撑腿');
});

// Node 没有 HTMLImageElement，只替代 DOM 解码；加载 URL、TextureLoader、材质和网格均走真实实现。
function flight(t) {
    let finish;
    t.mock.method(ImageLoader.prototype, 'load', (url, ready) => {
        finish = () => ready({ src: url });
    });
    const player = new Group();
    player.position.set(15, 4, -139);
    player.rotation.y = Math.PI - 0.01;
    player.add(m.root);
    const sail = createGlider(player, bones, 1.62);
    t.after(() => player.remove(m.root));
    const apply = bindLocomotionPose(bones);
    const frame = (open, teleport = false, time = 0.2, air = open ? 1 : 0) => {
        const s = { ...createLocomotion(), airWeight: air, glideWeight: open, teleport };
        m.update(time);
        apply(s);
        sail.update(s, 1 / 60);
        player.updateMatrixWorld(true);
    };
    const meshes = [];
    sail.root.traverse(o => { if (o.isMesh) meshes.push(o); });
    assert.equal(meshes.length, 1, '只渲染原始 UV0 网格，不重复绘制 UV1、伞布或拉索');
    assert.ok(finish, '风之翼要加载原贴图');
    const mesh = meshes[0];
    const point = i => mesh.localToWorld(new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, i));
    return { player, sail, mesh, frame, finish, point };
}

test('初始之翼：原 FBX 网格与原 RGBA 贴图剪裁，加载前不可见，卸载释放全部资源', t => {
    const { player, sail, mesh, frame, finish } = flight(t);
    frame(1);
    assert.equal(sail.root.visible, false, '透明剪裁贴图就绪前不能露出整块白板');
    finish();
    frame(1);
    const { geometry, material } = mesh;
    assert.equal(geometry.index.count, 444 * 3);
    assert.equal(geometry.attributes.uv.count, 262);
    assert.ok(material.alphaTest > 0 && material.alphaTest < 1);
    assert.equal(material.side, DoubleSide);
    assert.equal(material.map.colorSpace, SRGBColorSpace);
    const png = readFileSync(new URL('../public' + material.map.image.src, import.meta.url));
    assert.equal(createHash('sha256').update(png).digest('hex'), '4f3f2ba78d3b318b72373d5b8fb1b5a505f28deec91f834324a2dd41436c8c2b');
    const disposed = new Set();
    for (const resource of [geometry, material, material.map]) resource.addEventListener('dispose', () => disposed.add(resource));
    sail.dispose();
    assert.equal(disposed.size, 3);
    assert.deepEqual(player.children, [m.root]);
});

test('转身过 ±π、展开与收起：可见翼根贴背、中缝闭合，翼尖侧倾，落地与传送不留翼', t => {
    const { player, sail, mesh, frame, finish, point } = flight(t);
    t.after(sail.dispose);
    finish();
    frame(0);
    assert.ok(!sail.root.visible);
    // 源 FBX 的 UV0：91/222 为两片羽尖内的实色顶点，72/203 为中央宝石两侧的重合点。
    const span = () => point(91).distanceTo(point(222));
    const roll = () => point(91).y - point(222).y;
    const shape = mesh.geometry.attributes.position.array.slice();
    frame(0.4);
    const partial = span();
    assert.deepEqual(mesh.geometry.attributes.position.array, shape, '开合不得挤压羽片');
    player.rotation.y = -Math.PI + 0.01;
    frame(1);
    assert.ok(sail.root.visible && span() > 2.5 && Math.abs(partial - span()) < 1e-5);
    assert.ok(point(91).y < point(72).y,'稳飞时翼尖低于翼根');
    assert.ok(mesh.material.maskNode, '展开应按原模横坐标裁切');
    assert.ok(roll() < 0 && roll() > -0.2, '过 ±π 仍须向原方向小幅侧倾');
    for (const turn of [0, -1, 1]) for (let i = 1; i < 64; ++i) {
        const open = Math.min(i, 64 - i) / 32;
        player.rotation.y += turn * 0.04;
        frame(open, false, i / 30, turn && i > 32 ? open : 1);
        const neck = player.worldToLocal(world('首'));
        const anchor = player.worldToLocal(point(72)).sub(neck);
        assert.ok(anchor.z < -0.06 && anchor.z > -0.19 && Math.abs(anchor.y) < 0.11 && Math.abs(anchor.x) < 0.025,
            `翼根不在颈下背部：${anchor.toArray()}`);
        for (const j of [71, 72, 25, 24]) assert.ok(point(j).distanceTo(point(j + 131)) < 1e-5, '翼根裂开');
        if (i === 32 && turn) assert.ok(roll() * turn < -0.06 && Math.abs(roll()) < .30, '转向时轻微侧倾');
    }
    frame(0);
    assert.ok(!sail.root.visible);
    frame(1);
    frame(1, true);
    assert.ok(!sail.root.visible);
});

test('原 FBX 中心平移后仍共面；扣、下羽、翼尖与透贴边缘的原始距离不因开度改变', t => {
    const { sail, frame, finish, mesh, point } = flight(t);
    t.after(sail.dispose);finish();
    // 独立读源 FBX 的 X/Z；只对整体比例归一，不能只保留翼展数字。
    for (const open of [.1,.45,.9,1,.6,.2]) {
        frame(open);
        const unit=point(91).distanceTo(point(222))/3.10202;
        for(const [i,x,y] of [[35,.496506,-.360982],[91,1.55101,-.230544],[130,.237187,-1.979185]]){
            assert.ok(Math.abs(point(i).distanceTo(point(72))/unit-Math.hypot(x,y))<.00001,`羽片 ${i} 失真`);
        }
        const a=mesh.geometry.attributes.position;
        for(let i=0;i<a.count;i++)assert.ok(Math.abs(a.getZ(i))<1e-5);
    }
});

test('稳飞与转向：后发在翼外、披风在翼内；二者有轻微风动，不影响地面姿势', t => {
    const { player, sail, frame, finish } = flight(t);
    t.after(sail.dispose);finish();
    const depth=n=>-sail.root.worldToLocal(world(n)).z*sail.root.scale.x;
    const samples=[];
    for(let i=0;i<120;i++){
        player.rotation.y+=i<40?.025:-.02;
        frame(1);
        for(const side of ['左','右'])for(const part of ['F_6_1','F_15_1','F2_10_1'])
            assert.ok(depth(side+part)>.015,`背发 ${part} 未在翼外`);
        for(const level of [1,5,9])for(const col of [1,2,4,5])
            assert.ok(depth(`pf_${level}_${col}`)<-.01,`披风 ${level}/${col} 翻出`);
        samples.push([depth('左F_15_1'),depth('pf_9_4'),sail.root.rotation.x]);
    }
    for(const i of [0,1,2]){
        const values=samples.map(v=>v[i]),swing=Math.max(...values)-Math.min(...values);
        assert.ok(swing>.003 && swing<.13,`部位 ${i} 风动范围异常：${swing}`);
    }
    m.update(.2);const base=bones.map(b=>b.quaternion.clone());frame(0);
    assert.ok(bones.every((b,i)=>b.quaternion.equals(base[i])));
});

test('角色卸载后贴图才到，不重新挂载', t => {
    const { player, sail, finish } = flight(t);
    sail.dispose();
    finish();
    assert.deepEqual(player.children, [m.root]);
});

test('长按到着地：翼出现前后发已在外，侧袖不能翻过羽片，接地后平滑撤掉风力', t => {
    const { player,sail,finish }=flight(t);finish();t.after(sail.dispose);
    const s=createLocomotion(), apply=bindLocomotionPose(bones);
    let previous,landing=false,visible=0;
    for(let i=0;i<136;i++){
        const held=false;
        stepLocomotion(s,{dt:1/60,groundY:0,walkY:0,waterY:0,depth:0,speed:1,pressed:i===0||i===10,held,teleport:false});
        m.update(.2);apply(s);
        // 模拟侧袖受次级解算向上抬，角色主骨和真实蒙皮层级不变。
        if(s.glideWeight===1)bone('左x_0_0').rotation.z+=.42;
        sail.update(s,1/60,held);player.updateMatrixWorld(true);
        const depth=n=>-sail.root.worldToLocal(world(n)).z;
        const tip=player.worldToLocal(world('左F_15_1'));
        if(sail.root.visible){
            ++visible;
            assert.ok(depth('左F2_7_1')>0,'翼出现时背发不应从翼内穿出');
            assert.ok(depth('左x_12_0')<0,'袖口必须留在翼内');
        }
        if(s.landingTime>=0){landing=true;assert.ok(tip.distanceTo(previous)<.13,`着地发尾跳变 ${tip.distanceTo(previous)}`);}
        previous=tip;
    }
    assert.ok(landing&&visible>30);
});

test('向前滑翔急收翼时，长带与披肩不能随前一帧惯性甩到发梢上方', t => {
    const {player,sail,finish}=flight(t);finish();t.after(sail.dispose);
    const apply=bindLocomotionPose(bones);
    for(const glideWeight of [1,.6,.2,.05]){
        const s={...createLocomotion(),mode:'fall',airWeight:1,glideWeight,glideTime:.8};
        m.update(1);apply(s);
        for(const n of ['左qd_0_1','左pj_0_1'])bone(n).rotation.x=1.6;
        sail.update(s,1/60);player.updateMatrixWorld(true);
        for(const n of ['左qd_15_1','左pj_10_1'])assert.ok(sail.root.worldToLocal(world(n)).z>0,`${n} 翻到翼外`);
    }
});
