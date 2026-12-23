import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { existsSync } from 'node:fs';

const source = new URL('../src/components/camera/venueView.ts', import.meta.url);
const mod = existsSync(source) ? await import(source) : {};
const { venueView, venueFrameStep, VENUE_AZIMUTH, VENUE_DISTANCE, VENUE_CAMERA_HEIGHT, VENUE_LOOK_HEIGHT } = mod;

test('宴会取景几何：绕角色 20°、3.4 m、高 1.8 m，看向上方 1.12 m', () => {
    assert.equal(typeof venueView, 'function', '缺少 venueView');
    const charY = 0.34;
    const v = venueView(0, charY, -10);
    assert.ok(Math.abs(VENUE_AZIMUTH - 20 * Math.PI / 180) < 1e-9);
    assert.equal(VENUE_DISTANCE, 3.4);
    assert.equal(VENUE_CAMERA_HEIGHT, 1.8);
    assert.equal(VENUE_LOOK_HEIGHT, 1.12);
    assert.ok(Math.abs(Math.hypot(v.x, v.z + 10) - 3.4) < 1e-9, '水平距离应为 3.4 m');
    assert.ok(Math.abs(Math.atan2(-v.x, -(v.z + 10)) - VENUE_AZIMUTH) < 1e-9, '方位角应为 20°');
    assert.ok(Math.abs(v.y - (charY + 1.8)) < 1e-9, '机位高应为角色脚上方 1.8 m');
    assert.ok(Math.abs(v.lookY - (charY + 1.12)) < 1e-9, '注视点高应为角色脚上方 1.12 m');
    assert.equal(v.lookX, 0);
    assert.equal(v.lookZ, -10);
});

test('会场机位：蛋糕在角色右侧并高出头饰，蛋糕主体落在画内（横屏/竖屏）', () => {
    const [bx, bz] = [0, -6.61];
    for (const aspect of [16 / 9, 4 / 3, 9 / 16]) {
        for (const lookY of [undefined, 1.0]) {
            const v = venueView(0, 0, -10, lookY);
            const camera = new PerspectiveCamera(45, aspect, 0.1, 2000);
            camera.position.set(v.x, v.y, v.z);
            camera.lookAt(v.lookX, v.lookY, v.lookZ);
            camera.updateMatrixWorld(true);
            const project = (px, py, pz) => new Vector3(px, py, pz).project(camera);
            const head = project(0, 1.55, -10);
            const headdress = project(0, 1.85, -10);
            const cakeBase = project(bx, 0.78, bz);
            const cakeMid = project(bx, 1.5, bz);
            const cakeTop = project(bx, 2.33, bz);
            assert.ok(cakeMid.x - head.x > 0.15, `${aspect}/${lookY}: 蛋糕未避开角色（${cakeMid.x.toFixed(3)} vs ${head.x.toFixed(3)}）`);
            assert.ok(cakeTop.y > headdress.y + 0.05, `${aspect}/${lookY}: 蛋糕顶未高出头饰（${cakeTop.y.toFixed(3)} vs ${headdress.y.toFixed(3)}）`);
            assert.ok(cakeBase.y > -0.9 && cakeTop.y < 0.95, `${aspect}/${lookY}: 蛋糕纵向越界 ${cakeBase.y.toFixed(3)}..${cakeTop.y.toFixed(3)}`);
            assert.ok(cakeBase.x > -0.95 && cakeMid.x < 0.95, `${aspect}/${lookY}: 蛋糕横向越界`);
            assert.ok(Math.abs(head.x) < 0.5, `${aspect}/${lookY}: 角色挤到画边`);
        }
    }
});

test('宴会取景状态机：到场只取景一次，走远再回来才重新武装，全屏界面不抢镜头', () => {
    assert.equal(typeof venueFrameStep, 'function', '缺少 venueFrameStep');
    const s = { framed: false };
    assert.equal(venueFrameStep(s, 'quest', 0, 0, false), false, '非宴会阶段不取景');
    assert.equal(venueFrameStep(s, 'letter', 0, 0, false), false);
    assert.equal(venueFrameStep(s, 'feast', 1.5, 0, false), false, '离蛋糕台太远不取景');
    assert.equal(venueFrameStep(s, 'feast', 0.2, 0, true), false, '合影/对话/写信/相册/ALT 期间不抢镜头');
    assert.equal(venueFrameStep(s, 'feast', 0.2, 0, false), true, '到场取景一次');
    assert.equal(venueFrameStep(s, 'feast', 0.1, 0, false), false, '取景后不覆盖用户手控');
    assert.equal(venueFrameStep(s, 'feast', 1.2, 0, false), false, '小幅走动不重新取景');
    assert.equal(venueFrameStep(s, 'done', 0.2, 0, false), false, '切蛋糕后同一次到场不再重取景');
    assert.equal(venueFrameStep(s, 'feast', 2.1, 0, false), false, '走远重新武装');
    assert.equal(venueFrameStep(s, 'feast', 0.2, 0, false), true, '再次到场重新取景');
    assert.equal(venueFrameStep(s, 'quest', 0.2, 0, false), false, '回到委托阶段重置');
    assert.equal(venueFrameStep(s, 'done', 0.2, 0, false), true, '重新进入宴会阶段可再取景一次');
    // 冻结期间保持未取景：关闭合影后立刻补取景。
    const t = { framed: false };
    assert.equal(venueFrameStep(t, 'feast', 0, 0, true), false);
    assert.equal(venueFrameStep(t, 'feast', 0, 0, true), false);
    assert.equal(venueFrameStep(t, 'feast', 0, 0, false), true);
    assert.equal(venueFrameStep(t, 'feast', 0, 0, false), false);
});
