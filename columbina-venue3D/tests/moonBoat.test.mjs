import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {Box3,Color,Raycaster,Vector3} from 'three/webgpu';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
const file = new URL('../public/rail/moon-boat.glb', import.meta.url);
const meadow = JSON.parse(readFileSync(new URL('../public/rail/meadow.json',import.meta.url)));
const loader = new GLTFLoader();
let model;
export async function boatAsset(){
    assert.ok(existsSync(file),'缺少独立右船成品');
    const bytes=readFileSync(file);
    const {scene}=await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
    scene.updateMatrixWorld(true);return scene;
}
const hits=(o,p,d)=>new Raycaster(new Vector3(...p),new Vector3(...d)).intersectObject(o,true);
test('独立右船长向水平、两端翘起，花端镂空且高于座端',async()=>{
    model=await boatAsset();const hull=model.getObjectByName('Hull');assert.ok(hull?.isMesh);
    const box=new Box3().setFromObject(model),size=box.getSize(new Vector3());
    assert.ok(size.x>3.6 && size.x<5 && size.z>1.25 && size.z<2.1 && size.x/size.z>2.4);
    assert.ok(Math.abs(box.min.y)<.1 && Math.abs(box.getCenter(new Vector3()).z)<.03);
    const a=hull.geometry.attributes.position,peak=[0,0];
    for(let i=0;i<a.count;i++){
        let {x,y}=new Vector3().fromBufferAttribute(a,i).applyMatrix4(hull.matrixWorld);
        if(Math.abs(x)>1.4)peak[+(x>0)]=Math.max(peak[+(x>0)],y);
    }
    assert.ok(peak[0]>peak[1]+.45 && peak[1]>1.3 && peak[0]<2.9,peak.join(' / '));
    for(const x of [-1.82,1.82])assert.ok(hits(hull,[x,-1,0],[0,1,0])[0]?.point.y>.6,`端底未翘起 ${x}`);
    const tipRay=z=>hits(hull,[-3,1.87,z],[1,0,0]).some(h=>h.point.x<-1.3);
    assert.equal(tipRay(0),false,'高端镂空被封死');
    for (const sign of [-1,1])assert.ok(Array.from({length:50},(_,i)=>tipRay(sign*i*.01)).some(Boolean),'缺失拱边');
});
test('座面横向平坦，留出脚部空间；非花卉网格不能在舱内留下石堆',async()=>{
    model??=await boatAsset();const solids=model.children.filter(o=>!['Meadow','Leaves'].includes(o.name));
    const heights=[];
    for(const x of [.58,.70,.82])for(const z of [-.29,0,.29]){
        const hit=new Raycaster(new Vector3(x,3,z),new Vector3(0,-1,0)).intersectObjects(solids)[0];
        assert.equal(hit?.object.name,'Seat');heights.push(hit.point.y);
    }
    assert.ok(Math.max(...heights)-Math.min(...heights)<.004 && Math.abs(heights[0]-.595)<.005);
    for(const x of [-.78,-.47,-.2,0,.23])for(const z of [-.22,0,.22]){
        const hit=new Raycaster(new Vector3(x,3,z),new Vector3(0,-1,0)).intersectObjects(solids)[0];
        assert.ok(hit && Math.abs(hit.point.y-.295)<.005,`残留凸起或穿底 ${x} ${z}: ${hit?.point.y}`);
    }
});
test('花舱逐株复用月坑近景花，花冠露出船舷且避开座面',async()=>{
    model??=await boatAsset();const bed=model.getObjectByName('Meadow');assert.ok(bed?.isMesh);
    const count=bed.geometry.index.count/meadow.flower.index.length;
    assert.ok(Number.isInteger(count)&&count>=25&&count<=40 && bed.geometry.attributes.color,count);
    const b=new Box3().setFromObject(bed);assert.ok(b.max.x>1.45&&b.max.y>1.02&&b.min.x<-1&&b.max.z-b.min.z>.75);
    let bowFlowers=0;const p=bed.geometry.attributes.position;
    for(let i=0;i<p.count;i++){
        if(p.getX(i)>1.45)bowFlowers++;
        assert.ok(p.getX(i)<.46||p.getX(i)>.94,'花不能长到座板上');
    }
    assert.ok(bowFlowers>100,'船首接缝处需要有一簇花覆盖接缝');
    assert.ok(bed.userData.license?.includes('白枝Siraeda'));
});

// 从花端沿船长方向穿过同侧，不能横穿左右舷把镂空两侧算作重复撑条。
test('船尾只有一层上翘舷框，直接连到船底，不是外接弧条',async()=>{
    model??=await boatAsset();const hull=model.getObjectByName('Hull');assert.ok(hull?.isMesh);
    const pos=hull.geometry.attributes.position,index=hull.geometry.index.array;
    const parent=new Map();
    const key=Array.from({length:pos.count},(_,i)=>[pos.getX(i),pos.getY(i),pos.getZ(i)].map(v=>Math.round(v*1e5)).join(':'));
    function root(a){while(parent.has(a))a=parent.get(a);return a;}
    for(let i=0;i<index.length;i+=3){
        const a=root(key[index[i]]);
        for(const j of [1,2]){const b=root(key[index[i+j]]);if(b!==a)parent.set(b,a);}
    }
    const base=hits(hull,[0,-1,0],[0,1,0])[0];assert.ok(base);
    const body=root(key[base.face.a]);
    for(const y of [1.68,1.83,2.03,2.22])for(const sign of [-1,1]){
        let occupied=0,inside=false;
        for(let i=0;i<=45;i++){
            const ray=new Raycaster(new Vector3(-3,y,sign*(i+.23)*.011),new Vector3(1,0,0),0,1.45);
            const cuts=ray.intersectObject(hull);
            if(cuts.length){
                if(!inside)occupied++;
                assert.equal(cuts.length,2,`同侧存在叠加的弧条或破口 y=${y}`);
                for(const cut of cuts)assert.equal(root(key[cut.face.a]),body,'弧条没有共边连到龙骨');
            }
            inside=!!cuts.length;
        }
        assert.equal(occupied,1,'同侧只能有一道连续的舷框');
    }
});

test('尾端镂空以下的外壳有板缝、连续铺板而非平底色；上方保留开孔',async()=>{
    model??=await boatAsset();
    const hull=model.getObjectByName('Hull');
    const fromRear=(y,z)=>new Raycaster(new Vector3(-3,y,z),new Vector3(1,0,0),0,1.77).intersectObject(hull)[0];
    for(const y of [.64,.86,1.04,1.13])for(const sign of [-1,1]){
        const samples=Array.from({length:61},(_,i)=>fromRear(y,sign*(i*.005)));
        assert.ok(samples.every(Boolean),`船尾下部漏底 y=${y}`);
        const faces=new Set(samples.map(s=>s.faceIndex));
        const color=hull.geometry.attributes.color;
        const pigment=new Set(samples.map(s=>Math.round(color.getX(s.face.a)*255)));
        assert.ok(faces.size>=10&&pigment.size>=3,`船尾板面退化成单色补片 y=${y}`);
    }
    for(const z of [-.09,0,.09])assert.ok(!fromRear(1.81,z),'上方镂空不能填板');
});

test('舷口沿整条内缘闭合，没有三角裁切造成的裸边',async()=>{
    model??=await boatAsset();const rail=model.getObjectByName('Hull');
    const g=rail.geometry,a=g.attributes.position,edges=new Map(),indices=g.index.array;
    const keys=Array.from({length:a.count},(_,i)=>[a.getX(i),a.getY(i),a.getZ(i)].map(n=>Math.round(n*1e5)).join(':'));
    for(let i=0;i<indices.length;i+=3)for(let j=0;j<3;j++){
        const v=indices[i+j],w=indices[i+(j+1)%3];if(a.getY(v)<.61||Math.abs(a.getZ(v))<.21)continue;
        if(a.getY(w)<.61||Math.abs(a.getZ(w))<.21)continue;
        const k=[keys[v],keys[w]].sort().join('|');edges.set(k,(edges.get(k)??0)+1);
    }
    assert.ok(edges.size>500);
    assert.equal([...edges.values()].filter(n=>n===1).length,0,'船舷存在开放裁边');
});

test('叶片分布在船尾及船首接缝，不穿过平座',async()=>{
    model??=await boatAsset();const leaves=model.getObjectByName('Leaves');
    assert.ok(leaves?.isMesh,'独立花叶层');
    const p=leaves.geometry.attributes.position;let bow=0,stern=0;
    for(let i=0;i<p.count;i++){
        const x=p.getX(i);if(x>1.45)bow++;if(x<-.5)stern++;
        assert.ok(x<.46||x>.94,'叶片不能长到座面');
    }
    assert.ok(bow>100&&stern>100);
});

test('两端叶片和叶茎保持天蓝，压低会在夜景泛白的高光',async()=>{
    model??=await boatAsset();const c=model.getObjectByName('Leaves').geometry.attributes.color;
    const rgb=new Color();let sky=0,lightest=0;
    for(let i=0;i<c.count;i++){
        const {r,g,b}=rgb.fromBufferAttribute(c,i).convertLinearToSRGB();
        if(b-g>.10 && g-r>.15 && g>.41 && b>.62 && r>.10)sky++;
        lightest=Math.max(lightest,.2126*c.getX(i)+.7152*c.getY(i)+.0722*c.getZ(i));
    }
    assert.ok(lightest<.52,`叶脉高光线性亮度 ${lightest}`);
    assert.ok(c.count>0 && sky===c.count,`天蓝叶色顶点 ${sky}/${c.count}`);
});

test('船尾左右舷框从根部连续收尖，斜看不突然捏扁',async()=>{
    model??=await boatAsset();const g=model.getObjectByName('Hull').geometry;
    const p=g.attributes.position,ids=g.index.array;
    // Intersect triangles with horizontal planes. Project each side independently
    // so the width of the central opening cannot compensate for a thin rail.
    for(const sign of [-1,1]){
        const spans=[];
        for(let j=0;j<=16;j++){
            const y=1.37+j*.04,pts=[];
            for(let k=0;k<ids.length;k+=3)for(let l=0;l<3;l++){
                const a=ids[k+l],b=ids[k+(l+1)%3];
                if(p.getY(a)>y||p.getY(b)<=y)continue;
                const f=(y-p.getY(a))/(p.getY(b)-p.getY(a));
                const x=p.getX(a)*(1-f)+p.getX(b)*f,z=sign*(p.getZ(a)*(1-f)+p.getZ(b)*f);
                if(x<-1.45&&z>0)pts.push([x,z]);
            }
            assert.ok(pts.length>2);
            const widths=Array.from({length:36},(_,i)=>{
                const a=i*Math.PI/36,d=pts.map(([x,z])=>x*Math.cos(a)+z*Math.sin(a));
                return Math.max(...d)-Math.min(...d);
            });
            spans.push(Math.min(...widths));
        }
        const width=Math.min(...spans),upper=spans.at(-1);
        assert.ok(width>.78*upper,`根部最薄 ${width.toFixed(3)} m，框上段 ${upper.toFixed(3)} m`);
    }
});
