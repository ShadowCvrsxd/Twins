const assert = require('assert');
const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, fn) {
  try { fn(); console.log('PASS ' + name); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); }
}

const hubSrc = fs.readFileSync(path.join(__dirname, '../tg-hub.js'), 'utf8');
const botSrc = fs.readFileSync(path.join(__dirname, '../bot-base.js'), 'utf8');

// Hub tests
check('main_watchdog DB key used in hub', () => {
  assert.ok(hubSrc.includes('main_watchdog'), 'main_watchdog key present in hub');
});

check('/mainwatchdog command handler present in hub', () => {
  assert.ok(hubSrc.includes("cmd === '/mainwatchdog'"), 'mainwatchdog command handler in hub');
});

check('watchdog config stores enabled + timeoutMin in hub', () => {
  assert.ok(hubSrc.includes('chatWatchdog.enabled') && hubSrc.includes('chatWatchdog.timeoutMin'), 'config fields in hub');
});

check('/mainwatchdog on/off/status/<min> variants handled in hub', () => {
  assert.ok(hubSrc.includes("parts[1] === 'on'") && hubSrc.includes("parts[1] === 'off'") && hubSrc.includes('parseInt'), 'variants handled in hub');
});

// Bot-base tests
check('startMainWatchdog function defined in bot-base', () => {
  assert.ok(botSrc.includes('function startMainWatchdog'), 'startMainWatchdog function in bot-base');
});

check('watchdog calls startMainWatchdog at spawn in bot-base', () => {
  assert.ok(botSrc.includes('startMainWatchdog(bot'), 'startMainWatchdog called at spawn');
});

check('watchdog checks mains_approved for main nick in bot-base', () => {
  assert.ok(botSrc.includes('mains_approved') && botSrc.includes('mainNick'), 'main nick from mains_approved in bot-base');
});

check('watchdog accumulates absence time in DB like watchstats in bot-base', () => {
  assert.ok(botSrc.includes('accumulatedMs') && botSrc.includes('lastSeenAbsent') && botSrc.includes('MAX_POLL_GAP_MS'), 'delta accumulation like watchstats');
});

check('watchdog default timeout is 30 min in hub and bot-base', () => {
  assert.ok(hubSrc.includes('{ enabled: false, timeoutMin: 30 }'), 'hub default 30');
  assert.ok(botSrc.includes('{ enabled: false, timeoutMin: 30 }'), 'bot default 30');
});

check('watchdog triggers start via WebSocket in bot-base', () => {
  assert.ok(botSrc.includes("action: 'start'"), 'start trigger via WebSocket in bot-base');
});

check('watchdog polls tab-list every 1-3 min with jitter in bot-base', () => {
  assert.ok(botSrc.includes('Math.random() * 120000') && botSrc.includes('setInterval'), 'jittered polling in bot-base');
});

check('watchdog receives sendToHub and owner chat from ADMIN_TG_ID in bot-base', () => {
  assert.ok(botSrc.includes('startMainWatchdog(bot, config.username, process.env.ADMIN_TG_ID, sendToHub)'), 'watchdog wired with sendToHub');
  assert.ok(botSrc.includes('function startMainWatchdog(botInstance, botName, chatId, sendToHub)'), 'sendToHub parameter');
});

check('hub handles twin action start via handleTwinRequestedStart', () => {
  assert.ok(hubSrc.includes("message.action === 'start'") && hubSrc.includes('handleTwinRequestedStart(socket)'), 'incoming start routed');
  assert.ok(hubSrc.includes('function handleTwinRequestedStart(socket)'), 'handler defined');
  assert.ok(hubSrc.includes('resolveMainTarget') && hubSrc.includes("start twins-main"), 'uses main target + systemctl fallback');
});

check('/mainwatchdog present in hub command menu and /start help', () => {
  assert.ok(hubSrc.includes("command: 'mainwatchdog'"), 'setMyCommands entry');
  assert.ok(hubSrc.includes('`/mainwatchdog on|off|<мин>|status`'), 'help entry');
});

check('/mainwatchdog status does not send raw <мин> in HTML parse mode', () => {
  const m = hubSrc.match(/cmd === '\/mainwatchdog'[\s\S]{0,700}/);
  assert.ok(m, 'mainwatchdog block present');
  assert.ok(!/parseMode|'HTML'|"HTML"/.test(m[0]), 'no HTML parse mode in mainwatchdog responses');
});

console.log(failed === 0 ? '--- ALL PASS ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);