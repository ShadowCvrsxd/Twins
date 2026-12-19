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

check('WS chat relay: isMain выводится из mains_approved, клиентский флаг игнорируется', () => {
  const relay = hub.match(/message\.type === 'chat' \|\| message\.action === 'chat'[\s\S]*?return;\n            \}/)[0];
  assert.ok(/MAINS_APPROVED_FILE/.test(relay) && /mainsApproved\[socket\.ownerId\]/.test(relay), 'isMain должен считаться по mains_approved');
  assert.ok(!/isMain:\s*!!message\.isMain/.test(relay), 'клиентский message.isMain не должен приниматься');
});

check('/addtwin: проверка уникальности сканирует и links_approved, и mains_approved', () => {
  const block = hub.match(/cmd === '\/addtwin'[\s\S]*?cmd === '\/deltwin'/)[0];
  assert.ok(/Object\.entries\(approved\)/.test(block), 'не сканирует links_approved');
  assert.ok(/Object\.entries\(mainsApproved\)/.test(block), 'не сканирует mains_approved');
});

check('bot-base mains_pending: сканирует и links_approved', () => {
  const block = bot.match(/const mainsApproved = get\('mains_approved', \{\}\);[\s\S]*?if \(isOwnedElsewhere\)/)[0];
  assert.ok(/links_approved/.test(block), 'mains_pending не проверяет links_approved');
});

check('/delmain сбрасывает main_chat_streaming', () => {
  const block = hub.match(/cmd === '\/delmain'[\s\S]*?cmd === '\/addtwin'/)[0];
  assert.ok(/main_chat_streaming/.test(block), 'флаг main_chat_streaming не очищается');
});

check('/deltwin сбрасывает chat_streaming', () => {
  const block = hub.match(/cmd === '\/deltwin'[\s\S]*?cmd === '\/resettoken'/)[0];
  assert.ok(/chat_streaming/.test(block), 'флаг chat_streaming не очищается');
});

check('/stopspam включает мейнов', () => {
  const block = hub.match(/cmd === '\/stopspam'[\s\S]*?cmd === '\/autoclickon'/)[0];
  assert.ok(/MAINS_APPROVED_FILE/.test(block), 'мейны не включены в /stopspam');
});

check('/players без аргумента включает мейнов', () => {
  const block = hub.match(/cmd === '\/players'[\s\S]*?mainsApproved\[chatId\]/)[0];
  assert.ok(block, 'мейны не включены в /players');
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
