const assert = require('assert');
const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const src = fs.readFileSync(path.join(__dirname, '../tg-hub.js'), 'utf8');

check('/usage command is admin-gated', () => {
  const block = src.match(/else if \(cmd === '\/usage'\)[\s\S]{0,320}/) || [''];
  assert.ok(block[0], 'usage branch present');
  assert.ok(block[0].includes('isAdmin(chatId)'), 'admin gate present');
  assert.ok(block[0].includes('❌ У вас нет прав администратора.'), 'denial message');
});

check('/usage replies to caller (chatId), not broadcast', () => {
  const block = src.match(/else if \(cmd === '\/usage'\)[\s\S]{0,320}/) || [''];
  assert.ok(block[0].includes('sendMessage(chatId, formatUsageReport())'), 'reply to caller');
});

check('live client count comes from WS client registry', () => {
  assert.ok(src.includes('${clients.size}'), 'clients.size used inline');
});

check('usage report lists active bots and owners', () => {
  assert.ok(src.includes('readJSON(APPROVED_FILE)'), 'approved registry read');
  assert.ok(src.includes('readJSON(MAINS_APPROVED_FILE)'), 'mains registry read');
  assert.ok(src.includes('for (const [botName] of clients)'), 'iterates connected clients');
});

check('usage report has no client identity persistence', () => {
  const block = src.match(/function formatUsageReport\(\)[\s\S]{0,500}/) || [''];
  assert.ok(!/\b(ip|ipAddress|username|machineId|tokenHash)\b/.test(block), 'no identity fields in report');
});

check('no daily usage scheduler', () => {
  assert.ok(!src.includes('startUsageScheduler'), 'scheduler removed');
  assert.ok(!src.includes('USAGE_REPORT_DATE_KEY'), 'date key removed');
});

check('/usage present in hub command menu', () => {
  assert.ok(src.includes("{ command: 'usage',"), 'menu entry');
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
