import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const src=new URL('../src/',import.meta.url).href;
registerHooks({resolve(name,ctx,next){if(ctx.parentURL?.startsWith(src)&&name.startsWith('.')&&!/\.tsx?$/.test(name))name+='.ts';return next(name,ctx)}});
globalThis.window={location:{search:''}};
const world=await import('../src/core/world/ranges.ts');
const south=await import('../src/core/world/south.ts').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return {};throw e});
test('南坡绿带保留会场与北方原色，深浅变化且边界连续',()=>{
 assert.equal(typeof south.southWeight,'function');
 for(const z of [-300,-196,-60,0,35])assert.equal(south.southWeight(0,z),0);
 const samples=[];
 for(let x=-370;x<=370;x+=4)for(let z=88;z<=126;z+=2){
  const s=south.southWeight(x,z); assert.ok(s>.9&&s<=1);
  assert.ok(Math.abs(s-south.southWeight(x+768,z-544))<1e-6);
  samples.push(south.southTone(x,z));
 }
 assert.ok(Math.max(...samples)-Math.min(...samples)>.65);
 for(let x=-370;x<=370;x+=10)assert.ok(Math.abs(south.southWeight(x,159.99)-south.southWeight(x,-384))<.01);
});
test('南方草坡和岩脊共用地形高度，保留首站及南弯净空，不挡委托点',()=>{
 let grass=0,rock=0,peak=0;
 for(let x=-380;x<384;x+=2)for(let z=44;z<160;z+=2){
  const h=world.rangeAt(x,z)*.25;peak=Math.max(peak,h);
  if(h>=4&&world.rangeAt(x,z,1)<40)grass++;
  if(h>5&&world.rangeAt(x,z,1)>140)rock++;
  if(world.rangeAt(x,z,3)>50)assert.equal(h,0,'轨道下不抬坡');
  assert.equal(h,world.rangeAt(x-768,z+544)*.25);
 }
 assert.ok(grass>1000&&rock>100&&peak>15,JSON.stringify({grass,rock,peak}));
 for(const [x,z] of [[137,89],[72,96],[-116,92],[-87,96],[-69,117],[48,108]])assert.ok(world.rangeAt(x,z,1)<20);
});

test('草叶和两级地面共用林地掩膜与冷暖色场，不覆盖月岛或两海',async()=>{
 const {mineralTexture}=await import('../src/core/shaders/worldHeight.ts');
 const {data,width,height}=mineralTexture.image;
 for(const [x,z] of [[-40,42],[42,52],[-224,84],[66,94],[142,132],[40,158],[40,160]]){
  const i=4*((z/2%height)*width+(x/2+width)%width);
  assert.ok(Math.abs(data[i+1]/255-south.southWeight(x,z))<.002,`${x},${z}`);
  if(z>=84&&z<160)assert.ok(Math.abs((data[i+2]-112)/120-south.southTone(x,z))<.005);
 }
});

test('红绿分界有错落岩坎、草顶和开口；委托落脚平台无陡坎',()=>{
 const faces=[],passes=[];
 for(let x=-370;x<=370;x+=2){
  let z=38;while(z<104&&south.southWeight(x,z)<.5)z++;
  if(world.rangeAt(x,z,1)>105 && world.rangeAt(x,z+6)-world.rangeAt(x,z-6)>12)faces.push(z);
  if(world.rangeAt(x,z,1)<5&&world.rangeAt(x,z+4)-world.rangeAt(x,z-4)<6)passes.push(x);
 }
 assert.ok(faces.length>70&&Math.max(...faces)-Math.min(...faces)>18&&passes.length>45,JSON.stringify([faces.length,passes.length]));
 for(const [x,z] of [[30.26,109.26],[215.73,67.07],[47.995,107.8],[-116,92],[137,89],[72,96],[-87,96],[-69,117]]){
  const h=world.rangeAt(x,z);for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])assert.ok(Math.abs(world.rangeAt(x+dx,z+dz)-h)<.5,`陡坡 ${x},${z}`);
 }
});

test('野花实际落在草坡而非轨道、红地或裸岩；跨界沿用同一簇，镜头平移不洗牌',async()=>{
 const {flowersInTile}=await import('../src/core/world/wildflowers.ts').catch(e=>{if(e.code==='ERR_MODULE_NOT_FOUND')return {};throw e});
 assert.equal(typeof flowersInTile,'function');
 const {worldHeightCPU}=await import('../src/core/worldRegions.ts');
 const all=[];
 for(let i=-12;i<12;i++)for(let j=1;j<=4;j++){
  const flowers=flowersInTile(i,j); const copy=flowersInTile(i+24,j-17);
  assert.equal(copy.length,flowers.length);
   flowers.forEach(({x,y,z,scale,yaw},k)=>{
    assert.ok(Math.abs(copy[k].x-x-768)<1e-6 && Math.abs(copy[k].z-z+544)<1e-6);
    assert.equal(copy[k].scale,scale);assert.equal(copy[k].yaw,yaw);
    assert.ok(x>=i*32&&x<(i+1)*32&&z>=j*32&&z<(j+1)*32,'每朵花必须归属唯一地格');
   assert.ok(south.southWeight(x,z)>.7 && world.rangeAt(x,z,1)<64 && world.rangeAt(x,z,3)<10);
   assert.ok(Math.abs(worldHeightCPU(x,z)-y)<.001);
  }); all.push(...flowers);
 }
  assert.ok(all.length>5000&&all.every(p=>Number.isFinite(p.yaw)&&p.scale*.25>.35));
  // 参考图里的花带横跨数米，花密处能连片、带间又能看清草地。
  const bins=new Map();
  for(const p of all){
   const key=`${Math.floor(p.x/4)},${Math.floor(p.z/4)}`;
   bins.set(key,(bins.get(key)??0)+1);
  }
  let full=0,bare=0,total=0;
  for(let i=-96;i<96;i++)for(let j=22;j<32;j++){
   const x=i*4+2,z=j*4+2;
   if(world.rangeAt(x,z,1)>30||world.rangeAt(x,z,3)>4)continue;
   const count=bins.get(`${i},${j}`)??0;total++;
   if(count>=32)full++;if(count<=2)bare++;
  }
  assert.ok(full>total*.05&&bare>total*.25,JSON.stringify({full,bare,total}));
  assert.equal(flowersInTile(0,-6).length,0);
});

test('任务区留出花冠和采集物的间距，不遮住蘑菇及 NPC 脚下',async()=>{
 const {NPC_STAND_XZ,POINT_SPOTS,pointXZ}=await import('../src/core/game/layout.ts');
 const {flowersInTile}=await import('../src/core/world/wildflowers.ts');
 const points=[...Object.values(NPC_STAND_XZ),...Object.keys(POINT_SPOTS).flatMap(pointXZ)];
 for(const [x,z] of points.filter(([,z])=>z>39)){
  for(let i=Math.floor((x-2)/32);i<=Math.floor((x+2)/32);i++){
   for(let j=Math.floor((z-2)/32);j<=Math.floor((z+2)/32);j++){
    for(const p of flowersInTile(i,j))assert.ok(Math.hypot(p.x-x,p.z-z)>=1.5,`花根离任务点 ${x},${z} 太近`);
   }
  }
 }
});
