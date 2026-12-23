import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three/webgpu';
import {
    findPrimeApproachMesh, isPrimeApproachMesh, runPrimeApproach,
} from '../src/components/npc/primeApproach.ts';

function makeWarm() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    geometry.addGroup(0, 3, 0);
    geometry.addGroup(3, 3, 1);
    const mats = [{ userData: {}, visible: true }, { userData: {}, visible: true }];
    const mesh = new THREE.SkinnedMesh(geometry, mats);
    // 与 approachWarm 暂挂状态一致：唯一组 + 零图元，作为 scene 直接子节点。
    geometry.groups = [geometry.groups[0]];
    geometry.drawRange.start = 0;
    geometry.drawRange.count = 0;
    return mesh;
}

function makeSeat() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    geometry.addGroup(0, 3, 0);
    geometry.drawRange.count = 0; // 故意也做成零图元，确保只靠座位标记排除
    const material = { userData: { npcSeatLodMaterial: { bucket: 'b' } }, visible: true };
    const mesh = new THREE.SkinnedMesh(geometry, [material]);
    mesh.visible = true;
    return mesh;
}

function makeFullVisible() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(18), 3));
    geometry.addGroup(0, 3, 0);
    geometry.addGroup(3, 3, 1);
    const mesh = new THREE.SkinnedMesh(geometry, [{ visible: true }, { visible: true }]);
    mesh.visible = true;
    return mesh;
}

function mount({ withWarm = true, withSeat = true, withFull = true, extraWarm = false } = {}) {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    const warm = withWarm ? makeWarm() : null;
    if (warm) scene.add(warm);
    if (extraWarm) scene.add(makeWarm());
    const seat = withSeat ? makeSeat() : null;
    if (seat) scene.add(seat);
    const full = withFull ? makeFullVisible() : null;
    if (full) scene.add(full);
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    const ambient = new THREE.AmbientLight(0x404040);
    scene.add(sun, ambient);
    const group = new THREE.Group();
    const nestedLight = new THREE.PointLight(0xffffff, 1);
    const nestedMesh = makeSeat();
    group.add(nestedLight, nestedMesh);
    scene.add(group);
    return { scene, camera, warm, seat, full, sun, ambient, group, nestedLight, nestedMesh };
}

function makeRenderer(m, opts = {}) {
    const log = { compile: [], render: [] };
    let target = opts.target === undefined ? { isRenderTarget: true, name: 'scene-pass' } : opts.target;
    const initialized = opts.initialized ?? true;
    const backend = opts.backend ?? { isWebGPUBackend: true };
    const proto = {
        render(s, c) {
            log.render.push({
                self: this, scene: s, camera: c,
                childrenRef: s.children, children: s.children.slice(),
                warmVisible: m.warm ? m.warm.visible : null,
                target,
            });
            if (opts.onRender) opts.onRender(s, c, this, log);
        },
    };
    const gl = Object.create(proto);
    gl.backend = backend;
    gl.hasInitialized = () => initialized;
    gl.getRenderTarget = () => target;
    if (!opts.noCompileAsync) {
        gl.compileAsync = (s, c) => {
            log.compile.push({
                scene: s, camera: c, children: s.children.slice(),
                warmVisible: m.warm ? m.warm.visible : null,
                warmParent: m.warm ? m.warm.parent : null,
                target,
            });
            if (opts.compileAsync) return opts.compileAsync(s, c);
            return Promise.resolve();
        };
    }
    if (opts.noGetRenderTarget) delete gl.getRenderTarget;
    if (opts.noHasInitialized) delete gl.hasInitialized;
    return { gl, log, proto, getTarget: () => target, setTarget: (t) => { target = t; } };
}

const originalRender = (r) => r.proto.render;

test('唯一零图元站姿模型检测：排除座位轻量角色、可见完整模型、非蒙皮与多候选', () => {
    const m = mount();
    assert.equal(findPrimeApproachMesh(m.scene), m.warm);
    assert.equal(isPrimeApproachMesh(m.warm, m.scene), true);
    assert.equal(isPrimeApproachMesh(m.seat, m.scene), false, '座位轻量角色（npcSeatLodMaterial）必须排除');
    assert.equal(isPrimeApproachMesh(m.full, m.scene), false, '可见完整模型（groups>1 / drawRange 非 0）不匹配');
    assert.equal(isPrimeApproachMesh(m.nestedMesh, m.scene), false, '非 scene 直接子节点不匹配');
    assert.equal(isPrimeApproachMesh(m.sun, m.scene), false, '非蒙皮不匹配');

    // 材质数组里任一位置上带座位标记都排除。
    m.seat.material = [{ userData: {} }, { userData: { npcSeatLodMaterial: {} } }];
    assert.equal(isPrimeApproachMesh(m.seat, m.scene), false);
    // 座位标记去掉后，零图元单组也会被当作候选；因此两个候选必须返回 null。
    m.seat.material = [{ userData: {}, visible: true }];
    assert.equal(findPrimeApproachMesh(m.scene), null, '多于一个候选时不猜');
    m.seat.visible = false;
    assert.equal(findPrimeApproachMesh(m.scene), m.warm);

    m.warm.visible = false;
    assert.equal(findPrimeApproachMesh(m.scene), null, '不可见不是待编译模型');
    m.warm.visible = true;
    m.warm.geometry.groups = [m.warm.geometry.groups[0], { start: 3, count: 3, materialIndex: 1 }];
    assert.equal(findPrimeApproachMesh(m.scene), null);
    m.warm.geometry.groups = [m.warm.geometry.groups[0]];
    m.warm.geometry.drawRange.count = Infinity;
    assert.equal(findPrimeApproachMesh(m.scene), null, '已升档可见模型绝不匹配');
});

test('真实离屏 target：临时只含预热 mesh + 直接灯光、同步恢复 children/visible/render/target', () => {
    const m = mount();
    const { gl, log, proto } = makeRenderer(m);
    const original = originalRender({ gl, proto });
    assert.equal(Object.hasOwn(gl, 'render'), false, '初始 render 继承自原型');
    const childrenRef = m.scene.children;
    const order = m.scene.children.slice();
    const seatVisible = m.seat.visible;
    const fullVisible = m.full.visible;
    const warmParent = m.warm.parent;
    let wrappedDuringRun = null;

    runPrimeApproach(gl, m.scene, () => {
        wrappedDuringRun = gl.render;
        assert.notEqual(gl.render, original, '仅在本次 pp.pipeline.render() 内挂钩');
        gl.render(m.scene, m.camera);
    }, true);

    assert.equal(log.compile.length, 1);
    const compile = log.compile[0];
    assert.equal(compile.scene, m.scene);
    assert.equal(compile.camera, m.camera);
    assert.deepEqual(compile.children, [m.warm, m.sun, m.ambient],
        '编译时只含预热 mesh + scene 直接灯光（不含座位/完整模型/嵌套组/嵌套灯光）');
    assert.equal(compile.warmVisible, true, '编译时预热网格仍可见（靠零图元不产图）');
    assert.equal(compile.warmParent, m.scene, '不修改 parent');
    assert.equal(compile.target, gl.getRenderTarget(), '使用当前真实离屏 target，不主动切换');

    assert.equal(log.render.length, 1);
    const render = log.render[0];
    assert.equal(render.self, gl);
    assert.equal(render.childrenRef, childrenRef, '原 render 看到原 children 数组引用');
    assert.deepEqual(render.children, order, '原 render 看到完整 scene 子节点与顺序');
    assert.equal(render.warmVisible, false, '原同步 render 期间临时隐藏零图元模型');
    assert.equal(m.seat.visible, seatVisible, '座位轻量角色不受影响');
    assert.equal(m.full.visible, fullVisible, '已升档/可见模型绝不隐藏');
    assert.equal(render.target, compile.target, '全程不切 target');

    assert.equal(gl.render, original, '同步返回前恢复原 render 方法');
    assert.equal(Object.hasOwn(gl, 'render'), false, '继承方法不残留自有属性');
    assert.equal(m.scene.children, childrenRef, 'children 原数组引用恢复');
    assert.deepEqual(m.scene.children, order, 'children 顺序恢复');
    assert.equal(m.warm.visible, true, 'visible 恢复');
    assert.equal(m.warm.parent, warmParent, 'parent 保持 scene');
    assert.equal(m.wrappedDuringRun !== original, true);
});

test('一帧多次 pass：每个真实-target 的 scene render 走路径，其它 scene / 无 target 直接透传', () => {
    const m = mount();
    const other = new THREE.Scene();
    const { gl, log, proto } = makeRenderer(m);
    const original = proto.render;
    const childrenRef = m.scene.children;
    const order = m.scene.children.slice();

    runPrimeApproach(gl, m.scene, () => {
        gl.render(m.scene, m.camera); // pass 1：真实离屏 target
        gl.render(other, m.camera); // 其它 scene：不编译、不改它的 children
        const rt = gl.getRenderTarget();
        // 无 target（画布直出）：只透传，不编译、不隐藏
        gl.getRenderTarget = () => null;
        gl.render(m.scene, m.camera);
        gl.getRenderTarget = () => rt;
        gl.render(m.scene, m.camera); // pass 2：再次真实离屏 target
    }, true);

    assert.equal(log.compile.length, 2, '真实 target 的 scene pass 各自触发一次');
    assert.equal(log.render.length, 4);
    assert.equal(log.render[1].scene, other);
    assert.equal(log.render[2].warmVisible, true, '无 target 时走原路径，不隐藏模型');
    assert.equal(log.render[3].warmVisible, false);
    for (const c of log.compile) {
        assert.deepEqual(c.children, [m.warm, m.sun, m.ambient]);
        assert.equal(c.warmParent, m.scene);
    }
    assert.equal(gl.render, original);
    assert.equal(m.scene.children, childrenRef);
    assert.deepEqual(m.scene.children, order);
    assert.equal(m.warm.visible, true);
});

test('门控与无目标：关闭/未初始化/非 WebGPU/缺 compileAsync/无 target/无候选均走原路径且不挂钩', () => {
    const cases = [
        { name: '?asyncnpc=0', opts: {}, enabled: false },
        { name: '未初始化', opts: { initialized: false } },
        { name: 'WebGL 回退后端', opts: { backend: { isWebGPUBackend: false } } },
        { name: '缺 compileAsync', opts: { noCompileAsync: true } },
        { name: '缺 getRenderTarget', opts: { noGetRenderTarget: true } },
        { name: '缺 hasInitialized', opts: { noHasInitialized: true } },
        { name: '无离屏 target', opts: { target: null } },
        { name: '只有座位零图元（无预热模型）', mountOpts: { withWarm: false } },
        { name: '多个预热候选', mountOpts: { extraWarm: true } },
    ];
    for (const c of cases) {
        const m = mount(c.mountOpts || {});
        const r = makeRenderer(m, c.opts);
        const original = originalRender({ gl: r.gl, proto: r.proto });
        const expectNoHook = c.name !== '无离屏 target';
        let calls = 0;
        runPrimeApproach(r.gl, m.scene, () => {
            calls++;
            // 原路径内部再调 gl.render 应保持未包装
            if (expectNoHook) assert.equal(r.gl.render, original, `${c.name}: 回调内不挂钩`);
            r.gl.render(m.scene, m.camera);
        }, c.enabled === undefined ? true : c.enabled);
        assert.equal(calls, 1, c.name);
        assert.equal(r.log.render.length, 1, c.name);
        assert.equal(r.log.compile.length, 0, c.name);
        assert.equal(r.log.render[0].warmVisible, m.warm ? true : null, c.name);
        assert.equal(r.gl.render, original, c.name);
        if (c.opts?.target === null) {
            // 无 target 时挂钩仅在本次回调内存在（属于目标门控，不触发编译/隐藏）
            assert.equal(r.log.render[0].childrenRef, m.scene.children, c.name);
        }
    }
});

test('异常恢复：原 render 抛错也恢复 mesh.visible 与 gl.render；承诺拒绝/同步抛错后停用走同步路径', async () => {
    // 1) 原 render 抛错
    {
        const m = mount();
        const r = makeRenderer(m, { onRender: () => { throw new Error('draw failed'); } });
        const original = originalRender({ gl: r.gl, proto: r.proto });
        const childrenRef = m.scene.children;
        const order = m.scene.children.slice();
        assert.throws(() => runPrimeApproach(r.gl, m.scene, () => r.gl.render(m.scene, m.camera), true), /draw failed/);
        assert.equal(m.warm.visible, true);
        assert.equal(r.gl.render, original);
        assert.equal(m.scene.children, childrenRef);
        assert.deepEqual(m.scene.children, order);
    }

    // 2) compileAsync promise 拒绝：被捕获、停用，下一帧不挂钩且走原同步路径
    {
        const warn = console.warn;
        console.warn = () => {};
        try {
            const m = mount();
            const r = makeRenderer(m, { compileAsync: () => Promise.reject(new Error('compile failed')) });
            const original = originalRender({ gl: r.gl, proto: r.proto });
            runPrimeApproach(r.gl, m.scene, () => r.gl.render(m.scene, m.camera), true);
            assert.equal(r.log.compile.length, 1);
            assert.equal(r.log.render[0].warmVisible, false);
            assert.equal(r.gl.render, original);
            assert.equal(m.warm.visible, true);
            await new Promise((resolve) => setImmediate(resolve));

            // 下一帧：compileAsync 不再调用，原 render 直接收到可见的预热模型
            let inside = null;
            runPrimeApproach(r.gl, m.scene, () => {
                inside = r.gl.render === original;
                r.gl.render(m.scene, m.camera);
            }, true);
            assert.equal(inside, true, '停用后不挂钩');
            assert.equal(r.log.compile.length, 1, '不重复调度');
            assert.equal(r.log.render[1].warmVisible, true, '走原同步路径');
            assert.equal(r.gl.render, original);
            assert.equal(m.warm.visible, true);
        } finally {
            console.warn = warn;
        }
    }

    // 3) compileAsync 同步抛错：本帧走原同步渲染（不隐藏），之后停用
    {
        const warn = console.warn;
        console.warn = () => {};
        try {
            let attempts = 0;
            const m = mount();
            const r = makeRenderer(m, {
                compileAsync: () => { attempts++; throw new Error('compile sync boom'); },
            });
            const original = originalRender({ gl: r.gl, proto: r.proto });
            const childrenRef = m.scene.children;
            runPrimeApproach(r.gl, m.scene, () => r.gl.render(m.scene, m.camera), true);
            assert.equal(attempts, 1);
            assert.equal(r.log.render[0].warmVisible, true, '同步失败本帧直接原同步路径');
            assert.equal(m.scene.children, childrenRef);
            assert.equal(r.gl.render, original);
            runPrimeApproach(r.gl, m.scene, () => r.gl.render(m.scene, m.camera), true);
            assert.equal(attempts, 1, '失败后停用，不再尝试异步编译');
            assert.equal(r.log.render[1].warmVisible, true);
        } finally {
            console.warn = warn;
        }
    }
});

test('不嵌套挂钩：回调内再次 runPrimeApproach 不覆盖外层钩子、不重复安装', () => {
    const m = mount();
    const r = makeRenderer(m);
    const original = originalRender({ gl: r.gl, proto: r.proto });
    let innerCalled = false;
    let outerWrapper = null;
    runPrimeApproach(r.gl, m.scene, () => {
        r.gl.render(m.scene, m.camera);
        outerWrapper = r.gl.render;
        runPrimeApproach(r.gl, m.scene, () => {
            innerCalled = true;
            assert.equal(r.gl.render, outerWrapper, '内层不覆盖外层钩子');
        }, true);
        assert.equal(r.gl.render, outerWrapper);
    }, true);
    assert.equal(innerCalled, true);
    assert.equal(r.gl.render, original);
    assert.equal(Object.hasOwn(r.gl, 'render'), false);
    assert.equal(m.warm.visible, true);
    assert.equal(r.log.compile.length, 1);
});
