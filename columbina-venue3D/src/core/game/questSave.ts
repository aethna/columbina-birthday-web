import { LETTERS, QUESTS } from './copy';

export const QUEST_SAVE_KEY = 'columbina-birthday-quest-v1';
/**
 * 存档版本：
 *   1 = 那维莱特移除之前（11 封邀请函，LETTERS[3] 是 l_neuvillette；含 q5 / spring 进度）
 *   2 = 当前（10 封邀请函、13 条委托）
 * 版本 1 的旧档仍可读取：邀请函下标按「第 4 封是 l_neuvillette」回退一格迁移，
 * 已不在 QUESTS / POINT_LIMITS 里的孤儿进度（q5、spring:* 等）一律丢弃。
 */
const SAVE_VERSION = 2;
const LEGACY_SAVE_VERSION = 1;
/** 旧版 Letters 里 l_neuvillette 的序号（1 起），写到的封数达到它就要 -1 迁移。 */
const LEGACY_NEUVILLETTE_LETTER_NO = 4;
type Phase = 'letter' | 'quest' | 'feast' | 'done';

/** Fields that represent durable quest progress; UI, player, and photo data are intentionally absent. */
export interface QuestSave {
    phase: Phase;
    lettersWritten: number;
    lettersReady: boolean;
    lettersSent: boolean;
    accepted: string[];
    collected: Record<string, number>;
    picked: Record<string, boolean>;
    delivered: string[];
    cakeCut: boolean;
    photoSeen: boolean;
}

interface VersionedQuestSave extends QuestSave {
    version: number;
}

interface StorageLike {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

const questById = new Map(QUESTS.map((quest) => [quest.id, quest]));
const pointLimits = new Map<string, number>();
for (const quest of QUESTS) {
    if (quest.pointId) pointLimits.set(quest.pointId, Math.max(pointLimits.get(quest.pointId) ?? 0, quest.count ?? 1));
}

function browserStorage(): StorageLike | undefined {
    try {
        return globalThis.localStorage;
    } catch {
        return undefined;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function uniqueQuestIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return [...new Set(value.filter((id): id is string => typeof id === 'string' && questById.has(id)))];
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.floor(value)
        : fallback;
}

function normalize(data: Record<string, unknown>, legacy = false): QuestSave {
    const lettersSent = data.lettersSent === true;
    let lettersWritten = nonNegativeInteger(data.lettersWritten);
    if (legacy && lettersWritten >= LEGACY_NEUVILLETTE_LETTER_NO) lettersWritten -= 1;
    lettersWritten = Math.min(lettersWritten, LETTERS.length);
    const lettersReady = data.lettersReady === true || lettersWritten >= LETTERS.length || lettersSent;
    if (lettersReady) lettersWritten = LETTERS.length;

    const accepted = uniqueQuestIds(data.accepted);
    const delivered = uniqueQuestIds(data.delivered);
    const collected: Record<string, number> = {};
    if (isRecord(data.collected)) {
        for (const [id, value] of Object.entries(data.collected)) {
            const quest = questById.get(id);
            if (!quest || quest.kind === 'talk' || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
            collected[id] = Math.min(Math.floor(value), quest.count ?? 1);
        }
    }

    const picked: Record<string, boolean> = {};
    if (isRecord(data.picked)) {
        for (const [key, value] of Object.entries(data.picked)) {
            const match = /^([^:]+):(\d+)$/.exec(key);
            if (!match || value !== true) continue;
            const limit = pointLimits.get(match[1]);
            if (limit === undefined || Number(match[2]) >= limit) continue;
            picked[key] = true;
        }
    }

    const allDelivered = delivered.length >= QUESTS.length;
    const savedPhase = data.phase;
    const phase: Phase = !lettersSent
        ? 'letter'
        : !allDelivered
            ? 'quest'
            : savedPhase === 'done' && data.cakeCut === true && data.photoSeen === true
                ? 'done'
                : 'feast';

    return {
        phase,
        lettersWritten,
        lettersReady,
        lettersSent,
        accepted,
        collected,
        picked,
        delivered,
        cakeCut: data.cakeCut === true,
        photoSeen: data.photoSeen === true,
    };
}

/** Decode current or legacy schema version and canonical task-progress fields. */
export function decodeQuestSave(raw: string | null): QuestSave | null {
    if (raw === null) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed)) return null;
        if (parsed.version === SAVE_VERSION) return normalize(parsed);
        if (parsed.version === LEGACY_SAVE_VERSION) return normalize(parsed, true);
        return null;
    } catch {
        return null;
    }
}

/** Encode the task whitelist only; transient UI, character, ship, and photo payloads never enter storage. */
export function encodeQuestSave(state: unknown): string | null {
    if (!isRecord(state)) return null;
    return JSON.stringify({ version: SAVE_VERSION, ...normalize(state) } satisfies VersionedQuestSave);
}

export function readQuestSave(storage: StorageLike | undefined = browserStorage()): QuestSave | null {
    try {
        return storage ? decodeQuestSave(storage.getItem(QUEST_SAVE_KEY)) : null;
    } catch {
        return null;
    }
}

export function writeQuestSave(state: unknown, storage: StorageLike | undefined = browserStorage()): void {
    try {
        const encoded = encodeQuestSave(state);
        if (storage && encoded !== null) storage.setItem(QUEST_SAVE_KEY, encoded);
    } catch {
        // Storage can be blocked or full; quest actions must remain usable.
    }
}

export function clearQuestSave(storage: StorageLike | undefined = browserStorage()): void {
    try {
        storage?.removeItem(QUEST_SAVE_KEY);
    } catch {
        // Reset must still work when storage is unavailable.
    }
}
