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
globalThis.window = { location: { search: '' } };

const { NPCS, STAND_CHAT, FEAST_CHAT, LETTERS, QUESTS, POINT_COPY } =
  await import('../src/core/game/copy.ts');
const layout = await import('../src/core/game/layout.ts');

const close = (a, b, tol = 1e-8) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);
const lineOf = (id) => NPCS.find((n) => n.id === id).lines;

test('14 NPC / 10 信 / 13 委托，那维莱特相关数据已全部移除', () => {
  assert.deepEqual(NPCS.map((n) => n.id), [
    'furina', 'lauma', 'lyney', 'lynette', 'naifuer', 'lumine', 'sandrone',
    'ineffa', 'arlecchino', 'aino', 'flins', 'freminet', 'aether', 'paimon',
  ]);
  assert.equal(NPCS.length, 14);
  assert.equal(new Set(NPCS.map((n) => n.id)).size, 14);
  assert.equal(paimonLines(), 0);
  assert.equal(LETTERS.length, 10);
  assert.deepEqual(LETTERS.map((l) => l.id), [
    'l_sandrone', 'l_arlecchino', 'l_siblings', 'l_furina', 'l_aino',
    'l_lauma', 'l_naifuer', 'l_ineffa', 'l_flins', 'l_lumine',
  ]);
  assert.equal(QUESTS.length, 13);
  assert.deepEqual(QUESTS.map((q) => q.id), [
    'q1', 'q2', 'q3', 'q4', 'q6', 'q7', 'q8', 'q9', 'q10', 'q11', 'q12', 'q13', 'q14',
  ]);
  assert.equal(layout.NPC_ORDER.length, 13);
  assert.equal(Object.keys(layout.NPC_STAND_XZ).length, 13);
  assert.deepEqual(Object.keys(layout.POINT_SPOTS).sort(), [
    'cake_slice', 'firewood', 'fish', 'flower', 'lamp', 'lantern', 'litter',
    'mushroom', 'roadend', 'rose', 'tea', 'water',
  ]);
  assert.equal(Object.keys(POINT_COPY).length, 14);
  const data = [NPCS, STAND_CHAT, FEAST_CHAT, LETTERS, QUESTS, POINT_COPY, layout.NPC_ORDER, layout.NPC_STAND_XZ, layout.POINT_SPOTS];
  assert.equal(JSON.stringify(data).includes('neuvillette'), false);
  assert.equal(JSON.stringify(data).includes('那维莱特'), false);
  assert.equal(JSON.stringify(data).includes(' spring'), false);
  for (const l of LETTERS) for (const id of l.npcs) assert.ok(NPCS.some((n) => n.id === id), `${l.id} -> ${id}`);
});

function paimonLines() {
  return NPCS.find((n) => n.id === 'paimon').lines.length;
}

test('站姿与庆功宴台词按 id 归属，不因数组缩短而串到别人', () => {
  const speaking = NPCS.filter((n) => n.id !== 'paimon');
  assert.deepEqual(Object.keys(STAND_CHAT).sort(), speaking.map((n) => n.id).sort());
  for (const n of speaking) assert.deepEqual(STAND_CHAT[n.id], n.lines, n.id);
  assert.equal(NPCS.find((n) => n.id === 'naifuer').lines[0], '邀请函我收到了。');
  assert.equal(NPCS.find((n) => n.id === 'lumine').lines[0], '你果然在这里。');
  assert.equal(NPCS.find((n) => n.id === 'sandrone').lines[0], '哈。就这儿？安静得连回声都懒得来。');
  assert.equal(NPCS.find((n) => n.id === 'ineffa').lines[0], '正在检索…问题：『有「心」的机械，是如何进行情感活动的？』');
  assert.equal(NPCS.find((n) => n.id === 'aether').lines[0], '……这里比我想的还热闹。');
  assert.equal(NPCS.find((n) => n.id === 'arlecchino').lines[0], '月亮上的路，比我想象中好找。');

  assert.ok(!Object.keys(FEAST_CHAT).includes('neuvillette'));
  for (const id of Object.keys(FEAST_CHAT)) assert.ok(NPCS.some((n) => n.id === id), id);
  assert.equal(FEAST_CHAT.sandrone[0], '哈。人偶不需要生日。……不过看你现在这样，我倒有点想不起来，没你在的时候到底清不清净。');
  assert.equal(FEAST_CHAT.furina[0], '本人当然要出席！——咳。其实礼物我挑了整整三天。');
  assert.equal(FEAST_CHAT.aether[0], '派蒙从进门起就盯着那块蛋糕，我已经说了三次「等切了再拿」。');
  assert.equal(FEAST_CHAT.ineffa[0], '扫描完成：现场共 14 位来宾，蛋糕 1 个，事故 0 起。');
  assert.equal(FEAST_CHAT.naifuer[0], '沙漠里没有这样的树，也没有这样长的桌子，所以我来了。');
});

test('每条委托的 NPC、点位与文案仍成对，q13 仍是桑多涅的两朵蘑菇', () => {
  const npcIds = NPCS.map((n) => n.id);
  const pointIds = Object.keys(layout.POINT_SPOTS);
  assert.deepEqual(QUESTS.map((q) => q.npc), [
    'arlecchino', 'lyney', 'lynette', 'freminet', 'furina', 'ineffa', 'lumine',
    'aether', 'aino', 'naifuer', 'flins', 'sandrone', 'lauma',
  ]);
  for (const q of QUESTS) {
    assert.ok(npcIds.includes(q.npc), q.id);
    assert.ok(q.desc && q.needLabel && q.offer.length && q.progress.length && q.deliver.length && q.reward, q.id);
    if (q.kind === 'talk') {
      assert.ok(npcIds.includes(q.targetNpc), q.id);
      assert.equal(q.pointId, undefined, q.id);
    } else {
      assert.ok(pointIds.includes(q.pointId), `${q.id} -> ${q.pointId}`);
      assert.ok(POINT_COPY[q.pointId]?.label, q.pointId);
    }
  }
  const q13 = QUESTS.find((q) => q.id === 'q13');
  assert.equal(q13.npc, 'sandrone');
  assert.equal(q13.pointId, 'mushroom');
  assert.equal(q13.count, 2);
  assert.equal(q13.title, '会发光的蘑菇');
  assert.deepEqual(q13.deliver, ['嗯，还行。放那边吧。', '……才、才不是因为好看。是因为实用。', '茶会上总要有点光源，仅此而已。']);
  assert.equal(pointIds.flatMap((id) => layout.pointXZ(id)).length, 21);
});

test('q13 发光蘑菇移到桑多涅站位旁空地：不抢对话、互不重叠、保留采集键顺序', () => {
  const [sx, sz] = layout.NPC_STAND_XZ.sandrone;
  const spots = layout.pointXZ('mushroom');
  assert.equal(spots.length, 2);
  assert.deepEqual(spots, [
    [-97.50728180420766, -86.02678239658482],
    [-102.93874130618684, -85.25202657549593],
  ]);
  const npcRadius = layout.REACH + 0.4;
  const pointRadius = layout.REACH;
  const dSandrone = spots.map(([x, z]) => Math.hypot(x - sx, z - sz));
  close(dSandrone[0], 7.5);
  close(dSandrone[1], 10.5);
  for (const d of dSandrone) {
    assert.ok(d > npcRadius + pointRadius, '蘑菇判定圈不得与桑多涅对话判定圈相交');
    assert.ok(d <= 12, '应紧邻桑多涅的实际站位');
  }
  const dPair = Math.hypot(spots[0][0] - spots[1][0], spots[0][1] - spots[1][1]);
  assert.ok(dPair > pointRadius * 2, '两株蘑菇的判定圈不得重叠');
  close(dPair, 5.486, 1e-3);

  for (const [id, [x, z]] of Object.entries(layout.NPC_STAND_XZ)) {
    if (id === 'sandrone') continue;
    for (const [mx, mz] of spots) {
      assert.ok(Math.hypot(mx - x, mz - z) > npcRadius + pointRadius, `离 ${id} 太近`);
    }
  }
  for (const [id, list] of Object.entries(layout.POINT_SPOTS)) {
    if (id === 'mushroom') continue;
    for (const [x, z] of list.map((p) => layout.polar(p.a, p.r, p.cx, p.cz))) {
      for (const [mx, mz] of spots) {
        assert.ok(Math.hypot(mx - x, mz - z) > pointRadius * 2, `离 ${id} 太近`);
      }
    }
  }
});

test('指引标签与互动点位文案同源，不再出现旧「窗前的书桌」', () => {
  assert.equal(layout.DESK_GUIDE.label, POINT_COPY.desk.label);
  assert.equal(layout.DESK_GUIDE.label, '月牙石桌');
  assert.equal(layout.MAILBOX_GUIDE.label, POINT_COPY.mailbox.label);
  assert.equal(layout.MAILBOX_GUIDE.label, '林间信箱');
  assert.equal(layout.CAKE_GUIDE.label, '生日蛋糕');
  assert.equal(JSON.stringify([NPCS, STAND_CHAT, FEAST_CHAT, LETTERS, QUESTS, POINT_COPY]).includes('窗前'), false);
});
