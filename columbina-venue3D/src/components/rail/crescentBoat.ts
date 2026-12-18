import { Color, Facets, Vector3, type Finish } from './sceneryMesh';
import { structure, skiffDeck, innerHull, skiffSection as section, type RailStructureCollider } from './buildingCollision';
import { skiff } from '../../core/world/moonSites';

// 弯月船透明底三视图：X 沿龙骨，右端镂空金钩，左端高挑紫色尾鳍。
// 船壳用纵向站线放样，内外双层；俯视为梭形，正侧两面都有绳结和流苏。
const plum=new Color(0x523581),violet=new Color(0x8057b7),lavender=new Color(0xbb8be5);
const rim=new Color(0x39215e),gold=new Color(0xffcc73);
const brass=new Color(0xa76e45),ice=new Color(0x50dfff),opal=new Color(0xbeffff);
const wood=[0xd89764,0xbf8057,0xe6af7d,0xd8a377,0xcb905d].map(c=>new Color(c));
const seat=new Color(0xffce8f), string=new Color(0xc299e7), tassel=new Color(0x513275);
const strakes=[0x63362f,0x9b5741,0xd48b59,0xa05c43,0xa96c49,0xbc805d,0x804b38].map(c=>new Color(c));
const burnished=gold.clone().multiplyScalar(1.35);
function boatFinish(c:Color):Finish {
    if(c===gold||c===burnished)return [.78,.24,.052,0];
    if(c===brass)return [.66,.40,.15,0];
    if(c===ice||c===opal)return [.03,.13,.01,0];
    if(c===tassel||c===string)return [0,.91,.28,0];
    // W 分区：1 纵向船板、2 舱底、3 横座。金属、镶嵌和流苏不沾木纹。
    if(c===seat)return [.01,.36,.48,3];
    if(wood.includes(c))return [.01,.55,.63,2];
    if(strakes.includes(c))return [.01,.43,.56,1];
    return [.045,.28,.08,0];
}

const tau=2*Math.PI;
const at=(x:number,y:number,z:number)=>new Vector3(skiff.x+x,skiff.y+y,skiff.z+z);
const stations=44;
export function crescentBoat(solids:RailStructureCollider[]){
    const f=new Facets();
    f.finish=boatFinish;
    const skin=Array.from({length:stations+1},(_,j)=>section(j*2/stations-1));
    const profile=[[0,0],[.16,.51],[.34,.79],[.61,.94],[.8,1],[.835,1.035],[.96,1.04],[1,1],...innerHull.slice().reverse()];
    const bands=[...strakes.slice(0,4),gold,violet,lavender,gold,brass,...strakes.slice(4)];
    for(const sign of [-1,1]){
        const rows=skin.map(({x,bottom,top,width})=>profile.map(([h,w])=>at(x,bottom+(top-bottom)*h,width*w*sign)));
        for(let j=0;j<stations;j++)for(let k=0;k<bands.length;k++){
            const a=rows[j],b=rows[j+1],c=bands[k];
            const light=k===4?burnished:c;
            f.quad(a[k],b[k],b[k+1],a[k+1],c,c,light,light);
        }
        for(const j of [0,stations])f.cap(rows[j],brass);
    }
    const hull=skin.map(({x,bottom,top,width})=>[at(x,bottom,-width*.24),at(x,bottom,width*.24),at(x,top,width*1.04),at(x,top,-width*1.04)]);
    solids.push(structure('hull',skiff,hull));
    // 板缝沿舱长延伸，座板横向搭接两侧内舷。
    for(let k=-4;k<=4;k++){
        const z=k*.103,dx=1.04-.27*Math.abs(k/4)**2;
        const y=skiffDeck.floor;
        f.quad(at(-dx,y,z-.05),at(-dx,y,z+.05),at(dx,y,z+.05),at(dx,y,z-.05),wood[(k+4)%5]);
    }
    for(const end of [-1,1]){
        const x=skiffDeck.seatX*end,{halfSeat:w,seat:y}=skiffDeck;
        // 舷弧向两头收窄，横座两端切成斜口，搭进内壳但不穿到外侧。
        const fit=(px:number,py:number,side:number)=>at(px,py,section(px/skiffDeck.length).width*.84*side);
        f.relief([[x-w,.5],[x+w,.5],[x+w,y],[x-w,y]],fit,-1,1,seat,seat);
        for(const k of [-.145,.145])f.quad(fit(x+k-.014,y+.004,-1),fit(x+k-.014,y+.004,1),fit(x+k+.014,y+.004,1),fit(x+k+.014,y+.004,-1),gold);
        for(let j=0;j<8;j++){
            const a=j*tau/8,px=end*(1.225+.205*Math.cos(a)),pz=.225*Math.sin(a),y=.36+.33*(Math.abs(px)-1);
            for(let n=0;n<5;n++){
                const b=n*tau/5+2*a;
                const petal=(u:number,w:number)=>at(px+Math.cos(b)*u-Math.sin(b)*w,y+.04+u*.47,pz+Math.sin(b)*u+Math.cos(b)*w);
                f.quad(petal(0,0),petal(.046,.029),petal(.087,0),petal(.046,-.029),opal,ice,plum,ice);
            }
        }
    }
    // 镂空的金色舟首和紫色弯尾均为实心厚片，不是两张相交的侧视图。
    function fin(outline:number[][],r:number,c:Color){
        const rings=f.relief(outline,at,-r,r,c,brass);
        solids.push(structure('skiff',skiff,rings));
    }
    fin([[1.45,.57],[1.86,.95],[2.12,1.28],[2.27,1.65],[2.31,1.97],[2.14,2.57],[2.06,2.14],[1.90,1.84],[1.74,1.51],[1.79,1.34],[2.07,1.95],[2.15,2.12],[2.18,1.88],[2.08,1.58],[1.87,1.27],[1.6,1.06]],.073,gold);
    fin([[-1.71,.86],[-1.47,.93],[-1.73,1.42],[-1.9,1.89],[-1.93,2.12],[-1.83,2.62],[-2.04,2.27],[-2.10,2.02],[-2.05,1.55],[-1.94,1.22]],.088,violet);
    for(const sign of [-1,1]){
        const atSide=(x:number,y:number,z:number)=>at(x,y,z*sign);
        // 外舷弧形包金，按每一列放样点追随船宽。
        for(let j=0;j<stations;j++){
            const sweep=(k:number,dy:number)=>{
                const {x,bottom,top,width}=skin[k];
                const u=Math.abs(x/1.84),h=.17+.78*u**2.5;
                let b=1;while(profile[b][0]<h)b++;
                const [lo,r]=profile[b-1],[hi,R]=profile[b];
                return atSide(x,bottom+h*(top-bottom)+dy,.016+width*(r+(R-r)*(h-lo)/(hi-lo)));
            };
            f.quad(sweep(j,-.014),sweep(j+1,-.014),sweep(j+1,.014),sweep(j,.014),gold);
        }
        for(const x of [-.88,-.33,.23,.76]){
            const t=section(x/1.84),h=t.top-.06,w=t.width*1.05+.015;
            const diamond=(a:number,b:number)=>[[x-a,h],[x,h-b],[x+a,h],[x,h+b]];
            f.relief(diamond(.084,.128),atSide,w-.07,w+.03,rim,plum);
            f.relief(diamond(.047,.075),atSide,w+.029,w+.05,ice,gold);
            const ring=(y:number,r:number)=>Array.from({length:8},(_,i)=>atSide(x+Math.cos(i*tau/8)*r,y,w+.045+Math.sin(i*tau/8)*r));
            f.sides(ring(h-.21,.013),ring(h-.072,.013),gold);
            f.sides(ring(h-.47,.065),ring(h-.20,.021),string,tassel);
            f.sides(ring(h-.224,.037),ring(h-.194,.037),gold);
            solids.push(structure('skiff',skiff,[ring(h-.47,.065),ring(h,.055)]));
        }
        for(let k=0;k<3;k++){
            const a=1.35+k*.065;
            f.relief([[-2.04,a+.09],[-1.73,a-.04],[-1.73,a+.04],[-2.04,a+.17]],atSide,.07,.13,k===1?plum:lavender,rim);
        }
    }
    return f;
}
