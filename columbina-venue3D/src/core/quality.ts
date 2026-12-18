/** 启动页在动态导入场景之前锁定资源档，避免游戏中重建 storage buffer。 */
export type Tier = 'high' | 'balanced' | 'low';
const budgets = {
    high:     { grassAxis: 1024, uploadBudgetMiB: 32, npcTextureMax: 4096, groundMax: 2048, bloomScale: 1,    pixels: Infinity },
    balanced: { grassAxis: 768,  uploadBudgetMiB: 16, npcTextureMax: 2048, groundMax: 1024, bloomScale: 0.65, pixels: 3200*1800 },
    low:      { grassAxis: 512,  uploadBudgetMiB: 8,  npcTextureMax: 1024, groundMax: 512,  bloomScale: 0,    pixels: 1600*900 },
};

export function suggestTier(info: {vendor?:string; architecture?:string; description?:string}, mobile=false): Tier {
    // 只作启动建议；共享内存、显存余量不能从 GPU 名字或 limits 推算。
    const id = `${info.vendor} ${info.architecture} ${info.description}`;
    return mobile || /gen-\d+lp|intel.*(?:uhd|iris|hd graphics)|mali|adreno|vega \d+ graphics|apple gpu/i.test(id) ? 'low' : 'balanced';
}

export function makeProfile(name: string, fps: string) {
    const tier: Tier = name === 'high' || name === 'low' ? name : 'balanced';
    const maxFrameRate = fps === '0' ? 0 : fps === '30' || (tier === 'low' && fps !== '60') ? 30 : 60;
    return { tier, maxFrameRate, ...budgets[tier] };
}

export let qualityProfile = makeProfile('balanced','auto');
export function selectProfile(tier: string, fps: string) {
    qualityProfile = makeProfile(tier,fps);
}

/** 有后期时，画到屏幕的仅是铺满画布的三角形。只给真正画几何体的 pass 开 MSAA。 */
export function samplePlan(profile: ReturnType<typeof makeProfile>, read:(key:string, fallback:number)=>number) {
    const enabled = read('msaa',profile.tier==='low' ? 0 : 1)>0;
    const bloom = read('bloom',profile.bloomScale)>0 && read('bloomstr',.45)>0;
    const rays = read('rays',profile.tier==='low' ? 0 : 1)>0 && read('raysstr',.85)>0;
    const offscreen = read('pple',0)<=0 && read('pp',1)>0 && (bloom || rays);
    return {canvas:enabled && !offscreen,scene:enabled && offscreen ? 4 : 0};
}

/** 显示阈值 40/48 m 之外再留 16 m 与 5 秒，防站台边界反复解码大车厢。 */
export function trainDetailIdle(idle:number, dt:number, distanceSq:number, pinned:boolean) {
    return pinned || distanceSq < 64**2 ? 0 : idle + Math.min(dt,.1);
}

export function initialScale(profile: ReturnType<typeof makeProfile>, w:number, h:number, fixed:number|null) {
    if (fixed !== null && Number.isFinite(fixed) && fixed > 0) return Math.min(2, fixed);
    return Math.min(1, Math.sqrt(profile.pixels / Math.max(1,w*h)));
}

/** 返回供 R3F.advance 使用的秒数增量。按截止时间累计余量，144Hz 下也能跑 60。 */
export class FramePacer {
    private last = -1;
    private next = 0;
    private period: number;
    constructor(cap:number) { this.period = cap ? 1000/cap : 0; }
    pause() { this.last = -1; this.next = 0; }
    tick(now:number): number|null {
        if (now + .5 < this.next) return null;
        const gap = this.last === -1 ? (this.period || 16.667) : now-this.last;
        if (this.last === -1 || now-this.next >= this.period) this.next = now;
        this.next += this.period;
        this.last = now;
        return Math.min(.1, gap / 1000);
    }
}

/** 观察实际提交间隔，而不是显示器的 rAF 间隔。跳过加载阶段，不因一次长帧降画质。 */
export class RenderScale {
    value:number;
    private ceiling:number;
    private floor:number;
    private target:number;
    private locked:boolean;
    private ms=0;
    private n=0;
    private streak=0;
    private cooldown=0;
    constructor(start:number, cap:number, locked:boolean) {
        this.value = this.ceiling = start;
        // 先按面积定起始值，再给高分屏留出余量；900p 起步时最低 720p。
        this.floor = Math.min(.75,start*.8);
        this.target = 1000/(cap || 60);
        this.locked = locked;
    }
    observe(dt:number) {
        if (this.locked || !(dt>0)) return;
        if (this.cooldown>0) { this.cooldown-=dt; return; }
        this.ms+=Math.min(dt,100); this.n++;
        if(this.ms<980) return;
        const load = this.ms / (this.n * this.target);
        this.ms=this.n=0;
        this.streak = load>1.16 ? Math.min(0,this.streak)-1 : load<1.04 ? Math.max(0,this.streak)+1 : 0;
        if(this.streak<=-2 || this.streak>=7) {
            const delta = this.streak<0 ? -.0625 : .0625;
            this.value=Math.min(this.ceiling,Math.max(this.floor,this.value+delta));
            this.streak=0;
            this.cooldown=1500;
        }
    }
}

/** 首次靠近才加载。平衡/高档保留单份会场树环，避免每次回场重新解析和建管线。 */
export function retainVenueRing(tier:Tier, travelling:boolean) {
    return travelling || tier!=='low';
}

export function regionActive(active:boolean, distance:number, radius:number, forced=false, retain=false) {
    return forced || (active && retain) || distance <= radius + (active ? 24 : 0);
}
