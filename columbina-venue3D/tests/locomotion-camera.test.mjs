import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { existsSync } from 'node:fs';

const source = new URL('../src/components/camera/openingView.ts', import.meta.url);
const { openingView } = existsSync(source) ? await import(source) : {};
test('默认开场与窄屏：主角全身在画内，书桌不被主角挡住，也不挤到画外', () => {
    for (const aspect of [16 / 9, 4 / 3, 9 / 16]) {
        const camera = new PerspectiveCamera(45, aspect, 0.1, 2000);
        const { x, y, z, leadX, leadZ } = openingView(aspect);
        camera.position.set(x, y, z - 10);
        camera.lookAt(leadX, 1, leadZ - 10);
        camera.updateMatrixWorld(true);
        const feet = new Vector3(0, 0, -10).project(camera);
        const head = new Vector3(0, 1.62, -10).project(camera);
        const desk = new Vector3(-8.6, 1, -3.2).project(camera);
        assert.ok(feet.y > -0.9 && head.y < 0.9 && head.y - feet.y > 0.63);
        assert.ok(feet.x < -0.05 && feet.x > -0.5 && desk.x > 0.1 && desk.x < 0.79);
    }
});
