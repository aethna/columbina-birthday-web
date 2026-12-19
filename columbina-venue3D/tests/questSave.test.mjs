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

const { QUESTS } = await import('../src/core/game/copy.ts');
const questIds = QUESTS.map(({ id }) => id);
const collectQuest = QUESTS.find(({ kind }) => kind !== 'talk');
const savedPhoto = 'data:image/png;base64,SHOULD_NEVER_BE_SAVED';
storage.set(SAVE_KEY, JSON.stringify({
  version: 1,
  phase: 'quest',
  lettersWritten: 11,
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
  assert.equal(state.lettersWritten, 11);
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
  for (let i = 0; i < 11; i++) store.getState().finishLetter();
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
  assert.equal(saved.version, 1);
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
