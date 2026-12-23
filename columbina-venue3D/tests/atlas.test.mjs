import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as three from 'three/webgpu';

const src = new URL('../src/', import.meta.url);
registerHooks({ resolve(id, ctx, next) {
    if (ctx.parentURL?.startsWith(src.href) && id.startsWith('.') && !/\.\w+$/.test(id)) id += '.ts';
    return next(id, ctx);
} });
globalThis.window = { location: { search: '?map=1' } };
const core = name => import(new URL(`core/${name}.ts`, src));
const map = await core('worldMapBake');
const layout = await core('game/layout');
const regions = await core('worldRegions');
const close = (a, b) => assert.ok(Math.abs(a-b) < 1e-8, `${a} != ${b}`);

test('世界图整幅按 2 m/像素烘至南端，左上和右下取样落在基本域内', () => {
    const h = map.bakeHeights();
    assert.equal(h.length, 384 * 272);
    assert.equal(h[0], Math.fround(regions.worldHeightCPU(-383, -383)));
    assert.equal(h.at(-1), Math.fround(regions.worldHeightCPU(383, 159)));
    const ctx = {
        createImageData: (w,h) => ({data:new Uint8ClampedArray(4*w*h)}),
        putImageData(img) { this.img = img; },
    };
    const canvas = {getContext: () => ctx};
    map.bakeWorldMapAsync(canvas, () => {}, () => {});
    assert.deepEqual([canvas.width, canvas.height], [384, 272]);
    assert.equal(ctx.img.data.length, 384 * 272 * 4);
    assert.ok(ctx.img.data.every((v,i) => i%4 !== 3 || v === 255));
    map.bakeMapRegion(canvas, 0, 0, 80);
    assert.deepEqual([canvas.width, canvas.height], [640, 640]);
    assert.equal(ctx.img.data.at(-1), 255);
});

test('地图定位保留西北角，折回真实南界而不是把会场居中；近景仍以会场为中心', () => {
    const {mapPercent, toMapPx} = map;
    for (const k of [-3,-1,0,1,4]) {
        close(toMapPx(768*k, 'x'), 192);
        close(toMapPx(544*k, 'z'), 192);
        close(mapPercent(768*k, 'x'), 50);
        close(mapPercent(544*k, 'z'), 100*384/544);
        close(mapPercent(-300+544*k,'z'), 100*84/544);
        close(mapPercent(-384+544*k,'z'), 0);
        close(mapPercent(159+544*k,'z'), 100*543/544);
        close(mapPercent(160+544*k,'z'), 0);
        close(mapPercent(40+544*k,'z',80), 75);
        close(mapPercent(-80+768*k,'x',80), 0);
        assert.ok(mapPercent(89+544*k,'z',80) > 100);
    }
});

// 运行实际 TSX 的纯布局查询及寻路、互动逻辑，替换浏览器、渲染器与状态存储。
const game = {characterRef:{ current:new three.Group() }, showToast() {}, accepted:[], delivered:[], collected:{}, picked:{} };
const modules = {
    'react/jsx-runtime': createRequire(import.meta.url)('react/jsx-runtime'),
    'three/webgpu':three, worldRegions:regions, layout,
    query:await core('utils/query'), worldWrap:await core('worldWrap'),
    venueRing:await core('venueRing'), keepOut:await core('world/keepOut'),
    moonSites:await core('world/moonSites'),
    copy:await core('game/copy'), gameStore:{useGameStore:{getState:()=>game}},
    questStore:{useGameStore2:{getState:()=>game}}, guideState:{guideState:{target:null},questArrowState:{questId:null}},
};
function load(path) {
    const { outputText } = ts.transpileModule(readFileSync(new URL(path, src),'utf8'), {compilerOptions:{
        jsx:ts.JsxEmit.ReactJSX, target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS,
    }});
    const exports = {};
    new Function('require','exports',outputText)(id => modules[id] ?? modules[id.split('/').at(-1)] ?? {}, exports);
    return exports;
}
const interact = modules.interact = load('core/game/interact.ts');
const nav = modules.autowalk = load('core/game/autowalk.ts');
// NpcCrowd 从 NpcAlpha/NpcLod 读取纯函数与离线 alpha 表；全部接入真实实现。
// 默认导入 JSON 在当前 transpile（未开 esModuleInterop）下访问 `.default`，故用 { default } 挂载。
modules.NpcAlpha = load('components/npc/NpcAlpha.ts');
modules.NpcLod = load('components/npc/NpcLod.ts');
for (const file of ['npcAlpha.json', 'npcTextures.json']) {
    modules[file] = { default: JSON.parse(readFileSync(new URL(`components/npc/${file}`, src), 'utf8')) };
}
const crowd = modules.NpcCrowd = load('components/npc/NpcCrowd.tsx');

test('M 图的四站、铁路、两海、玩家和委托人共用矩形投影，V 图仍是正方形', async () => {
    const railway = await core('world/railway');
    const coasts = await core('world/coasts');
    const marks = [{id:'furina',name:'芙宁娜',x:137,z:89}];
    let view = 'world', layoutMode = 'stand';
    Object.assign(modules, {
        react:{useEffect(){},useRef:current=>({current}),useMemo:fn=>fn(),useSyncExternalStore:()=>marks,
            useState:v=>[typeof v==='function'?v():v,()=>{}]},
        query:{QSTR:()=>view,QNUM:()=>1},worldMapBake:map,railway,coasts,waterState:await core('world/waterState'),
        npcMapState:{npcMarkLayout:()=> layoutMode},
    });
    const { WorldMap } = load('ui/WorldMap.tsx');
    function flatten(o) {
        if (Array.isArray(o)) return o.flatMap(flatten);
        return o?.props ? [o,...flatten(o.props.children)] : [];
    }
    const contents = flatten(WorldMap());
    const canvas = contents.find(o=>o.type==='canvas').props;
    assert.deepEqual([canvas.width,canvas.height],[384,272]);
    const pin = contents.find(o=>o.props['data-npc']==='furina').props.style;
    close(parseFloat(pin.left),100*(384+137)/768);
    close(parseFloat(pin.top),100*(384+89)/544);
    for (const [text,x,z] of [
        ...railway.stops.map(s=>[`◆ ${s.name}`,s.bell.x,s.bell.z]),
        ...coasts.COASTS.map(c=>[c.name,c.cx,c.cz]),['会场',0,0],['月球',0,-196],
    ]) {
        const p = contents.find(o=>o.props.text===text)?.props;
        assert.ok(p,text); close(p.left,100*(384+x)/768); close(p.top,100*(384+z)/544);
    }
    assert.equal(contents.find(o=>o.type==='svg').props.preserveAspectRatio,'none');
    const line = contents.find(o=>o.type==='polyline').props.points.split(' ');
    railway.railSamples.forEach(({x,z},i) => {
        const [u,v] = line[i].split(',').map(Number);
        close(u,100*(384+x)/768);close(v,100*(384+z)/544);
    });
    assert.ok(contents.some(o=>o.props.children==='芙宁娜'));
    layoutMode='seat';
    const feast=flatten(WorldMap());
    assert.ok(feast.some(o=>o.props['data-npc']==='furina'));
    assert.ok(!feast.some(o=>o.props.children==='芙宁娜' || 'aria-pressed' in o.props));
    view='venue';
    const zoom = flatten(WorldMap());
    const local = zoom.find(o=>o.type==='canvas').props;
    assert.deepEqual([local.width,local.height],[640,640]);
    assert.ok(!zoom.some(o=>o.props['data-npc']==='furina'));
    assert.equal(zoom.find(o=>o.props.text==='会场').props.top,50);
});

test('固定站位与名册落点逐人对齐，保留空与派蒙组合、伊涅芙和野茶，蘑菇移到桑多涅站位旁', () => {
    // 其余人以 LeafWalkTime167.json 的 quest.marks 为准，不依赖测试机有历史日志。
    const expected = {
        furina:[137,89], lynette:[72,96], naifuer:[-116,92],
        lauma:[22.09755410233526,-49.25281003256854], lyney:[-224.15943634269902,8.872522848870426],
        lumine:[131.15888966133502,7.713924400862129],
        sandrone:[-94.33764484115243,-79.22947399380995], ineffa:[30.26158499088291,109.25985752434251],
        arlecchino:[111.26680576781422,-190.4419415550201], aino:[-52.5003112993359,19.093121803594546],
        flins:[215.7309714066376,67.07339035939788], freminet:[-71.41578777687954,-226.50201059276515],
        /* 派蒙是「空的位置 + 右后方 0.62/0.30 m」，偏移随空在 14 人名册里的索引（12）
         * 对应的确定性 yaw 抖动旋转；那维莱特移除后重新求值，不是放宽检查。 */
        aether:[0.37673003312615483,41.025971513823244], paimon:[-0.2364888543196358,41.339599631312325],
    };
    /* 那维莱特已从名册与站位表移除：14 位 NPC（含与空同站的派蒙）。
     * 按 id 对两份名册（NpcCrowd.ROSTER / copy.NPCS）与 layout 站位表交叉核对，
     * 不依赖数组顺序，也不放宽回旧 15 人状态。 */
    const spots = crowd.npcStandSpots();
    assert.equal(spots.length, 14);
    assert.equal(crowd.NPC_ROSTER.length, 14);
    const rosterIds = crowd.NPC_ROSTER.map((d) => d.id);
    assert.deepEqual(rosterIds.slice().sort(), Object.keys(expected).sort());
    assert.deepEqual(rosterIds.slice().sort(), modules.copy.NPCS.map((n) => n.id).sort());
    assert.deepEqual(
        rosterIds.filter((id) => id !== 'paimon').sort(),
        Object.keys(layout.NPC_STAND_XZ).sort(),
    );
    assert.equal(rosterIds.includes('neuvillette'), false);
    assert.equal(Object.keys(layout.NPC_STAND_XZ).includes('neuvillette'), false);
    for (const [id, [ex, ez]] of Object.entries(expected)) {
        const i = crowd.NPC_ROSTER.findIndex((d) => d.id === id);
        assert.ok(i >= 0, id);
        const {x,z} = spots[i];
        close(x,ex); close(z,ez);
        if (id !== 'paimon') assert.deepEqual(layout.NPC_STAND_XZ[id], [x,z]);
    }
    assert.deepEqual(layout.pointXZ('mushroom'), [
        [-97.50728180420766,-86.02678239658482],
        [-102.93874130618684,-85.25202657549593],
    ]);
    assert.deepEqual(layout.pointXZ('tea'), [layout.polar(24,118)]);
    const points = Object.keys(layout.POINT_SPOTS).flatMap(layout.pointXZ);
    assert.equal(points.length,21);
    assert.ok(points.every(([x,z]) => x>=-384 && x<384 && z>=-384 && z<128));
});

test('采集时按两个周期挑最近实例，跨界寻路和 F 互动都抵达对应副本', t => {
    const spots = [[-97.50728180420766,-86.02678239658482],[-102.93874130618684,-85.25202657549593]];
    spots.forEach(([x,z],i) => t.after(interact.registerInteractable({
        id:`point:mushroom:${i}`, x,z, enabled:()=>true, hint:()=>'', label:'发光蘑菇',
    })));
    game.characterRef.current.position.set(spots[0][0]+768,0,spots[0][1]+544);
    game.accepted=['q13'];
    assert.equal(nav.resolveNavTarget('q13').interactId, 'point:mushroom:0');
    game.characterRef.current.position.set(spots[1][0]+768,0,spots[1][1]-544);
    const target = nav.resolveNavTarget('q13');
    assert.equal(target.interactId, 'point:mushroom:1');
    nav.startNav(target);
    /* 传一个相对目标包裹副本偏 +47 m 的 z：`tdiffZ` 折回后为负，方向应为 −Z。 */
    const step = nav.navStep(spots[1][0]+768, spots[1][1]-544+47, .016);
    close(step.dx, 0); close(step.dz, -1);
    assert.equal(nav.navStep(spots[1][0]+768,spots[1][1]-544,.016), null);
    assert.equal(nav.navState.lastResult,'arrived');
    interact.updateNearest(spots[1][0]+768,spots[1][1]-544);
    assert.equal(interact.interactState.id, 'point:mushroom:1');
    interact.updateNearest(spots[1][0],spots[1][1]-768);
    assert.equal(interact.interactState.id, null);
});

test('委托箭头与寻路都从发起人开始、指向尚未捡走的最近一株、最后回报发起人', t=>{
    const id = 'q13', selected = modules.guideState.questArrowState;
    selected.questId = id;
    const [x,z] = layout.NPC_STAND_XZ.sandrone;
    const [m0x,m0z] = layout.pointXZ('mushroom')[0];
    const [m1x,m1z] = layout.pointXZ('mushroom')[1];
    const p = game.characterRef.current.position;
    p.set(m1x+768,0,m1z-544);
    game.accepted=[]; game.picked={}; game.collected={};
    t.after(interact.registerInteractable({id:'npc:sandrone',x,z,enabled:()=>true,label:'桑多涅'}));
    layout.pointXZ('mushroom').forEach(([x,z],i)=>t.after(interact.registerInteractable({
        id:`point:mushroom:${i}`,x,z,enabled:()=>game.accepted.includes(id) && !game.picked[`mushroom:${i}`],
    })));
    let frame;
    modules.react={useMemo:fn=>fn(),useRef:current=>({current})};
    modules['@react-three/fiber']={useFrame:f=>{frame=f;}};
    const { QuestArrow }=load('components/game/QuestArrow.tsx');
    const arrow=QuestArrow({visible:true}).props.ref.current=new three.Group();
    const check=(interactId,tx,tz,above)=>{
        frame({clock:{elapsedTime:0},camera:{position:p}});
        assert.equal(nav.resolveNavTarget(id)?.interactId,interactId);
        assert.ok(arrow.visible);
        close(arrow.position.x,tx+768); close(arrow.position.z,tz-544);
        close(arrow.position.y,regions.worldHeightCPU(tx,tz)+above);
    };
    check('npc:sandrone',x,z,2.15);
    game.accepted=[id];
    check('point:mushroom:1',m1x,m1z,1.5);
    game.picked['mushroom:1']=true; game.collected[id]=1;
    check('point:mushroom:0',m0x,m0z,1.5);
    game.picked['mushroom:0']=true; game.collected[id]=2;
    check('npc:sandrone',x,z,2.15);
    game.delivered=[id];
    frame({clock:{elapsedTime:0},camera:{position:p}});
    assert.equal(arrow.visible,false);
    assert.equal(nav.resolveNavTarget(id),null);
});

test('采集道具只搬原模型；穿越 X 和 Z 接缝后可见性与已采实例键仍匹配',async()=>{
    let frame;
    modules['@react-three/fiber']={useFrame:f=>{frame=f;}};
    modules.react={useMemo:fn=>fn()};
    modules.query=await core('utils/query');
    modules.waterState=await core('world/waterState');
    modules.visRadius=await core('world/visRadius');
    modules.worldHeight={rockTile:new three.Texture()};
    const {CollectProps}=load('components/game/CollectProps.tsx');
    const picked={};
    const group=CollectProps({picked}).props.object;
    const at=(x,z)=>frame({camera:{position:{x,z}},clock:{getElapsedTime:()=>0}});
    const [m1x,m1z]=layout.pointXZ('mushroom')[1];
    const mushroom=group.getObjectByName('collect_mushroom_1');
    at(m1x,m1z);
    assert.equal(mushroom.visible,true);
    at(m1x+768,m1z-544);
    assert.equal(mushroom.visible,true);
    close(mushroom.position.x,m1x+768); close(mushroom.position.z,m1z-544);
    picked['mushroom:1']=true;
    at(m1x+768,m1z-544);
    assert.equal(mushroom.visible,false);
    assert.ok(group.getObjectByName('collect_mushroom_0').visible);
    assert.equal(group.children.length,21);
});

test('小地图按最近副本画金环，坐标行按北界折回；当前南部有草原标识',async t=>{
    const labels=[], arcs=[], overlays=[];
    const ctx = new Proxy({
        createRadialGradient:()=>({addColorStop(){}}),
        arc:(...a)=>arcs.push(a),fillText:text=>labels.push(text),drawImage:(...args)=>overlays.push(args),
    },{get:(o,k)=>o[k]??(()=>{})});
    const canvas={getContext:()=>ctx};
    const state={ready:true,x:768-69,z:-383,yaw:0,hour:15,region:'venue'};
    modules.react={useRef:()=>({current:canvas}),useEffect:fn=>fn()};
    modules.coasts=await core('world/coasts');modules.south=await core('world/south');
    modules.waterState=await core('world/waterState');modules.minimapState={minimapState:state};modules.worldMapBake=map;
    modules.guideState.guideState.target={label:'发光蘑菇',x:-69,z:117};
    globalThis.requestAnimationFrame=()=>0;
    globalThis.document={createElement:()=>({getContext:()=>({createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData(){}})})};
    t.after(()=>{delete globalThis.requestAnimationFrame;delete globalThis.document;modules.guideState.guideState.target=null;});
    const {MiniMap}=load('ui/MiniMap.tsx');
    MiniMap();
    assert.deepEqual([canvas.width,canvas.height],[168,218]);
    assert.ok(labels.some(l=>l.endsWith('x-69 z-383')));
    const ring=arcs.find(a=>a[2]===2.2);
    assert.ok(ring,'距目标 44 米时画目标内点而不是远方箭头');
    close(ring[0],84); close(ring[1],84-44*78/90);
    state.z=117-544; MiniMap();
    assert.ok(labels.includes('草原  x-69 z117'));
    state.z=159.9;state.x=383.9;MiniMap();
    assert.ok(labels.some(l=>l.endsWith('x383 z159')),'实际越界前不能提前显示另一侧的坐标');
    state.z=160;state.x=384;MiniMap();
    assert.ok(labels.some(l=>l.endsWith('x-384 z-384')));
    assert.ok(overlays.length>0,'接缝旁须显示附近海岸');
});

test('在异地会场写信、寄信、与南部三人交谈并实际拾取两株蘑菇，不跳回原点、不重复拾取',async t=>{
    const store=await core('game/questStore');
    const read=store.useGameStore2.getState;
    const player=new three.Group();
    const main={characterRef:{current:player},holdPointer(){},releasePointer(){}};
    const hook=getState=>Object.assign(select=>select(getState()),{getState});
    let effects=[];
    Object.assign(window,{setTimeout:()=>0,clearTimeout(){},addEventListener(){}});
    Object.assign(modules,{
        react:{useEffect:fn=>effects.push(fn),useMemo:fn=>fn(),useRef:current=>({current})},
        '@react-three/fiber':{useFrame(){},useThree(){}},
        gameStore:{useGameStore:hook(()=>main)},questStore:{...store,useGameStore2:hook(read)},
        query:await core('utils/query'),guideState:await import(new URL('ui/guideState.ts',src)),
        npcMapState:await import(new URL('ui/npcMapState.ts',src)),locomotion:await core('world/locomotion'),
        useGrassUniforms:{syncKeepOutUniforms(){}},
    });
    const interactions=modules.interact=load('core/game/interact.ts');
    const walk=modules.autowalk=load('core/game/autowalk.ts');
    const {GameLayer}=load('components/game/GameLayer.tsx');
    let clean=[];
    t.after(()=>clean.forEach(fn=>fn?.()));
    function mount() {
        clean.forEach(fn=>fn?.());
        effects=[];
        const layer=GameLayer();
        const parent=effects;effects=[];
        layer.props.children.find(o=>o?.type?.name==='GameInteract').type();
        // 与 React 的被动效果顺序一致：子层注册互动点 → 父层解析小地图指引。
        clean=[...effects,...parent].map(fn=>fn());
    }
    function use(id,[x,z]) {
        assert.equal(window.__game.warp(x+768,z-544),true);
        interactions.updateNearest(player.position.x,player.position.z);
        assert.equal(window.__game.nearest().id,id);
        assert.equal(interactions.fireInteract(),true);
        assert.ok(Math.hypot(player.position.x-768-x,player.position.z+544-z)<2);
    }
    mount();use('desk',layout.DESK_XZ);
    assert.equal(read().writingIndex,0);
    for(let i=0;i<modules.copy.LETTERS.length;i++) read().finishLetter();
    read().setLettersReady();mount();use('mailbox',layout.MAILBOX_XZ);
    assert.equal(read().phase,'quest');mount();
    assert.equal(window.__guide().target.label,'阿蕾奇诺');
    assert.equal(walk.resolveNavTarget('q1').interactId,'npc:arlecchino');
    read().acceptQuest('q1');mount();
    assert.equal(window.__guide().target.label,'林尼');
    for(const id of ['furina','lynette','naifuer']) {
        const q=modules.copy.QUESTS.find(q=>q.npc===id);
        assert.equal(walk.resolveNavTarget(q.id).interactId,`npc:${id}`);
        use(`npc:${id}`,layout.NPC_STAND_XZ[id]);
        assert.equal(read().dialog.npc,id);read().closeDialog();
        assert.ok(read().accepted.includes(q.id));mount();
    }
    const [first,last]=layout.pointXZ('mushroom');
    for(const q of modules.copy.QUESTS) if(q.id!=='q13' && q.id!=='q14') read().deliverQuest(q.id);
    read().acceptQuest('q13');mount();
    use('point:mushroom:1',last);mount();
    assert.deepEqual(window.__game.pickedAt('mushroom'),[false,true]);
    assert.equal(interactions.fireInteract(),false);
    /* 第一株与 1/2 一致：只报采下一朵，不能再出现“你采下两朵”。 */
    assert.deepEqual(read().toast, {
        text: '这种蘑菇在暗处泛着淡淡的蓝光。你采下一朵。',
        sub: '1/2',
    });
    assert.ok(!read().toast.text.includes('两朵'));
    const guide=window.__guide().target;
    assert.deepEqual([guide.x,guide.z],first);
    use('point:mushroom:0',first);mount();
    assert.deepEqual(window.__game.pickedAt('mushroom'),[true,true]);
    assert.equal(window.__guide().target.label,'桑多涅');
    assert.equal(read().collected.q13,2);
    /* 第二株采够：保留原文案总表的两朵完成提示，并明确可以回去交付。 */
    assert.deepEqual(read().toast, {
        text: modules.copy.POINT_COPY.mushroom.okText,
        sub: '「会发光的蘑菇」可以回去交付了',
    });
});
