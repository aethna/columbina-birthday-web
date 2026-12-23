import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { existsSync } from 'node:fs';

const source = new URL('../src/components/camera/openingView.ts', import.meta.url);
const { openingView } = existsSync(source) ? await import(source) : {};
const ASPECTS = [16 / 9, 4 / 3, 9 / 16];

/** 与 CameraViewControl.resetCamera 同口径：角色在 (0,0,-10)，看向 y = 1 + lookY。 */
function openingCamera(aspect) {
    const view = openingView(aspect);
    const camera = new PerspectiveCamera(45, aspect, 0.1,2000);
    camera.position.set(view.x, view.y, view.z - 10);
    camera.lookAt(view.leadX, 1 + (view.lookY ?? 0), view.leadZ - 10);
    camera.updateMatrixWorld(true);
    return { view, camera };
}

test('默认开场与窄屏：主角全身在画内，书桌不被主角挡住，也不挤到画外', () => {
    for (const aspect of ASPECTS) {
        const { camera } = openingCamera(aspect);
        const feet = new Vector3(0, 0, -10).project(camera);
        const head = new Vector3(0, 1.62, -10).project(camera);
        const desk = new Vector3(-8.6, 1, -3.2).project(camera);
        assert.ok(feet.y > -0.9 && head.y < 0.9 && head.y - feet.y > 0.63);
        assert.ok(feet.x < -0.05 && feet.x > -0.5 && desk.x > 0.1 && desk.x < 0.79);
    }
});

test('开场俯角 5~6°：星空球体不再被画幅上沿裁掉，角色仍在画面下半部', () => {
    for (const aspect of ASPECTS) {
        const { camera } = openingCamera(aspect);
        const dir = camera.getWorldDirection(new Vector3());
        const pitch = Math.asin(-dir.y) * 180 / Math.PI;
        assert.ok(pitch >= 5 && pitch <= 6, `${aspect}: 俯角 ${pitch.toFixed(2)}° 不在 5~6°`);
        // 提瓦特球体（camera-relative 轨道）球心仰角 atan(31.5/170)、张角 asin(15.5/171.5)。
        const centerEl = Math.atan(31.5 / 170) * 180 / Math.PI;
        const half = Math.asin(15.5 / 171.5) * 180 / Math.PI;
        const top = Math.tan((centerEl + half + pitch) * Math.PI / 180) / Math.tan(22.5 * Math.PI / 180);
        assert.ok(top < 0.98, `${aspect}: 星球上沿 NDC ${top.toFixed(3)} 出画`);
        const head = new Vector3(0, 1.62, -10).project(camera);
        assert.ok(head.y < 0.1, `${aspect}: 头部 ${head.y.toFixed(3)} 不应高于画面中心`);
    }
});

test('开场机位抬高：远处轨道横线离头饰有足够空隙，站台仍在画内', () => {
    for (const aspect of ASPECTS) {
        const { view, camera } = openingCamera(aspect);
        assert.ok(view.y >= 2.0, `开场机位高度 ${view.y} 未抬高`);
        const project = (px, py, pz) => new Vector3(px, py, pz).project(camera);
        // 头饰羽毛顶约 1.85 m；轨道在 ~70 m 外、离地约 6 m，取视线正前方同高点。
        const headdress = project(0, 1.85, -10);
        const yaw = Math.atan2(-8.6, 6.8) + 0.34 * Math.min(1, Math.max(0.2, aspect * 9 / 16));
        const rail = project(view.x + Math.sin(yaw) * 70, 6, view.z - 10 + Math.cos(yaw) * 70);
        assert.ok(rail.y - headdress.y > 0.15, `${aspect}: 轨道 ${rail.y.toFixed(3)} 贴着头饰 ${headdress.y.toFixed(3)}`);
        // 站台（世界 (-47,6,52)，相对出生点 z-10 的本地偏移）不能被俯角顶出画外。
        const station = project(-47, 6, 52);
        assert.ok(Math.abs(station.x) < 0.9 && Math.abs(station.y) < 0.8, `${aspect}: 站台 ${station.x.toFixed(3)},${station.y.toFixed(3)}`);
    }
});
