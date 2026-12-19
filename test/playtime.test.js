const assert = require('node:assert');
const { MAX_POLL_GAP_MS, kyivMidnightMs, applyPoll, totalFor } = require('../playtime.js');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const day1 = Date.parse('2026-12-15T20:00:00+02:00');
const day2 = Date.parse('2026-12-16T09:00:00+02:00');
const midnight = kyivMidnightMs(day2);

check('kyivMidnightMs: полночь 00:00 Kyiv', () => {
  assert.strictEqual(new Date(midnight).toISOString(), '2026-12-15T22:00:00.000Z');
});

check('новый день обнуляет накопленное', () => {
  const store = { alex: { date: '2026-12-15', accumulatedMs: 3600000, lastSeenOnline: false, lastPollMs: day1 } };
  const { store: next } = applyPoll(store, ['Alex'], new Set(), day2);
  assert.strictEqual(next.alex.date, '2026-12-16');
  assert.strictEqual(next.alex.accumulatedMs, 0);
});

check('сессия через полночь: в новый день идёт только часть после 00:00', () => {
  const before = Date.parse('2026-12-15T23:58:00+02:00');
  const after = Date.parse('2026-12-16T00:02:00+02:00');
  const store = { alex: { date: '2026-12-15', accumulatedMs: 0, lastSeenOnline: true, lastPollMs: before } };
  const { store: next } = applyPoll(store, ['Alex'], new Set(['alex']), after);
  assert.strictEqual(next.alex.accumulatedMs, 2 * 60000);
});

check('кап на простое при рестарте хаба', () => {
  const old = Date.parse('2026-12-15T20:00:00+02:00');
  const now = Date.parse('2026-12-16T10:00:00+02:00');
  const store = { alex: { date: '2026-12-15', accumulatedMs: 0, lastSeenOnline: true, lastPollMs: old } };
  const { store: next } = applyPoll(store, ['Alex'], new Set(['alex']), now);
  assert.strictEqual(next.alex.accumulatedMs, MAX_POLL_GAP_MS);
});

check('регистр: ключ всегда lowercase', () => {
  const { store } = applyPoll({}, ['ALEX', 'bob'], new Set(['alex']), day1);
  assert.ok(store.alex, 'ключ alex');
  assert.ok(store.bob, 'ключ bob');
  assert.strictEqual(store.ALEX, undefined);
});

check('totalFor добавляет живую сессию с капом', () => {
  const base = { date: '2026-12-15', accumulatedMs: 60000, lastSeenOnline: true, lastPollMs: day1 };
  assert.strictEqual(totalFor(base, day1 + 60000), 120000);
  assert.strictEqual(totalFor(base, day1 + 60 * 60000), 60000 + MAX_POLL_GAP_MS);
});

check('totalFor offline не добавляет', () => {
  assert.strictEqual(totalFor({ date: '2026-12-16', accumulatedMs: 60000, lastSeenOnline: false, lastPollMs: day2 }, day2 + 60000), 60000);
});

check('totalFor вчерашний день -> 0', () => {
  assert.strictEqual(totalFor({ date: '2026-12-15', accumulatedMs: 60000, lastSeenOnline: false, lastPollMs: day1 }, day2), 0);
});

check('опросы накапливают время и не сбрасывают его после выхода', () => {
  const t0 = Date.parse('2026-12-15T20:00:00+02:00');
  const t1 = t0 + 5 * 60000;
  const t2 = t1 + 5 * 60000;
  const t3 = t2 + 5 * 60000;
  let store = {};
  ({ store } = applyPoll(store, ['Alex'], new Set(['alex']), t0));
  ({ store } = applyPoll(store, ['Alex'], new Set(['alex']), t1));
  assert.strictEqual(store.alex.accumulatedMs, 5 * 60000);
  ({ store } = applyPoll(store, ['Alex'], new Set(), t2));
  assert.strictEqual(store.alex.accumulatedMs, 10 * 60000);
  ({ store } = applyPoll(store, ['Alex'], new Set(), t3));
  assert.strictEqual(store.alex.accumulatedMs, 10 * 60000);
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
