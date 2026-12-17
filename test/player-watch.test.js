const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  parseElapsed,
  parseOnlineReply,
  classifyPlayer,
  formatDailyReport,
  nextReportDelay,
  kyivDateParts,
  parseWatchNicks
} = require('../player-online.js');

const NOW = Date.parse('2026-12-13T18:41:00+02:00'); // Kyiv, зима = UTC+2
const SAMPLE = [
  'ʟ | Игрок ۞ AlexZTI_ на мире ферм:',
  '➥ С того момента прошло: 4m 50s',
  '➥ С того момента прошло: 6m 6s',
  '➥ Последний выход: 2026-12-13',
  '➥ Последний вход: Online'
];
const ONLINE_DATA = parseOnlineReply(SAMPLE, 'AlexZTI_');

function check(name, fn) {
  fn();
  console.log(`PASS ${name}`);
}

check('parseElapsed: m/s, ч/м и пустота', () => {
  assert.strictEqual(parseElapsed('4m 50s'), 4 * 60000 + 50 * 1000);
  assert.strictEqual(parseElapsed('6m 6s'), 6 * 60000 + 6 * 1000);
  assert.strictEqual(parseElapsed('1h 2m 3s'), 3600000 + 120000 + 3000);
  assert.strictEqual(parseElapsed('20ч 19м'), 20 * 3600000 + 19 * 60000);
  assert.strictEqual(parseElapsed(''), 0);
});

check('parseOnlineReply: ник, мир, флаги, интервалы', () => {
  assert.strictEqual(ONLINE_DATA.player, 'AlexZTI_');
  assert.strictEqual(ONLINE_DATA.world, 'ферм');
  assert.strictEqual(ONLINE_DATA.online, true);
  assert.strictEqual(ONLINE_DATA.lastLoginRaw, 'Online');
  assert.strictEqual(ONLINE_DATA.lastLogoutRaw, '2026-12-13');
  assert.strictEqual(ONLINE_DATA.sinceLoginMs, 290000);
  assert.strictEqual(ONLINE_DATA.sinceLogoutMs, 366000);
});

check('kyivDateParts: дата и время в Kyiv', () => {
  assert.deepStrictEqual(kyivDateParts(NOW), { date: '2026-12-13', time: '18:41' });
});

check('classifyPlayer: онлайн, зашёл сегодня', () => {
  const c = classifyPlayer(ONLINE_DATA, NOW);
  assert.strictEqual(c.status, 'today');
  assert.strictEqual(c.label, 'заходил');
  assert.strictEqual(c.loginAt, '18:36');
  assert.strictEqual(c.durationMs, 290000);
});

check('classifyPlayer: онлайн с прошлого дня', () => {
  const c = classifyPlayer({ ...ONLINE_DATA, sinceLoginMs: 25 * 3600000 }, NOW);
  assert.strictEqual(c.status, 'from_yesterday');
});

check('classifyPlayer: офлайн, заходил сегодня / раньше / нет данных', () => {
  assert.strictEqual(classifyPlayer({ online: false, lastLoginRaw: '2026-12-13', lastLogoutRaw: '2026-12-13' }, NOW).status, 'today');
  assert.strictEqual(classifyPlayer({ online: false, lastLoginRaw: '2026-12-12', lastLogoutRaw: '2026-12-12' }, NOW).status, 'absent');
  assert.strictEqual(classifyPlayer(null, NOW).status, 'no_data');
});

check('formatDailyReport: таблица со всеми статусами', () => {
  const rows = [
    { player: 'AlexZTI_', data: ONLINE_DATA },
    { player: 'Grinder_228', data: { online: false, lastLoginRaw: '2026-12-12', lastLogoutRaw: '2026-12-12' } },
    { player: 'NoBot', error: 'no_bot' }
  ];
  const text = formatDailyReport(rows, '2026-12-13', NOW);
  for (const needle of ['Статистика игроков', 'AlexZTI_', 'Grinder_228', 'NoBot', '✅', '❌', '⚠️', '<pre>']) {
    assert.ok(text.includes(needle), `нет «${needle}» в отчёте`);
  }
});

check('parseWatchNicks: несколько ников, дедуп и пустоты', () => {
  assert.deepStrictEqual(parseWatchNicks([' Nick1 ', 'nick2', 'NICK1', '', 'Nick3']), ['Nick1', 'nick2', 'Nick3']);
  assert.deepStrictEqual(parseWatchNicks([]), []);
});

check('parseWatchNicks: переносы строк и табы', () => {
  assert.deepStrictEqual(parseWatchNicks(['a\nb', ' c\t', 'd']), ['a', 'b', 'c', 'd']);
});

check('nextReportDelay: границы 10–15 секунд', () => {
  assert.strictEqual(nextReportDelay(() => 0), 10000);
  assert.strictEqual(nextReportDelay(() => 0.999), 14995);
  assert.strictEqual(nextReportDelay(() => 1), 15000);
});

check('source guard: проводка команд и отчёта', () => {
  const hub = fs.readFileSync(path.join(__dirname, '../tg-hub.js'), 'utf8');
  const bot = fs.readFileSync(path.join(__dirname, '../bot-base.js'), 'utf8');
  for (const needle of ["cmd === '/watchadd'", "cmd === '/watchdel'", "cmd === '/watchlist'", "cmd === '/watchnow'", 'parseWatchNicks(parts.slice(1))', 'reconstructed.split(/\\s+/)', 'runDailyWatchReport([String(chatId)])', 'online_report', 'nextReportDelay', "'watch_players'", "command: 'watchadd'", "command: 'watchdel'", "command: 'watchlist'", "command: 'watchnow'", '`/watchadd <ник>` - добавить в отчёт']) {
    assert.ok(hub.includes(needle), `в tg-hub.js нет «${needle}»`);
  }
  assert.ok(bot.includes("command.action === 'online'"), 'нет ветки online в bot-base.js');
  assert.ok(bot.includes('online_report'), 'нет ответа online_report в bot-base.js');
});

check('source guard:-playtime и исправления ревью', () => {
  const hub = fs.readFileSync(path.join(__dirname, '../tg-hub.js'), 'utf8');
  const bot = fs.readFileSync(path.join(__dirname, '../bot-base.js'), 'utf8');
  const utils = fs.readFileSync(path.join(__dirname, '../utils.js'), 'utf8');
  for (const needle of [
    "require('./playtime.js')", 'applyPoll(', 'totalFor(', 'playtimePollBusy',
    "crypto.randomBytes(8).toString('hex')", 'pending.botName === socket.botName',
    "time < '22:00' || time > '22:05'",
    "if (isAdmin(chatId) && !parts[1])", "command: 'dropall'"
  ]) {
    assert.ok(hub.includes(needle), `в tg-hub.js нет «${needle}»`);
  }
  assert.ok(!hub.includes('escapeMarkdown(nick)'), 'ник в code span не экранируется (иначе виден \\_)');
  assert.ok(bot.includes("type: 'players_report', reqId: command.reqId, data: null"), 'offline players_report');
  assert.ok(utils.includes('!streamAll[chatId] && !isIncomingDm'), 'ЛС-пинг без упоминания ника');
});

console.log('--- ALL PASS ---');
