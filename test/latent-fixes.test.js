const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const root = path.join(__dirname, '..');
const hub = fs.readFileSync(path.join(root, 'tg-hub.js'), 'utf8');
const bot = fs.readFileSync(path.join(root, 'bot-base.js'), 'utf8');
const autoVote = fs.readFileSync(path.join(root, 'auto_vote.js'), 'utf8');

check('pollWatchPlayers: не применяет опрос без ответа хотя бы от одного бота', () => {
  const pollBlock = hub.match(/async function pollWatchPlayers[\s\S]*?\n\}/)[0];
  assert.ok(/if \(!gotReport\)/.test(pollBlock), 'нет проверки gotReport перед applyPoll');
  assert.ok(pollBlock.indexOf('if (!gotReport)') < pollBlock.indexOf('applyPoll('), 'проверка должна быть до applyPoll');
});

check('hub WS reconnect не зависит от isManualQuit', () => {
  const closeBlock = bot.match(/ws\.on\('close'[\s\S]*?\n    \}\);/)[0];
  assert.ok(!closeBlock.includes('isManualQuit'), 'isManualQuit не должен влиять на реконнект hub WS');
});

check('end handler: статус offline уходит и при bot === null (через self)', () => {
  const endBlock = bot.match(/bot\.on\('end'[\s\S]*?\n    \}\);/)[0];
  assert.ok(/bot \|\| self|self \|\| bot|deadBot/.test(endBlock), 'end handler должен слать статус по self при bot === null');
  assert.ok(endBlock.includes("type: 'status', online: false"), 'нет отправки offline статуса');
});

check('spam: setInterval проверяет бота и чистится на end', () => {
  assert.ok(!/setInterval\(\(\) => botInstance\.chat\(msg\), delay\)/.test(bot), 'небезопасный setInterval в spam');
  const endBlock = bot.match(/bot\.on\('end'[\s\S]*?\n    \}\);/)[0];
  assert.ok(/spamTasks\.forEach\(/.test(endBlock) && /clearInterval\(/.test(endBlock), 'end handler не чистит spam-интервалы');
});

check('auto_vote: без eval() на удалённом HTML', () => {
  assert.ok(!/\beval\(/.test(autoVote), 'eval остался в auto_vote.js');
  assert.ok(autoVote.includes('JSON.parse(match[1])'), 'нет JSON.parse(match[1])');
});

check('playtime: totalFor обнуляет чужой день', () => {
  const { totalFor } = require('../playtime.js');
  const day1 = Date.parse('2026-12-15T20:00:00+02:00');
  const day2 = Date.parse('2026-12-16T09:00:00+02:00');
  assert.strictEqual(totalFor({ date: '2026-12-15', accumulatedMs: 60000, lastSeenOnline: false, lastPollMs: day1 }, day2), 0);
  assert.strictEqual(totalFor({ date: '2026-12-16', accumulatedMs: 60000, lastSeenOnline: false, lastPollMs: day2 }, day2), 60000);
});

check('formatPlaytimeReport: вчерашний онлайн не показывается как Online', () => {
  const fnBlock = hub.match(/function formatPlaytimeReport[\s\S]*?\n\}/)[0];
  assert.ok(/entry\.date === today/.test(fnBlock), 'нет проверки entry.date в formatPlaytimeReport');
});

check('watch scheduler: дата отчёта хранится в БД (переживает рестарт)', () => {
  assert.ok(hub.includes('watch_report_last_date'), 'нет ключа watch_report_last_date');
  const schedBlock = hub.match(/function startWatchScheduler[\s\S]*?\n\}/)[0];
  assert.ok(schedBlock.includes('get(') && schedBlock.includes('set('), 'scheduler не читает/пишет дату через БД');
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
