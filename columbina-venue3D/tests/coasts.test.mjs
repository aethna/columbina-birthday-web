import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const src = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL?.startsWith(src) && name.startsWith('.') && !/\.\w+$/.test(name)) name += '.ts';
    return next(name, ctx);
} });
globalThis.window = {location:{search:''}};
const { worldHeightCPU, forestWeight } = await import('../src/core/worldRegions.ts');
const { pondDepthAt, waterYAt, inPond, waterPaceAt } = await import('../src/core/world/waterState.ts');
const { bakeHeights, paintRows, toMapPx, MAP_WIDTH, MAP_HEIGHT } = await import('../src/core/worldMapBake.ts');
const { railSamples } = await import('../src/core/world/railway.ts');
const { createLocomotion, stepLocomotion } = await import('../src/core/world/locomotion.ts');

test('西北环礁围住内潟湖，东北海以长浅洲分水；两者有不同的干岸轮廓', () => {
    assert.ok(pondDepthAt(-280,-300)>1, '西北缺少内潟湖');
    assert.ok(worldHeightCPU(-263,-300) > 0.25, '环礁上岸');
    assert.ok(pondDepthAt(-245,-300)>1, '环礁外深水');
    assert.ok(pondDepthAt(280,-300)>1, '东北缺少蓝海');
    assert.ok(pondDepthAt(297,-300)>1, '东北不能复刻西北的环礁');
    for (const x of [265,280,295]) assert.ok(worldHeightCPU(x,-317)>0,'长沙洲应露出水面');
});

test('海域、周期副本与真实行走使用同一高度；双向跨岸有涉水过渡，海里无树', () => {
    for(const cx of [-280,280]) {
        const s = createLocomotion(), phases = new Set();
        for(let i=0;i<=700;i++) {
            const x=cx+32, z=-300+Math.abs(i-350)*.2;
            const groundY=worldHeightCPU(x,z), depth=pondDepthAt(x,z), waterY=waterYAt(x,z);
            assert.equal(inPond(x,z),depth>0);
            if(depth>0) {
                assert.equal(forestWeight(x,z),0);
                assert.ok(waterPaceAt(x,z)<1);
                assert.ok(Math.abs(groundY+depth-waterY)<.0001);
                assert.ok(Math.abs(pondDepthAt(x+768,z-544)-depth)<.0001);
            }
            stepLocomotion(s,{groundY,walkY:groundY,waterY,depth,speed:2,pressed:false,held:false,teleport:false,dt:.1});
            phases.add(s.mode);
        }
        assert.deepEqual([...phases],['ground','wade','swim']);
        assert.equal(s.mode,'ground');
    }
});

test('实烘世界图可区分两海、礁岸和月坑；原车站、中心岛、水任务不变', () => {
    const img={data:new Uint8ClampedArray(MAP_WIDTH*MAP_HEIGHT*4)};
    paintRows(bakeHeights(),img,0,MAP_HEIGHT);
    const rgb=(x,z)=>{const i=4*(Math.floor(toMapPx(z,'z'))*MAP_WIDTH+Math.floor(toMapPx(x,'x')));return img.data.slice(i,i+3)};
    const a=rgb(-245,-300), b=rgb(315,-300), sand=rgb(-263,-300);
    assert.ok(a[2]>a[0]+90 && b[2]>b[0]+90 && b[1]>a[1]+40,`深蓝/青蓝 ${a}, ${b}`);
    assert.ok(sand[0]>sand[1] && sand[2]>120,`粉白礁 ${sand}`);
    assert.equal(pondDepthAt(0,-196),0);
    assert.ok(Math.abs(pondDepthAt(29,-196)-.3)<.01);
    for(const p of railSamples) assert.ok(Math.abs(p.x)<200,'沿线不进入外围海区');
});
