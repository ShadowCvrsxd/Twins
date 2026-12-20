const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const crypto = require('crypto');
const { execSync } = require('child_process');
const { get, set } = require('./db.js');
const { resolveCommandTarget, removeAliasesForBot, handleMediaUpload, handleMediaGet, isOversizedBody, isBotOwnedByChat, evictBotSocket, resolveMainTarget, escapeMarkdown } = require('./hub-util.js');
const { relayChatToTelegram, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks, forwardResponse, applyBotStatus, mergeTgUser } = require('./utils.js');
const { kyivDateParts, formatDailyReport, nextReportDelay, parseWatchNicks } = require('./player-online.js');
const { applyPoll, totalFor } = require('./playtime.js');

const clients = new Map();
const pendingReports = new Map();
const pendingPlayersReports = new Map();

require('dotenv').config();

const TOKEN = process.env.TG_BOT_TOKEN;
if (!TOKEN) {
  console.log('[Telegram] TG_BOT_TOKEN не задан в .env. Телеграм-хаб отключен.');
  process.exit(0);
}

// HTTP bearer for the port-8089 API. Telegram tokens (TG_BOT_TOKEN/TG_CHAT_BOT_TOKEN) are
// NOT HTTP credentials anymore; bot_tokens stay scoped to /command only.
const HUB_API_TOKEN = process.env.HUB_API_TOKEN;

if (!process.env.MEDIA_BASE_URL) {
  console.warn('[Media] MEDIA_BASE_URL не задан — аплоад гифок отвечает 500');
}

function sendChatMessage(chatId, text, parseMode = null) {
  const chatToken = process.env.TG_CHAT_BOT_TOKEN || process.env.TG_BOT_TOKEN;
  if (!chatToken) return;
  fetch(`https://api.telegram.org/bot${chatToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, ...(parseMode ? { parse_mode: parseMode } : {}) })
  }).catch(() => {});
}

const http = require('http');

// Security: exact least-privilege allowlist for HTTP /state reads (see tg-chat-bot.js apiGet/apiSet surface); secrets/unknown -> 403.
const STATE_KEY_ALLOWLIST = new Set(['links_approved','mains_approved','bots_status','chat_streaming','main_chat_streaming','bot_aliases','chat_display_mode','chat_global_mode','chat_sender_selection']);

// API Server (Port 8089) - initialized explicitly for visibility
const apiServer = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url, `http://${req.headers.host}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/media-upload' && req.method === 'POST') {
        handleMediaUpload(req, res);
    } else if (pathname.startsWith('/media/') && req.method === 'GET') {
        handleMediaGet(req, res, pathname);
    } else if (pathname === '/command' && req.method === 'POST') {
        const auth = req.headers['authorization'];
        if (!auth || !auth.startsWith('Bearer ')) {
            res.writeHead(401); res.end('Unauthorized'); return;
        }
        const token = auth.split(' ')[1];
        const tokens = get('bot_tokens', {});
        let authorizedBot = null;
        for (const [name, t] of Object.entries(tokens)) {
            if (t === token) { authorizedBot = name; break; }
        }
        const isSystemToken = (token === HUB_API_TOKEN);
        console.log(`[API] /command auth check: authorizedBot=${authorizedBot}, isSystemToken=${isSystemToken}`);

        if (!authorizedBot && !isSystemToken) {
            res.writeHead(403); res.end('Forbidden'); return;
        }

        let body = '';
        req.on('data', chunk => {
            body += chunk;
            if (isOversizedBody(body)) { req.destroy(); res.writeHead(413); res.end('Payload Too Large'); return; }
        });
        req.on('end', () => {
            try {
                const command = JSON.parse(body);
                if (!isSystemToken) {
                    delete command.chatId;
                    delete command.ownerChatId;
                }
                const targetBot = resolveCommandTarget({ isSystemToken, authorizedBot, command });
                if (!targetBot) {
                    res.writeHead(400); res.end('Missing targetBot'); return;
                }
                if (isSystemToken && command.action === 'chat') {
                    if (typeof command.ownerChatId !== 'string') {
                        res.writeHead(403); res.end('Forbidden'); return;
                    }
                    const approved = readJSON(APPROVED_FILE);
                    const mainsApproved = readJSON(MAINS_APPROVED_FILE);
                    if (!isBotOwnedByChat(approved, mainsApproved, command.ownerChatId, targetBot)) {
                        res.writeHead(403); res.end('Forbidden'); return;
                    }
                }
                if (sendCommand(targetBot, command)) {
                    res.writeHead(200); res.end('OK');
                } else {
                    res.writeHead(404); res.end('Bot offline');
                }
            } catch (e) {
                res.writeHead(400); res.end('Invalid JSON');
            }
        });
    } else if (pathname === '/state') {
        const auth = req.headers['authorization'];
        if (!auth || !auth.startsWith('Bearer ')) {
            res.writeHead(401); res.end('Unauthorized'); return;
        }
        const token = auth.split(' ')[1];
        const isValidToken = (token === HUB_API_TOKEN);

        if (!isValidToken) {
            res.writeHead(403); res.end('Forbidden'); return;
        }

        if (req.method === 'GET') {
            const key = parsedUrl.searchParams.get('key');
            if (!key) {
                res.writeHead(400); res.end('Missing key'); return;
            }
            if (!STATE_KEY_ALLOWLIST.has(key)) {
                res.writeHead(403); res.end('Forbidden'); return;
            }
            const value = get(key, {});
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(value));
        } else if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => {
                body += chunk;
                if (isOversizedBody(body)) { req.destroy(); res.writeHead(413); res.end('Payload Too Large'); return; }
            });
            req.on('end', () => {
                try {
                    const { key, value } = JSON.parse(body);
                    if (!key || !STATE_KEY_ALLOWLIST.has(key)) {
                        res.writeHead(403); res.end('Forbidden'); return;
                    }
                    set(key, value);
                    res.writeHead(200); res.end('OK');
                } catch (e) {
                    res.writeHead(400); res.end('Invalid JSON');
                }
            });
        } else {
            res.writeHead(405); res.end('Method Not Allowed');
        }
    } else {
        res.writeHead(404); res.end();
    }
});

const PORT = parseInt(process.env.HUB_PORT || '8089', 10);

apiServer.listen(PORT, process.env.HUB_BIND || undefined, () => {
    console.log(`[API] Шлюз запущен на порту ${PORT}`);
});

const wss = new WebSocket.Server({ server: apiServer, maxPayload: 256 * 1024 });
console.log(`[Bridge] WebSocket-сервер запущен на порту ${PORT} (через API Server)`);

const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (ws.isAlive === false) {
            console.log(`[Bridge] Клиент ${ws.botName || 'unknown'} не ответил на ping, обрываем соединение.`);
            return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

wss.on('close', () => {
    clearInterval(heartbeatInterval);
});

wss.on('connection', (socket, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const botName = url.searchParams.get('bot');

    if (!botName) {
        socket.close();
        return;
    }

    const approved = readJSON(APPROVED_FILE);
    const mainsApproved = readJSON(MAINS_APPROVED_FILE);
    let ownerId = null;
    for (const [chatId, bots] of Object.entries(approved)) {
        if (bots.some(b => b.toLowerCase() === botName.toLowerCase())) {
            ownerId = chatId;
            break;
        }
    }
    if (!ownerId) {
        for (const [chatId, bots] of Object.entries(mainsApproved)) {
            if (bots.some(b => b.toLowerCase() === botName.toLowerCase())) {
                ownerId = chatId;
                break;
            }
        }
    }

    if (!ownerId) {
        console.log(`[Bridge] Отклонено: бот ${botName} не привязан.`);
        socket.close();
        return;
    }

    socket.botName = botName.toLowerCase();
    socket.ownerId = ownerId;
    socket.isAuthed = false;
    socket.isAlive = true;

    socket.on('pong', () => {
        socket.isAlive = true;
    });

    const authTimeout = setTimeout(() => {
        if (!socket.isAuthed) {
            socket.close();
        }
    }, 5000);

    socket.on('message', (data) => {
        try {
            const message = JSON.parse(data.toString());
            if (!socket.isAuthed) {
                if (message.type === 'auth') {
                    const userTokens = get('user_tokens', {});
                    if (!userTokens[ownerId] || typeof message.token !== 'string' || message.token !== userTokens[ownerId]) {
                        console.log(`[Bridge] Отклонено: неверный токен для бота ${socket.botName}.`);
                        clearTimeout(authTimeout);
                        socket.close();
                        return;
                    }
                    socket.isAuthed = true;
                    clearTimeout(authTimeout);
                    clients.set(socket.botName, socket);
                    console.log(`[Bridge] Бот ${socket.botName} авторизован и подключен.`);
                    return;
                } else {
                    console.log(`[Bridge] Ожидалось сообщение авторизации от ${socket.botName}, получено:`, message);
                    clearTimeout(authTimeout);
                    socket.close();
                    return;
                }
            }

            if (message.type === 'chat' || message.action === 'chat') {
                const mainsApproved = readJSON(MAINS_APPROVED_FILE);
                const botNameLower = (socket.botName || '').toLowerCase();
                const isMain = !!(socket.ownerId && (mainsApproved[socket.ownerId] || []).some(b => b.toLowerCase() === botNameLower));
                relayChatToTelegram(
                    { ownerId: socket.ownerId, botName: socket.botName, text: message.text, isMain },
                    { get, set, sendChatMessage, sendHubMessage: sendMessage, getBotDisplayName, cleanMinecraftText, getMainAccount, getTwinks }
                );
                return;
            }

            if (message.type === 'response' || message.action === 'response') {
                forwardResponse(message, socket, { sendMessage });
                return;
            }

            if (message.type === 'online_report') {
                const pending = pendingReports.get(message.reqId);
                if (pending && pending.botName === socket.botName) {
                    pendingReports.delete(message.reqId);
                    pending.resolve(message.data || null);
                }
                return;
            }

            if (message.type === 'players_report') {
                const pending = pendingPlayersReports.get(message.reqId);
                if (pending && pending.botName === socket.botName) {
                    pendingPlayersReports.delete(message.reqId);
                    pending.resolve(message.data || null);
                }
                return;
            }

            if (message.type === 'status') {
                applyBotStatus(message, socket, { get, set });
                return;
            }

            if (message.action === 'start') {
                handleTwinRequestedStart(socket);
                return;
            }
        } catch (e) {
            console.error('[Bridge] Ошибка обработки сообщения:', e);
        }
    });

    socket.on('close', () => {
        clearTimeout(authTimeout);
        if (clients.get(socket.botName) === socket) {
            clients.delete(socket.botName);
            console.log(`[Bridge] Бот ${socket.botName} отключен.`);
            applyBotStatus({ online: false }, socket, { get, set });
        } else {
            console.log(`[Bridge] Устаревшее соединение бота ${socket.botName} закрыто.`);
        }
    });
});

function sendCommand(botName, command) {
  const client = clients.get(botName.toLowerCase());
  if (client && client.readyState === WebSocket.OPEN) {
    client.send(JSON.stringify(command));
    return true;
  }
  return false;
}

const twinStartThrottle = new Map();

function handleTwinRequestedStart(socket) {
  const ownerId = socket && socket.ownerId;
  if (!ownerId) return;
  const now = Date.now();
  if (now - (twinStartThrottle.get(ownerId) || 0) < 60000) return;
  twinStartThrottle.set(ownerId, now);

  const mainsApproved = readJSON(MAINS_APPROVED_FILE);
  const target = resolveMainTarget(mainsApproved, null, ownerId, isAdmin(ownerId));
  if (target.error) {
    console.log(`[Main Watchdog] Бот ${socket.botName} запросил запуск мейна, но у ${ownerId} нет привязанного мейна.`);
    return;
  }
  const targetBot = target.botName;
  if (clients.has(targetBot.toLowerCase())) {
    sendCommand(targetBot, { action: 'start' });
    console.log(`[Main Watchdog] Бот ${socket.botName} запросил запуск мейна ${targetBot} — команда отправлена по WebSocket.`);
    return;
  }
  if (isAdmin(ownerId)) {
    const cmdStr = (process.env.USER_SYSTEMD === 'true' ? 'systemctl --user ' : 'sudo systemctl ') + 'start twins-main';
    require('child_process').exec(cmdStr, (err) => {
      if (err) console.error(`[Main Watchdog] Ошибка запуска twins-main: ${err.message}`);
      else console.log(`[Main Watchdog] Мейн ${targetBot} запущен через systemctl по запросу ${socket.botName}.`);
    });
    return;
  }
  console.log(`[Main Watchdog] Мейн ${targetBot} офлайн, а ${ownerId} не админ — запуск невозможен.`);
}

const APPROVED_FILE = 'links_approved';
const MAINS_PENDING_FILE = 'mains_pending';
const MAINS_APPROVED_FILE = 'mains_approved';
const STATUS_FILE = 'bots_status';
const STREAMING_FILE = 'chat_streaming';
const ALIASES_FILE = 'bot_aliases';
const LOCK_FILE = 'registration_lock';
const MEOW_FILE = 'meow_settings';
const AUTORESPECT_FILE = 'autorespect_settings';
const WATCH_KEY = 'watch_players';
const WATCH_PLAYTIME_KEY = 'watch_playtime';
const WATCH_REPORT_DATE_KEY = 'watch_report_last_date';
const MAIN_WATCHDOG_KEY = 'main_watchdog';

let reportReqCounter = 0;
const watchBusy = new Set();
let playtimePollBusy = false;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function reconstructFromEntities(text, entities) {
  if (!entities || !entities.length) return text;
  const sorted = [...entities].sort((a, b) => a.offset - b.offset);
  let out = '';
  let last = 0;
  for (const e of sorted) {
    out += text.slice(last, e.offset);
    const segment = text.slice(e.offset, e.offset + e.length);
    if (e.type === 'italic') out += '_' + segment + '_';
    else if (e.type === 'bold') out += '__' + segment + '__';
    else if (e.type === 'code') out += '`' + segment + '`';
    else if (e.type === 'pre') out += '```' + segment + '```';
    else if (e.type === 'strikethrough') out += '~' + segment + '~';
    else if (e.type === 'underline') out += '__' + segment + '__';
    else out += segment;
    last = e.offset + e.length;
  }
  out += text.slice(last);
  return out;
}

function pickWatchBot(chatId) {
  const approved = get('links_approved', {})[chatId] || [];
  const mains = get('mains_approved', {})[chatId] || [];
  const bots = [
    ...(Array.isArray(approved) ? approved : []),
    ...(Array.isArray(mains) ? mains : [])
  ];
  const connected = bots.find(b => clients.has(String(b).toLowerCase()));
  return connected || null;
}

function requestOnlineReport(botName, player, reqId, timeoutMs = 8000) {
  return new Promise(resolve => {
    const timer = setTimeout(() => { pendingReports.delete(reqId); resolve(null); }, timeoutMs);
    pendingReports.set(reqId, { botName: String(botName).toLowerCase(), resolve: data => { clearTimeout(timer); resolve(data); } });
    if (!sendCommand(botName, { action: 'online', player, reqId })) {
      clearTimeout(timer);
      pendingReports.delete(reqId);
      resolve(null);
    }
  });
}

async function runDailyWatchReport(targetChats = null) {
  const watch = get(WATCH_KEY, {});
  const date = kyivDateParts(Date.now()).date;
  const entries = Object.entries(watch).filter(([chatId]) => !targetChats || targetChats.includes(chatId));
  for (const [chatId, list] of entries) {
    const nicks = Array.isArray(list) ? list : [];
    if (!nicks.length || watchBusy.has(chatId)) continue;
    watchBusy.add(chatId);
    try {
      const results = [];
      for (const nick of nicks) {
        const botName = pickWatchBot(chatId);
        if (!botName) {
          results.push({ player: nick, error: 'no_bot' });
          continue;
        }
        const reqId = `wr_${crypto.randomBytes(8).toString('hex')}`;
        const data = await requestOnlineReport(botName, nick, reqId);
        results.push({ player: nick, data: data && !data.error ? data : null, error: data ? null : 'no_data' });
        await sleep(nextReportDelay());
      }
      await sendMessage(chatId, formatDailyReport(results, date), 'HTML');
    } catch (e) {
      console.error(`[Watch] Не удалось отправить отчёт в ${chatId}:`, e.message);
    } finally {
      watchBusy.delete(chatId);
    }
  }
}

function startWatchScheduler() {
  setInterval(() => {
    const { date, time } = kyivDateParts(Date.now());
    if (get(WATCH_REPORT_DATE_KEY, '') === date) return;
    if (time < '22:00') return;
    set(WATCH_REPORT_DATE_KEY, date);
    runDailyWatchReport().catch(e => console.error('[Watch] Ошибка отчёта:', e.message));
  }, 60000);
}

function getAllWatchPlayers() {
  const watch = get(WATCH_KEY, {});
  const seen = new Set();
  const out = [];
  for (const list of Object.values(watch)) {
    if (Array.isArray(list)) {
      for (const nick of list) {
        const key = String(nick).toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          out.push(nick);
        }
      }
    }
  }
  return out;
}

function getWatchBots() {
  const watch = get(WATCH_KEY, {});
  const bots = new Set();
  for (const [chatId, list] of Object.entries(watch)) {
    if (Array.isArray(list) && list.length) {
      const botName = pickWatchBot(chatId);
      if (botName) bots.add(botName);
    }
  }
  return Array.from(bots);
}

async function pollWatchPlayers() {
  if (playtimePollBusy) return;
  playtimePollBusy = true;
  try {
    const watchNicks = getAllWatchPlayers();
    if (!watchNicks.length) return;
    const bots = getWatchBots();
    if (!bots.length) return;
    const now = Date.now();
    const onlineSet = new Set();
    let gotReport = false;
    for (const botName of bots) {
      const reqId = `tab_${crypto.randomBytes(8).toString('hex')}`;
      const data = await requestPlayersReport(botName, reqId, 10000);
      if (!data || !data.players) continue;
      gotReport = true;
      for (const nick of data.players) {
        const key = nick.toLowerCase();
        if (watchNicks.some(n => n.toLowerCase() === key)) {
          onlineSet.add(key);
        }
      }
    }
    if (!gotReport) {
      console.error('[WatchPlaytime] Нет списка игроков ни от одного бота — опрос пропущен.');
      return;
    }
    const playtime = get(WATCH_PLAYTIME_KEY, {});
    const { store, changed } = applyPoll(playtime, watchNicks, onlineSet, now);
    if (changed) set(WATCH_PLAYTIME_KEY, store);
  } finally {
    playtimePollBusy = false;
  }
}

async function requestPlayersReport(botName, reqId, timeoutMs = 10000) {
  return new Promise(resolve => {
    const timer = setTimeout(() => { pendingPlayersReports.delete(reqId); resolve(null); }, timeoutMs);
    pendingPlayersReports.set(reqId, { botName: String(botName).toLowerCase(), resolve: data => { clearTimeout(timer); resolve(data); } });
    if (!sendCommand(botName, { action: 'players', reqId })) {
      clearTimeout(timer);
      pendingPlayersReports.delete(reqId);
      resolve(null);
    }
  });
}

function startPlaytimeScheduler() {
  function scheduleNext() {
    const delay = 3 * 60 * 1000 + Math.random() * 4 * 60 * 1000; // 3-7 min
    setTimeout(() => {
      pollWatchPlayers().catch(e => console.error('[WatchPlaytime] Ошибка опроса:', e.message));
      scheduleNext();
    }, delay);
  }
  scheduleNext();
}

function formatPlaytimeReport(chatId) {
  const watch = get(WATCH_KEY, {});
  const list = Array.isArray(watch[chatId]) ? watch[chatId] : [];
  if (!list.length) return '📭 Список пуст. Добавь ники через /watchadd.';
  const playtime = get(WATCH_PLAYTIME_KEY, {});
  const now = Date.now();
  const today = kyivDateParts(now).date;
  let msg = `⏱ *Время в игре за ${today}*\n\n`;
  for (const nick of list) {
    const entry = playtime[String(nick).toLowerCase()] || {};
    const totalMs = totalFor(entry, now);
    const h = Math.floor(totalMs / 3600000);
    const m = Math.floor((totalMs % 3600000) / 60000);
    const status = entry.date === today && entry.lastSeenOnline ? '🟢 Online' : '⚪ Offline';
    msg += `• \`${nick}\`: ${h}ч ${m}м (${status})\n`;
  }
  return msg;
}

const ADMIN_ID = process.env.ADMIN_TG_ID ? process.env.ADMIN_TG_ID.trim() : '';

function isAdmin(chatId) {
  return ADMIN_ID && chatId.toString() === ADMIN_ID;
}

function formatUsageReport() {
  const approved = readJSON(APPROVED_FILE);
  const mainsApproved = readJSON(MAINS_APPROVED_FILE);
  const lines = [`📊 Подключённых ботов: ${clients.size}`];
  if (clients.size) {
    lines.push('Активные пользователи:');
    const owners = new Map();
    for (const [chatId, bots] of Object.entries(approved)) {
      for (const b of bots) owners.set(b.toLowerCase(), { id: chatId, type: 'twin' });
    }
    for (const [chatId, bots] of Object.entries(mainsApproved)) {
      for (const b of bots) owners.set(b.toLowerCase(), { id: chatId, type: 'main' });
    }
    for (const [botName] of clients) {
      const o = owners.get(botName.toLowerCase());
      const ownerText = o ? `id${o.id}` : '—';
      lines.push(`• ${botName} → ${ownerText}`);
    }
  }
  return lines.join('\n');
}

function isRegistrationLocked() {
  const data = get(LOCK_FILE, { locked: false });
  return !!data.locked;
}

function readJSON(key) {
  return get(key, {});
}

function readJSONArray(key) {
  const data = get(key, []);
  return Array.isArray(data) ? data : [];
}

function writeJSON(key, data) {
  set(key, data);
}

function generateToken(chatId) {
  try {
    const token = execSync('openssl rand -hex 32').toString().trim();
    const userTokens = get('user_tokens', {});
    userTokens[chatId] = token;
    set('user_tokens', userTokens);
    return token;
  } catch (e) {
    const token = crypto.randomBytes(32).toString('hex');
    const userTokens = get('user_tokens', {});
    userTokens[chatId] = token;
    set('user_tokens', userTokens);
    return token;
  }
}

function ensureToken(chatId) {
  const userTokens = get('user_tokens', {});
  if (userTokens[chatId]) {
    return userTokens[chatId];
  }
  return generateToken(chatId);
}

function escapeHtml(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

let offset = 0;

async function telegramAPI(method, body = {}) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!data.ok) {
      console.error(`[Telegram API Error] Method ${method}:`, data.description);
      return null;
    }
    return data.result;
  } catch (e) {
    console.error(`[Telegram Network Error] Method ${method}:`, e.message);
    console.log('[Bridge Debug] telegramAPI вернул null для метода', method);
    return null;
  }
}

async function sendMessage(chatId, text, parseMode = null) {
  const body = {
    chat_id: chatId,
    text
  };
  if (parseMode) {
    body.parse_mode = parseMode;
  }
  await telegramAPI('sendMessage', body);
}

function formatUptime(ms) {
  const seconds = Math.floor(ms / 1000);
  const m = Math.floor(seconds / 60) % 60;
  const h = Math.floor(seconds / 3600);
  if (h > 0) return `${h} ч. ${m} мин.`;
  return `${m} мин.`;
}

function parseDuration(str) {
  const match = str.toLowerCase().match(/^(\d+)([smh]?)$/);
  if (!match) return NaN;
  const val = parseInt(match[1], 10);
  const unit = match[2];
  if (unit === 'm') return val * 60;
  if (unit === 'h') return val * 3600;
  return val; // s or none
}

function resolveBot(chatId, targetArg) {
  const approved = readJSON(APPROVED_FILE);
  const userTwins = approved[chatId] || [];
  const mainsApproved = readJSON(MAINS_APPROVED_FILE);
  const userMains = mainsApproved[chatId] || [];
  const aliases = readJSON(ALIASES_FILE)[chatId] || {};
  const searchKey = targetArg.toLowerCase();

  if (aliases[searchKey]) {
    return aliases[searchKey];
  }
  if (searchKey === 'main' && userMains[0]) {
    return userMains[0];
  }
  if ((searchKey === 'bot1' || searchKey === '1') && userTwins[0]) {
    return userTwins[0];
  }
  if ((searchKey === 'bot2' || searchKey === '2') && userTwins[1]) {
    return userTwins[1];
  }
  const foundTwin = userTwins.find(b => b.toLowerCase() === searchKey);
  if (foundTwin) return foundTwin;
  const foundMain = userMains.find(b => b.toLowerCase() === searchKey);
  if (foundMain) return foundMain;
  return null;
}

async function initBotMenu() {
  await telegramAPI('setMyCommands', {
    commands: [
      { command: 'start', description: 'Главное меню' },
      { command: 'addmain', description: 'Привязать мейн-бота (/addmain <ник>)' },
      { command: 'delmain', description: 'Отвязать мейн-бота (/delmain <ник>)' },
      { command: 'addtwin', description: 'Привязать твинка (/addtwin <ник>)' },
      { command: 'deltwin', description: 'Отвязать твинка (/deltwin <ник>)' },
      { command: 'resettoken', description: 'Перевыпустить токен (/resettoken)' },
      { command: 'alias', description: 'Задать алиас (/alias <бот> <алиас>)' },
      { command: 'unalias', description: 'Удалить алиас (/unalias <алиас>)' },
      { command: 'starttwin', description: 'Запустить твинка (/starttwin <алиас>)' },
      { command: 'stoptwin', description: 'Остановить твинка (/stoptwin <алиас>)' },
      { command: 'startmain', description: 'Запустить мейн-бота (/startmain)' },
      { command: 'stopmain', description: 'Остановить мейн-бота (/stopmain)' },
      { command: 'mainwatchdog', description: 'Автозапуск мейна твинками (/mainwatchdog on|off|<мин>|status)' },
      { command: 'chat', description: 'Написать в чат (/chat <алиас> <текст>)' },
       { command: 'meowon', description: 'Вкл. мяуканье (/meowon <алиас>)' },
       { command: 'meowoff', description: 'Выкл. мяуканье (/meowoff <алиас>)' },
       { command: 'meowcd', description: 'Кулдаун мяуканья (/meowcd <алиас> <время>)' },
      { command: 'autorepon', description: 'Вкл. авто-респекты (/autorepon <алиас>)' },
      { command: 'autorepoff', description: 'Выкл. авто-респекты (/autorepoff <алиас>)' },
      { command: 'status', description: 'Статус привязанных ботов' },
      { command: 'players', description: 'Список игроков онлайн (/players <бот>)' },
      { command: 'watchadd', description: 'В отчёт за день (/watchadd <ник> [ник...])' },
      { command: 'watchdel', description: 'Из отчёта за день (/watchdel <ник> [ник...])' },
      { command: 'watchlist', description: 'Список отчёта за день (22:00 Kyiv)' },
      { command: 'watchnow', description: 'Вызвать отчёт сейчас (/watchnow)' },
      { command: 'watchstats', description: 'Наигранное время за сегодня (/watchstats)' },
      { command: 'spamlist', description: 'Список спам-задач' },
      { command: 'addspam', description: 'Добавить спам (/addspam <алиас> <сек> <текст>)' },
      { command: 'delspam', description: 'Удалить спам-задачу (/delspam <алиас> <номер>)' },
      { command: 'autoclickon', description: 'Вкл. автокликер (/autoclickon <алиас>)' },
      { command: 'autoclickoff', description: 'Выкл. автокликер (/autoclickoff <алиас>)' },
      { command: 'setswing', description: 'Тайминг удара (/setswing <алиас> <мс|auto>)' },
      { command: 'pos', description: 'Координаты (/pos <алиас>)' },
      { command: 'dropall', description: 'Выбросить инвентарь (/dropall <ник|алиас>)' },
      { command: 'stopspam', description: 'Остановить весь спам' },
      { command: 'lock', description: 'Заблокировать регистрацию (админ)' },
      { command: 'unlock', description: 'Разблокировать регистрацию (админ)' },
      { command: 'users', description: 'Список пользователей (админ)' },
      { command: 'usage', description: 'Сколько клиентов используют ботов (админ)' },
      { command: 'testserver', description: 'На тестовый сервер (админ)' },
      { command: 'mainserver', description: 'На основной сервер (админ)' },
      { command: 'voice', description: 'Управление Discord-войсом (/voice <1|2> <on|off|reconnect|channel|status>)' },
        { command: 'mainstreamon', description: 'Вкл. дублирование чата мейна (/mainstreamon)' },
        { command: 'mainstreamoff', description: 'Выкл. дублирование чата мейна (/mainstreamoff)' },
        { command: 'mainstreamallon', description: 'Вкл. дублирование ВСЕГО чата мейна (/mainstreamallon)' },
        { command: 'mainstreamalloff', description: 'Выкл. дублирование ВСЕГО чата мейна (/mainstreamalloff)' }
      ]
    });
  }

initBotMenu();
setTimeout(() => { notifyVpsRestart(); }, 2000);

async function notifyVpsRestart() {
  try {
    if (!ADMIN_ID) return;
    const text = '🔄 *VPS / Twins Hub перезапущен* (сервис возобновлен)';
    await sendMessage(ADMIN_ID, text, 'Markdown');
  } catch (e) {}
}

console.log('[Telegram] Хаб запущен и слушает сообщения...');

async function poll() {
  console.log('[Bridge Debug] Функция poll() начала выполнение.');
  try {
    console.log('[Bridge Debug] Запрос обновлений (offset:', offset, ')');
    const updates = await telegramAPI('getUpdates', { offset, timeout: 30 });
    console.log('[Bridge Debug] Ответ API (кол-во обновлений):', updates ? updates.length : 'null');
    if (updates && Array.isArray(updates)) {
      for (const update of updates) {
        offset = update.update_id + 1;
        if (!update.message || !update.message.text) continue;

        const chatId = update.message.chat.id;
        const text = update.message.text.trim();
        const tgUsers = readJSON('tg_users');
        const merged = mergeTgUser(tgUsers, chatId, update.message.from, update.message.chat && update.message.chat.type);
        if (merged) writeJSON('tg_users', merged);
        console.log('[Bridge Debug] Получено сообщение:', text);
        const reconstructed = reconstructFromEntities(text, update.message.entities);
        const parts = reconstructed.split(/\s+/);
        const cmd = parts[0].toLowerCase();

        if (cmd === '/start') {
          let msg = '🤖 *Twins Telegram Hub*\n\nТвой Telegram зарегистрирован как основной.\n\nКоманды управления:\n`/addtwin <ник>` - привязать твинка\n`/deltwin <ник>` - отвязать твинка\n`/alias <бот> <алиас>` - задать алиас\n`/unalias <алиас>` - удалить алиас\n`/starttwin <алиас>` - запустить твинка\n`/stoptwin <алиас>` - остановить твинка\n`/addmain <ник>` - привязать мейн\n`/delmain <ник>` - отвязать мейн\n`/resettoken` - перевыпустить токен\n`/startmain` - запустить мейн-бота\n`/stopmain` - остановить мейн-бота\n`/mainwatchdog on|off|<мин>|status` - автозапуск мейна твинками\n`/status` - список и статус ботов\n`/players <бот>` - онлайн игроков\n`/watchadd <ник>` - добавить в отчёт (можно несколько через пробел)\n`/watchdel <ник>` - убрать из отчёта (несколько через пробел)\n`/watchlist` - список отчёта (22:00 Kyiv)\n`/watchnow` - вызвать отчёт сейчас\n`/watchstats` - наигранное время за сегодня\n`/mainstreamon` / `/mainstreamoff` - дублирование чата мейна\n`/voice <1|2> <on|off|reconnect|channel|status>` - Discord-голос\n`/dropall <ник|алиас>` - выбросить инвентарь\n`/chat <алиас> <текст>` - написать в чат\n`/meowon <алиас>` - вкл. мяуканье\n`/meowoff <алиас>` - выкл. мяуканье\n`/meowcd <алиас> <время>` - кулдаун мяуканья\n`/autorepon <алиас>` - вкл. авто-респекты\n`/autorepoff <алиас>` - выкл. авто-респекты\n`/spamlist <алиас>` - список спам-задач\n`/addspam <алиас> <сек> <текст>` - добавить спам-задачу\n`/delspam <алиас> <номер>` - удалить спам-задачу\n`/autoclickon <алиас>` - вкл. автокликер\n`/autoclickoff <алиас>` - выкл. автокликер\n`/setswing <алиас> <мс|auto>` - тайминг удара\n`/pos <алиас>` - координаты твинка\n`/mainstreamallon` - дублировать ВЕСЬ чат мейна\n`/mainstreamalloff` - только сообщения с ником мейна\n`/stopspam` - остановить спам';
          if (isAdmin(chatId)) {
            msg += '\n\n👑 *Админ-панель:*\nСтатус регистрации: ' + (isRegistrationLocked() ? '🔴 Заблокирована' : '🟢 Открыта') + '\n`/lock` - заблокировать\n`/unlock` - разблокировать\n`/users` - список юзеров\n`/testserver` - на тестовый\n`/mainserver` - на основной';
          }
          await sendMessage(chatId, msg);
        }
        else if (cmd === '/autorepon' || cmd === '/autorepoff') {
          const userBots = (readJSON(APPROVED_FILE)[chatId] || []);
          if (userBots.length === 0) {
            await sendMessage(chatId, '❌ У тебя нет привязанных твинков.');
            continue;
          }
          const targetArg = parts[1];
          if (!targetArg) {
            await sendMessage(chatId, `❌ Укажи твинка: \`${cmd} <алиас или ник>\`\nДоступные: ${userBots.join(', ')}`);
            continue;
          }

          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден.`);
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

           const enabled = cmd === '/autorepon';
           sendCommand(targetBot, { action: 'setAutoRespect', enabled });

           await sendMessage(chatId, `✅ Авто-выдача респектов для твинка *${targetBot}* ${enabled ? 'ВКЛ' : 'ВЫКЛ'}.`);
        }
        else if (cmd === '/meowon' || cmd === '/meowoff') {
          const userBots = (readJSON(APPROVED_FILE)[chatId] || []);
          if (userBots.length === 0) {
            await sendMessage(chatId, '❌ У тебя нет привязанных твинков.');
            continue;
          }
          const targetArg = parts[1];
          if (!targetArg) {
            await sendMessage(chatId, `❌ Укажи твинка: \`${cmd} <алиас или ник>\`\nДоступные: ${userBots.join(', ')}`);
            continue;
          }

          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден.`);
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

           const enabled = cmd === '/meowon';
           sendCommand(targetBot, { action: 'setMeow', enabled });

           await sendMessage(chatId, `✅ Режим "мяу" для твинка *${targetBot}* ${enabled ? 'ВКЛ' : 'ВЫКЛ'}.`);


        }
        else if (cmd === '/meowcd') {
          const userBots = (readJSON(APPROVED_FILE)[chatId] || []);
          if (userBots.length === 0) {
            await sendMessage(chatId, '❌ У тебя нет привязанных твинков.');
            continue;
          }
          const targetArg = parts[1];
          const timeArg = parts[2];
          if (!targetArg || !timeArg) {
            await sendMessage(chatId, '❌ Использование: `/meowcd <алиас или ник> <время>` (например, `/meowcd bot1 2` или `/meowcd bot1 30s`)');
            continue;
          }

          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден.`);
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

          const seconds = /[smh]$/i.test(timeArg) ? parseDuration(timeArg) : parseInt(timeArg, 10) * 60;
          if (isNaN(seconds) || seconds <= 0) {
            await sendMessage(chatId, '❌ Неверный формат времени. Используйте минуты (например, `2`) или с суффиксом (`30s`, `2m`, `1h`).');
            continue;
          }

          const cooldownMs = seconds * 1000;
          sendCommand(targetBot, { action: 'setMeow', cooldownMs });

          await sendMessage(chatId, `✅ Кулдаун "мяу" для твинка *${targetBot}* установлен на ${timeArg} (${seconds} сек).`);
        }
        else if (cmd === '/mainstreamon' || cmd === '/mainstreamoff') {
          const enabled = cmd === '/mainstreamon';
          const streaming = readJSON('main_chat_streaming');
          streaming[chatId] = enabled;
          writeJSON('main_chat_streaming', streaming);
          await sendMessage(chatId, `✅ Трансляция чата мейна ${enabled ? 'ВКЛ' : 'ВЫКЛ'}.`);
        }
        else if (cmd === '/mainstreamallon' || cmd === '/mainstreamalloff') {
          const enabled = cmd === '/mainstreamallon';
          const streamAll = readJSON('main_chat_stream_all');
          streamAll[chatId] = enabled;
          writeJSON('main_chat_stream_all', streamAll);
          await sendMessage(chatId, enabled
            ? '✅ Дублирование ВСЕГО чата мейна ВКЛ.'
            : '✅ Дублирование ВСЕГО чата мейна ВЫКЛ.');
        }
        else if (cmd === '/gentoken') {
          if (!isAdmin(chatId)) { await sendMessage(chatId, '❌ Нет прав.'); continue; }
          const botNick = parts[1] ? parts[1].toLowerCase() : null;
          if (!botNick) { await sendMessage(chatId, '❌ Использование: /gentoken <ник>'); continue; }
          
          const token = crypto.randomBytes(32).toString('hex');
          const tokens = get('bot_tokens', {});
          tokens[botNick] = token;
          set('bot_tokens', tokens);
          await sendMessage(chatId, `🔑 Токен для *${botNick}*: \`${token}\``);
        }
        else if (cmd === '/lock' || cmd === '/adminlock') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ У вас нет прав администратора.');
            continue;
          }
          writeJSON(LOCK_FILE, { locked: true });
          await sendMessage(chatId, '🔒 Регистрация новых твинков заблокирована для пользователей.');
        }
        else if (cmd === '/unlock' || cmd === '/adminunlock') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ У вас нет прав администратора.');
            continue;
          }
          writeJSON(LOCK_FILE, { locked: false });
          await sendMessage(chatId, '🔓 Регистрация новых твинков разблокирована.');
        }
        else if (cmd === '/usage') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ У вас нет прав администратора.');
            continue;
          }
          await sendMessage(chatId, formatUsageReport());
        }
        else if (cmd === '/adminusers' || cmd === '/users') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ У вас нет прав администратора.');
            continue;
          }
          const approved = readJSON(APPROVED_FILE);
          const mainsApproved = readJSON(MAINS_APPROVED_FILE);
          const twinEntries = Object.entries(approved);
          const mainEntries = Object.entries(mainsApproved);
          if (twinEntries.length === 0 && mainEntries.length === 0) {
            await sendMessage(chatId, '📭 Нет зарегистрированных пользователей с привязанными твинками или мейнами.');
          } else {
            let msg = `👑 *Админ-панель: Список пользователей*\n\n`;
            if (twinEntries.length > 0) {
              msg += `*Твинки:*\n`;
              twinEntries.forEach(([uid, bots]) => {
                msg += `• Чат ID: \`${uid}\`\n  Твинки: ${bots.join(', ')}\n\n`;
              });
            }
            if (mainEntries.length > 0) {
              msg += `*Мейны:*\n`;
              mainEntries.forEach(([uid, bots]) => {
                msg += `• Чат ID: \`${uid}\`\n  Мейны: ${bots.join(', ')}\n\n`;
              });
            }
            await sendMessage(chatId, msg);
          }
        }
        else if (cmd === '/testserver' || cmd === '/movetest') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ У вас нет прав администратора.');
            continue;
          }
          const host = process.env.TEST_SERVER_HOST;
          const port = process.env.TEST_SERVER_PORT;
          if (!host || !port) {
            await sendMessage(chatId, '❌ TEST_SERVER_HOST или TEST_SERVER_PORT не заданы в .env.');
            continue;
          }

          const approved = readJSON(APPROVED_FILE);
          let allBots = [];
          for (const bots of Object.values(approved)) {
            allBots.push(...bots);
          }

          if (allBots.length === 0) {
            await sendMessage(chatId, '📭 Нет активных привязанных ботов для переключения.');
            continue;
          }

          allBots.forEach(botName => {
            sendCommand(botName, { action: 'switchServer', host, port });
          });

          await sendMessage(chatId, `🚀 Команда переключения на тестовый сервер (${host}:${port}) отправлена для всех ботов!`);
        }
        else if (cmd === '/mainserver' || cmd === '/prodserver') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ У вас нет прав администратора.');
            continue;
          }
          const host = process.env.MAIN_SERVER_HOST || '5.83.140.251';
          const port = process.env.MAIN_SERVER_PORT || 25809;

          const approved = readJSON(APPROVED_FILE);
          let allBots = [];
          for (const bots of Object.values(approved)) {
            allBots.push(...bots);
          }

          if (allBots.length === 0) {
            await sendMessage(chatId, '📭 Нет активных привязанных ботов для переключения.');
            continue;
          }

          allBots.forEach(botName => {
            sendCommand(botName, { action: 'switchServer', host, port });
          });

          await sendMessage(chatId, `🚀 Команда переключения на основной сервер (${host}:${port}) отправлена для всех ботов!`);
        }

        else if (cmd === '/voice') {
          if (!isAdmin(chatId)) {
            await sendMessage(chatId, '❌ Нет прав.');
            continue;
          }
          const instance = parts[1];
          if (instance !== '1' && instance !== '2') {
            await sendMessage(chatId, '❌ Использование: /voice <1|2> <on|off|reconnect|channel|status>');
            continue;
          }
          const settings = get('discord_voice_' + instance, {});
          const action = parts[2] ? parts[2].toLowerCase() : '';

          if (action === 'on') {
            settings.enabled = true;
            set('discord_voice_' + instance, settings);
            await sendMessage(chatId, `✅ Discord-бот ${instance}: войс ВКЛ`);
          } else if (action === 'off') {
            settings.enabled = false;
            set('discord_voice_' + instance, settings);
            await sendMessage(chatId, `✅ Discord-бот ${instance}: войс ВЫКЛ`);
          } else if (action === 'reconnect') {
            const val = parts[3] ? parts[3].toLowerCase() : '';
            if (val !== 'on' && val !== 'off') {
              await sendMessage(chatId, '❌ Использование: /voice <1|2> reconnect <on|off>');
              continue;
            }
            settings.reconnect = (val === 'on');
            set('discord_voice_' + instance, settings);
            await sendMessage(chatId, `✅ Discord-бот ${instance}: автореконнект ${settings.reconnect ? 'ВКЛ' : 'ВЫКЛ'}`);
          } else if (action === 'channel') {
            const channelId = parts[3];
            if (!channelId || !/^\d{15,20}$/.test(channelId)) {
              await sendMessage(chatId, '❌ ID канала должен быть числом (15-20 цифр).');
              continue;
            }
            settings.channel_id = channelId;
            set('discord_voice_' + instance, settings);
            await sendMessage(chatId, `✅ Discord-бот ${instance}: канал ${channelId}`);
          } else if (action === 'status') {
            const statusMsg = `📋 *Discord-бот ${instance}:*\nСтатус: ${settings.enabled === false ? '🔴 Выключен' : '🟢 Включен'}\nАвтореконнект: ${settings.reconnect === false ? '❌ Выкл' : '✅ Вкл'}\nКанал: ${settings.channel_id || 'не задан'}`;
            await sendMessage(chatId, statusMsg);
            continue;
          } else {
            await sendMessage(chatId, '❌ Использование: /voice <1|2> <on|off|reconnect|channel|status>');
            continue;
          }
        }
        else if (cmd === '/addmain') {
          if (isRegistrationLocked() && !isAdmin(chatId)) {
            await sendMessage(chatId, '❌ Регистрация новых ботов временно заблокирована администратором.');
            continue;
          }

          const username = parts[1];
          if (!username) {
            await sendMessage(chatId, '❌ Укажи ник мейн-бота: `/addmain ИмяБота`');
            continue;
          }

          const mainsApproved = readJSON(MAINS_APPROVED_FILE);
          const approved = readJSON(APPROVED_FILE);

          let alreadyOwnedBy = null;
          for (const [ownerChatId, bots] of Object.entries(mainsApproved)) {
            if (bots.some(b => b.toLowerCase() === username.toLowerCase())) {
              alreadyOwnedBy = ownerChatId;
              break;
            }
          }
          if (!alreadyOwnedBy) {
            for (const [ownerChatId, bots] of Object.entries(approved)) {
              if (bots.some(b => b.toLowerCase() === username.toLowerCase())) {
                alreadyOwnedBy = ownerChatId;
                break;
              }
            }
          }

          if (alreadyOwnedBy && alreadyOwnedBy !== chatId.toString()) {
            await sendMessage(chatId, `❌ Этот мейн-аккаунт уже привязан к другому Telegram аккаунту.`);
            continue;
          }

          const userMains = mainsApproved[chatId] || [];
          const alreadyLinked = userMains.some(b => b.toLowerCase() === username.toLowerCase());
          if (!alreadyLinked && userMains.length >= 1) {
            await sendMessage(chatId, '❌ Достигнут лимит: можно привязать максимум 1 мейн-аккаунт.');
            continue;
          }

          if (!alreadyLinked) {
            if (!mainsApproved[chatId]) mainsApproved[chatId] = [];
            mainsApproved[chatId].push(username);
            writeJSON(MAINS_APPROVED_FILE, mainsApproved);
            const token = ensureToken(chatId);
            await sendMessage(chatId, `✅ Мейн-бот <b>${escapeHtml(username)}</b> успешно привязан!\n\n🔑 Твой токен для .env: <tg-spoiler>${token}</tg-spoiler>`, 'HTML');
          } else {
            await sendMessage(chatId, `ℹ️ Мейн-бот <b>${escapeHtml(username)}</b> уже привязан к твоему аккаунту.`, 'HTML');
          }
        }
        else if (cmd === '/delmain') {
          const username = parts[1];
          if (!username) {
            await sendMessage(chatId, '❌ Укажи ник мейн-бота для отвязки: `/delmain ИмяБота`');
            continue;
          }
          const mainsApproved = readJSON(MAINS_APPROVED_FILE);
          if (mainsApproved[chatId]) {
            const index = mainsApproved[chatId].findIndex(b => b.toLowerCase() === username.toLowerCase());
            if (index !== -1) {
              mainsApproved[chatId].splice(index, 1);
              writeJSON(MAINS_APPROVED_FILE, mainsApproved);

              const mainStreaming = readJSON('main_chat_streaming');
              if (mainStreaming[chatId]) {
                mainStreaming[chatId] = false;
                writeJSON('main_chat_streaming', mainStreaming);
              }

              const aliases = readJSON(ALIASES_FILE);
              if (aliases[chatId]) {
                removeAliasesForBot(aliases, chatId, username);
                writeJSON(ALIASES_FILE, aliases);
              }

              const socket = clients.get(username.toLowerCase());
              if (evictBotSocket(clients, socket, username)) {
                applyBotStatus({ online: false }, { botName: username.toLowerCase() }, { get, set });
              }

              await sendMessage(chatId, `🗑 Мейн-бот <b>${escapeHtml(username)}</b> успешно отвязан.`, 'HTML');
            } else {
              await sendMessage(chatId, `❌ Мейн-бот <b>${escapeHtml(username)}</b> не найден в твоем списке.`, 'HTML');
            }
          } else {
            await sendMessage(chatId, `❌ У тебя нет привязанных мейн-ботов.`);
          }
        }
        else if (cmd === '/addtwin' || cmd === '/link') {
          if (isRegistrationLocked() && !isAdmin(chatId)) {
            await sendMessage(chatId, '❌ Регистрация новых твинков временно заблокирована администратором.');
            continue;
          }

          const username = parts[1];
          if (!username) {
            await sendMessage(chatId, '❌ Укажи ник твинка: `/addtwin ИмяБота`');
            continue;
          }

          const approved = readJSON(APPROVED_FILE);
          const mainsApproved = readJSON(MAINS_APPROVED_FILE);

          let alreadyOwnedBy = null;
          for (const [ownerChatId, bots] of Object.entries(approved)) {
            if (bots.some(b => b.toLowerCase() === username.toLowerCase())) {
              alreadyOwnedBy = ownerChatId;
              break;
            }
          }
          if (!alreadyOwnedBy) {
            for (const [ownerChatId, bots] of Object.entries(mainsApproved)) {
              if (bots.some(b => b.toLowerCase() === username.toLowerCase())) {
                alreadyOwnedBy = ownerChatId;
                break;
              }
            }
          }

          if (alreadyOwnedBy && alreadyOwnedBy !== chatId.toString()) {
            await sendMessage(chatId, `❌ Этот твинк уже привязан к другому Telegram аккаунту.`);
            continue;
          }

          const userBots = approved[chatId] || [];
          const alreadyLinked = userBots.some(b => b.toLowerCase() === username.toLowerCase());
          if (!alreadyLinked && userBots.length >= 2) {
            await sendMessage(chatId, '❌ Достигнут лимит: можно привязать максимум 2 твинка. Используй `/deltwin <ник>`.');
            continue;
          }

          if (!alreadyLinked) {
            if (!approved[chatId]) approved[chatId] = [];
            approved[chatId].push(username);
            writeJSON(APPROVED_FILE, approved);
            const token = ensureToken(chatId);
            await sendMessage(chatId, `✅ Твинк <b>${escapeHtml(username)}</b> успешно привязан!\n\n🔑 Твой токен для .env: <tg-spoiler>${token}</tg-spoiler>`, 'HTML');
          } else {
            await sendMessage(chatId, `ℹ️ Твинк <b>${escapeHtml(username)}</b> уже привязан к твоему аккаунту.`, 'HTML');
          }
        }
        else if (cmd === '/deltwin' || cmd === '/removetwin') {
          const username = parts[1];
          if (!username) {
            await sendMessage(chatId, '❌ Укажи ник твинка для отвязки: `/deltwin ИмяБота`');
            continue;
          }
          const approved = readJSON(APPROVED_FILE);
          if (approved[chatId]) {
            const index = approved[chatId].findIndex(b => b.toLowerCase() === username.toLowerCase());
            if (index !== -1) {
              approved[chatId].splice(index, 1);
              writeJSON(APPROVED_FILE, approved);

              const twinStream = readJSON('chat_streaming');
              if (twinStream[chatId]) {
                const streamKey = Object.keys(twinStream[chatId]).find(k => k.toLowerCase() === username.toLowerCase());
                if (streamKey) {
                  delete twinStream[chatId][streamKey];
                  writeJSON('chat_streaming', twinStream);
                }
              }
              
              const aliases = readJSON(ALIASES_FILE);
              if (aliases[chatId]) {
                for (const [alias, realName] of Object.entries(aliases[chatId])) {
                  if (realName.toLowerCase() === username.toLowerCase()) {
                    delete aliases[chatId][alias];
                  }
                }
                writeJSON(ALIASES_FILE, aliases);
              }

              const socket = clients.get(username.toLowerCase());
              if (evictBotSocket(clients, socket, username)) {
                applyBotStatus({ online: false }, { botName: username.toLowerCase() }, { get, set });
              }

              await sendMessage(chatId, `🗑 Твинк <b>${escapeHtml(username)}</b> успешно отвязан.`, 'HTML');
            } else {
              await sendMessage(chatId, `❌ Твинк <b>${escapeHtml(username)}</b> не найден в твоем списке.`, 'HTML');
            }
          } else {
            await sendMessage(chatId, `❌ У тебя нет привязанных твинков.`);
          }
        }
        else if (cmd === '/resettoken') {
          const token = generateToken(chatId);
          await sendMessage(chatId, `🔄 Токен успешно перевыпущен!\n\n🔑 Твой новый токен для .env: <tg-spoiler>${token}</tg-spoiler>\n\n⚠️ Внимание: старый токен аннулирован. Не забудь обновить его во всех подключенных ботах!`, 'HTML');
        }
        else if (cmd === '/alias') {
          const targetArg = parts[1];
          const newAlias = parts[2];
          if (!targetArg || !newAlias) {
            await sendMessage(chatId, '❌ Использование: `/alias <бот1/бот2 или ник> <новый_алиас>`');
            continue;
          }

          const realBot = resolveBot(chatId, targetArg);
          if (!realBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден среди твоих привязанных ботов.`);
            continue;
          }

          const aliases = readJSON(ALIASES_FILE);
          if (!aliases[chatId]) aliases[chatId] = {};
          
          for (const [al, rb] of Object.entries(aliases[chatId])) {
            if (rb.toLowerCase() === realBot.toLowerCase()) {
              delete aliases[chatId][al];
            }
          }

          aliases[chatId][newAlias.toLowerCase()] = realBot;
          writeJSON(ALIASES_FILE, aliases);

          await sendMessage(chatId, `🏷 Алиас \`${newAlias}\` успешно закреплен за твинком *${realBot}*!`);
        }
        else if (cmd === '/unalias') {
          const aliasArg = parts[1];
          if (!aliasArg) {
            await sendMessage(chatId, '❌ Укажи алиас для удаления: `/unalias <алиас>`');
            continue;
          }
          const aliases = readJSON(ALIASES_FILE);
          if (aliases[chatId] && aliases[chatId][aliasArg.toLowerCase()]) {
            delete aliases[chatId][aliasArg.toLowerCase()];
            writeJSON(ALIASES_FILE, aliases);
            await sendMessage(chatId, `🗑 Алиас \`${aliasArg}\` удален.`);
          } else {
            await sendMessage(chatId, `❌ Алиас \`${aliasArg}\` не найден.`);
          }
        }
        else if (cmd === '/starttwin' || cmd === '/on') {
          const targetArg = parts[1];
          if (!targetArg) {
            await sendMessage(chatId, '❌ Укажи твинка: `/starttwin <алиас или ник>`');
            continue;
          }
          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден среди твоих привязанных ботов.`);
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

          console.log(`[Bridge Debug] Попытка отправить команду боту ${targetBot.toLowerCase()}. Активные сокеты:`, Array.from(clients.keys()));
          if (sendCommand(targetBot, { action: 'start' })) {
            await sendMessage(chatId, `🟢 Команда запуска отправлена твинку *${targetBot}* через WebSocket.`);
          } else {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
          }
        }
        else if (cmd === '/stoptwin' || cmd === '/off') {
          const targetArg = parts[1];
          if (!targetArg) {
            await sendMessage(chatId, '❌ Укажи твинка: `/stoptwin <алиас или ник>`');
            continue;
          }
          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден.`);
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

          console.log(`[Bridge Debug] Попытка отправить команду боту ${targetBot.toLowerCase()}. Активные сокеты:`, Array.from(clients.keys()));
          if (sendCommand(targetBot, { action: 'stoptwin' })) {
            await sendMessage(chatId, `🔴 Команда остановки отправлена твинку *${targetBot}* через WebSocket.`);
          } else {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
          }
        }
        else if (cmd === '/dropall') {
          const targetArg = parts[1];
          if (!targetArg) {
            await sendMessage(chatId, '❌ Укажи твинка: `/dropall <алиас или ник>`');
            continue;
          }
          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, `❌ Твинк '${targetArg}' не найден.`);
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

          if (sendCommand(targetBot, { action: 'dropAll', chatId })) {
            await sendMessage(chatId, `🧹 Команда выброса инвентаря отправлена твинку *${targetBot}*.`);
          } else {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
          }
        }
        else if (cmd === '/startmain' || cmd === '/mainon' || cmd === '/stopmain' || cmd === '/mainoff') {
          const starting = cmd === '/startmain' || cmd === '/mainon';
          const target = resolveMainTarget(readJSON(MAINS_APPROVED_FILE), parts[1], chatId, isAdmin(chatId));
          if (target.error === 'no_main') {
            // ponytail: админ без аргумента по-прежнему управляет системным twins-main
            if (isAdmin(chatId) && !parts[1]) {
              const cmdStr = (process.env.USER_SYSTEMD === 'true' ? 'systemctl --user ' : 'sudo systemctl ')
                + (starting ? 'start' : 'stop') + ' twins-main';
              require('child_process').exec(cmdStr, (err) => {
                sendMessage(chatId, err
                  ? `❌ Ошибка ${starting ? 'запуска' : 'остановки'} мейн-бота: ${err.message}`
                  : `${starting ? '🟢' : '🔴'} Мейн-бот ${starting ? 'запущен' : 'остановлен'}.`);
              });
            } else {
              await sendMessage(chatId, '❌ У тебя нет привязанного мейна. Используй `/addmain <ник>`.');
            }
            continue;
          }
          if (target.error === 'forbidden') {
            await sendMessage(chatId, '❌ Нет прав на управление этим мейном.');
            continue;
          }
          if (target.error === 'not_found') {
            await sendMessage(chatId, '❌ Такой мейн не привязан.');
            continue;
          }
          const targetBot = target.botName;
          if (clients.has(targetBot.toLowerCase())) {
            sendCommand(targetBot, { action: starting ? 'start' : 'stoptwin' });
            await sendMessage(chatId, `${starting ? '🟢' : '🔴'} Команда ${starting ? 'запуска' : 'остановки'} отправлена мейн-боту ${targetBot} через WebSocket.`);
          } else if (isAdmin(chatId)) {
            const cmdStr = (process.env.USER_SYSTEMD === 'true' ? 'systemctl --user ' : 'sudo systemctl ')
              + (starting ? 'start' : 'stop') + ' twins-main';
            require('child_process').exec(cmdStr, (err) => {
              sendMessage(chatId, err
                ? `❌ Ошибка ${starting ? 'запуска' : 'остановки'} мейн-бота: ${err.message}`
                : `${starting ? '🟢' : '🔴'} Мейн-бот ${starting ? 'запущен' : 'остановлен'}.`);
            });
          } else {
            await sendMessage(chatId, `❌ Мейн-бот ${targetBot} не подключён к хабу. Запусти его локально через run_main.bat.`);
          }
        }
        else if (cmd === '/status' || cmd === '/list') {
          const approved = readJSON(APPROVED_FILE);
          const userBots = approved[chatId] || [];
          const mainsApproved = readJSON(MAINS_APPROVED_FILE);
          const userMains = mainsApproved[chatId] || [];

          if (userBots.length === 0 && userMains.length === 0) {
            await sendMessage(chatId, '📭 У тебя нет привязанных ботов или твинков. Используй `/addtwin <ник>` или `/addmain <ник>`.');
          } else {
            const statuses = readJSON(STATUS_FILE);
            const streaming = readJSON(STREAMING_FILE);
            const aliases = readJSON(ALIASES_FILE)[chatId] || {};
            
            let msg = '';
            if (userMains.length > 0) {
              const mainName = userMains[0];
              const st = statuses[mainName.toLowerCase()];
              const alias = 'main';
              const onlineStr = (st && st.online) ? `🟢 Онлайн (в сети ${st.onlineSince ? formatUptime(Date.now() - st.onlineSince) : 'недавно'})` : `🔴 Офлайн`;
              msg += `👑 <b>Мейн:</b> <b>${escapeHtml(userMains[0])}</b> (системный: <code>${escapeHtml(alias)}</code>)\n   Статус: ${onlineStr}\n\n`;
            }

            if (userBots.length > 0) {
              msg += `📋 <b>Твои привязанные твинки (${userBots.length}/2):</b>\n\n`;
              userBots.forEach((botName, index) => {
                const st = statuses[botName.toLowerCase()];
                const alias = `bot${index + 1}`;
                
                const customAliases = Object.entries(aliases)
                  .filter(([al, rb]) => rb.toLowerCase() === botName.toLowerCase())
                  .map(([al]) => al);

                const onlineStr = (st && st.online) ? `🟢 Онлайн (в сети ${st.onlineSince ? formatUptime(Date.now() - st.onlineSince) : 'недавно'})` : `🔴 Офлайн`;
                
                msg += `• <b>${escapeHtml(botName)}</b> (системный: <code>${escapeHtml(alias)}</code>`;
                if (customAliases.length > 0) {
                  msg += `, алиасы: <code>${escapeHtml(customAliases.join(', '))}</code>`;
                }
                msg += `)\n   Статус: ${onlineStr}\n\n`;
              });
            }
            await sendMessage(chatId, msg, 'HTML');
          }
        }
        else if (cmd === '/chat') {
          const targetArg = parts[1];
          const messageText = parts.slice(2).join(' ');
          if (!targetArg || !messageText) {
            await sendMessage(chatId, '❌ Использование: `/chat <алиас или ник> <текст>`');
            continue;
          }

          const targetBot = resolveBot(chatId, targetArg);
          if (!targetBot) {
            await sendMessage(chatId, '❌ Твинк \'' + targetArg + '\' не найден среди твоих привязанных ботов.');
            continue;
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

           if (sendCommand(targetBot, { action: 'chat', text: messageText })) {
             await sendMessage(chatId, `✅ Сообщение отправлено боту *${targetBot}*.`);
           } else {
             await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
           }
       }

        else if (cmd === '/spamlist') {
          const targetBot = resolveBot(chatId, parts[1]);
          if (!targetBot) { await sendMessage(chatId, '❌ Неизвестный бот. /spamlist <алиас>'); continue; }
          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }
          sendCommand(targetBot, { action: 'getSpamList', chatId });
        }
        else if (cmd === '/addspam') {
          const targetBot = resolveBot(chatId, parts[1]);
          const delay = parseDuration(parts[2]);
          const msg = parts.slice(3).join(' ').trim();
          
          if (!targetBot || isNaN(delay) || delay <= 0 || !msg) {
            await sendMessage(chatId, '❌ Использование: /addspam <алиас> <время> <текст> (время: 30, 30s, 5m, 1h)');
            continue;
          }
          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }
          sendCommand(targetBot, { action: 'addSpam', delay, msg, chatId });
          await sendMessage(chatId, `✅ Спам добавлен для *${targetBot}*: "${msg}" (каждые ${delay} с)`);
        }
    else if (cmd === '/delspam') {
      const targetBot = resolveBot(chatId, parts[1]);
      const taskNum = parseInt(parts[2], 10);
      if (!targetBot || isNaN(taskNum) || taskNum <= 0) {
        await sendMessage(chatId, '❌ Использование: /delspam <алиас> <номер> (номер из /spamlist)');
        continue;
      }
      if (!clients.has(targetBot.toLowerCase())) {
        await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
        continue;
      }
      sendCommand(targetBot, { action: 'delSpam', index: taskNum, chatId });
      await sendMessage(chatId, `🗑 Команда удаления спам-задачи #${taskNum} отправлена боту *${targetBot}*`);
    }
    else if (cmd === '/stopspam') {
      const approved = readJSON(APPROVED_FILE);
      const mainsApproved = readJSON(MAINS_APPROVED_FILE);
      const userBots = [...(approved[chatId] || []), ...(mainsApproved[chatId] || [])];
      let sent = 0;
      for (const botName of userBots) {
        if (clients.has(botName.toLowerCase())) {
          sendCommand(botName, { action: 'stopSpam', chatId });
          sent++;
        }
      }
      await sendMessage(chatId, sent > 0 ? `✅ Спам остановлен для ${sent} ботов.` : '❌ Нет активных ботов для остановки спама.');
    }
    else if (cmd === '/autoclickon' || cmd === '/autoclickoff') {
      const targetBot = resolveBot(chatId, parts[1]);
      if (!targetBot) {
        await sendMessage(chatId, `❌ Укажи твинка: \`${cmd} <алиас или ник>\``);
        continue;
      }
      if (!clients.has(targetBot.toLowerCase())) {
        await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
        continue;
      }
      const enabled = cmd === '/autoclickon';
      sendCommand(targetBot, { action: 'setAutoClick', enabled });
      await sendMessage(chatId, `✅ Автокликер ${enabled ? 'включен' : 'выключен'} для *${targetBot}*`);
    }
    else if (cmd === '/setswing') {
      const targetBot = resolveBot(chatId, parts[1]);
      if (!parts[1]) {
        await sendMessage(chatId, '❌ Укажи твинка: /setswing <алиас или ник>');
        continue;
      }
      if (!targetBot) {
        await sendMessage(chatId, `❌ Твинк '${parts[1]}' не найден.`);
        continue;
      }
      if (!clients.has(targetBot.toLowerCase())) {
        await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
        continue;
      }
      let manualCooldownMs = null;
      if (parts[2] && parts[2].toLowerCase() !== 'auto' && parts[2] !== '0') {
        const ms = parseInt(parts[2], 10);
        if (isNaN(ms) || ms <= 0) {
          await sendMessage(chatId, '❌ Укажи интервал в мс (число > 0) или auto');
          continue;
        }
        manualCooldownMs = ms;
      }
      sendCommand(targetBot, { action: 'setSwing', manualCooldownMs });
      if (manualCooldownMs === null) {
        await sendMessage(chatId, `✅ Тайминг удара для *${targetBot}*: авто (по оружию)`);
      } else {
        await sendMessage(chatId, `✅ Тайминг удара для *${targetBot}*: ${manualCooldownMs} мс (вручную)`);
      }
    }
    else if (cmd === '/pos') {
      const targetBot = resolveBot(chatId, parts[1]);
      if (!parts[1]) {
        await sendMessage(chatId, '❌ Укажи твинка: /pos <алиас или ник>');
        continue;
      }
      if (!targetBot) {
        await sendMessage(chatId, `❌ Твинк '${parts[1]}' не найден.`);
        continue;
      }
      if (!clients.has(targetBot.toLowerCase())) {
        await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
        continue;
      }
      sendCommand(targetBot, { action: 'pos', chatId: chatId });
      await sendMessage(chatId, `✅ Запрашиваю координаты *${targetBot}*...`);
    }
    else if (cmd === '/players' || cmd === '/tab') {
          let targetBot;
          if (parts[1]) {
            targetBot = resolveBot(chatId, parts[1]);
            if (!targetBot) {
              await sendMessage(chatId, `❌ Твинк '${parts[1]}' не найден.`);
              continue;
            }
          } else {
            const approved = readJSON(APPROVED_FILE);
            const mainsApproved = readJSON(MAINS_APPROVED_FILE);
            const userBots = [...(approved[chatId] || []), ...(mainsApproved[chatId] || [])];
            if (userBots.length === 0) {
              await sendMessage(chatId, `❌ У тебя нет привязанных твинков.`);
              continue;
            }
            const connectedBots = userBots.filter(b => clients.has(b.toLowerCase()));
            if (connectedBots.length > 0) {
              targetBot = connectedBots[0];
            } else {
              const statuses = readJSON(STATUS_FILE);
              const onlineBots = userBots.filter(b => statuses[b.toLowerCase()] && statuses[b.toLowerCase()].online);
              if (onlineBots.length > 0) {
                // ponytail: sort by onlineSince to find highest uptime
                onlineBots.sort((a, b) => (statuses[a.toLowerCase()].onlineSince || 0) - (statuses[b.toLowerCase()].onlineSince || 0));
                targetBot = onlineBots[0];
              } else {
                targetBot = resolveBot(chatId, 'bot1') || userBots[0];
              }
            }
          }

          if (!clients.has(targetBot.toLowerCase())) {
            await sendMessage(chatId, `❌ Бот *${targetBot}* офлайн.`);
            continue;
          }

          sendCommand(targetBot, { action: 'players', chatId: chatId });

          await sendMessage(chatId, `🔍 Запрос списка игроков отправлен для *${targetBot}*... Ожидайте ответ.`);
        }
        else if (cmd === '/watchadd' || cmd === '/watchdel' || cmd === '/watchlist' || cmd === '/watchnow' || cmd === '/watchstats') {
            const watch = get(WATCH_KEY, {});
            const list = Array.isArray(watch[chatId]) ? watch[chatId] : [];
            if (cmd === '/watchlist') {
              await sendMessage(chatId, list.length ? `👀 Список (${list.length}): ${list.join(', ')}` : '👀 Список пуст.');
              continue;
            }
            if (cmd === '/watchnow') {
              if (watchBusy.has(String(chatId))) {
                await sendMessage(chatId, '⏳ Отчёт уже собирается.');
                continue;
              }
              await sendMessage(chatId, `⏳ Собираю отчёт по ${list.length} игрокам...`);
              runDailyWatchReport([String(chatId)]).catch(e => console.error('[Watch] Ошибка ручного отчёта:', e.message));
              continue;
            }
            if (cmd === '/watchstats') {
              await sendMessage(chatId, formatPlaytimeReport(chatId), 'Markdown');
              continue;
            }
            const nicks = parseWatchNicks(parts.slice(1));
            if (!nicks.length) {
              await sendMessage(chatId, '❌ Укажи ник(и), например: /watchadd Nick1 Nick2');
              continue;
            }
            let next = [...list];
            let changed = 0;
            if (cmd === '/watchadd') {
              for (const nick of nicks) {
                if (!next.some(n => n.toLowerCase() === nick.toLowerCase())) {
                  next.push(nick);
                  changed++;
                }
              }
            } else {
              const doomed = new Set(nicks.map(n => n.toLowerCase()));
              next = list.filter(n => !doomed.has(n.toLowerCase()));
              changed = list.length - next.length;
            }
            set(WATCH_KEY, { ...watch, [chatId]: next });
            await sendMessage(chatId, `${cmd === '/watchadd' ? '✅ Добавлено' : '✅ Удалено'}: ${changed}. В списке ${next.length}.`);
          }
        else if (cmd === '/mainwatchdog') {
          const watchdog = get(MAIN_WATCHDOG_KEY, {});
          const chatWatchdog = watchdog[chatId] || { enabled: false, timeoutMin: 30 };
          
          if (!parts[1] || parts[1] === 'status') {
            const status = chatWatchdog.enabled ? '🟢 ВКЛ' : '🔴 ВЫКЛ';
            await sendMessage(chatId, `🛡 Main Watchdog\nСтатус: ${status}\nТаймаут: ${chatWatchdog.timeoutMin} мин\n\nИспользование:\n/mainwatchdog on — включить\n/mainwatchdog off — выключить\n/mainwatchdog <мин> — задать таймаут (1-60)\n/mainwatchdog status — показать статус`);
          } else if (parts[1] === 'on') {
            chatWatchdog.enabled = true;
            set(MAIN_WATCHDOG_KEY, { ...watchdog, [chatId]: chatWatchdog });
            await sendMessage(chatId, '✅ Main Watchdog включен. Твинк будет следить за мейном и перезапускать его при отсутствии.');
          } else if (parts[1] === 'off') {
            chatWatchdog.enabled = false;
            set(MAIN_WATCHDOG_KEY, { ...watchdog, [chatId]: chatWatchdog });
            await sendMessage(chatId, '✅ Main Watchdog выключен.');
          } else if (!isNaN(parseInt(parts[1]))) {
            const timeoutMin = Math.max(1, Math.min(60, parseInt(parts[1])));
            chatWatchdog.timeoutMin = timeoutMin;
            set(MAIN_WATCHDOG_KEY, { ...watchdog, [chatId]: chatWatchdog });
            await sendMessage(chatId, `✅ Таймаут watchdog установлен: ${timeoutMin} мин.`);
          } else {
            await sendMessage(chatId, '❌ Неизвестная команда. Используй: on, off, <мин>, status');
          }
        }
      }
    }
  } catch (e) {
    console.error('[Telegram Polling Error]:', e.message);
  }
  setTimeout(poll, 1000);
}

console.log('[Bridge Debug] Вызываю функцию poll()...');
startWatchScheduler();
startPlaytimeScheduler();
poll();
console.log('[Bridge Debug] Конец файла достигнут.');
