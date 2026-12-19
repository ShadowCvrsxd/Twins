const assert = require('node:assert');
const { shouldSend, forwardResponse, applyBotStatus, relayChatToTelegram } = require('../utils');

// --- Mocks ---
const store = { bots_status: {} };
const get = (k, d) => store[k] ?? d;
const set = (k, v) => { store[k] = v; };
const calls = [];
const sendChatMessage = (...a) => calls.push(a);
const hubCalls = [];
const sendHubMessage = (...a) => hubCalls.push(a);
const getBotDisplayName = (o, b) => b;
const cleanMinecraftText = (t) => (t || '').trim();
const getMainAccount = () => 'main';
const getTwinks = () => [];

// --- Tests ---

// (a) shouldSend
assert.strictEqual(shouldSend({ readyState: 1 }), true);
assert.strictEqual(shouldSend(null), false);
assert.strictEqual(shouldSend(undefined), false);
assert.strictEqual(shouldSend({ readyState: 0 }), false);
assert.strictEqual(shouldSend({ readyState: 3 }), false);
console.log('✓ shouldSend passed');

// (b) relayChatToTelegram
// Streaming ON
store.chat_streaming = { chat1: { bot1: true } };
calls.length = 0;
hubCalls.length = 0;
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: 'hello' }, { get, set, sendChatMessage, sendHubMessage, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks });
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][0], 'chat1');
assert.strictEqual(calls[0][1], '💬 [bot1] hello');

// Streaming OFF
store.chat_streaming = { chat1: { bot1: false } };
calls.length = 0;
hubCalls.length = 0;
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: 'hello' }, { get, set, sendChatMessage, sendHubMessage, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks });
assert.strictEqual(calls.length, 0);

// Empty text
store.chat_streaming = { chat1: { bot1: true } };
calls.length = 0;
hubCalls.length = 0;
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '   ' }, { get, set, sendChatMessage, sendHubMessage, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks });
assert.strictEqual(calls.length, 0);

// isMain path
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
calls.length = 0;
hubCalls.length = 0;
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: 'main msg' }, { get, set, sendChatMessage, sendHubMessage, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks });
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][0], 'chat1');
assert.strictEqual(calls[0][1], '💬 [мейн] main msg');
console.log('✓ relayChatToTelegram passed');

// (c) forwardResponse — client chatId is untrusted; only socket.ownerId routes
const sendMessageCalls = [];
const sendMessage = (...a) => sendMessageCalls.push(a);
assert.strictEqual(forwardResponse({ type: 'response', text: 'hi', chatId: 'c9' }, null, { sendMessage }), false);
assert.strictEqual(sendMessageCalls.length, 0);

sendMessageCalls.length = 0;
assert.strictEqual(forwardResponse({ type: 'response', text: 'hi', chatId: 'evil' }, { ownerId: 'c7' }, { sendMessage }), true);
assert.deepStrictEqual(sendMessageCalls[0], ['c7', 'hi', null]);

sendMessageCalls.length = 0;
assert.strictEqual(forwardResponse({ type: 'response' }, { ownerId: 'c7' }, { sendMessage }), false);
assert.strictEqual(sendMessageCalls.length, 0);
console.log('✓ forwardResponse passed');

// (d) applyBotStatus
store.bots_status = {};
applyBotStatus({ online: true }, { botName: 'bot1' }, { get, set });
assert.strictEqual(store.bots_status.bot1.online, true);

applyBotStatus({ online: false }, { botName: 'bot1' }, { get, set });
assert.strictEqual(store.bots_status.bot1.online, false);
console.log('✓ applyBotStatus passed');

// (e) twin chat failover
store.links_approved = { chat1: ['bot1', 'bot2'], chat2: ['bot1', 'bot2'] };
const relayDeps = { get, set, sendChatMessage, sendHubMessage, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks };

// 1. designated twin online, its own flag on
store.chat_streaming = { chat2: { bot1: true } };
store.bots_status = { bot1: { online: true } };
calls.length = 0;
relayChatToTelegram({ ownerId: 'chat2', botName: 'bot1', text: 'hello' }, relayDeps);
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][1], '💬 [bot1] hello');

// 2. designated twin offline -> approved sender takes over
store.chat_streaming = { chat2: { bot1: true } };
store.bots_status = { bot1: { online: false } };
calls.length = 0;
relayChatToTelegram({ ownerId: 'chat2', botName: 'bot2', text: 'hello' }, relayDeps);
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][1], '💬 [bot2] hello');

// 3. designated twin online -> no failover
store.chat_streaming = { chat2: { bot1: true } };
store.bots_status = { bot1: { online: true } };
calls.length = 0;
relayChatToTelegram({ ownerId: 'chat2', botName: 'bot2', text: 'hello' }, relayDeps);
assert.strictEqual(calls.length, 0);

// 4. nobody streams -> no failover
store.chat_streaming = { chat2: { bot1: false, bot2: false } };
store.bots_status = { bot1: { online: false } };
calls.length = 0;
relayChatToTelegram({ ownerId: 'chat2', botName: 'bot2', text: 'hello' }, relayDeps);
assert.strictEqual(calls.length, 0);

// 5. unapproved sender -> no failover
store.chat_streaming = { chat2: { bot1: true } };
store.bots_status = { bot1: { online: false } };
calls.length = 0;
relayChatToTelegram({ ownerId: 'chat2', botName: 'bot3', text: 'hello' }, relayDeps);
assert.strictEqual(calls.length, 0);
console.log('✓ failover scenarios passed');

// 6. transition logging (fresh module = clean failover state)
delete require.cache[require.resolve('../utils')];
const freshUtils = require('../utils');
store.chat_streaming = { chat2: { bot1: true } };
store.bots_status = { bot1: { online: false } };
const logs = [];
const origLog = console.log;
console.log = (...a) => logs.push(a.join(' '));
try {
  calls.length = 0;
  for (let i = 0; i < 3; i++) {
    freshUtils.relayChatToTelegram({ ownerId: 'chat2', botName: 'bot2', text: 'hello' }, relayDeps);
  }
  assert.strictEqual(logs.filter(l => l.includes('дупликация переключена')).length, 1);
  assert.ok(logs.some(l => l.includes('переключена') && l.includes('bot1') && l.includes('bot2')));
  store.bots_status.bot1.online = true;
  logs.length = 0;
  freshUtils.relayChatToTelegram({ ownerId: 'chat2', botName: 'bot1', text: 'hello' }, relayDeps);
  assert.strictEqual(logs.filter(l => l.includes('дупликация вернулась')).length, 1);
  assert.ok(logs.some(l => l.includes('вернулась') && l.includes('bot1')));
} finally {
  console.log = origLog;
}
console.log('✓ failover transition logging passed');

// (f) main-stream twin filter and DM pings
const resetStore = () => {
  for (const k of ['main_chat_streaming', 'main_chat_stream_all', 'links_approved', 'mains_approved', 'chat_streaming', 'tg_users', 'bots_status']) delete store[k];
  calls.length = 0;
  hubCalls.length = 0;
};

// 1. streamAll on, no twin flag -> one plain call
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot1 › hi' }, relayDeps);
assert.deepStrictEqual(calls, [['chat1', '💬 [мейн] | bot1 › hi', null]]);

// 2. streamAll on, sender's own twin flag on -> no call
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot1 › hi' }, relayDeps);
assert.strictEqual(calls.length, 0);

// 3. mentions-only, twin stream on -> no call
resetStore();
store.main_chat_streaming = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot1 › main hi' }, relayDeps);
assert.strictEqual(calls.length, 0);

// 4. mentions-only, twin stream off -> one call
resetStore();
store.main_chat_streaming = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = {};
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot1 › main hi' }, relayDeps);
assert.strictEqual(calls.length, 1);

// 5. failover carrier: designated twin offline but streaming -> sender copy not duplicated
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1', 'bot2'] };
store.chat_streaming = { chat1: { bot1: true } };
store.bots_status = { bot1: { online: false } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot2 › hi' }, relayDeps);
assert.strictEqual(calls.length, 0);

// 6. main sender is exempt -> one call
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['main'] };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| main › hi' }, relayDeps);
assert.strictEqual(calls.length, 1);

// 7. twin copy already delivered in chat2 -> only chat1 gets the line
resetStore();
store.main_chat_streaming = { chat1: true, chat2: true };
store.main_chat_stream_all = { chat1: true, chat2: true };
store.links_approved = { chat1: ['bot1'], chat2: ['bot1'] };
store.chat_streaming = { chat2: { bot1: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot1 › hi' }, relayDeps);
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][0], 'chat1');
assert.strictEqual(hubCalls.length, 0);

// 8. incoming DM with username -> hub mention, chat-bot duplicate mention-free
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉️ |  serphut › main › hi' }, relayDeps);
assert.deepStrictEqual(hubCalls, [['chat1', '💬 [мейн] @owner ✉️ |  serphut › main › hi', null]]);
assert.deepStrictEqual(calls, [['chat1', '💬 [мейн] ✉️ |  serphut › main › hi', null]]);

// 9. incoming DM without username -> hub escaped HTML mention, chat dup raw text
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, firstName: '<O&>' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉️ | serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.strictEqual(hubCalls[0][2], 'HTML');
assert.ok(hubCalls[0][1].includes('<a href="tg://user?id=42">&lt;O&amp;&gt;</a>'));
assert.deepStrictEqual(calls, [['chat1', '💬 [мейн] ✉️ | serphut › main › hi', null]]);

// 10. outgoing DM -> no hub ping, chat call has no mention
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉️ | main › serphut › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('@owner'));
assert.strictEqual(calls[0][2], null);

// 11. no tg_users -> hub private incoming DM mentions the chat owner via tg://
// (private chat: chat.id === user.id, so the positive chatId itself is the user id)
resetStore();
store.main_chat_streaming = { 123: true };
store.main_chat_stream_all = { 123: true };
store.links_approved = { 123: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: '123', text: '✉️ | serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.ok(hubCalls[0][1].includes('<a href="tg://user?id=123">владелец</a>'));
assert.strictEqual(hubCalls[0][2], 'HTML');
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][2], null);
assert.ok(!calls[0][1].includes('tg://'));

// 12. public line containing ✉️ mid-text -> no hub ping, no mention
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: 'hi ✉️ there' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('@owner'));
assert.strictEqual(calls[0][2], null);

// 13. mentions-only mode still pings the owner on an incoming DM via hub
resetStore();
store.main_chat_streaming = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉️ |  serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.ok(hubCalls[0][1].includes('@owner'));
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('@owner'));

// 13a. no tg_users, group chat -> no hub ping, no fallback mention, plain mode
resetStore();
store.main_chat_streaming = { '-100123': true };
store.main_chat_stream_all = { '-100123': true };
store.links_approved = { '-100123': ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: '-100123', text: '✉️ | serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('tg://'));
assert.strictEqual(calls[0][2], null);

// 13b. no tg_users, private chat -> hub fallback link and text are HTML-escaped
resetStore();
store.main_chat_streaming = { 123: true };
store.main_chat_stream_all = { 123: true };
store.links_approved = { 123: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: '123', text: '✉️ | serphut › main › <&>' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.strictEqual(hubCalls[0][2], 'HTML');
assert.ok(hubCalls[0][1].includes('<a href="tg://user?id=123">владелец</a>'));
assert.ok(hubCalls[0][1].includes('&lt;&amp;&gt;'));
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][2], null);
assert.ok(calls[0][1].includes('<&>'));
assert.ok(!calls[0][1].includes('tg://'));
assert.ok(!calls[0][1].includes('&lt;'));

// 13c. no tg_users, mentions-only mode -> hub fallback mention still happens
resetStore();
store.main_chat_streaming = { 123: true };
store.links_approved = { 123: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: '123', text: '✉️ | serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.ok(hubCalls[0][1].includes('<a href="tg://user?id=123">владелец</a>'));
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('tg://'));

// 13d. bare ✉ incoming DM with username -> hub mention, plain mode
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉ |  serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.ok(hubCalls[0][1].includes('@owner'));
assert.strictEqual(hubCalls[0][2], null);
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('@owner'));

// 13e. bare ✉ incoming DM without tg_users, private chat -> hub fallback mention
resetStore();
store.main_chat_streaming = { 123: true };
store.main_chat_stream_all = { 123: true };
store.links_approved = { 123: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: '123', text: '✉ | serphut › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 1);
assert.strictEqual(hubCalls[0][2], 'HTML');
assert.ok(hubCalls[0][1].includes('tg://user?id=123'));
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('tg://'));

// 13f. bare ✉ outgoing DM -> no hub ping, no mention
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉ | main › serphut › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('@owner'));
assert.strictEqual(calls[0][2], null);

// 13g. bare ✉ mid-text -> no hub ping, no mention
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: 'hi ✉ there' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.strictEqual(calls.length, 1);
assert.ok(!calls[0][1].includes('@owner'));
assert.strictEqual(calls[0][2], null);

// 13h. twin-delivered incoming DM to main -> hub ping still sent, no main chat duplicate
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
store.bots_status = { main: { online: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉ | bot1 › main › hi' }, relayDeps);
assert.deepStrictEqual(hubCalls, [['chat1', '💬 [мейн] @owner ✉ | bot1 › main › hi', null]]);
assert.strictEqual(calls.length, 0);

relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '✉ | bot1 › main › hi' }, relayDeps);
assert.deepStrictEqual(calls, [['chat1', '💬 [bot1] ✉ | bot1 › main › hi']]);
assert.strictEqual(hubCalls.length, 1);

// 13i. main offline + twin-only incoming DM -> one hub ping + one chat duplicate
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
store.bots_status = { main: { online: false } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '✉ | bot1 › main › hi' }, relayDeps);
assert.deepStrictEqual(hubCalls, [['chat1', '💬 [мейн] @owner ✉ | bot1 › main › hi', null]]);
assert.deepStrictEqual(calls, [['chat1', '💬 [bot1] ✉ | bot1 › main › hi']]);

// 13j. main online + twin-only incoming DM -> no twin hub ping
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
store.bots_status = { main: { online: true } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '✉ | bot1 › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.deepStrictEqual(calls, [['chat1', '💬 [bot1] ✉ | bot1 › main › hi']]);

// 13k. main offline + id-only owner -> HTML mention and escaped text
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.tg_users = { chat1: { id: 42, firstName: 'O' } };
store.bots_status = { main: { online: false } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '✉ | bot1 › main › <&>' }, relayDeps);
assert.deepStrictEqual(hubCalls, [['chat1', '💬 [мейн] <a href="tg://user?id=42">O</a> ✉ | bot1 › main › &lt;&amp;&gt;', 'HTML']]);
assert.deepStrictEqual(calls, [['chat1', '💬 [bot1] ✉ | bot1 › main › <&>']]);

// 13l. main offline + twin streaming off -> no hub ping and no chat duplicate
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: false } };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
store.bots_status = { main: { online: false } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '✉ | bot1 › main › hi' }, relayDeps);
assert.strictEqual(hubCalls.length, 0);
assert.strictEqual(calls.length, 0);

// 14. main all-stream on + twin stream on + main in game -> twin copy suppressed
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.bots_status = { main: { online: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| main › мяу' }, relayDeps);
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › мяу' }, relayDeps);
assert.strictEqual(calls.length, 1);
assert.deepStrictEqual(calls[0], ['chat1', '💬 [мейн] | main › мяу', null]);

// 15. hidden display (empty prefix) still suppresses the twin copy
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.bots_status = { main: { online: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| main › мяу' }, relayDeps);
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › мяу' }, { ...relayDeps, getBotDisplayName: () => '' });
assert.strictEqual(calls.length, 1);

// 16. mentions-only on + text mentions main + main in game -> twin copy suppressed
resetStore();
store.main_chat_streaming = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.bots_status = { main: { online: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| main › main hi' }, relayDeps);
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › main hi' }, relayDeps);
assert.strictEqual(calls.length, 1);

// 16a. main offline -> twin copy NOT suppressed, twin delivers
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.bots_status = { main: { online: false } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › hi' }, relayDeps);
assert.deepStrictEqual(calls, [['chat1', '💬 [bot1] | main › hi']]);

// 16b. no bots_status entry for main -> twin copy NOT suppressed, twin delivers
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
delete store.bots_status;
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › hi' }, relayDeps);
assert.deepStrictEqual(calls, [['chat1', '💬 [bot1] | main › hi']]);

// 16c. main in game -> twin copy suppressed (online gate, twin call only)
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
store.bots_status = { main: { online: true } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › hi' }, relayDeps);
assert.strictEqual(calls.length, 0);

// 17. mentions-only on + text does not mention main -> main silent, twin delivers
resetStore();
store.main_chat_streaming = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| bot1 › hi' }, relayDeps);
assert.strictEqual(calls.length, 0);
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| bot1 › hi' }, relayDeps);
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][1], '💬 [bot1] | bot1 › hi');

// 18. main stream off + twin stream on -> twin delivers
resetStore();
store.links_approved = { chat1: ['bot1'] };
store.chat_streaming = { chat1: { bot1: true } };
relayChatToTelegram({ ownerId: 'chat1', botName: 'bot1', text: '| main › hi' }, relayDeps);
assert.strictEqual(calls.length, 1);

// 19. two identical main calls -> two calls (no text cache)
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = { chat1: true };
store.links_approved = { chat1: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| main › мяу' }, relayDeps);
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '| main › мяу' }, relayDeps);
assert.strictEqual(calls.length, 2);
console.log('✓ main-stream twin filter and DM pings passed');

// incoming DM pings even when the message does not contain the real main nick (issue: ✉ | ... › main › ...)
const realNickUtils = { ...relayDeps, getMainAccount: () => 'AlexZTI_' };
resetStore();
store.main_chat_streaming = { chat1: true };
store.main_chat_stream_all = {};
store.mains_approved = { chat1: ['AlexZTI_'] };
store.tg_users = { chat1: { id: 42, username: 'owner', firstName: 'O' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat1', text: '✉ | serphut › main › привет' }, realNickUtils);
assert.strictEqual(hubCalls.length, 1, 'входящее ЛС пингует без ника мейна в тексте');
assert.ok(hubCalls[0][1].includes('@owner'));
console.log('✓ incoming DM ping without main nick passed');
resetStore();
store.main_chat_streaming = { chat1: true, chat2: true };
store.mains_approved = { chat2: ['wafariel'] };
store.links_approved = { chat1: ['bot1'] };
store.tg_users = { chat1: { id: 11, username: 'me' }, chat2: { id: 22, username: 'friend' } };
relayChatToTelegram({ isMain: true, ownerId: 'chat2', botName: 'wafariel', text: '✉ | steve › привет' }, relayDeps);
assert.strictEqual(hubCalls.length, 1, 'ЛС чужого мейна не должно пинговать другие чаты');
assert.strictEqual(hubCalls[0][0], 'chat2');
assert.ok(hubCalls[0][1].includes('@friend'));
assert.ok(calls.every(c => c[0] === 'chat2'), 'копия ЛС только владельцу мейна');
resetStore();
store.main_chat_streaming = { chat2: true };
store.mains_approved = { chat2: ['wafariel'] };
store.links_approved = { chat1: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: 'chat2', botName: 'wafariel', text: 'Steve › wafariel привет' }, relayDeps);
assert.strictEqual(calls.length, 1);
assert.strictEqual(calls[0][0], 'chat2');
console.log('✓ foreign main DM isolation passed');
resetStore();
store.main_chat_streaming = { chat1: true, chat2: true };
store.main_chat_stream_all = { chat1: true, chat2: true };
store.mains_approved = { chat2: ['wafariel'] };
store.links_approved = { chat1: ['bot1'] };
relayChatToTelegram({ isMain: true, ownerId: 'chat2', botName: 'wafariel', text: '| ⭐ wafariel › это из-за того что я с ру айпи сижу' }, relayDeps);
assert.strictEqual(calls.length, 1, 'чат мейна должен уходить только владельцу');
assert.strictEqual(calls[0][0], 'chat2');
assert.strictEqual(hubCalls.length, 0);
console.log('✓ main chat owner isolation passed');

console.log('--- All tests passed ---');
