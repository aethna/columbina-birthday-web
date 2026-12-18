import test from 'node:test';
import assert from 'node:assert/strict';
import { protectLateDisposal } from '../src/core/r182Cleanup.ts';
import Nodes from 'three/src/renderers/common/nodes/Nodes.js';
import { REVISION } from 'three/webgpu';

test('r182 销毁 renderer 后仍允许材质解除绑定，普通引用计数照常执行', async()=>{
    const nodes = new Nodes({}, {});
    const other = new Nodes({}, {});
    protectLateDisposal({_nodes:nodes},REVISION);
    protectLateDisposal({_nodes:other},'185');
    assert.equal(other.delete,Nodes.prototype.delete);
    const item = {isRenderObject:true};
    const state = {usedTimes:2};
    nodes.get(item).nodeBuilderState = state;
    nodes.delete(item);
    assert.equal(state.usedTimes,1);
    nodes.get(item).nodeBuilderState = state;
    nodes.dispose();
    assert.equal(nodes.delete(item),null);
    assert.equal(nodes.has(item),false);
    assert.equal(state.usedTimes,1);
});
