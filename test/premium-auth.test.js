const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { isPremiumEnabled, profilesFolderFor, msaCodeMessage } = require('../premium-auth.js');

function check(name, fn) {
  fn();
  console.log(`PASS ${name}`);
}

check('PREMIUM parsing: yes/true/1 vs everything else', () => {
  for (const value of ['yes', 'YES', ' true ', '1']) assert.strictEqual(isPremiumEnabled(value), true, String(value));
  for (const value of ['no', 'false', '0', '', undefined, null]) assert.strictEqual(isPremiumEnabled(value), false, String(value));
});

check('token cache folder is per account and path-safe', () => {
  assert.strictEqual(profilesFolderFor('/repo', 'AlexZTI_'), path.join('/repo', 'auth-cache', 'AlexZTI_'));
  assert.strictEqual(profilesFolderFor('/repo', 'a/b c'), path.join('/repo', 'auth-cache', 'a_b_c'));
});

check('device-code message contains link, code and account', () => {
  const msg = msaCodeMessage({ verification_uri: 'https://microsoft.com/link', user_code: 'ABCD1234' }, 'AlexZTI_');
  assert.ok(msg.includes('https://microsoft.com/link'));
  assert.ok(msg.includes('ABCD1234'));
  assert.ok(msg.includes('AlexZTI_'));
});

check('source guard: PREMIUM wiring and gitignore', () => {
  const bot = fs.readFileSync(path.join(__dirname, '../bot-base.js'), 'utf8');
  const ignore = fs.readFileSync(path.join(__dirname, '../.gitignore'), 'utf8');
  for (const needle of ['isPremiumEnabled(process.env.PREMIUM)', "config.auth = microsoftAuthWrapper", 'config.profilesFolder', 'config.onMsaCode', 'notifyPremiumCode', 'ADMIN_TG_ID', 'microsoft-auth-wrapper']) {
    assert.ok(bot.includes(needle), `в bot-base.js нет «${needle}»`);
  }
  assert.ok(ignore.includes('auth-cache/'), 'auth-cache/ не в .gitignore');
});

console.log('--- ALL PASS ---');
