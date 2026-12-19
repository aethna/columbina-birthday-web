import { skiff } from './moonSites';
import { WORLD_SIZE, WORLD_DEPTH, tdiff, tdiffZ } from '../worldWrap';

type Point={x:number;y:number;z:number};
export const landing={x:0,y:26,z:0,radius:9.5};
// 关于原三人重心收拢一半，不按船的位置缩放。模型和互动点共用这组坐标。
const centerZ=(-4.7-6-4.7)/3;
const sideZ=(centerZ-4.7)/2;
export const sisters=[
    {name:'卡侬',x:-1.85,z:sideZ,lines:['你终于不再只是我们留给未来的一轮月亮了。','你已经拥有了属于自己的天空。','生日快乐，我亲爱的妹妹。']},
    {name:'艾莉亚',x:0,z:(centerZ-6)/2,lines:['今天，你不需要去守护任何东西。','你不需要成为月亮，也不需要成为任何人的希望。','亲爱的妹妹，愿你永远拥有一个可以安心归去的家。']},
    {name:'桑娜妲',x:1.85,z:sideZ,lines:['生日快乐！希珀！','哈哈，这一次可不能让你一个人安安静静地待着了！','我可是专门准备了礼物的！','以后每年生日，都要开开心心的哦！']},
];
const start={x:skiff.x,y:skiff.y,z:skiff.z},end={x:landing.x,y:landing.y,z:landing.z};
const lerp=(a:Point,b:Point,t:number)=>({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t});
const ease=(n:number)=>{const t=Math.max(0,Math.min(1,n));return t*t*(3-2*t)};

// Cubic spans share endpoint tangents. Resample by arc length so the boat,
// wake and camera all advance on the same scale, including through the turns.
function sampleRoute(nodes:Point[]){
    const points=[nodes[0]],lengths=[0];let distance=0;
    for(let n=0;n<nodes.length-1;n+=3){
        const [a,b,c,d]=nodes.slice(n,n+4);
        for(let i=1;i<=384;i++){
            const t=i/384,ab=lerp(a,b,t),bc=lerp(b,c,t),cd=lerp(c,d,t);
            const p=lerp(lerp(ab,bc,t),lerp(bc,cd,t),t),q=points[points.length-1];
            distance+=Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z);points.push(p);lengths.push(distance);
        }
    }
    const count=Math.ceil(distance*2),route=[nodes[0]];
    for(let i=1,j=1;i<count;i++){
        const s=distance*i/count;
        while(lengths[j]<s)j++;
        route.push(lerp(points[j-1],points[j],(s-lengths[j-1])/(lengths[j]-lengths[j-1])));
    }
    route.push(nodes[nodes.length-1]);return route;
}
export function nearMoonBoat(p:Point){
    return Math.abs(p.y-skiff.y)<1.7 && Math.hypot(tdiff(p.x,skiff.x),tdiffZ(p.z,skiff.z))<=3.75;
}
type Phase='dock'|'board'|'out'|'land'|'visit'|'reboard'|'in'|'leave';
const next={board:'out',out:'land',land:'visit',reboard:'in',in:'leave',leave:'dock'} as const;
const transfer=1.2;
export function createVoyage(){
    const routes=[sampleRoute([start,{x:-110,y:12,z:87},{x:-55,y:26,z:0},end]),
        sampleRoute([end,{x:24,y:26,z:0},{x:23,y:29,z:25},{x:0,y:29,z:36},
            {x:-46,y:29,z:58},{x:-108,y:28,z:113},{x:-142,y:22,z:108},
            {x:-165,y:18,z:105},{x:-150,y:12,z:87},start])];
    let phase:Phase='dock',elapsed=0;
    const offset={x:0,z:0};
    function reset(){phase='dock';elapsed=0;offset.x=offset.z=0;}
    return {
        routes,offset,reset,
        get phase(){return phase},get elapsed(){return elapsed},
        get active(){return phase!=='dock'},get locked(){return phase!=='dock'&&phase!=='visit'},
        get duration(){return phase==='out'?18:26},
        get flying(){return phase==='out'||phase==='in'},
        get platform(){return phase==='land'||phase==='visit'||phase==='reboard'||(phase==='in'&&elapsed<5)},
        get wait(){return phase==='visit'?Math.max(0,Math.ceil(3-elapsed-1e-9)):0},
        get cover(){return this.locked&&!this.flying?ease((.6-Math.abs(elapsed-.6))/.48):0},
        get seated(){return this.flying||((phase==='board'||phase==='reboard')&&elapsed>=.6)||((phase==='land'||phase==='leave')&&elapsed<.6)},
        get dark(){return phase==='out'?ease(elapsed/5):phase==='in'?ease((this.duration-elapsed)/5):this.platform?1:0},
        get light(){return this.flying?ease(elapsed/.55)*ease((this.duration-elapsed)/(phase==='in'?5:.8)):0},
        get progress(){return this.flying?ease(elapsed/this.duration):0},
        get path(){return routes[phase==='in'?1:0]},
        get point(){
            if(!this.flying)return this.platform?end:start;
            const path=this.path,t=this.progress*(path.length-1),i=Math.min(Math.floor(t),path.length-2);
            return lerp(path[i],path[i+1],t-i);
        },
        get yaw(){
            if(!this.flying)return 0;
            const path=this.path,i=Math.round(this.progress*(path.length-1));
            const a=path[Math.max(0,i-2)],b=path[Math.min(i+2,path.length-1)];
            return Math.atan2(a.z-b.z,b.x-a.x);
        },
        start(p:Point){
            if(phase!=='dock'||!nearMoonBoat(p))return false;
            offset.x=WORLD_SIZE*Math.round((p.x-skiff.x)/WORLD_SIZE);offset.z=WORLD_DEPTH*Math.round((p.z-skiff.z)/WORLD_DEPTH);
            phase='board';elapsed=0;return true;
        },
        back(){if(phase!=='visit'||this.wait)return false;phase='reboard';elapsed=0;return true},
        step(dt:number){
            if(phase==='dock'||!Number.isFinite(dt)||dt<=0)return;
            elapsed+=dt;
            while(phase!=='visit'){
                const length=this.flying?this.duration:transfer;
                if(elapsed+1e-9<length)return;
                elapsed=Math.max(0,elapsed-length);
                if(phase==='leave'){reset();return;}
                phase=next[phase];
            }
        },
        constrain(p:Point){
            if(phase!=='visit')return;
            const x=p.x-offset.x,z=p.z-offset.z,d=Math.hypot(x,z);
            if(d>landing.radius){p.x=offset.x+x*landing.radius/d;p.z=offset.z+z*landing.radius/d;}
        },
    };
}
