import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { qualityProfile } from '../src/core/quality.ts';

const moduleUrl = new URL('../src/core/startupBench.ts', import.meta.url);
const api = existsSync(moduleUrl) ? await import(moduleUrl) : {};
function start(gpu, quality='auto', fps='auto', timeout=1000) {
    assert.equal(typeof api.prepareStartup, 'function', '进入会场前需要短测选档');
    return api.prepareStartup(gpu, quality, fps, false, timeout);
}

// Node 没有浏览器 GPU。把时钟接到队列完成点：编命令很慢，submit 本身不推进时钟。
function fixture(t, times=[]) {
    let clock = 0;
    t.mock.method(performance, 'now', () => clock);
    const stats = { submitted:0, destroyed:0, released:0 };
    const lost = Promise.withResolvers();
    const device = {
        lost:lost.promise,
        destroy() { stats.destroyed++; lost.resolve({reason:'destroyed'}); },
        pushErrorScope() {}, async popErrorScope() { return null; },
        createShaderModule() { return {}; }, async createRenderPipelineAsync() { return {}; },
        createTexture() { return {createView:()=>({}), destroy:()=>{ stats.released++; }}; },
        createCommandEncoder() {
            clock += 40;
            let vertices = 0;
            return {
                beginRenderPass:()=>({
                    setPipeline() {}, draw(n, count=1) { vertices += n*count; }, end() {},
                }),
                finish:()=>({ vertices }),
            };
        },
        queue:{
            submit([cmd]) {
                if (!cmd.vertices) throw Error('空提交不能作为绘制样本');
                stats.submitted++;
            },
            async onSubmittedWorkDone() {
                const duration = times[stats.submitted-1];
                await Promise.resolve();
                clock += duration;
            },
        },
    };
    const adapter = { info:{vendor:'intel',architecture:'gen-12lp'}, requestDevice:async()=>device };
    return { gpu:{requestAdapter:async()=>adapter}, adapter, device, lost, stats };
}

test('等 GPU 绘制完成，排除编命令和预热，单段尖峰不把快卡误判为核显档', async t => {
    const {gpu,stats} = fixture(t, [91,2,1,54,1,2]);
    const result = await start(gpu, 'auto', '30');
    assert.equal(result.status, 'measured');
    assert.deepEqual(result.samplesMs, [2,1,54,1,2]);
    assert.equal(result.medianMs, 2);
    assert.equal(result.tier, 'high');
    assert.equal(qualityProfile.tier, 'high');
    assert.equal(qualityProfile.maxFrameRate, 30);
    assert.deepEqual(stats, {submitted:6,destroyed:1,released:1});
});

for (const [times,fps,tier,rate,axis] of [
    [[1,7,6,7,7,8], 'auto','balanced',60,768],
    [[2,22,19,24,20,22], 'auto','low',30,512],
    [[2,23,25,22,19,16], '60','low',60,512],
]) test(`同一型号按实测分档，${tier} 保留帧率 ${fps}`, async t => {
    const {gpu} = fixture(t,times);
    const result = await start(gpu, 'auto', fps);
    assert.deepEqual([result.status, result.tier, result.maxFrameRate], ['measured', tier, rate]);
    assert.deepEqual([qualityProfile.grassAxis,qualityProfile.maxFrameRate], [axis,rate]);
});

test('手选或 URL 明确档位时不申请短测设备，保留跟随屏幕', async t => {
    const {gpu,adapter} = fixture(t);
    adapter.requestDevice = () => { throw Error('显式选档不应申请临时设备'); };
    for (const tier of ['low','balanced','high']) {
        const result = await start(gpu, tier, '0');
        assert.deepEqual([result.status, result.tier, qualityProfile.tier, qualityProfile.maxFrameRate],
            ['manual', tier, tier, 0]);
    }
});

test('没有 GPU 或适配器仍给原 WEBGPU 提示，显式选档也不能绕过', async () => {
    for (const gpu of [undefined, {requestAdapter:async()=>null}]) {
        for (const tier of ['auto','high']) {
            const result = await start(gpu, tier);
            assert.equal(result.status, 'unavailable');
            assert.equal(result.reason, 'WEBGPU');
        }
    }
    const rejected = await start({requestAdapter:async()=>{ throw Error('init'); }});
    assert.equal(rejected.reason, 'INIT');
});

for (const mode of ['零时长','队列拒绝','编译失败','设备丢失']) test(`短测异常不误判高档：${mode}`, async t => {
    const {gpu,device,stats,lost} = fixture(t, Array(6).fill(mode==='零时长'?0:1));
    if (mode==='队列拒绝') device.queue.onSubmittedWorkDone = async () => { throw Error('queue'); };
    if (mode==='编译失败') device.createRenderPipelineAsync = async () => { throw Error('pipeline'); };
    if (mode==='设备丢失') lost.resolve({reason:'unknown'});
    const result = await start(gpu);
    assert.deepEqual([result.status,result.tier,stats.destroyed], ['fallback','low',1]);
});

test('即使队列返回很快，验证层报错也不能使用这批样本', async t => {
    const {gpu,device} = fixture(t, [1,1,1,1,1,1]);
    device.popErrorScope = async () => ({message:'invalid render pass'});
    const result = await start(gpu);
    assert.deepEqual([result.status, result.tier], ['fallback','low']);
});

test('适配器永久无响应时解除启动等待，允许从提示页重试', async () => {
    for (const choice of ['auto','low']) {
        const stalled = {requestAdapter:()=>new Promise(()=>{})};
        const result = await Promise.race([start(stalled,choice,'auto',10),
            new Promise(r=>setTimeout(()=>r({status:'stuck'}),150))]);
        assert.deepEqual([result.status,result.reason],['unavailable','INIT']);
    }
});

test('短测 GPU 超时会释放资源；迟到的队列回调不再续投', async t => {
    const {gpu,device,stats} = fixture(t);
    const stalled = Promise.withResolvers();
    device.queue.onSubmittedWorkDone = () => stalled.promise;
    const result = await start(gpu, 'auto', '60', 50);
    assert.deepEqual([result.status,result.reason,result.tier,result.maxFrameRate], ['fallback','timeout','low',60]);
    stalled.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(stats, {submitted:1,destroyed:1,released:1});
});

test('等设备超时后即使它迟到也立即销毁，不启动绘制', async t => {
    const {gpu,adapter,device,stats} = fixture(t);
    const pending = Promise.withResolvers();
    adapter.requestDevice = () => pending.promise;
    const result = await start(gpu, 'auto', 'auto', 10);
    assert.equal(result.reason, 'timeout');
    pending.resolve(device);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(stats, {submitted:0,destroyed:1,released:0});
});
