const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, condition, detail) {
  if (!condition) failed++;
  console.log(`${condition ? 'PASS' : 'FAIL'} ${name}${condition ? '' : ': ' + detail}`);
}

const hubSrc = fs.readFileSync(path.resolve(__dirname, '../tg-hub.js'), 'utf8');
const chatSrc = fs.readFileSync(path.resolve(__dirname, '../tg-chat-bot.js'), 'utf8');

check(
  'hub /state allowlist includes main_chat_streaming',
  /STATE_KEY_ALLOWLIST\s*=\s*new Set\(\[[^\]]*'main_chat_streaming'/.test(hubSrc),
  'tg-hub.js STATE_KEY_ALLOWLIST has no main_chat_streaming'
);

check(
  'chat bot declares MAIN_STREAMING_FILE',
  /const MAIN_STREAMING_FILE = 'main_chat_streaming';/.test(chatSrc),
  'missing MAIN_STREAMING_FILE'
);

const streamOnBlock = chatSrc.slice(chatSrc.indexOf("cmd === '/streamon'"), chatSrc.indexOf("cmd === '/streamoff'"));
check(
  'streamon detects main target',
  /userMains\.some\([^\n]*targetBot/.test(streamOnBlock),
  '/streamon does not distinguish main target'
);
check(
  'streamon writes MAIN_STREAMING_FILE for main',
  /writeJSON\(MAIN_STREAMING_FILE/.test(streamOnBlock),
  '/streamon never writes main_chat_streaming'
);
check(
  'streamon still writes chat_streaming for twins',
  /writeJSON\(STREAMING_FILE/.test(streamOnBlock),
  '/streamon broke twin streaming'
);

const streamOffBlock = chatSrc.slice(chatSrc.indexOf("cmd === '/streamoff'"), chatSrc.indexOf("cmd === '/display'"));
check(
  'streamoff writes MAIN_STREAMING_FILE for main',
  /writeJSON\(MAIN_STREAMING_FILE/.test(streamOffBlock),
  '/streamoff never writes main_chat_streaming'
);

const streamAllBlock = hubSrc.slice(hubSrc.indexOf("cmd === '/mainstreamallon'"), hubSrc.indexOf("cmd === '/gentoken'"));
check(
  'mainstreamallon/off не трогает chat_streaming и не теряет флаги твинков',
  !!streamAllBlock && !/chat_streaming|main_chat_stream_backup/.test(streamAllBlock),
  'mainstreamallon по-прежнему перезаписывает chat_streaming/backup'
);

const statusBlock = chatSrc.slice(chatSrc.indexOf("cmd === '/status'"), chatSrc.indexOf("cmd === '/status'") + 1800);
check(
  'status reads MAIN_STREAMING_FILE',
  /readJSON\(MAIN_STREAMING_FILE\)/.test(statusBlock),
  '/status does not read main_chat_streaming'
);
check(
  'status uses mainStreaming for mains',
  /mainStreaming\[chatId\]/.test(statusBlock),
  '/status still bases main state on chat_streaming'
);

console.log(failed === 0 ? '--- All tests passed ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
