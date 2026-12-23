import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && !/\.(?:[cm]?[jt]sx?)(?:\?.*)?$/.test(specifier)) {
      try { return nextResolve(`${specifier}.ts`, context); } catch { /* resolve normally below */ }
    }
    return nextResolve(specifier, context);
  },
});

const SAVE_KEY = 'columbina-birthday-quest-v1';
const storage = new Map();
const localStorage = {
  getItem(key) { return storage.has(key) ? storage.get(key) : null; },
  setItem(key, value) { storage.set(key, String(value)); },
  removeItem(key) { storage.delete(key); },
};
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
globalThis.window = { setTimeout, clearTimeout, location: { search: '' } };

const { QUESTS, LETTERS } = await import('../src/core/game/copy.ts');
const questIds = QUESTS.map(({ id }) => id);
const collectQuest = QUESTS.find(({ kind }) => kind !== 'talk');
const savedPhoto = 'data:image/png;base64,SHOULD_NEVER_BE_SAVED';
storage.set(SAVE_KEY, JSON.stringify({
  version: 2,
  phase: 'quest',
  lettersWritten: 10,
  lettersReady: true,
  lettersSent: true,
  accepted: questIds,
  collected: { [collectQuest.id]: 2 },
  picked: { 'rose:0': true },
  delivered: questIds,
  pendingFeast: true,
  cakeCut: true,
  photoSeen: false,
  writingIndex: 7,
  writingLine: 12,
  dialog: { npc: 'npc', lines: ['mid-speech'], line: 0 },
  photo: { url: savedPhoto, caption: 'photo' },
  shots: [savedPhoto],
  photosTaken: ['npc'],
}));

const firstModule = await import('../src/core/game/questStore.ts');
const firstStore = firstModule.useGameStore2;

test('reload resumes durable task progress but discards interrupted UI/transients', () => {
  const state = firstStore.getState();
  assert.equal(state.lettersWritten, 10);
  assert.equal(state.lettersReady, true);
  assert.equal(state.lettersSent, true);
  assert.deepEqual(state.accepted, questIds);
  assert.equal(state.collected[collectQuest.id], 2);
  assert.equal(state.picked['rose:0'], true);
  assert.deepEqual(state.delivered, questIds);
  assert.equal(state.phase, 'feast', 'final delivery with a lost dialog must not strand the game');
  assert.equal(state.pendingFeast, false);
  assert.equal(state.cakeCut, true);
  assert.equal(state.photoSeen, false);
  assert.equal(state.writingIndex, -1);
  assert.equal(state.writingLine, 0);
  assert.equal(state.dialog, null);
  assert.equal(state.photo, null);
  assert.deepEqual(state.shots, []);
  assert.deepEqual(state.photosTaken, []);
});

test('ignores an unsupported save version and storage access failures safely', async () => {
  localStorage.setItem(SAVE_KEY, JSON.stringify({ version: 99, lettersWritten: 9, lettersSent: true }));
  const unsupported = await import('../src/core/game/questStore.ts?unsupported-version');
  assert.equal(unsupported.useGameStore2.getState().lettersWritten, 0);
  assert.equal(unsupported.useGameStore2.getState().phase, 'letter');

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new Error('storage disabled'); },
  });
  try {
    const unavailable = await import('../src/core/game/questStore.ts?storage-disabled');
    assert.equal(unavailable.useGameStore2.getState().lettersWritten, 0);
    assert.doesNotThrow(() => unavailable.useGameStore2.getState().finishLetter());
    assert.equal(unavailable.useGameStore2.getState().lettersWritten, 1);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', previous);
  }
});

test('letter progress survives reload without resuming mid-letter animation', async () => {
  firstStore.getState().reset();
  firstStore.getState().finishLetter();
  firstStore.getState().finishLetter();
  firstStore.getState().startLetter(2);
  firstStore.getState().advanceLetterLine(8);

  const saved = JSON.parse(localStorage.getItem(SAVE_KEY));
  assert.equal(saved.lettersWritten, 2);
  assert.equal('writingIndex' in saved, false);
  assert.equal('writingLine' in saved, false);

  const reloaded = await import('../src/core/game/questStore.ts?letters-reload');
  assert.equal(reloaded.useGameStore2.getState().lettersWritten, 2);
  assert.equal(reloaded.useGameStore2.getState().writingIndex, -1);
  assert.equal(reloaded.useGameStore2.getState().writingLine, 0);
});

test('quest, feast, cake and photo progress persist without photo originals; reset clears save', async () => {
  const store = firstStore;
  store.getState().reset();
  for (let i = 0; i < LETTERS.length; i++) store.getState().finishLetter();
  store.getState().sendLetters();

  for (const quest of QUESTS) store.getState().acceptQuest(quest.id);
  store.getState().addCollect(collectQuest.id, 2);
  store.getState().pickSpot('rose:0');
  for (const quest of QUESTS) store.getState().deliverQuest(quest.id);
  store.getState().openDialog('last-npc', ['last delivery line', 'farewell']);
  store.getState().nextDialogLine();
  assert.equal(store.getState().phase, 'quest');
  assert.equal(store.getState().pendingFeast, true);
  store.getState().nextDialogLine();
  assert.equal(store.getState().phase, 'feast');
  store.getState().cutCake();
  store.getState().openPhoto(savedPhoto, 'cake photo');
  store.getState().closePhoto();
  store.getState().addShot(savedPhoto);
  store.getState().addPhoto('npc');

  const savedText = localStorage.getItem(SAVE_KEY);
  const saved = JSON.parse(savedText);
  assert.equal(saved.version, 2);
  assert.equal(saved.phase, 'done');
  assert.equal(saved.lettersSent, true);
  assert.equal(saved.cakeCut, true);
  assert.equal(saved.photoSeen, true);
  assert.deepEqual(saved.delivered, questIds);
  assert.equal(savedText.includes('data:image/png'), false);
  for (const forbidden of ['shots', 'photo', 'dialog', 'photosTaken', 'writingIndex', 'writingLine']) {
    assert.equal(forbidden in saved, false, `must not persist ${forbidden}`);
  }

  const reloaded = await import('../src/core/game/questStore.ts?done-reload');
  const restored = reloaded.useGameStore2.getState();
  assert.equal(restored.phase, 'done');
  assert.equal(restored.cakeCut, true);
  assert.equal(restored.photoSeen, true);
  assert.deepEqual(restored.shots, []);
  assert.equal(restored.photo, null);
  assert.deepEqual(restored.photosTaken, []);

  store.getState().reset();
  assert.equal(localStorage.getItem(SAVE_KEY), null);
});

test('旧页面在月台看女神对话不能回写旧档覆盖其他标签刚完成的邀请函',async()=>{
  firstStore.getState().reset();
  const second=(await import('../src/core/game/questStore.ts?other-tab')).useGameStore2;
  firstStore.getState().finishLetter();
  second.getState().openDialog('卡侬',['一','二']);second.getState().nextDialogLine();second.getState().closeDialog();
  assert.equal(JSON.parse(localStorage.getItem(SAVE_KEY)).lettersWritten,1);
  firstStore.getState().reset();
});

test('旧版 v1 存档：邀请函下标回退一格，孤儿 q5/spring 进度被清除，新档 v2 不再迁移', async () => {
  localStorage.setItem(SAVE_KEY, JSON.stringify({
    version: 1, phase: 'quest', lettersWritten: 4, lettersReady: false, lettersSent: false,
  }));
  const four = await import('../src/core/game/questStore.ts?legacy-letter-4');
  assert.equal(four.useGameStore2.getState().lettersWritten, 3);
  assert.equal(four.useGameStore2.getState().lettersReady, false);
  assert.equal(LETTERS[3].id, 'l_furina', '旧档写完前 4 封后下一封应是芙宁娜');

  localStorage.setItem(SAVE_KEY, JSON.stringify({
    version: 1, phase: 'quest', lettersWritten: 11, lettersReady: true, lettersSent: false,
  }));
  const eleven = await import('../src/core/game/questStore.ts?legacy-letters-11');
  assert.equal(eleven.useGameStore2.getState().lettersWritten, LETTERS.length);
  assert.equal(eleven.useGameStore2.getState().lettersReady, true);
  assert.equal(eleven.useGameStore2.getState().phase, 'letter');

  localStorage.setItem(SAVE_KEY, JSON.stringify({
    version: 1, phase: 'quest', lettersWritten: 11, lettersReady: true, lettersSent: true,
    accepted: ['q1', 'q5', 'q13'], delivered: ['q1'], collected: { q2: 2, q5: 1 },
    picked: { 'spring:0': true, 'mushroom:0': true, 'rose:9': true },
  }));
  const orphan = await import('../src/core/game/questStore.ts?legacy-orphans');
  const state = orphan.useGameStore2.getState();
  assert.equal(state.lettersWritten, LETTERS.length);
  assert.equal(state.lettersReady, true);
  assert.deepEqual(state.accepted, ['q1', 'q13']);
  assert.deepEqual(state.delivered, ['q1']);
  assert.deepEqual(state.collected, { q2: 2 });
  assert.deepEqual(state.picked, { 'mushroom:0': true });
  assert.equal(state.phase, 'quest');

  localStorage.setItem(SAVE_KEY, JSON.stringify({
    version: 2, phase: 'letter', lettersWritten: 4, lettersReady: false, lettersSent: false,
  }));
  const current = await import('../src/core/game/questStore.ts?current-letter-4');
  assert.equal(current.useGameStore2.getState().lettersWritten, 4);
});

test('旧档含 q5 的完成进度折算为 13 条有效委托，q5 交付与计入无效', async () => {
  const allOld = Array.from({ length: 14 }, (_, i) => `q${i + 1}`);
  localStorage.setItem(SAVE_KEY, JSON.stringify({
    version: 1, phase: 'done', lettersWritten: 11, lettersReady: true, lettersSent: true,
    accepted: allOld, delivered: allOld, collected: { q5: 1 }, picked: { 'spring:0': true },
    cakeCut: true, photoSeen: true,
  }));
  const done = await import('../src/core/game/questStore.ts?legacy-done');
  const finished = done.useGameStore2.getState();
  assert.equal(finished.phase, 'done');
  assert.deepEqual(finished.delivered, QUESTS.map((q) => q.id));
  assert.equal(finished.delivered.length, 13);
  assert.equal(finished.delivered.includes('q5'), false);
  assert.deepEqual(finished.collected, {});
  assert.deepEqual(finished.picked, {});

  localStorage.setItem(SAVE_KEY, JSON.stringify({
    version: 1, phase: 'quest', lettersWritten: 11, lettersReady: true, lettersSent: true,
    accepted: allOld, delivered: allOld.slice(0, 13), collected: {}, picked: {},
  }));
  const partial = await import('../src/core/game/questStore.ts?legacy-partial');
  assert.equal(partial.useGameStore2.getState().phase, 'quest');
  assert.equal(partial.useGameStore2.getState().delivered.length, 12);

  firstStore.getState().reset();
  for (let i = 0; i < LETTERS.length; i++) firstStore.getState().finishLetter();
  firstStore.getState().sendLetters();
  firstStore.getState().deliverQuest('q5');
  assert.deepEqual(firstStore.getState().delivered, []);
  for (const q of QUESTS) if (q.id !== 'q13') firstStore.getState().deliverQuest(q.id);
  assert.equal(firstStore.getState().delivered.length, 12);
  assert.equal(firstStore.getState().pendingFeast, false);
  firstStore.getState().deliverQuest('q13');
  assert.equal(firstStore.getState().pendingFeast, true);
  assert.equal(JSON.parse(localStorage.getItem(SAVE_KEY)).version, 2);
});

test('任务列表计数按 10 封信 / 13 条委托派生，指引文案指向月牙石桌', () => {
  const store = firstStore;
  const { questLines } = firstModule;
  store.getState().reset();
  const line = (id) => questLines(store.getState()).find((l) => l.id === id);
  assert.equal(line('q_letter').desc.includes('窗前'), false);
  assert.equal(line('q_letter').desc.includes('月牙石桌'), true);
  assert.equal(line('q_letter').progress, `邀请函 0/${LETTERS.length}`);
  for (let i = 0; i < LETTERS.length; i++) store.getState().finishLetter();
  assert.equal(LETTERS.length, 10);
  assert.equal(line('q_letter').progress, `邀请函 ${LETTERS.length}/${LETTERS.length}`);
  store.getState().sendLetters();
  assert.equal(line('q_quests').progress, `0/${QUESTS.length}`);
  assert.equal(QUESTS.length, 13);
  for (const q of QUESTS) store.getState().deliverQuest(q.id);
  assert.equal(line('q_quests').progress, `${QUESTS.length}/${QUESTS.length}`);
  assert.equal(line('q_quests').done, true);
  store.getState().reset();
});
