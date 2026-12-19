import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {Box3,SRGBColorSpace,Vector3,Raycaster} from 'three/webgpu';
const src=new URL('../src/',import.meta.url).href;
registerHooks({resolve(id,ctx,next){if(ctx.parentURL?.startsWith(src)&&id.startsWith('.')&&!/\.\w+$/.test(id))id+='.ts';return next(id,ctx)}});
globalThis.window={location:{search:''}};
const {worldHeightCPU:h}=await import('../src/core/worldRegions.ts');
const {pavingHeight}=await import('../src/core/world/railway.ts');
const {collectForest,collectTreeTile,DEFAULT_FOREST_SEED}=await import('../src/core/forest.ts');
const {flowersInTile}=await import('../src/core/world/wildflowers.ts');
const {pushRailStructures,skiffFloor}=await import('../src/components/rail/buildingCollision.ts');
const viaduct=await import('../src/components/rail/viaduct.ts');
const {bakeHeights,paintRows,MAP_WIDTH,MAP_HEIGHT}=await import('../src/core/worldMapBake.ts');
const floor=(x,z)=>h(x,z)+pavingHeight(x,z);
const centers=[[-294,-75],[289,-70]];
const builds=viaduct.buildLandmarks();
const raw=readFileSync(new URL('../public/rail/moon-boat.glb',import.meta.url));
const asset=await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength),'');
const imported=viaduct.mountMoonBoat?.(asset.scene,builds.userData.solidColliders);
if(imported)builds.add(imported);
const down=(x,z)=>new Raycaster(new Vector3(-130+x,18,87+z),new Vector3(0,-1,0))
    .intersectObjects(imported.children.filter(m=>!['Meadow','Leaves'].includes(m.name)))[0].point.y;
function mesh(name){const m=builds?.getObjectByName(name);assert.ok(m?.isMesh,`${name} 未建模`);return m}

test('红圈的台基不被原山体穿透，台上无近景碎石、远冠，复制后仍可落脚',()=>{
 for(const [x,z] of centers){
  const heights=[];
  for(let i=-60;i<=60;i+=4)for(let j=-60;j<=60;j+=4)if(Math.hypot(i,j)<60){
   heights.push(h(x+i,z+j));assert.equal(floor(x+i,z+j),floor(x+i+768,z+j-544));
  }
  assert.ok(Math.max(...heights)-Math.min(...heights)<.01,'山坡未整平');
  const inside=[];const visit=p=>{if(Math.hypot(p.x-x,p.z-z)<61)inside.push(p.key)};
  collectForest(x,z,DEFAULT_FOREST_SEED,visit);
  for(let i=Math.floor((x-61)/32);i<=Math.floor((x+61)/32);i++)for(let j=Math.floor((z-61)/32);j<=Math.floor((z+61)/32);j++)collectTreeTile(i,j,DEFAULT_FOREST_SEED,visit);
  assert.deepEqual(inside,[]);
 }
});

test('实际投影与流光浅海同直径，按角度射线检查走道与脚底标高',()=>{
 for(const [i,[x,z]] of centers.entries()){
  const base=mesh(i?'天衡·环坛':'月晷·圆坛'),b=new Box3().setFromObject(base),size=b.getSize(new Vector3());
  assert.ok(Math.abs(b.getCenter(new Vector3()).x-x)<1&&Math.abs(b.getCenter(new Vector3()).z-z)<1);
  assert.ok(Math.abs(size.x-122)<1&&Math.abs(size.z-122)<1);
  for(let k=0;k<17;k++)for(const r of [13,22,35,46,56,60.8]){
   const a=k*.37+.16,u=x+Math.cos(a)*r,v=z+Math.sin(a)*r;
   const hit=new Raycaster(new Vector3(u,5,v),new Vector3(0,-1,0)).intersectObject(base)[0];
   assert.ok(hit && Math.abs(hit.point.y-floor(u,v))<.055,`${i} 脚底不贴地 ${r}:${k}`);
  }
 }
});

test('交错铺装边界的多边形中段可踩，奈芙尔往船的直线上不生陡坎',()=>{
 const x=-237.0139867,z=-73.8809384;
 const hit=new Raycaster(new Vector3(x,5,z),new Vector3(0,-1,0)).intersectObject(mesh('月晷·圆坛'))[0];
 const path=Array.from({length:61},(_,i)=>h(-116-14*i/60,92-5*i/60));
 const rise=Math.max(...path.slice(1).map((y,i)=>Math.abs(y-path[i])));
 const error=Math.abs(hit.point.y-floor(x,z));
 assert.ok(error<.055 && rise<Math.hypot(14,5)/60,`台阶误差 ${error}，每步最大落差 ${rise}`);
});

test('西侧倾斜残碑落地、东侧悬碑下留人行通道，不能用整坛作碰撞盒',()=>{
 const west=mesh('月晷·折碑'),east=mesh('天衡·悬碑');
 const wb=new Box3().setFromObject(west),eb=new Box3().setFromObject(east);
 assert.ok(wb.min.y<=floor(-294,-75)&&wb.max.y>30 && eb.max.y>wb.max.y && eb.min.y>floor(289,-70)+2);
 const p=west.geometry.attributes.position;let hi=-Infinity;for(let i=0;i<p.count;i++)if(p.getY(i)>wb.max.y-5)hi=Math.max(hi,p.getX(i));
 assert.ok(hi<-305,'碑尖应明显向左倒');
 const push=(x,z,y=floor(x,z))=>pushRailStructures({x,y,z},{x:0,z:0},builds.userData.solidColliders);
 for(const [x,z] of [[0,0],[768,-544]]){
  assert.ok(push(-294+x,-75+z));assert.ok(!push(-272+x,-75+z));assert.ok(!push(289+x,-70+z));assert.ok(push(289+x,-70+z,50));
  assert.ok(push(-130+x,87+z));assert.ok(!push(-130+x,89+z));
 }
});

test('正反两面靠到碑身浮雕时，人物半径不穿过最外侧石面',()=>{
 for(const [i,[x,z]] of centers.entries())for(const sign of [-1,1]){
  const y=i?50:1.84;
  const ray=new Raycaster(new Vector3(x,y+.46,z+sign*8),new Vector3(0,0,-sign));
  const contact=ray.intersectObject(mesh(i?'天衡·悬碑':'月晷·折碑'))[0].point.z;
  const p={x,y,z:contact+sign*.02};
  pushRailStructures(p,{x:0,z:0},builds.userData.solidColliders);
  assert.ok(sign*(p.z-contact)>=.2999,`实际净空 ${sign*(p.z-contact)}`);
 }
});

test('奈芙尔左边有立体的双人船和完整同款花圈，中央不长花，花环越过地格边界',()=>{
 const petals=[...flowersInTile(-5,2),...flowersInTile(-4,2)].filter(p=>Math.hypot(p.x+130,p.z-87)<4.6);
 const sectors=new Set();for(const p of petals){const a=(p.x+130)/3.3,b=(p.z-87)/2.1;assert.ok(Math.hypot(a,b)>.63);sectors.add(Math.floor(Math.atan2(b,a)*8/Math.PI));}
 assert.equal(sectors.size,16);assert.ok(petals.length>55 && petals.some(p=>p.x>-128));
 assert.ok(imported,'成品船没有挂到场景');
 const box=new Box3().setFromObject(imported),s=box.getSize(new Vector3());
 assert.ok(s.x>3.6&&s.x<5&&s.z>1.25&&s.z<2.1 && s.y>1.6);
 assert.ok(Math.abs(box.min.y-h(-130,87))<.15);
 assert.ok(down(.7,0)>down(0,0)+.29&&Math.abs(down(-.7,0)-down(0,0))<.005,'花舱不能有旧的第二道隐形横座');
});

test('落进船舱不被凸包弹飞，舱底、座板与内舷和实际 GLB 射线同高，含周期副本',()=>{
 assert.ok(imported,'需要实际模型的非花卉网格');
 const solids=builds.userData.solidColliders;
 for(const [dx,dz] of [[0,0],[768,-544]])for(const [x,z] of [[0,0],[-.7,0],[.7,0],[0,.24],[0,-.24],[.7,.25],[.7,-.25]]){
  const y=down(x,z);
  const p={x:-130+x+dx,y:y+.001,z:87+z+dz};
  assert.equal(pushRailStructures(p,{x:0,z:0},solids),false,`落点被挤离船体 ${x},${z}`);
  const foot=skiffFloor(p.x,p.z);
   assert.ok(Math.abs(foot-y)<.005,`落点(${x},${z}),脚底 ${foot} 实物 ${y}`);
 }
});

test('舷内外分别挡人，跳高后可双向翻越，不能从两头走穿',()=>{
 const push=p=>pushRailStructures(p,{x:0,z:0},builds.userData.solidColliders);
 for(const sign of [-1,1]){
   const outside={x:-130,y:12,z:87+sign*.94};
   const moved=push(outside);assert.ok(moved&&sign*(outside.z-87)>1.03,`外舷挡人 sign=${sign} moved=${moved} pos=${outside.z-87}`);
  const inside={x:-130,y:12.295,z:87+sign*.44};
  assert.ok(push(inside)&&Math.abs(inside.z-87)<.39,'内侧应挡在舱内');
  const end={x:-130+sign*1.11,y:12.595,z:87};
  assert.ok(push(end)&&Math.abs(end.x+130)<=1.04);
  for(let i=-12;i<=12;i++)assert.ok(!push({x:-130,y:12.99,z:87+sign*i/10}));
 }
});

test('石台与碑保留金属与非金属表面及凹凸和粗糙变化',()=>{
 const parts=builds.children.filter(o=>o.isMesh);
 assert.equal(parts.length,4);
 for(const m of parts){
  const mat=m.material, a=m.geometry.getAttribute('finish');
  assert.ok(a&&a.count===m.geometry.getAttribute('position').count,m.name+' 未按面区分材质');
  const metals=[],base=[];
  for(let j=0;j<a.count;j++){
   const metal=a.getX(j),rough=a.getY(j);
   assert.ok(metal>=0&&metal<=1&&rough>0&&rough<=1);
   if(metal>.5)metals.push(rough);else if(metal<.1)base.push(rough);
  }
  assert.ok(metals.length>0&&base.length>0&&Math.min(...metals)<Math.max(...base),m.name);
  assert.ok(mat.metalnessNode&&mat.roughnessNode&&mat.normalNode&&mat.emissive.getHex()===0);
 }
});

test('新甲板和内舷支撑不随花冠升高',()=>{
  assert.ok(imported);
  for(const sign of [-1,1])for(const z of [.34,.50,.57,.63,.73]){
   const target=down(0,sign*z),foot=skiffFloor(-130,87+sign*z);
   assert.ok(Math.abs(foot-target)<.025,`内舷 ${z}: 支撑 ${foot}, 网格 ${target}`);
  }
});

test('GLB 甲板、船身与座面保留冷色漆木，镶边不沾木纹，座板不穿外壳',()=>{
  assert.ok(imported);const zones=new Set();
  for(const m of imported.children.filter(o=>!['Meadow','Leaves'].includes(o.name))){
    const a=m.geometry.attributes;
    assert.equal(m.material.userData.woodGrainMap?.colorSpace,SRGBColorSpace);
    assert.equal(m.material.userData.woodSurfaceMap?.colorSpace,'');
    assert.equal(m.material.map,null);
    assert.ok(m.material.colorNode&&m.material.normalNode&&m.material.roughnessNode);
    let cold=0;
    for(let i=0;i<a.position.count;i++){
      const zone=a.finish.getW(i);zones.add(zone);
      if(a.color.getZ(i)>a.color.getX(i)*1.12)cold++;
      if(zone===0){assert.ok(a.finish.getX(i)>.5);continue;}
      assert.equal(a.finish.getX(i),0);
      const along=zone===3?a.position.getZ(i)-87:a.position.getX(i)+130;
      assert.ok(Math.abs(a.uv.getX(i)-along*.58)<.0001);
    }
    assert.ok(cold/a.position.count>.72,m.name);
  }
  assert.deepEqual(zones,new Set([0,1,2,3]));
  for(const sign of [-1,1])for(const x of [.56,.70,.84]){
    const first=new Raycaster(new Vector3(-130+x,12.54,87+sign*2),new Vector3(0,0,-sign)).intersectObject(imported)[0];
    assert.ok(first && first.object.name!=='Seat','横座不应穿过船壳');
  }
});

test('月坑花、平座与右船在邻段同步显示，不另画旧船',()=>{
  assert.ok(imported);
  const step=viaduct.createRailView(imported);
  for(const [x,z] of [[-130,87],[638,-457],[0,0]]){
    step(x,z);imported.updateMatrixWorld(true);
    const visible=[];imported.traverseVisible(o=>{if(o.isMesh)visible.push(o)});
    assert.equal(visible.length,x===0?0:5);
    if(x!==0)assert.ok(visible.some(o=>o.name==='Leaves'&&o.material.vertexColors));
    for(const m of visible){const c=new Box3().setFromObject(m).getCenter(new Vector3());assert.ok(Math.hypot(c.x-x,c.z-z)<1);}
  }
  assert.equal(builds.children.filter(o=>o.name==='弯月舟'&&o.isMesh).length,0);
});

test('地图上两块圆台均可认出，周边林地不被误涂',()=>{
 const img={data:new Uint8ClampedArray(MAP_WIDTH*MAP_HEIGHT*4)};paintRows(bakeHeights(),img,0,MAP_HEIGHT);
 for(const [x,z] of centers){let cool=0,out=0;
  for(let j=0;j<MAP_HEIGHT;j++)for(let i=0;i<MAP_WIDTH;i++){
   const offset=(j*MAP_WIDTH+i)*4,r=Math.hypot(2*i-383-x,2*j-383-z);
   if(img.data[offset+2]>img.data[offset]+8){if(r<60)cool++;if(r>63&&r<70)out++;}
  }
  assert.ok(cool>1300&&out<100,`石板像素 ${cool}，越界 ${out}`);
 }
});
