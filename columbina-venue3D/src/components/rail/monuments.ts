import { Color, Facets, Vector3, type Finish } from './sceneryMesh';
import { structure, type RailStructureCollider } from './buildingCollision';
import { courts, terraces, courtStep, COURT_SIDES as sides } from '../../core/world/moonSites';

const tau=2*Math.PI;
const pale=new Color(0xcfd8dc), slate=new Color(0x7489a4), edge=new Color(0xa8bccc);
const shadow=new Color(0x34415a),ink=new Color(0x1c283c), bronze=new Color(0x996138);
const gilt=new Color(0xe5b874),light=new Color(0xffdf94), blue=new Color(0x65cdeb);
const masonry=[0xa1adbd,0x919eb1,0x8693a9,0x97a8ba,0xabb9c7,0x8493a5].map(c=>new Color(c));
function stoneFinish(c:Color):Finish {
    if(c===bronze)return [.72,.41,.13,0];
    if(c===gilt||c===light)return [.76,.35,.06,0];
    if(c===blue)return [.04,.16,.015,0];
    if(c===pale||c===edge)return [.02,.51,.36,0];
    if(c===shadow||c===ink)return [0,.89,.72,0];
    return [0,.76,.57,0];
}

// Stone sectors share a height profile with the player's soles. All brass work is
// shallow inlay, never a 3D wall across the route. No light sprites or terrain props.
export function court(i:number) {
    const f=new Facets(),p=courts[i],steps=terraces[i];
    f.finish=stoneFinish;
    const at=(r:number,a:number,y:number)=>new Vector3(p.x+r*Math.cos(a),p.y+y,p.z+r*Math.sin(a));
    const level=(r:number)=>courtStep(p.x+r,p.z);
    const arc=(r:number,R:number,y:number,c:Color,a=0,b=tau,n=Math.ceil(sides*(b-a)/tau))=>{
        for(let k=0;k<n;k++){
            const u=a+(b-a)*k/n,v=a+(b-a)*(k+1)/n;
            if(!r)f.tri(at(0,u,y),at(R,v,y),at(R,u,y),c);
            else f.quad(at(r,u,y),at(r,v,y),at(R,v,y),at(R,u,y),c);
        }
    };
    // Scribe radial seams over a continuous bed. Stagger the mortar at every course.
    for(const [j,[outer,y]] of steps.entries()){
        const inner=steps[j+1]?.[0]??0, bottom=steps[j-1]?.[1]??-8;
        for(let k=0;k<sides;k++){
            const u=tau*k/sides,v=tau*(k+1)/sides;
            f.quad(at(outer,u,bottom),at(outer,u,y),at(outer,v,y),at(outer,v,bottom),ink,edge,edge,ink);
        }
        const rows=Math.ceil((outer-inner)/6);
        for(let row=0;row<rows;row++){
            const r=inner+(outer-inner)*row/rows,R=inner+(outer-inner)*(row+1)/rows;
            const n=R<12?12:R<28?24:48;
            for(let k=0;k<n;k++){
                // 错缝也只能转整数个 144 边形顶点，不能与台阶立面错半格。
                const a=(k*sides/n+Math.floor(sides/(2*n))*((j+row)%2))*tau/sides;
                const c=masonry[(k*17+j*7+row+Math.floor(k/4))%masonry.length];
                arc(r,R,y,c,a,a+tau/n,sides/n);
                arc(r||.15,R,y+.007,shadow,a,a+.062/R,1);
            }
            arc(R-.105,R,y+.009,shadow);
            arc(R-.25,R-.13,y+.009,pale);
        }
    }
    // A dark recessed course between the two sets of steps. On the west side
    // the four pale radial keys interrupt it; on the east it is fractured into arcs.
    const bed=i?34.8:43, width=i?3.6:3.3;
    for(let k=0;k<24;k++){
        if(i&&[1,2,5,7,8,15,16,17,20,21].includes(k))continue;
        const a=tau*k/24+.004,b=a+tau/24-.008,y=level(bed);
        arc(bed,bed+width,y+.011,shadow,a,b,6);
        arc(bed+.21,bed+width-.29,y+.013,i?bronze:slate,a,b,6);
        arc(bed+.41,bed+width-.68,y+.016,i?shadow:edge,a,b,6);
    }
    for(let k=0;k<4;k++){
        const a=tau*k/4+(i ? .32 : 0), r=i?22:27, R=i?29.6:38.9, y=level(r);
        arc(r,R,y+.012,shadow,a-.16,a+.16,10);
        arc(r+.25,R-.55,y+.018,edge,a-.145,a+.145,10);
        arc(r+.55,R-.89,y+.026,slate,a-.125,a+.125,10);
        arc(r+.55,r+.89,y+.033,gilt,a-.125,a+.125,10);
    }
    // Broken double rails on the eastern dial, and a full lunar calendar in the west.
    for(const r of (i?[54.9,32.8,16.1]:[55.1,44.5,25,11.6])){
        const y=level(r)+.009;
        arc(r-.91,r+.91,y+.012,ink);
        for(let k=0;k<12;k++){
            const a=k*tau/12+.006,b=a+tau/12-.012;
            if(i&&r>30&&(k===2||k===7||k===11))continue;
            arc(r-.76,r+.76,y+.016,bronze,a,b,12);
            arc(r-.56,r-.36,y+.019,gilt,a,b,12);
            arc(r+.5,r+.68,y+.019,light,a,b,12);
        }
    }
    for(let k=0;k<96;k++){
        const a=k*tau/96,r=i?50.7:53.3;
        arc(r-(k%8===0?3.6:k%2===0?1.65:.68),r,level(r)+.015,k%8?shadow:bronze,a-.004,a+.004,1);
    }
    // Lunar phase medallions. The dark inset is a crescent cut directly into the seal.
    const count=i?3:4,rad=i?44:50;
    for(let k=0;k<count;k++){
        const a=tau*(k+.5)/count,y=level(rad),o=at(rad,a,y);
        const point=(u:number,v:number,t:number)=>new Vector3(o.x+u*Math.cos(a)-v*Math.sin(a),o.y+t,o.z+u*Math.sin(a)+v*Math.cos(a));
        const disk=(d:number,r:number,t:number,c:Color)=>{
            const at=(b:number)=>point(d+r*Math.cos(b),r*Math.sin(b),t);
            for(let j=0;j<36;j++)f.tri(point(d,0,t),at((j+1)*tau/36),at(j*tau/36),c);
        };
        disk(0,4.2,.021,bronze);disk(0,3.87,.025,gilt);disk(0,3.65,.029,shadow);
        disk(-.24,2.7,.033,light);disk(.61,2.34,.037,shadow);
        f.quad(point(.12,0,.041),point(1.16,.51,.041),point(2.52,0,.041),point(1.16,-.51,.041),gilt);
    }
    const y=level(6);
    for(let k=0;k<8;k++){
        const a=k*tau/8,o=at(.1,a,y+.019),tip=at(k%2?8.5:10.6,a,y+.019);
        f.tri(o,at(4,a+.32,y+.019),tip,gilt);
        f.tri(o,tip,at(4,a-.32,y+.019),bronze);
    }
    arc(0,2.4,y+.028,ink); arc(0,1.85,y+.034,gilt); arc(0,1.4,y+.04,i?blue:slate);
    return f;
}

// Local +Z is the decorated face. The two monuments have different outlines,
// profiles and crowns, with their front and back finished for a full walk-around.
export function stele(i:number,solids:RailStructureCollider[]) {
    const p=courts[i],f=new Facets();
    f.finish=stoneFinish;
    const map=(u:number,y:number,z:number)=>new Vector3(p.x+u-(i?0:.47*y),p.y+y,z+p.z);
    const block=(poly:number[][],r:number,c:Color,side=shadow)=>{
        const rings=f.relief(poly,map,-r,r,c,side);
        solids.push(structure('monument',p,rings));
    };
    const trim=(poly:number[][],z:number,thick:number,c:Color,side=shadow)=>{
        const front=f.relief(poly,map,z,z+thick,c,side);
        const back=f.relief(poly,map,-z-thick,-z,c,side);
        solids.push(structure('monument',p,front,back));
    };
    // Carve the C into the right edge of the slab rather than mounting a ring
    // on a flat end. The inner lip and the broken points share the same arc.
    const cx=i?2.8:4.3, cy=i?81.5:32.8, radius=i?4.9:4.05,depth=i?4.28:4.5;
    const lip=(r:number)=>Array.from({length:37},(_,j)=>{
        const a=(318-j*276/36)*tau/360;
        return [cx+r*Math.cos(a),cy+r*Math.sin(a)];
    });
    const surround=(a:number,b:number)=>[...lip(a),...lip(b).reverse()];
    if(!i){
        // Crushed foot, leaning slab and chipped, asymmetrical shoulder.
        block([[-6,-.4],[6,-.4],[6.8,5],[7.3,23],[6.25,26.2],[8,28],...lip(radius),
            [6.7,42.6],[5.45,43.5],[4.95,40.4],[3.8,38.9],[1.7,37.7],[-.7,37.3],[-3.4,37.6],[-6.4,39.1],[-7.5,22]],depth,slate);
        block([[5.2,-.4],[9.2,-.4],[9.2,17],[8.5,23],[7,26],[5.3,19]],2.2,shadow);
        block([[9.2,.3],[14,.3],[13.6,8.6],[11,10],[9.2,8]],1.9,slate);
        trim([[-5,.2],[5,.2],[5.4,22],[3.2,27],[-1,29.2],[-5.8,33.4]],4.49,.28,edge);
        trim([[-6.8,19],[6.9,22],[7.3,23],[6.7,24.6],[-6.9,21.6]],4.79,.17,shadow);
        trim([[-6.8,20],[7.1,23],[7,23.4],[-6.8,20.4]],4.95,.08,bronze);
        trim([[-4.2,3.1],[3.9,4],[4,18.2],[-4.6,16.6]],4.76,.1,slate);
        trim([[-4.5,23.5],[4.6,25.6],[5.3,27],[-2.2,26.1]],4.74,.18,shadow);
        trim([[-.45,7],[.45,12],[-.18,14.6],[-1.2,12]],4.86,.09,pale);
    } else {
        // Suspended taper with a stepped outer rib and a gold lined concave crown.
        block([[3.8,11],[4.9,19],[6.1,23],[6.1,51],[5.5,52],[5.5,75],[-6.3,75],[-6.3,33],[-5.5,30],[-5.5,26],[-1.4,22],[1.7,17]],4.1,slate);
        block([[-8.4,38],[-5.9,34],[-5.9,62],[-8.4,65],[-9.2,62],[-9.2,42]],2.7,shadow);
        block([[5.4,24],[8,28],[8,50],[6.3,54],[5.4,54]],2.7,edge);
        trim([[-5.8,34],[-5.2,27],[.6,22],[1.2,24],[1.2,72],[-5.7,74]],4.09,.29,edge);
        trim([[1.2,22],[3.85,12],[4.9,24],[4.9,74],[1.2,72]],4.09,.33,shadow);
        trim([[1.25,24],[1.63,29],[1.63,70.5],[1.25,71]],4.41,.18,gilt);
        trim([[-6,62],[-1,65],[5.6,65],[5.6,68],[-1.5,68],[-6,65]],4.45,.32,ink);
        trim([[-5.9,63],[-1,66],[5.6,66],[5.6,66.5],[-1.15,66.5],[-5.9,63.5]],4.75,.16,bronze);
        trim([[-3.8,51],[-2.4,54.5],[-3.8,59.8],[-5.2,54.5]],4.36,.34,shadow);
        trim([[-3.8,52.8],[-3.2,54.5],[-3.8,57],[-4.4,54.5]],4.69,.15,gilt);
        block([[-6.3,73.9],[4.2,73.9],[5.8,76.1],[8.35,77.1],...lip(radius),[6.3,96],[5.2,96.9],[4.4,96],
            [3.8,93.2],[2.6,90.9],[1.1,89.4],[-.8,88.6],[-3.5,88.4],[-6.7,89.4]],depth,slate);
        block([[-7.6,28],[-6,28],[-6,41],[-7.6,39],[-9.8,37]],1.8,edge);
        trim([[-6.2,46.3],[5.8,50.4],[5.4,54.8],[1.6,53.3],[-6.2,53.5]],4.43,.25,shadow);
        trim([[-6.2,46.3],[5.8,50.4],[5.8,51.3],[-6.2,47.2]],4.67,.26,edge);
        trim([[-5.6,71.3],[2.4,68.5],[5.6,68.7],[5.6,74.1],[-5.6,75]],4.49,.26,slate);
        const diamond=(w:number)=>[[cx-w,cy],[cx,cy-w*1.3],[cx+w,cy],[cx,cy+w*1.3]];
        block(diamond(1.85),1.45,bronze);trim(diamond(1.58),1.44,.22,light);trim(diamond(1.28),1.65,.31,blue);
    }
    trim(surround(radius+.02,radius+1.87),depth-.01,.21,shadow);
    trim(surround(radius+.12,radius+.91),depth+.19,.15,bronze);
    trim(surround(radius+.16,radius+.36),depth+.33,.12,gilt);
    return f;
}
