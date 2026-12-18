import { tdiff, tdiffZ } from '../worldWrap';

// 以整图中流光浅海连岸带水的投影为准，不拿红圈笔迹当半径。
export const SHORE_RADIUS=61;
export const COURT_SIDES=144;
const halfSector=Math.PI/COURT_SIDES;
const bank={y:1,flat:63,grade:.95,release:13,end:89};
export const courts=[
    {x:-294,z:-75,...bank},
    {x:289,z:-70,...bank},
] as const;
export const skiff={x:-130,z:87,y:12,flat:3.55,grade:.79,release:3,end:14};
export const sites=[...courts,skiff];

// 仅在已折回基本域的坐标上调用；三个整形区都不跨界。最西的委托点离坛心 74.46m。
export function siteGround(x:number,z:number,h:number) {
    for(const p of sites){
        const dx=x-p.x,dz=z-p.z;
        if(Math.abs(dx)>=p.end || Math.abs(dz)>=p.end)continue;
        const r=Math.hypot(dx,dz);
        if(r>=p.end)continue;
        // 只削超出放坡线的高差。低缓地形原样保留，远端平滑归还原山脊。
        const limit=p.grade*Math.max(0,r-p.flat);
        const bankHeight=Math.max(p.y-limit,Math.min(h,p.y+limit));
        const t=Math.max(0,1-(p.end-r)/p.release);
        return bankHeight+(h-bankHeight)*t*t*(3-2*t);
    }
    return h;
}

export function inSiteClearing(x:number,z:number) {
    for(const p of sites){
        const r=p===skiff?5:63;
        if(Math.abs(x-p.x)<r && (x-p.x)**2+(z-p.z)**2<r*r)return true;
    }
    return false;
}

// 从外向内铺砌，碰撞和绘制共用踏步的断面。右坛的三圈矮阶托起中心罗盘。
export const terraces=[
    [[61,.12],[59,.24],[57,.36],[42,.48],[40,.60],[23,.72],[21,.84]],
    [[61,.12],[58,.24],[53,.36],[31,.48],[20,.60],[19,.72],[18,.84],[17,.96]],
] as const;
export function courtStep(x:number,z:number) {
    for(const [i,p] of courts.entries()){
        const dx=tdiff(x,p.x);
        if(Math.abs(dx)>SHORE_RADIUS)continue;
        const dz=tdiffZ(z,p.z),r2=dx*dx+dz*dz;
        if(r2>SHORE_RADIUS**2)continue;
        // 用所在扇区的边法向投影，与可见的直线踏步对齐，而非外接圆。
        const angle=Math.abs(Math.atan2(dz,dx))%(2*halfSector)-halfSector;
        const radius=Math.sqrt(r2)*Math.cos(angle)/Math.cos(halfSector);
        let y=0;
        for(const [outer,height] of terraces[i]){
            if(radius>outer)break;
            y=height;
        }
        return y;
    }
    return 0;
}
