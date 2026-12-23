/* ===== 提瓦特星球（VenueSky 天空主角）的纯数值层 =====
 *
 * 素材：`公用区/素材/提瓦特星球_第二版_轻修边缘_模之屋PMX_by_白令令_109d2b05fe574006bb63b29726d1d270/`
 *   · model.pmx   —— 33153 顶点 / 65536 三角面，球半径 10，原始 UV 是**标准等距柱状投影**
 *     （已核验：v = acos(y/r)/π，u = 0.75 − atan2(z,x)/2π；见 `scripts/teyvat.mjs` 与
 *     `public/venue/teyvat/manifest.json`）。所以运行时不用加载 2.1 MB 的 PMX，
 *     直接用 three 的 `SphereGeometry` + `geometry.rotateY(-π/2)`，UV 与 PMX 逐点一致。
 *   · texture.jpg —— 8192×4096 的星球贴图（原图只留在公用区素材目录）。
 *     运行时资源由 `scripts/teyvat.mjs` 用本机 ffmpeg 离线缩到 **2048×1024**（lanczos，mjpeg q=2）
 *     写到 `public/venue/teyvat/texture.jpg`：8K 原图 + mip 在移动端要 ~171 MiB，2048×1024 只要
 *     ~11 MiB 显存，视觉上仍是清晰的大陆轮廓。manifest 记录编码参数与输出哈希。
 *
 * 这个文件**不 import 任何东西**（three / react / 浏览器一律不碰），
 * Node 的 `node --test` 可以直接 import 它来做轨道 / 自转 / UV 的可测断言。
 */
/* ---- 贴图 ---- */
export const TEYVAT_TEXTURE_URL = '/venue/teyvat/texture.jpg';
/** PMX 原始 UV 反推出来的公式（也就是 `teyvatModelUv` 的实现）。 */
export const TEYVAT_MODEL_UV_FORMULA = 'u = 0.75 - atan2(z, x) / (2*PI) (mod 1); v = acos(y / r) / PI; v=0 在图片顶边（北极）';

/* ---- 外观 ---- */
/** 星球半径（米，世界单位）。默认 15.5：距镜头 172.89 m 时张角 10.29°（角半径 5.14°），
 *  在规划者约定的 R=15~16 区间内；距镜头最远点 188.39 m < 相机 far 200。`?earthsize=` 可改。 */
export const TEYVAT_RADIUS = 15.5;
/** 自转轴倾角（度），沿用旧地球的 23.4°。 */
export const TEYVAT_AXIAL_TILT_DEG = 23.4;
/**
 * 缺省朝向（绕 Y 的基准偏航，度）。让贴图上**主大陆的绿色腹地**（u≈0.63, v≈0.64，
 * 等距柱状投影坐标）正对开场镜头。倾角 23.4° 时，朝向镜头的点恒落在 v≈0.64 这条纬线上，
 * 只能靠偏航选 u；97° 是根据 `openingView(16/9)` 的机位反解出来的。
 * `?earthrot=` 可以覆写这个朝向（单位：度）。
 */
export const TEYVAT_DEFAULT_YAW_DEG = 97;

/* ---- 天空公转轨道：相对**镜头中心**平移的水平圆 ----
 * 轨道中心 = camera.position（VenueSky 每帧把 skyRef 平移到相机位置；方向/高度/半径都是世界轴，
 * 不随相机朝向旋转）。所以玩家走、跑、升降时星球的角大小与仰角保持恒定，不会因为走到下方而骤大或穿过。
 *   半径 170、高出镜头 31.5 ⇒ 中心仰角 10.50°、距镜头 172.89 m；星球半径 15.5 ⇒ 张角 10.29°。
 *   距镜头最远点 188.39 m（相机 far = 200，留 11.61 m 余量），最近点 157.39 m；
 *   球底永远高出镜头 31.5 − 15.5 = 16.0 m（镜头本身在地面线上方，故球底不会沉入地面）。
 * 初见可见性（规划者 20:08 裁定）：相机开场俯角从 13.24° 调到 5~6°（画幅顶缘仰角 ≥16.5°）后，
 *   星球中心仰角 10.5°、顶缘 15.64° ⇒ 上缘在 16:9 / 16:10 / 4:3 / 9:16 / 9:19.5 画幅内；
 *   底缘 5.36° 会被前景列车顶部（仰角约 8.2°）自然遮挡约 1/4 面积，属允许的「底部被列车自然遮挡一点」。
 *   t=0 方位 −45°，中心位于开场 16:9 画面左侧约 1/3 处；16:9 前 12 s 整颗在画内，9:16 前 6 s、9:19.5 前 3 s 仍在画内
 *   （竖屏水平视场窄，之后随公转转出画）。
 */
export const TEYVAT_ORBIT_RADIUS = 170;
/** 轨道高出镜头的垂直偏移（米）。镜头位置每帧变化时这个相对高度不变，所以仰角恒定。 */
export const TEYVAT_ORBIT_HEIGHT = 31.5;
/** 公转周期（秒/圈，单位 = uTime 秒）：360 s ⇒ 1°/s，开场画面里从左侧缓移到中右（16:9 约 15 s 移到画面中线）。 */
export const TEYVAT_ORBIT_PERIOD = 360;
/** 起始方位角（度）。0° = +Z（北），顺时针增大到 90° = +X（东）—— 与 core/game/layout 极坐标一致。 */
export const TEYVAT_ORBIT_START_DEG = -45;
/** 轨道参考系标签（写进 manifest，测试据此确认语义是「相对镜头中心」而不是固定的世界中心）。 */
export const TEYVAT_ORBIT_FRAME = 'camera-relative';
/** 自转周期（秒/圈）：120 s ⇒ 3°/s，绕自身 Y 轴（再叠 23.4° 轴倾角）。 */
export const TEYVAT_SPIN_PERIOD = 120;

/* ---- 球面明暗（单次绘制；光向固定在**视空间**，不随贴图自转） ----
 * 做法：MeshBasicNodeMaterial 的 colorNode = 贴图色 × (teyvatShade 的 TSL 复刻)。
 * 光照方向固定在视空间「左上偏前」(−0.5, 0.62, 0.6)→单位化，所以：
 *   · 星球无论在天空哪个方位、怎么自转，左上都亮、右下都暗（光向不随贴图转）；
 *   · 暗面下限 0.74、亮面增益 1.04、边缘再加 ≤0.055 ⇒ 峰值 ≤1.095，不曝白、也不是纯平。
 * 下面的 `teyvatShade` 是纯函数（与 TSL 逐个常量一致），供 `node --test` 直接检验明暗梯度；
 * VenueSky.tsx 的 TSL 表达式引用同一组导出常量，避免两处数值漂移。
 */
/** 视空间光照方向（单位向量）：左−x、上+y、朝镜头+z。 */
export const TEYVAT_SHADE_LIGHT_VIEW: readonly [number, number, number] = (() => {
    const l = [-0.5, 0.62, 0.6];
    const n = Math.hypot(l[0], l[1], l[2]);
    return [l[0] / n, l[1] / n, l[2] / n] as const;
})();
/** 暗面亮度下限（乘在贴图色上的系数）。 */
export const TEYVAT_SHADE_FLOOR = 0.74;
/** 亮面亮度增益（峰值，≤ ~1.1 避免曝白）。 */
export const TEYVAT_SHADE_GAIN = 1.04;
/** 边缘微亮增量（乘在 (1−N·V)^power 上）。 */
export const TEYVAT_SHADE_RIM = 0.055;
/** 边缘微亮的幂次（越大越贴边）。 */
export const TEYVAT_SHADE_RIM_POWER = 2.0;
/** 明暗过渡的 smoothstep 区间（N·L 上）：(-0.2, 0.85) 给出柔和晨昏线，避免硬边。 */
export const TEYVAT_SHADE_SOFT_LO = -0.2;
export const TEYVAT_SHADE_SOFT_HI = 0.85;

/** 球面明暗系数（纯数值版；n = 视空间单位法线指向观察者一侧，v = 单位视线方向 片元→镜头）。 */
export function teyvatShade(nx: number, ny: number, nz: number, vx: number, vy: number, vz: number): number {
    const L = TEYVAT_SHADE_LIGHT_VIEW;
    const ndl = nx * L[0] + ny * L[1] + nz * L[2];
    const t0 = Math.max(0, Math.min(1, (ndl - TEYVAT_SHADE_SOFT_LO) / (TEYVAT_SHADE_SOFT_HI - TEYVAT_SHADE_SOFT_LO)));
    const t = t0 * t0 * (3 - 2 * t0);
    const base = TEYVAT_SHADE_FLOOR + (TEYVAT_SHADE_GAIN - TEYVAT_SHADE_FLOOR) * t;
    const ndv = Math.max(0, Math.min(1, nx * vx + ny * vy + nz * vz));
    const rim = Math.pow(1 - ndv, TEYVAT_SHADE_RIM_POWER) * TEYVAT_SHADE_RIM;
    return base + rim;
}

const DEG = Math.PI / 180;

/** 公转位置偏移：时间 t（秒）→ 相对**镜头位置**的偏移向量（世界轴）。
 *  星球世界位置 = camera.position + teyvatOrbitPosition(t)：
 *    · 轨道中心每帧跟随镜头平移（行走/升降时距离、仰角、张角都不变）；
 *    · 偏移用世界轴方向，只由 t 决定，不随相机朝向（yaw/pitch）旋转；
 *    · 角速度恒定（360/TEYVAT_ORBIT_PERIOD 度/秒），一圈回到原位。 */
export function teyvatOrbitPosition(t: number, out?: [number, number, number]): [number, number, number] {
    const a = (TEYVAT_ORBIT_START_DEG + 360 * t / TEYVAT_ORBIT_PERIOD) * DEG;
    const pos: [number, number, number] = out ?? [0, 0, 0];
    pos[0] = Math.sin(a) * TEYVAT_ORBIT_RADIUS;
    pos[1] = TEYVAT_ORBIT_HEIGHT;
    pos[2] = Math.cos(a) * TEYVAT_ORBIT_RADIUS;
    return pos;
}

/** 自转角（弧度，随时间单调增大）：world direction = R_y(yaw)·R_z(tilt)·R_y(spin)·local。 */
export function teyvatSpinRadians(t: number): number {
    return 2 * Math.PI * t / TEYVAT_SPIN_PERIOD;
}

function ry(x: number, y: number, z: number, a: number): [number, number, number] {
    const c = Math.cos(a), s = Math.sin(a);
    return [c * x + s * z, y, -s * x + c * z];
}
function rz(x: number, y: number, z: number, a: number): [number, number, number] {
    const c = Math.cos(a), s = Math.sin(a);
    return [c * x - s * y, s * x + c * y, z];
}

/**
 * 贴图采样坐标（**图片坐标系**：u=0 左边缘、u=1 右边缘；v=0 顶边、v=1 底边）
 * —— 与 PMX 里那套 UV 完全一致（v=0 是北极）。
 *
 * `dir` 是「星球本地、未施加任何旋转」时从球心出发的方向（PMX 模型空间，+Y 北极）。
 * PMX 实测公式：u = 0.75 − atan2(z,x)/2π，v = acos(y/r)/π。
 */
export function teyvatModelUv(x: number, y: number, z: number): [number, number] {
    let u = 0.75 - Math.atan2(z, x) / (2 * Math.PI);
    u = u - Math.floor(u);
    const len = Math.hypot(x, y, z) || 1;
    const v = Math.acos(Math.max(-1, Math.min(1, y / len))) / Math.PI;
    return [u, v];
}

/**
 * 世界方向（从星球球心指向某处，例如镜头）在世界时间 t 时采到的贴图坐标（图片坐标系）。
 *
 * 与渲染层级一一对应：
 *   innerGroup.rotation = Euler(0, yaw, tilt, 'XYZ')  ⇒ R_y(yaw)·R_z(tilt)
 *   mesh.rotation.y = spin                             ⇒ 再乘 R_y(spin)
 *   three 球体 UV + geometry.rotateY(-π/2) 的逆映射     ⇒ teyvatModelUv
 * 注意 three 的 `SphereGeometry` 本身把 v=0 放在南极，配合 `TextureLoader` 默认的
 * `flipY=true`，图片顶边（北极）采到的正是 uv.y=1；这里返回的 v 是**图片**的 v，
 * 所以与 PMX 的 v 直接可比。
 */
export function teyvatFaceUv(
    dir: readonly [number, number, number],
    yawDeg: number,
    tiltDeg: number,
    spinRad: number,
): [number, number] {
    const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    let d: [number, number, number] = [dir[0] / len, dir[1] / len, dir[2] / len];
    d = ry(d[0], d[1], d[2], -yawDeg * DEG);
    d = rz(d[0], d[1], d[2], -tiltDeg * DEG);
    d = ry(d[0], d[1], d[2], -spinRad);
    return teyvatModelUv(d[0], d[1], d[2]);
}
