import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import ts from 'typescript';
import * as three from 'three/webgpu';

// CPU 集成：只替换 React 挂载和模型/GPU，跑生产帧循环、键盘映射、运动、导航和互动。
// 真实骨架合成另见 locomotion-pose.test.mjs。
const win = Object.assign(new EventTarget(), { location: { search: '' } });
globalThis.window = win;
const src = new URL('../src/', import.meta.url);
const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === '@core') return next(new URL('../packages/three-core/src/input/InputSystem.ts', import.meta.url).href, ctx);
    if (ctx.parentURL?.startsWith(src.href) && id.startsWith('.') && !id.endsWith('.ts')) id += '.ts';
    return next(id, ctx);
} });
const require = createRequire(import.meta.url);
const frames = [], layouts = [], refs = [];
const camera = new three.PerspectiveCamera(45, 16 / 9);
const state = { isControlEnabled: true, phase: 'letter', accepted: [], delivered: [], dialog: null,
    photo: null, writingIndex: -1, showToast() {} };
const store = Object.assign(select => select(state), { getState: () => state });
const modules = {
    react: { useEffect() {}, useLayoutEffect: fn => layouts.push(fn),
        useRef: current => { const ref = { current }; refs.push(ref); return ref; } },
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@react-three/fiber': { useFrame: (fn, priority = 0) => frames.push({ fn, priority }), useThree: () => ({ camera }) },
    'three/webgpu': three, three,
    gameStore: { useGameStore: store, selectMoveFrozen: () => false },
    questStore: { useGameStore2: store },
    uniforms: { uTime: { value: 0 } },
    // 任务8：角色帧按 visit 状态调用月亮船碰撞；本测试只验证地面边界，船碰撞用空实现。
    crescentBoat: { pushMoonBoat: () => false },
};
for (const path of ['core/utils/query', 'core/input/controls', 'core/venueRing', 'core/world/treeCollide',
    'core/world/banquetCollision', 'core/world/decorCollision', 'core/world/ranges', 'core/world/moonVoyage', 'core/world/moonPanel',
    'core/worldWrap', 'core/worldRegions', 'core/world/waterState', 'core/world/locomotion', 'core/world/keepOut',
    'core/game/layout', 'core/world/trip', 'core/characterRenderLayer', 'core/characterBrightness', 'components/character/config',
    'components/columbina/secondaryMotion']) {
    modules[path.split('/').at(-1)] = await import(new URL(path + '.ts', src));
}
hooks.deregister();
function load(path) {
    const source = readFileSync(new URL(path, src), 'utf8');
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    } });
    const exports = {};
    new Function('require', 'exports', 'window', outputText)(
        id => modules[id] ?? modules[id.split('/').at(-1)] ?? {}, exports, win);
    return exports;
}
modules.solveCam = load('components/character/utils/solveCam.ts');
modules.interact = load('core/game/interact.ts');
modules.autowalk = load('core/game/autowalk.ts');
const { input, keyBindings } = modules.controls;
const { navState, startNav } = modules.autowalk;
const { registerInteractable, interactState } = modules.interact;
const { MmdCharacter } = load('components/columbina/MmdCharacter.tsx');
const { GameLayer } = load('components/game/GameLayer.tsx');
const { KeyboardMapper } = load('../packages/three-core/src/components/input/KeyboardMapper.tsx');
const player = new three.Group();
MmdCharacter({});
// 角色组件前两个 ref 分别是 group 和异步加载器的结果。
state.characterRef = refs[0];
state.characterRef.current = player;
refs[1].current = { ready: true, pipeline: { prepareRender() {} }, applyLocomotionPose() {},
    model: { root: new three.Group(), mesh: { skeleton: { bones: [] } }, update() {} } };
layouts.forEach(fn => fn());
GameLayer();
frames.sort((a, b) => a.priority - b.priority);
modules.react.useEffect = fn => fn();
KeyboardMapper({ input, keyMap: keyBindings });
const key = (code, down) => win.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }));
const motion = player.userData.locomotion;
const step = (n = 1, hz = 30) => {
    for (let i = 0; i < n; ++i) for (const { fn } of frames) fn({}, 1 / hz);
};
const target = { id: 'shallow', x: 0, z: -167, stopDist: 1.5, enabled: () => true, hint: () => '' };
registerInteractable(target);

test('拖住摇杆时点上船：卸载触控组件不残留前进、跑步或模拟轴',()=>{
    const cleanup=[];
    const saved=modules.react.useEffect;
    modules.react.useEffect=fn=>cleanup.push(fn());
    try {
        const {TouchJoystick}=load('core/input/TouchJoystick.tsx');
        const ui=TouchJoystick({input,actions:{forward:'MoveForward',backward:'MoveBackward',left:'RotateLeft',right:'RotateRight',run:'Run'}});
        const stick=ui.props.children[0].props;
        stick.ref.current={getBoundingClientRect:()=>({left:0,top:0,width:100,height:100})};
        stick.onPointerDown({pointerId:1,currentTarget:{setPointerCapture(){}},clientX:60,clientY:0});
        assert.ok(input.isPressed('MoveForward')&&input.isPressed('Run')&&input.getAxis('vertical')>.9);
        cleanup.forEach(fn=>fn());
        assert.ok(!input.isPressed('MoveForward')&&!input.isPressed('Run')&&!input.getAxis('vertical')&&!input.getAxis('horizontal'));
    } finally {modules.react.useEffect=saved;input.setAxis('vertical',0);input.setAxis('horizontal',0);input.setButton('MoveForward',false);input.setButton('Run',false);}
});

test('真实角色帧：仅空中月台启用圆墙、双脚贴台，回地面再走不受限制',()=>{
    const {moon}=modules.moonPanel;
    try {
        assert.ok(moon.start({x:-130,y:12,z:87}));moon.step(20.4);
        win.__game.warp(0,-9.4);step();
        assert.equal(motion.groundY,26);
        key('KeyW',true);step(30);
        assert.ok(player.position.z>=-9.5 && player.position.z< -9.45);
        moon.reset();win.__game.warp(0,-9.5);step(30);
        assert.ok(player.position.z< -10 && motion.groundY<1);
    } finally {moon.reset();key('KeyW',false);step(12);}
});

test('会场树环副本在原地推出，不能穿过树干或跳回母本',()=>{
    const {x,z,r}=modules.venueRing.treeColliders()[0];
    const push=(ox,oz)=>{
        win.__game.warp(x+ox,z+oz+r+.36);step();
        key('KeyW',true);step(8);key('KeyW',false);
        const d=Math.hypot(player.position.x-x-ox,player.position.z-z-oz);
        step(12); return d;
    };
    const base=push(0,0),copy=push(768,-544);
    assert.ok(base>=r && Math.abs(copy-base)<.001,`${base} vs ${copy}`);
});

test('角色在石桌副本上移动，推出量与原点一致且不跳回原点',()=>{
    const [x,z]=modules.layout.DESK_XZ;
    function stepAt(dx,dz) {
        win.__game.warp(x+dx,z+dz);step();
        key('KeyW',true);step(5);key('KeyW',false);
        const delta = [player.position.x-x-dx, player.position.z-z-dz];
        step(12);
        return delta;
    }
    const base=stepAt(0,0), copy=stepAt(-768,544);
    assert.ok(Math.hypot(...base)>.7);
    assert.ok(Math.hypot(copy[0]-base[0],copy[1]-base[1])<.001,`${base} vs ${copy}`);
});

test('宴会左树与月牙石桌排除区重叠：真实角色帧把玩家推出两者之外，不夹在缝里',()=>{
    const { registerDecorColliders } = modules.decorCollision;
    const [tx,tz]=[-8.8,-4.21];
    const release=registerDecorColliders(new three.Group(),[{x:tx,z:tz,r:.17,y:-1,h:6}]);
    const [dx,dz]=modules.layout.DESK_XZ, cos=Math.cos(modules.layout.DESK_YAW), sin=Math.sin(modules.layout.DESK_YAW);
    const {DESK_HALF_X,DESK_HALF_Z}=modules.keepOut;
    const deskQ=(x,z)=>{
        const wx=x-dx, wz=z-dz;
        const lx=wx*cos-wz*sin, lz=wx*sin+wz*cos;
        return Math.hypot(lx/(DESK_HALF_X+.3),lz/(DESK_HALF_Z+.3));
    };
    const outside=(x,z)=>Math.hypot(x-tx,z-tz)>=.17+.3-1e-3 && deskQ(x,z)>=1-1e-3;
    try {
        const starts=[];
        for(let k=0;k<12;k++){
            const a=k*Math.PI*2/12;
            const sx=tx+Math.cos(a)*1.25, sz=tz+Math.sin(a)*1.25;
            if(outside(sx,sz)) starts.push([sx,sz]);
        }
        assert.ok(starts.length>=4,`外侧起点不足 ${starts.length}`);
        for(const [sx,sz] of starts){
            win.__game.warp(sx,sz); step();
            camera.rotation.y=Math.atan2(-(tx-sx),-(tz-sz));
            key('KeyW',true);
            let worstTree=Infinity, worstDesk=Infinity;
            for(let i=0;i<60;i++){
                step();
                const x=player.position.x, z=player.position.z;
                worstTree=Math.min(worstTree,Math.hypot(x-tx,z-tz)-(.17+.3));
                worstDesk=Math.min(worstDesk,deskQ(x,z)-1);
            }
            key('KeyW',false); step(8);
            assert.ok(worstTree>-.02,`穿进左树 ${worstTree.toFixed(3)} @${sx.toFixed(2)},${sz.toFixed(2)}`);
            assert.ok(worstDesk>-.02,`穿进月牙桌 ${worstDesk.toFixed(3)} @${sx.toFixed(2)},${sz.toFixed(2)}`);
        }
    } finally {
        key('KeyW',false);
        release();
        step(8);
    }
});

test('触发导航后穿过真湖，从深水游到浅水目标恢复互动；跳跃或传送立即打断导航', () => {
    win.__game.warp(0, -151);
    step();
    assert.equal(motion.mode, 'swim');
    startNav(target);
    step(30);
    assert.equal(motion.mode, 'swim');
    assert.ok(motion.effort > 0.6 && navState.target);
    step(360);
    assert.equal(navState.lastResult, 'arrived');
    assert.equal(motion.mode, 'wade');
    assert.equal(interactState.id, 'shallow');
    startNav({ ...target, z: -151 });
    key('Space', true);
    step();
    assert.equal(motion.mode, 'jump');
    assert.equal(navState.lastResult, 'user');
    assert.equal(interactState.id, null);
    startNav(target);
    win.__game.warp(0, -132);
    step();
    assert.equal(navState.target, null);
    assert.equal(motion.mode, 'ground');
    assert.equal(motion.speed, 0);
    assert.equal(motion.airWeight, 0);
    key('Space', false);
});

test('相机转向后 W 沿新方向移动，打开相册时按键不推人，也不在关闭后补跳', () => {
    win.__game.warp(0, -10);
    step();
    camera.rotation.y = Math.PI / 2;
    key('KeyW', true);
    step(12);
    assert.ok(player.position.x < -0.1);
    assert.ok(Math.abs(player.position.z + 10) < 1e-5);
    const x = player.position.x;
    state.albumOpen = true;
    key('Space', true);
    step(5);
    assert.equal(player.position.x, x);
    key('KeyW', false);
    state.albumOpen = false;
    step(5);
    assert.equal(motion.mode, 'ground');
    key('Space', false);
});

test('原地跳跃后空中再按空格展开滑翔，落地后不会自动补走一整步', () => {
    win.__game.warp(0, -10);
    player.rotation.y = 0;
    step();
    key('Space', true);
    step(1);
    key('Space', false);
    step(6);
    key('Space', true);
    step(1);
    key('Space', false);
    step(14);
    assert.equal(motion.mode, 'glide');
    for (let i = 0; i < 60 && !motion.contact; ++i) step();
    assert.equal(motion.mode, 'ground');
    const z = player.position.z;
    assert.ok(z > -9.4);
    step(30);
    assert.equal(player.position.z, z, '滑翔的水平速度不能误触发松开 WASD 的地面收尾');
});

test('W 起步、松开：不同帧率的位移、朝向和速度均应对齐原 60 Hz 实测值', () => {
    const { solveCam } = modules.solveCam;
    const view = new three.PerspectiveCamera();
    for (const hz of [60, 30, 120, 144]) {
        const body = new three.Group();
        const physics = { ...modules.config.INITIAL_PHYSICS_STATE };
        const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9,
            `${hz} Hz: ${actual} 与原 60 Hz 的 ${expected} 不一致`);
        key('KeyW', true);
        for (let i = 0; i < hz / 2; ++i) solveCam(body, view, physics, 1 / hz);
        key('KeyW', false);
        close(body.position.z, -0.3563586737412825);
        close(physics.speed, 0.9576088417247838);
        close(body.rotation.y, 3.098667419698223);
        for (let i = 0; i < hz / 2; ++i) solveCam(body, view, physics, 1 / hz);
        close(body.position.x, 0.005902647462803609);
        close(body.position.z, -0.49378417208624076);
        close(physics.speed, 0.040594147975301795);
    }
});

test('减速穿过停步阈值时，长帧不吞掉最后一段距离，停稳后也不漂移', () => {
    const { solveCam } = modules.solveCam;
    const view = new three.PerspectiveCamera();
    const settle = hz => {
        const body = new three.Group();
        const physics = { ...modules.config.INITIAL_PHYSICS_STATE, speed: 1 };
        for (let i = 0; i < hz; ++i) solveCam(body, view, physics, 1 / hz);
        const distance = body.position.z;
        solveCam(body, view, physics, 1 / hz);
        assert.equal(body.position.z, distance);
        return distance;
    };
    const distance = settle(60);
    assert.ok(distance > 0.148 && distance < 0.149);
    for (const hz of [30, 120, 144]) assert.ok(Math.abs(settle(hz) - distance) < 1e-9, `${hz} Hz 停步距离不一致`);
});

test('从浅滩按 W + 跳起后空中再按空格滑入深水，未接触水面时不提前游泳，落水不连跳', () => {
    for (const hz of [30, 60, 120]) {
        win.__game.warp(0, -160.55);
        camera.rotation.y = Math.PI;
        player.rotation.y = 0;
        step(1, hz);
        assert.equal(motion.mode, 'wade');
        key('KeyW', true);
        key('Space', true);
        step(1, hz);
        key('Space', false);
        step(Math.ceil(hz / 8), hz);
        key('Space', true);
        step(1, hz);
        key('Space', false);
        step(Math.ceil(hz / 8) - 1, hz);
        assert.equal(motion.mode, 'glide');
        assert.ok(!motion.contact && !motion.canInteract, '未接触水面时保持滑翔、不提前切游泳');
        step(hz, hz);
        key('KeyW', false);
        assert.equal(motion.mode, 'swim');
        assert.ok(motion.depth > 0.95 && motion.contact && !motion.canInteract);
        assert.ok(motion.y < motion.waterY && motion.y >= motion.groundY);
    }
});

test('乘车时跑实际 MMD 帧，不能被贴地、空格、W 和水域夺回控制；离车可行走',()=>{
    const train=modules.trip.createTrip();
    win.__game.warp(train.threshold.x,train.threshold.z);step(2);
    assert.ok(train.board(player));
    key('KeyW',true);key('Space',true);
    const transfers=new Set();
    for(let i=0;i<240&&!train.menu;i++) {
        train.step(1/30);const p=player.position.clone();step();
        transfers.add(train.transfer);
        assert.ok(player.position.distanceTo(p)<.001 && motion.mode==='ground');
        if(train.door>0)assert.ok(!train.menu && !train.start());
    }
    assert.ok(transfers.has('lift') && transfers.has('walk') && train.door===0);
    assert.ok(train.start());
    for(let i=0;i<1200&&!train.canLeave;i++) {
        train.step(1/30);const p=player.position.clone();step();
        assert.ok(player.position.distanceTo(p)<.001,`地面覆盖了车厢位置 ${p.y} → ${player.position.y}`);
        assert.ok(!motion.canInteract && motion.mode==='ground');
    }
    assert.ok(train.canLeave && train.at==='残月峡');
    assert.ok(train.leave());for(let i=0;i<200&&train.player;i++){train.step(1/30);step();}
    key('KeyW',false);key('Space',false);
    assert.ok(motion.canInteract && !player.userData.riding);
});

test('山坡实键：起步渐入，抬键仍走完原步，再随收腿合成停稳，不返跳或额外推进',async()=>{
    const {ThreeMmdLoader}=await import('@yohawing/three-mmd-loader');
    const {bindSlopePose,terrainTriangles}=await import('../src/components/columbina/slope.ts');
    const loader=new ThreeMmdLoader(),asset=n=>readFileSync(new URL('../public/columbina/'+n,import.meta.url));
    const model=await loader.loadModel(asset('少女.pmx'));
    model.setAnimation((await loader.loadAnimation(asset('g5/walk_loop.vmd'))).animation);
    const box=new three.Box3().setFromObject(model.root), scale=1.62/(box.max.y-box.min.y);
    model.root.scale.setScalar(scale);model.root.position.y=-box.min.y*scale;
    player.add(model.root);
    const rig=refs[1].current,sample=terrainTriangles(modules.worldRegions.worldHeightCPU,.625);
    // Earlier frame cases used a skeleton stub. Rebind the stand cache to this PMX.
    const oldStand=refs.find(ref=>ref.current?.skel===rig.model.mesh.skeleton);
    const prevStand=oldStand?.current;
    if(oldStand)oldStand.current=null;
    const solve=bindSlopePose(model.mesh,sample,1.62);
    const knees=['左ひざD','右ひざD'].map(n=>model.mesh.skeleton.bones.find(b=>b.userData.mmdBoneName===n));
    let state;
    refs[1].current={...rig,model,applySlopePose(...args){
        const data=solve(...args);state={y:player.position.y,z:player.position.z,speed:args[2],cycle:data?.cycle,
            q:knees.map(b=>b.quaternion.clone())};return data;
    }};
    const frame=()=>{state=null;step(1,60);assert.ok(state,'未走到坡面帧驱动');return state};
    const jump=(a,b)=>Math.max(...a.q.map((q,j)=>q.angleTo(b.q[j])))*180/Math.PI;
    try {
        camera.rotation.y=Math.PI;player.rotation.y=0;
        win.__game.warp(-35,-317.5);step(70,60);
        const rest=frame();key('KeyW',true);
        const walk=Array.from({length:35},frame);key('KeyW',false);
        const end=Array.from({length:65},frame);
        assert.ok(end[0].speed===0&&end[1].speed>1,'未覆盖松键一帧速度为零、次帧收尾的分支');
        assert.ok(jump(walk.at(-1),end[0])<6 && jump(end[0],end[1])<10,`松键闪帧 ${jump(walk.at(-1),end[0])} / ${jump(end[0],end[1])}°`);
        const height=f=>f.y-modules.worldRegions.worldHeightCPU(-35,f.z);
        const chain=[walk.at(-1),...end];
        const pop=Math.max(...end.map((p,k)=>Math.abs(height(p)-height(chain[k]))));
        assert.ok(pop<.05,`松键到站定发生根骨跳变 ${pop} m/帧`);
        assert.ok(jump(rest,walk[0])<10 && jump(walk[0],walk[1])<15,'启动不能瞬间换到迈步姿势');
        const tail=end.findLastIndex(f=>f.speed>.05);assert.ok(tail>0 && tail<20);
        assert.ok(end.slice(tail+1).every((f,i)=>jump(end[tail+i],f)<16),'收腿中途腿骨跳变');
        assert.ok(end.slice(tail+1).every(f=>Math.abs(f.z-end[tail].z)<1e-6),'收腿混合另推了位移');
        assert.ok(jump(end.at(-1),end.at(-8))<.1,'停稳后膝盖仍摆动');
    } finally { key('KeyW',false);player.remove(model.root);refs[1].current=rig;if(oldStand)oldStand.current=prevStand; }
});
