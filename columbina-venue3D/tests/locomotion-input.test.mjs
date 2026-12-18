import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// 只解析项目别名，绕开含 React/浏览器组件的 barrel；实际运行同一份 InputSystem。
const hooks = registerHooks({ resolve(id, ctx, next) {
    if (id === '@core') return next(new URL('../packages/three-core/src/input/InputSystem.ts', import.meta.url).href, ctx);
    return next(id, ctx);
} });
const { input, keyBindings } = await import('../src/core/input/controls.ts');
hooks.deregister();

test('两帧间快速轻点也能跳一次；按住或重复触发不连跳', () => {
    input.reset();
    const jump = keyBindings.Space;
    input.setButton(jump, true);
    input.setButton(jump, false);
    assert.equal(input.consumeJumpPress?.(), true);
    assert.equal(input.consumeJumpPress(), false);
    input.setButton(jump, true);
    assert.equal(input.consumeJumpPress(), true);
    input.setButton(jump, true);
    assert.equal(input.consumeJumpPress(), false);
    assert.equal(input.isPressed(jump), true);
});

test('对话框锁定和失焦重置后不补发跳跃，方向键仍正常', () => {
    input.reset();
    input.setButton('Jump', true);
    input.setLocked(true);
    input.setButton('Jump', true);
    input.setLocked(false);
    assert.equal(input.isPressed('Jump'), false);
    assert.equal(input.consumeJumpPress(), false);
    input.setButton('Jump', true);
    input.reset();
    assert.equal(input.consumeJumpPress(), false);
    input.setButton(keyBindings.KeyW, true);
    assert.equal(input.isPressed('MoveForward'), true);
});
