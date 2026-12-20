const assert = require('assert');
const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const src = fs.readFileSync(path.join(__dirname, '../tg-hub.js'), 'utf8');
const usageBlock = (src.match(/else if \(cmd === '\/usage'\)[\s\S]{0,320}/) || [''])[0];
const reportBlock = (src.match(/function formatUsageReport\(\)[\s\S]{0,300}/) || [''])[0];
const schedulerBlock = (src.match(/function startUsageScheduler\(\)[\s\S]{0,600}/) || [''])[0];

check('/usage command is admin-gated', () => {
  assert.ok(usageBlock, 'usage branch present');
  assert.ok(usageBlock.includes('isAdmin(chatId)'), 'admin gate present');
  assert.ok(usageBlock.includes('❌ У вас нет прав администратора.'), 'denial message');
});

check('/usage sends count only to ADMIN_ID private chat', () => {
  assert.ok(usageBlock.includes('sendMessage(ADMIN_ID, formatUsageReport())'), 'DM to admin');
  assert.ok(!usageBlock.includes('sendMessage(chatId, formatUsageReport()'), 'no in-context reply');
});

check('live client count comes from WS client registry', () => {
  assert.ok(reportBlock.includes('connectedClientsCount()'), 'uses helper');
  assert.ok(src.includes('function connectedClientsCount()') && src.includes('return clients.size;'), 'clients.size');
});

check('daily usage report is admin-only and deduped by date', () => {
  assert.ok(schedulerBlock.includes('if (!ADMIN_ID) return;'), 'skip without admin');
  assert.ok(schedulerBlock.includes('kyivDateParts') && schedulerBlock.includes('USAGE_REPORT_DATE_KEY'), 'date guard');
  assert.ok(schedulerBlock.includes('setInterval') && schedulerBlock.includes('sendMessage(ADMIN_ID'), 'daily DM');
  assert.ok(src.includes('startUsageScheduler();'), 'scheduler started');
});

check('/usage present in hub command menu', () => {
  assert.ok(src.includes("{ command: 'usage',"), 'menu entry');
});

check('usage report stores no client identity', () => {
  const added = [reportBlock, schedulerBlock, usageBlock].join('\n');
  assert.ok(!/\b(ip|ipAddress|username|machineId|tokenHash)\b/.test(added), 'no identity fields');
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
