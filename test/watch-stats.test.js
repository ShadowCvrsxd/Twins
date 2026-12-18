const fs = require('fs');
const path = require('path');

let failed = 0;
function check(name, ok, detail) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`);
}

const hub = fs.readFileSync(path.resolve(__dirname, '../tg-hub.js'), 'utf8');
const pickStart = hub.indexOf('function pickWatchBot(');
const pickEnd = hub.indexOf('\nfunction ', pickStart + 1);
const pickBlock = hub.slice(pickStart, pickEnd > pickStart ? pickEnd : pickStart + 600);

check('pickWatchBot reads links_approved', /get\('links_approved'/.test(pickBlock) || /get\(APPROVED_FILE/.test(pickBlock), 'links_approved missing');
check('pickWatchBot reads mains_approved', /mains_approved|MAINS_APPROVED_FILE/.test(pickBlock), 'main bots never selected as watch bot');

const onlineSet = hub.match(/pendingReports\.set\(reqId,[^\n]*/);
check('online report pending botName normalized', !!onlineSet && /toLowerCase\(\)/.test(onlineSet[0]), 'case-sensitive botName breaks online_report');

const playersSet = hub.match(/pendingPlayersReports\.set\(reqId,[^\n]*/);
check('players report pending botName normalized', !!playersSet && /toLowerCase\(\)/.test(playersSet[0]), 'case-sensitive botName breaks players_report');

console.log(failed === 0 ? '--- All tests passed ---' : `--- ${failed} test(s) failed ---`);
process.exit(failed === 0 ? 0 : 1);
