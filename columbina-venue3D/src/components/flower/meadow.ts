/** 月夜花海场景 V4（白枝Siraeda，仅非商用，配布规则见 public/rail/meadow.json）。
 * 物种模型与材质取自原文件；运行时只复现干岛的布点，不导入原场景的水、地形或月亮。 */
import type { Tier } from '../../core/quality';
import { QNUM } from '../../core/utils/query';
import { CRATERS, CRATER_FLOOR_ON, CRATER_FLOWER_SEED_R, craterFloorWeight, shipHullKeepOut, worldHeightCPU } from '../../core/worldRegions';
import { tdiff, tdiffZ } from '../../core/worldWrap';

export const MEADOW_ON = QNUM('meadow', 1) > 0 && CRATER_FLOOR_ON;
export const MEADOW_PLANTS = MEADOW_ON && QNUM('flower', 1) > 0 && QNUM('craterflora', 1) > 0;
const budget = {
    low:      { flowers: 4, grass: 10, near: 5.5 },
    balanced: { flowers: 6, grass: 22, near: 8 },
    high:     { flowers: 8, grass: 33, near: 10 },
};
export type Plant = { x: number; z: number; y: number; yaw: number; scale: number };
export type Patch = { x: number; z: number; flowers: Plant[]; grass: Plant[] };
const c = CRATERS[0];
const tile = 6;

/** 相机相对主坑的坐标；高低面数按块互斥，不因世界周期多建副本。 */
export function meadowLod(p: Pick<Patch, 'x'|'z'>, x: number, z: number, tier: Tier, visibility: number) {
    const d2 = tdiff(x,p.x) ** 2 + tdiffZ(z,p.z) ** 2;
    if (d2 > visibility ** 2) return 'hidden';
    return d2 < budget[tier].near ** 2 ? 'near' : 'far';
}

/** 用相同的 0.625m 格和 PlaneGeometry 三角对角线内插。坡上贴近可见面，
 * 也避免为每根细草重复调用整套高度函数。仅在本次布点期间持有采样表。 */
function groundSampler() {
    const step = .625, cache = new Map<number,number>();
    const h = (i:number,j:number) => {
        const key = i + j * 1024;
        let y = cache.get(key);
        if (y === undefined) { y = worldHeightCPU(i*step, j*step); cache.set(key, y); }
        return y;
    };
    return (x:number,z:number) => {
        const i=Math.floor(x/step), j=Math.floor(z/step), u=x/step-i, v=z/step-j;
        const b=h(i,j+1), d=h(i+1,j);
        return u+v<1 ? (1-u-v)*h(i,j) + u*d + v*b : (u+v-1)*h(i+1,j+1) + (1-u)*b + (1-v)*d;
    };
}

export function planMeadow(tier: Tier, seed: number): Patch[] {
    if (!MEADOW_PLANTS) return [];
    const ground = groundSampler();
    const {flowers, grass} = budget[tier];
    const patches: Patch[] = [];
    const span = Math.ceil(c.r/tile);
    for(let i=-span; i<span; i++) for(let j=-span; j<span; j++) {
        const patch: Patch = {x:(i+.5)*tile, z:(j+.5)*tile, flowers:[], grass:[]};
        // 每种植物各自的散点序列，降档只抽稀，不重新摇一整片花。
        for (const flower of [true,false]) {
            let state = (seed ^ Math.imul(17+i,0x85ebca6b) ^ Math.imul(13+j,0xc2b2ae35) ^ (flower?0x9e3779b9:0)) >>> 0;
            const rnd = () => ((state = (Math.imul(state,1664525) + 1013904223) >>> 0) / 4294967296);
            const batch = flower ? patch.flowers : patch.grass;
            for (let n=(flower?flowers:grass)*tile*tile; n>0; n--) {
                const x=(i+rnd())*tile, z=(j+rnd())*tile;
                const wx=c.x+x, wz=c.z+z;
                // 筛选决定后面消费多少个随机数；用原花盘的 30cm 留白，不跟水面边界变化。
                if (x*x + z*z >= (CRATER_FLOWER_SEED_R - .3)**2 || shipHullKeepOut(wx,wz)) continue;
                // 原节点的连续团簇与密度起伏；在坑缘掐掉，湖岸不铺第二层平面。
                const mass = .78 + .18*Math.sin(.8*x+.4*z) + .16*Math.cos(.45*x-.91*z) + .1*Math.sin(2.26*x+1.65*z);
                const cover = craterFloorWeight(wx,wz) * (flower ? mass : .6 + .4*mass);
                if (rnd()>=cover) continue;
                batch.push({x,z,y:ground(wx,wz)-.012, yaw:rnd()*Math.PI*2, scale:(flower?.8:.7)+rnd()*.6});
            }
        }
        if (patch.flowers.length || patch.grass.length) patches.push(patch);
    }
    return patches;
}
