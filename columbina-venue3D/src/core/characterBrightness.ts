/**
 * 人物模型亮度挡位（用户 2026-12-22 任务 9b）。
 *
 * 背景：MMD 管线每帧把定向光写成 `lightColor = light.color × light.intensity`
 * （`@yohawing/three-mmd-loader` 的 material-core / pipeline），而三条管线各自建了
 * 一盏不进 scene 的 MMD 专用灯：
 *   · 主角 MmdCharacter：太阳色 × (MMD_INT_OVERRIDE ?? 1.0)
 *   · 群像 NpcCrowd：太阳色 × 1.0（resident 共享）
 *   · 三月女神 moonSisters：灰 (0.604,0.604,0.604) × 1.0
 * 所以「压暗人物」= 只缩这三盏灯的 intensity，不影响场景太阳/草地/地形。
 *
 * 挡位通过 URL `?charbright=N`（0..4）选择，缺省为「推荐」（2）。
 * 运行中可以用 `window.__charbright.set(N)` 即时切换，方便截图对比。
 */
export type CharacterBrightnessKind = 'player' | 'npc' | 'sisters';

export interface CharacterBrightnessLevel {
    /** 挡位号（0..4），即 `?charbright=` 的取值 */
    readonly id: number;
    readonly name: string;
    readonly note: string;
    readonly multipliers: Readonly<Record<CharacterBrightnessKind, number>>;
}

export const CHARACTER_BRIGHTNESS_LEVELS: readonly CharacterBrightnessLevel[] = [
    { id: 0, name: '原样', note: '与改动前完全一致（仅保留月亮船骑乘防崩修复）', multipliers: { player: 1, npc: 1, sisters: 1 } },
    { id: 1, name: '亮', note: '轻微压暗，保留原来的通透感', multipliers: { player: 0.9, npc: 0.86, sisters: 0.66 } },
    { id: 2, name: '推荐', note: '肤色与衣料暗部层次明显，不过曝', multipliers: { player: 0.8, npc: 0.74, sisters: 0.5 } },
    { id: 3, name: '柔和', note: '更沉的观感，细节最清楚（默认）', multipliers: { player: 0.68, npc: 0.62, sisters: 0.38 } },
    { id: 4, name: '暗', note: '夜拍氛围（试看用）', multipliers: { player: 0.56, npc: 0.5, sisters: 0.28 } },
];

export const DEFAULT_CHARACTER_BRIGHTNESS = 3;

export function parseCharacterBrightness(raw: string | null | undefined): number | null {
    if (raw === null || raw === undefined) return null;
    const trimmed = String(raw).trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return CHARACTER_BRIGHTNESS_LEVELS.some(level => level.id === n) ? n : null;
}

/** 从 query string（含前导 ?）读挡位；缺省或非法一律回落到「推荐」。 */
export function readCharacterBrightnessFromSearch(search: string | null | undefined): number {
    if (!search) return DEFAULT_CHARACTER_BRIGHTNESS;
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    return parseCharacterBrightness(params.get('charbright')) ?? DEFAULT_CHARACTER_BRIGHTNESS;
}

let currentId = (() => {
    try {
        return typeof location === 'undefined'
            ? DEFAULT_CHARACTER_BRIGHTNESS
            : readCharacterBrightnessFromSearch(location.search);
    } catch {
        return DEFAULT_CHARACTER_BRIGHTNESS;
    }
})();

export function getCharacterBrightnessId(): number {
    return currentId;
}

export function getCharacterBrightnessLevel(): CharacterBrightnessLevel {
    return CHARACTER_BRIGHTNESS_LEVELS.find(level => level.id === currentId) ?? CHARACTER_BRIGHTNESS_LEVELS[DEFAULT_CHARACTER_BRIGHTNESS];
}

export function getCharacterBrightnessMultiplier(kind: CharacterBrightnessKind): number {
    return getCharacterBrightnessLevel().multipliers[kind];
}

export function isValidCharacterBrightness(level: number): boolean {
    return Number.isInteger(level) && CHARACTER_BRIGHTNESS_LEVELS.some(item => item.id === level);
}

export interface CharacterBrightnessLight {
    intensity: number;
}

interface RegisteredLight {
    light: CharacterBrightnessLight;
    base: number;
    kind: CharacterBrightnessKind;
    refs: number;
}

const registeredLights = new Map<CharacterBrightnessLight, RegisteredLight>();

function syncLight(entry: RegisteredLight) {
    entry.light.intensity = entry.base * getCharacterBrightnessMultiplier(entry.kind);
}

function syncAllLights() {
    for (const entry of registeredLights.values()) syncLight(entry);
}

/**
 * 登记一盏 MMD 专用灯，使其 intensity 跟随亮度挡位；返回注销函数。
 * 同一盏灯可以重复登记（例如共享管线的 resident 灯），用引用计数管理。
 */
export function registerCharacterBrightnessLight(
    light: CharacterBrightnessLight,
    baseIntensity: number,
    kind: CharacterBrightnessKind,
): () => void {
    const existing = registeredLights.get(light);
    if (existing) {
        existing.refs += 1;
        existing.base = baseIntensity;
        existing.kind = kind;
        syncLight(existing);
    } else {
        const entry: RegisteredLight = { light, base: baseIntensity, kind, refs: 1 };
        registeredLights.set(light, entry);
        syncLight(entry);
    }
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const entry = registeredLights.get(light);
        if (!entry) return;
        entry.refs -= 1;
        if (entry.refs <= 0) registeredLights.delete(light);
    };
}

/** 切换亮度挡位；非法值返回 false。运行中切换会立刻作用到已登记的所有人物灯。 */
export function setCharacterBrightness(level: number): boolean {
    if (!isValidCharacterBrightness(level)) return false;
    currentId = level;
    syncAllLights();
    return true;
}

/** 测试用：清空灯登记表（避免用例之间相互影响）。 */
export function resetCharacterBrightnessRegistry() {
    registeredLights.clear();
}

if (typeof window !== 'undefined') {
    const w = window as unknown as {
        __charbright?: {
            levels: readonly CharacterBrightnessLevel[];
            get: () => CharacterBrightnessLevel & { id: number };
            set: (level: number) => boolean;
            info: () => { current: number; levels: readonly CharacterBrightnessLevel[] };
        };
    };
    if (!w.__charbright) {
        w.__charbright = {
            levels: CHARACTER_BRIGHTNESS_LEVELS,
            get: () => getCharacterBrightnessLevel(),
            set: (level: number) => setCharacterBrightness(level),
            info: () => ({ current: getCharacterBrightnessId(), levels: CHARACTER_BRIGHTNESS_LEVELS }),
        };
    }
}
