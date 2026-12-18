import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { registerHooks } from 'node:module';
const src = new URL('../src/', import.meta.url).href;
registerHooks({resolve(id,ctx,next) {
    if (ctx.parentURL?.startsWith(src) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id,ctx);
}});
globalThis.window = {location:{search:''}};
const f = await import('../src/core/forest.ts');
const m = await import('../src/core/worldMapBake.ts');
const trees=await import('../src/components/world/vistaTrees.ts');

test('先访问东北角不应把西南密林画成东北的林窗',()=>{
    f.resetForestDensityCache();
    assert.ok(f.forestDensity(184,-116)<.75);
    assert.ok(f.forestDensity(-184,116)>.94);
});

test('世界图南部逐行逆序重烘与整幅烘焙同色，不读较早写入的粗格缓存',()=>{
    const n=m.MAP_WIDTH, h=m.MAP_HEIGHT, heights=m.bakeHeights();
    const first=Math.floor(h*2/3);
    const blank=()=>({data:new Uint8ClampedArray(n*h*4)});
    const whole=blank(), south=blank();
    f.resetForestDensityCache();
    m.paintRows(heights,whole,0,h);
    f.resetForestDensityCache();
    for(let j=h-1;j>=first;j--)m.paintRows(heights,south,j,j+1);
    const start=n*first*4;
    const diff=whole.data.subarray(start).reduce((sum,v,i)=>sum+Number(v!==south.data[start+i]),0);
    assert.equal(diff,0,'同一张地图因先画哪一行而改变颜色');
    const offset=(Math.floor(m.toMapPx(115,'z'))*n+Math.floor(m.toMapPx(-183,'x')))*4;
    assert.ok(whole.data[offset]<125,'(-183,115) 的深色树带丢失');
});

function flatColor(x,z,step) {
    const img={data:new Uint8ClampedArray(4)};
    m.paintRowsAt(1,new Float32Array(1),img,0,1,x-step/2,z-step/2,step);
    return [...img.data];
}

test('同一点的两档地图都逐点采样，不退回林下物件的格心色；南部草原变绿、北侧仍是红褐林地',()=>{
    for (const step of [m.MAP_M_PER_PX,.25]) {
        // 北部仍用原色，逐点密度 0.81300 与格心 0.82178 能区分。
        assert.deepEqual(flatColor(30,-137.2,step),[135,76,59,255]);
        for (const [x,z] of [[30,137.2],[-183,115],[137,89],[-69,117]]) {
            const [r,g,b] = flatColor(x,z,step);
            assert.ok(g>r && g>b,`南侧 ${x},${z} 缺失草绿`);
            assert.deepEqual(flatColor(x,z,step),flatColor(x+768,z-544,m.MAP_M_PER_PX));
        }
    }
});

test('修复棋盘格不抹掉南部原来的石板路和局部路面',()=>{
    for(const [x,z,off] of [[-41,115,12],[-55,135,5],[-57,151,1],[-26,69,4]]){
        assert.ok(f.onPath(x,z));
        assert.ok(!f.onPath(x+off,z));
        for(const step of [m.MAP_M_PER_PX,.25]){
            const [r,g,b]=flatColor(x,z,step), [r0,g0,b0]=flatColor(x+off,z,step);
            // 草地本身偏绿，不能用绿红比判定石板；与旁边同地形的非路面比较土黄色分量。
            assert.ok(r+g-2*b > r0+g0-2*b0,`丢失石板路 ${x},${z}`);
        }
    }
});

test('远林原型有接地的主干、侧枝和错层叶簇，重建不改变树种和造型',()=>{
    const forms=new Set();
    for(const [key,def] of Object.entries(f.FOREST_ASSETS))if(def.leafy){
        for(const rot of [.2,1.6,4.2])forms.add(trees.treeForm(key,rot));
    }
    assert.equal(forms.size,8);
    const signatures=new Set();
    for(const form of forms){
        const a=trees.treePrototype(form);
        assert.deepEqual(a,trees.treePrototype(form));
        const n=a.position.length/3;
        assert.equal(a.normal.length,3*n);assert.equal(a.color.length,3*n);assert.equal(a.uv.length,2*n);
        assert.ok(a.index.every(i=>Number.isInteger(i)&&i>=0&&i<n));
        assert.ok(a.index.length<=330*3,'单棵不要超过原来的四球树预算');
        const wood=[],foliage=[];
        for(let i=0;i<n;i++)(a.uv[2*i]<0?wood:foliage).push(a.position.slice(i*3,i*3+3));
        assert.ok(wood.some(([x,y,z])=>y<=0 && Math.hypot(x,z)<.04));
        assert.ok(wood.some(([x,y,z])=>y>.4 && Math.hypot(x,z)>.1),'树干只剩直杆');
        assert.ok(foliage.some(([,y])=>y>.9));
        assert.ok(foliage.some(([,y])=>y<.76));
        signatures.add(JSON.stringify(wood));
    }
    assert.equal(signatures.size,forms.size);
});

test('阔冠、细长和下垂树不共享同一种叶形',()=>{
    for(const [slot,name] of ['f_oak','f_tall','f_weeping'].entries()){
        const u=trees.treePrototype(name).uv.filter((v,i)=>i%2===0 && v>=0);
        assert.deepEqual([Math.min(...u),Math.max(...u)],[slot/3,(slot+1)/3]);
    }
});
