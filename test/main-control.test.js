const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { resolveMainTarget } = require('../hub-util.js');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const approved = { '874610305': ['wafariel'], '1391968478': ['AlexZTI_'] };

check('owner without argument gets own main', () => {
  assert.deepStrictEqual(resolveMainTarget(approved, '', '874610305', false), { botName: 'wafariel', ownerChatId: '874610305' });
});

check('user without a main gets no_main', () => {
  assert.deepStrictEqual(resolveMainTarget(approved, '', '7945028347', false), { error: 'no_main' });
});

check('owner can request own main explicitly, case-insensitive', () => {
  assert.deepStrictEqual(resolveMainTarget(approved, ' WAFARIEL ', '874610305', false), { botName: 'wafariel', ownerChatId: '874610305' });
});

check('non-owner cannot control another main', () => {
  assert.deepStrictEqual(resolveMainTarget(approved, 'AlexZTI_', '874610305', false), { error: 'forbidden' });
});

check('admin can control any main by nick', () => {
  assert.deepStrictEqual(resolveMainTarget(approved, 'wafariel', '1391968478', true), { botName: 'wafariel', ownerChatId: '874610305' });
});

check('unknown main yields not_found', () => {
  assert.deepStrictEqual(resolveMainTarget(approved, 'nobody', '1391968478', true), { error: 'not_found' });
});

check('hub uses the ownership resolver for start/stop', () => {
  const src = fs.readFileSync(path.join(__dirname, '../tg-hub.js'), 'utf8');
  assert.ok(src.includes('resolveMainTarget('), 'resolver used');
  const start = src.match(/cmd === '\/startmain'[\s\S]{0,900}/);
  assert.ok(start, 'startmain block present');
  assert.ok(!/if \(!isAdmin\(chatId\)\)/.test(start[0]), 'no unconditional admin gate');
  const stop = src.match(/cmd === '\/stopmain'[\s\S]{0,900}/);
  assert.ok(stop, 'stopmain block present');
  assert.ok(!/if \(!isAdmin\(chatId\)\)/.test(stop[0]), 'no unconditional admin gate on stop');
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
