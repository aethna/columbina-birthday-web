import { qualityProfile, selectProfile, suggestTier, type Tier } from './quality.ts';

// TS 5.6 的 DOM 定义尚无 WebGPU，入口也不应为短测载入 Three。
interface BenchTexture { createView(): unknown; destroy(): void }
interface BenchDevice {
    lost: Promise<unknown>;
    destroy(): void;
    pushErrorScope(filter:string): void;
    popErrorScope(): Promise<unknown>;
    createTexture(desc:object): BenchTexture;
    createShaderModule(desc:object): unknown;
    createRenderPipelineAsync(desc:object): Promise<unknown>;
    createCommandEncoder(): {
        beginRenderPass(desc:object): {
            setPipeline(pipeline:unknown): void;
            draw(vertices:number, instances:number): void;
            end(): void;
        };
        finish(): unknown;
    };
    queue: { submit(commands:unknown[]): void; onSubmittedWorkDone(): Promise<void> };
}
interface BenchAdapter {
    info?: Parameters<typeof suggestTier>[0];
    requestDevice(desc:object): Promise<BenchDevice>;
}
export interface StartupGPU { requestAdapter(opts:object): Promise<BenchAdapter|null> }

// 以实例化小三角覆盖 1280×720，八层混合使每层都参与最终颜色。
// 固定负载，不依赖浏览器窗口、刷新率、场景资源或 timestamp-query 支持。
const shader = `
struct Vertex {
    @builtin(position) position: vec4f,
    @location(0) seed: f32,
}
@vertex fn vs(@builtin(vertex_index) v:u32, @builtin(instance_index) i:u32) -> Vertex {
    let corner = array<vec2f,3>(vec2f(0,0), vec2f(2,0), vec2f(0,2));
    let cell = vec2f(f32(i % 160u), f32((i / 160u) % 90u));
    let xy = (cell + corner[v]) / vec2f(80,45) - vec2f(1);
    return Vertex(vec4f(xy,0,1), sin(f32(i)*0.17));
}
@fragment fn fs(input:Vertex) -> @location(0) vec4f {
    var n = vec3f(input.position.xy*0.01, input.seed);
    for (var k=0; k<4; k++) {
        n = sin(n.yzx*2.17 + n.zxy + vec3f(0.21,0.57,0.13));
    }
    return vec4f(n*0.5 + vec3f(0.5), 0.4);
}`;

async function measure(adapter:BenchAdapter, timeoutMs:number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let device: BenchDevice | undefined;
    let target: BenchTexture | undefined;
    const samplesMs:number[] = [];
    const timeout = new Promise<never>((_,reject) => {
        timer = setTimeout(()=>reject(Error('timeout')), timeoutMs);
    });
    try {
        const pending = adapter.requestDevice({label:'venue-startup-bench'});
        // requestDevice 本身无法取消；超时后才拿到的设备也必须释放。
        pending.then(d=>{ if (closed) d.destroy(); }, ()=>{});
        device = await Promise.race([pending, timeout]);
        const lost = device.lost.then(()=>{ throw Error('lost'); });
        const wait = <T>(op:Promise<T>) => Promise.race([op, timeout, lost]);
        const format = 'rgba8unorm';
        const filters = ['validation','out-of-memory','internal'];
        for (const filter of filters) device.pushErrorScope(filter);
        const module = device.createShaderModule({code:shader});
        const blend = {color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},alpha:{}};
        const pipeline = await wait(device.createRenderPipelineAsync({
            layout:'auto', vertex:{module,entryPoint:'vs'},
            fragment:{module,entryPoint:'fs',targets:[{format,blend}]},
        }));
        target = device.createTexture({size:[1280,720],format,usage:0x10 /* RENDER_ATTACHMENT */});
        const view = target.createView();
        for (let round=0; round<=5; round++) {
            const encoder = device.createCommandEncoder();
            const pass = encoder.beginRenderPass({colorAttachments:[{
                view,loadOp:'clear',clearValue:[0,0,0,1],storeOp:'store',
            }]});
            pass.setPipeline(pipeline);
            pass.draw(3,160*90*8);
            pass.end();
            const commands = [encoder.finish()];
            const start = performance.now();
            device.queue.submit(commands);
            await wait(device.queue.onSubmittedWorkDone());
            const ms = performance.now() - start;
            if (round>0) samplesMs.push(ms); // 第一段只预热，且不把编命令算进样本。
        }
        for (let i=0; i<filters.length; i++) {
            if (await wait(device.popErrorScope())) throw Error('invalid-draw');
        }
        if (samplesMs.some(ms=>!Number.isFinite(ms) || ms<=0)) throw Error('clock');
        return {samplesMs,medianMs:[...samplesMs].sort((a,b)=>a-b)[2]};
    } finally {
        closed = true;
        clearTimeout(timer);
        target?.destroy();
        device?.destroy();
    }
}

/** 只在 START 点击后调用。完成并锁档后才能 import 场景；模块顶层即读取预算。 */
export async function prepareStartup(gpu:StartupGPU|undefined, choice:string, fps:string, mobile:boolean, timeoutMs=1200) {
    const start = performance.now();
    const elapsed = () => performance.now()-start;
    let adapter: BenchAdapter|null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        // A stalled adapter request must not lock both Start and the photo fallback.
        adapter = gpu ? await Promise.race([
            gpu.requestAdapter({powerPreference:'high-performance'}),
            new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('adapter timeout')),timeoutMs);}),
        ]) : null;
    } catch {
        return {status:'unavailable',reason:'INIT',elapsedMs:elapsed()} as const;
    } finally {
        clearTimeout(timer);
    }
    if (!adapter) return {status:'unavailable',reason:'WEBGPU',elapsedMs:elapsed()} as const;
    function select(name:Tier) {
        selectProfile(name,fps);
        return {tier:qualityProfile.tier,maxFrameRate:qualityProfile.maxFrameRate,elapsedMs:elapsed()};
    }
    if (choice==='high' || choice==='balanced' || choice==='low') {
        return {status:'manual',...select(choice)} as const;
    }
    try {
        const remaining=timeoutMs-elapsed();
        if(remaining<=0) throw Error('timeout');
        const result = await measure(adapter,remaining);
        // 对照 60 Hz 的 1/4、~2/3 帧预算，预留场景、阴影和后期。不是场景 FPS。
        const tier = result.medianMs<=4 ? 'high' : result.medianMs<=11 ? 'balanced' : 'low';
        return {status:'measured',...result,...select(tier)} as const;
    } catch (e) {
        const reason = e instanceof Error ? e.message : 'benchmark';
        const tier = reason==='timeout' ? 'low' : suggestTier(adapter.info ?? {},mobile);
        return {status:'fallback',reason,...select(tier)} as const;
    }
}
