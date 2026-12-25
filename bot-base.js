const mineflayer = require('mineflayer');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');
const { get, set } = require('./db.js');
const { loadFeatureState, saveFeatureState, sanitizeSpamTasks, formatSpamList } = require('./feature-state.js');
const { MAX_POLL_GAP_MS } = require('./playtime.js');
const { parseOnlineReply } = require('./player-online.js');
const { isPremiumEnabled, profilesFolderFor, msaCodeMessage } = require('./premium-auth.js');
const { microsoftAuthWrapper } = require('./microsoft-auth-wrapper.js');

function notifyPremiumCode(data) {
  const token = process.env.TG_BOT_TOKEN;
  const chatId = process.env.ADMIN_TG_ID;
  if (!token || !chatId) {
    console.warn('[Premium] TG_BOT_TOKEN или ADMIN_TG_ID не заданы — код только в консоли');
    return;
  }
  const text = msaCodeMessage(data, process.env.USERNAME);
  fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text })
  }).catch(e => console.error('[Premium] Не удалось отправить код в Telegram:', e.message));
}

// ponytail: автокликер
function getAttackSpeed(bot) {
  try {
    if (!bot.heldItem) return 1.6;
    const item = bot.heldItem;
    
    // Path (a): Modern NBT (1.21.x components)
    const mods = item.nbt?.value?.components?.value?.['minecraft:attribute_modifiers']?.value?.modifiers?.value;
    if (Array.isArray(mods)) {
      for (const mod of mods) {
        const an = mod.value?.attribute_name?.value;
        if (typeof an === 'string' && an.toLowerCase().replace(/[_-]/g, '').includes('attackspeed')) {
          const amt = parseFloat(mod.value?.amount?.value);
          if (!isNaN(amt)) return amt;
        }
      }
    }
    // Path (b): Old NBT (attributeModifiers list)
    const oldMods = item.nbt?.value?.attributeModifiers?.value;
    if (Array.isArray(oldMods)) {
      for (const mod of oldMods) {
        const an = mod.value?.AttributeName?.value;
        if (typeof an === 'string' && an.toLowerCase().replace(/[_-]/g, '').includes('attackspeed')) {
          const amt = parseFloat(mod.value?.Amount?.value);
          if (!isNaN(amt)) return amt;
        }
      }
    }
    // Path (c): Attributes
    if (item.attributes) {
      const speed = item.attributes['minecraft:generic.attack_speed'];
      if (speed !== undefined) return parseFloat(speed);
    }
  } catch (e) {
  }
  return 1.6;
}
const { getTwinks, getMainAccount, RESPECT_COOLDOWN, parseCooldown, sendResourcePackAck, dropAll, formatDropResult, getTraffic, shouldSend } = require('./utils.js');
const { shouldScheduleReconnect } = require('./hub-util.js');

const PROTOCOL_DESYNC_RE = /array size is abnormally large|Parse error|Invalid tag|Unsupported protocol version/i;
function isProtocolDesyncError(err) {
  const message = err && err.message ? err.message : String(err);
  return PROTOCOL_DESYNC_RE.test(message);
}

// ponytail: minecraft-data<=3.120.0 omits the leading varint entity type in SlotComponent.bees
// (protocol >=773). Bee NBT is read one byte off and protodef's 0xffffff guard throws
// "array size is abnormally large: 168493065" (0x0A0B0009 = TAG_Compound/TAG_Int_Array/"WorldUUID").
// Upgrade path: delete this patch once minecraft-data ships the varint.
function patchBeeSlotComponent() {
  const data = require('minecraft-data')('26.1');
  const slot = data && data.protocol && data.protocol.types && data.protocol.types.SlotComponent;
  if (!slot) return false;
  let patched = false;
  const visit = node => {
    if (!node || typeof node !== 'object' || patched) return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.name === 'bees' && Array.isArray(node.type) && node.type[1] && Array.isArray(node.type[1].type)) {
      const fields = node.type[1].type[1];
      if (Array.isArray(fields) && fields[0] && fields[0].name === 'nbtData') {
        fields.unshift({ name: 'type', type: 'varint' });
        patched = true;
        return;
      }
    }
    for (const value of Object.values(node)) visit(value);
  };
  visit(slot);
  return patched;
}
patchBeeSlotComponent();

// ponytail: one bot instance per process (documented), so timer state lives at
// module scope — testable via require('./bot-base') without calling startBot.
let autoClickTimer = null;
let autoClickBot = null;
let reconnectScheduled = false;

// ponytail: общий случайный пул мяу для всех твинов; per-bot пулы — если вдруг станет скучно.
const MEOW_VARIANTS = ['мяу', 'мяяу', 'мур', 'мрр', 'мяу~', 'мя-мяу', 'мур-мур', 'мяу-мур', 'мяуу', 'муррр'];
function pickMeow() {
  return MEOW_VARIANTS[Math.floor(Math.random() * MEOW_VARIANTS.length)];
}

function stopAutoClick() {
  if (autoClickTimer) {
    clearTimeout(autoClickTimer);
    autoClickTimer = null;
    autoClickBot = null;
  }
}

// ponytail: один watchdog на процесс; перезапуск после реконнекта сбрасывает старый таймер
let mainWatchdogTimers = null;

function startMainWatchdog(botInstance, botName, chatId, sendToHub) {
  if (!chatId || typeof sendToHub !== 'function') return;

  if (mainWatchdogTimers) {
    clearTimeout(mainWatchdogTimers.timeout);
    clearInterval(mainWatchdogTimers.interval);
    mainWatchdogTimers = null;
  }

  const watchdogStateKey = `main_watchdog_state_${chatId}`;
  const watchdogConfigKey = 'main_watchdog';

  function getMainNick() {
    const mainsApproved = get('mains_approved', {});
    const mains = mainsApproved[chatId] || [];
    return mains[0] || getMainAccount();
  }

  function checkMainPresence() {
    if (!botInstance || !botInstance.players) return;
    
    const mainNick = getMainNick();
    if (!mainNick) return;
    
    const config = get(watchdogConfigKey, {})[chatId] || { enabled: false, timeoutMin: 30 };
    const now = Date.now();

    if (!config.enabled) {
      const prev = get(watchdogStateKey, null);
      if (prev) set(watchdogStateKey, { accumulatedMs: 0, lastSeenAbsent: false, lastPollMs: now });
      return;
    }
    
    const mainLower = mainNick.toLowerCase();
    const players = botInstance.players || {};
    const isMainOnline = Object.keys(players).some(p => p.toLowerCase() === mainLower);
    
    const prev = get(watchdogStateKey, { accumulatedMs: 0, lastSeenAbsent: false, lastPollMs: now });
    const lastPollMs = prev.lastPollMs || now;
    const delta = Math.min(Math.max(0, now - lastPollMs), MAX_POLL_GAP_MS);
    let accumulatedMs = prev.lastSeenAbsent ? (prev.accumulatedMs || 0) + delta : 0;
    const timeoutMs = config.timeoutMin * 60 * 1000;

    if (isMainOnline) {
      accumulatedMs = 0;
    } else if (accumulatedMs >= timeoutMs) {
      console.log(`[Main Watchdog] Мейн ${mainNick} отсутствует ${config.timeoutMin} мин. Отправляю команду start в хаб.`);
      try { sendToHub({ action: 'start' }); } catch (e) { console.error('[Main Watchdog] Ошибка отправки start:', e.message); }
      accumulatedMs = 0;
    }

    set(watchdogStateKey, {
      accumulatedMs: Math.round(accumulatedMs),
      lastSeenAbsent: !isMainOnline,
      lastPollMs: now
    });
  }

  const initialDelay = 60000 + Math.random() * 120000;
  mainWatchdogTimers = { timeout: null, interval: null };
  mainWatchdogTimers.timeout = setTimeout(() => {
    if (!botInstance) return;
    checkMainPresence();
    const intervalMs = 60000 + Math.random() * 120000;
    mainWatchdogTimers.interval = setInterval(() => {
      if (botInstance) checkMainPresence();
    }, intervalMs);
  }, initialDelay);
}


function formatTabComponent(comp) {
  if (!comp) return '';
  if (typeof comp === 'string') return comp;
  // ponytail: если это Mineflayer ChatMessage или обертка с toString()
  if (typeof comp.toString === 'function') {
    const str = comp.toString();
    if (str && str !== '[object Object]') return str;
  }
  // ponytail: рекурсивно собираем весь текст из NBT/JSON структуры компонентов Minecraft
  let text = '';
  if (comp.text) {
    text += typeof comp.text === 'object' ? (comp.text.value || '') : comp.text;
  }
  if (comp.extra) {
    const extraList = Array.isArray(comp.extra) ? comp.extra : (comp.extra.value ? (comp.extra.value.value || comp.extra.value) : []);
    if (Array.isArray(extraList)) {
      extraList.forEach(child => {
        text += formatTabComponent(child);
      });
    }
  }
  if (!text && comp.value) {
    if (typeof comp.value === 'string') return comp.value;
    if (typeof comp.value === 'object') return formatTabComponent(comp.value);
  }
  return text;
}


function normalizeFooter(text) {
  if (!text) return '';
  // Map Unicode small caps to regular Cyrillic
  const smallCapsMap = {
    '\u1D04': '\u0441',  // ᴄ -> с
    '\u1D07': '\u0435',  // ᴇ -> е
    '\u1D18': '\u0440',  // ᴘ -> р
    '\u0299': '\u0432',  // ʙ -> в
    '\u1D0D': '\u043C',  // ᴍ -> м
    '\u1D0F': '\u043E',  // ᴏ -> о
    '\u1D00': '\u0430',  // ᴀ -> а
    '\u1D05': '\u0434',  // ᴅ -> д
    '\u1D09': '\u0439',  // ᴊ -> й
    '\u1D0B': '\u043A',  // ᴋ -> к
    '\u1D0E': '\u043D',  // ᴎ -> н
    '\u1D10': '\u043E',  // ᴐ -> о
    '\u1D11': '\u0442',  // ᴑ -> т
    '\u1D12': '\u0443',  // ᴒ -> у
    '\u1D13': '\u0432',  // ᴓ -> в
    '\u1D14': '\u0444',  // ᴔ -> ф
    '\u1D15': '\u0445',  // ᴕ -> х
    '\u1D16': '\u0446',  // ᴖ -> ц
    '\u1D17': '\u0447',  // ᴗ -> ч
    '\u1D19': '\u0448',  // ᴘ -> ш
    '\u1D1A': '\u0449',  // ᴙ -> щ
    '\u1D1B': '\u0442',  // ᴛ -> т (was ь)
    '\u1D1C': '\u044C',  // ᴜ -> ь
    '\u1D1D': '\u044D',  // ᴜ -> э
    '\u1D1E': '\u044E',  // ᴝ -> ю
    '\u1D1F': '\u044F',  // ᴞ -> я
    '\u1D20': '\u0432',  // ᴠ -> в
  };
  return text.replace(/[\u1D00-\u1D20\u0299]/g, m => smallCapsMap[m] || m);
}


process.on('uncaughtException', (err) => {
  console.error('[Uncaught Exception]:', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]:', reason);
});

function startBot(envPath, configOverrides, startOptions = {}) {
  console.log('--- [DEBUG] Запуск инициализации startBot ---');
  require('dotenv').config();
  require('dotenv').config({ path: fs.existsSync(envPath) ? envPath : '.env', override: true });
  
  if (!process.env.USERNAME || !process.env.PASSWORD) {
    console.error('--- [DEBUG] ОШИБКА: Не найдены USERNAME или PASSWORD в .env ---');
    return;
  }

  const config = {
    host: process.env.MINECRAFT_HOST || process.env.MAIN_SERVER_HOST || '5.83.140.251',
    port: parseInt(process.env.MINECRAFT_PORT || process.env.MAIN_SERVER_PORT || 25809),
    username: configOverrides.username || process.env.USERNAME,
    version: '26.1', // ponytail: сервер реально отдаёт protocol 775; фиксируем, чтобы не делать status ping до логина
    brand: 'Баребухи',
    viewDistance: 'short',          // ponytail: 8 чанков; числовой 7 в задеплоенном рантайме невалиден
    loadInternalChunks: false,     // ponytail: не качаем мир вообще (избегаем таймаутов)
    checkTimeoutInterval: 30000, 
    hideErrors: true,
    disableChatSigning: true,
    // ponytail: оставляем базу для откидывания и инвентаря
    plugins: {
        entities: true,
        physics: true,
        pathfinder: false,
        beds: false,
        rain: false,
        book: false,
        experience: false,
        genericPVP: false,
        tablist: true
    },
    ...configOverrides
  };

  if (!configOverrides.isMain) {
    config.loadInternalChunks = true;
  }

  if (isPremiumEnabled(process.env.PREMIUM)) {
    config.auth = microsoftAuthWrapper;
    config.profilesFolder = profilesFolderFor(__dirname, config.username);
    config.onMsaCode = data => {
      console.log(msaCodeMessage(data, config.username));
      notifyPremiumCode(data);
    };
    console.log(`[Premium] Microsoft-авторизация включена. При первом входе код придёт в Telegram и в консоль. Кэш: ${config.profilesFolder}`);
  }

  const PASSWORD = process.env.PASSWORD;

  let bot;
  let hubSocket = null;
  let isManualQuit = false;
  let isScheduledOffline = false; // ponytail: флаг планового отключения
  let reconnectDelayMs = 30000; // ponytail: backoff реконнекта, сброс на успешном спавне
  let schedulerInterval;
  let spamTasks = [];
  const spamKey = `spam_tasks_${config.username.toLowerCase()}`;

  function loadSpamTasks() {
    return get(spamKey, []);
  }

  function saveSpamTasks(tasks) {
    try {
      const data = tasks.map(t => ({ msg: t.msg, delay: t.delay }));
      set(spamKey, data);
    } catch (e) {}
  }

  // ponytail: общий перезапуск спам-интервалов
  function reloadSpamTasks(initialDelayMs = 10000) {
    setTimeout(() => {
      if (!bot) return;
      spamTasks.forEach(t => clearInterval(t.interval));
      spamTasks = [];
      const savedTasks = loadSpamTasks();
      savedTasks.forEach(st => {
        const delayMs = parseInt(st.delay) * 1000;
        const interval = setInterval(() => {
          if (bot) { try { bot.chat(st.msg); } catch (e) {} }
        }, delayMs);
        spamTasks.push({ msg: st.msg, interval, delay: st.delay });
      });
      if (savedTasks.length > 0) {
        console.log(`[Спам] Восстановлено активных задач: ${savedTasks.length}`);
      }
    }, initialDelayMs);
  }

  function replaceSpamTasks(list) {
    spamTasks.forEach(t => clearInterval(t.interval));
    spamTasks = [];
    const clean = sanitizeSpamTasks(list);
    clean.forEach(st => {
      const delayMs = Math.max(1000, parseInt(st.delay) * 1000);
      const interval = setInterval(() => { if (bot) { try { bot.chat(st.msg); } catch (e) {} } }, delayMs);
      spamTasks.push({ msg: st.msg, interval, delay: st.delay });
    });
    saveSpamTasks(spamTasks);
  }


  let nextRespectTime = 0;
  let respectTarget = null;
  let pendingOnline = null;
  let isRespectFailed = false;
  let lastTabHeader = null;
  let lastTabFooter = null;
  let sessionBytes = 0; // ponytail: счетчик сессии

  const RESOURCE_PACK_RESPONSE_NAMES = ['resource_pack_receive', 'resource_pack_response', 'resource_pack_status'];
  const RESULT_SUCCESS = 0;

  const featureState = loadFeatureState(config.username);
  let clickerState = featureState.clicker;
  let meowState = { ...featureState.meow, lastMeowed: 0 };
  let autoRespectEnabled = featureState.autoRespectEnabled;

  // ponytail: список имён мечей в игре
  const SWORD_NAMES = new Set([
    'wooden_sword',
    'stone_sword',
    'iron_sword',
    'diamond_sword',
    'netherite_sword',
    'copper_sword',
    'golden_sword'
  ]);

  function findSword(botInstance) {
    // Сначала ищем в хотбаре (слоты 0-8)
    for (let i = 0; i < 9; i++) {
      const item = botInstance.inventory.slots[i];
      if (item && SWORD_NAMES.has(item.name)) {
        return { item, slot: i, inHotbar: true };
      }
    }
    // Потом в инвентаре
    const items = botInstance.inventory.items();
    for (const item of items) {
      if (SWORD_NAMES.has(item.name)) {
        return { item, slot: item.slot, inHotbar: false };
      }
    }
    return null;
  }

    async function equipSword(botInstance) {
      const sword = findSword(botInstance);
      if (!sword) return false;
      
      // mineflayer's equip() already handles moving from inventory to hotbar and equipping to hand
      await botInstance.equip(sword.item, 'hand');
      return true;
    }


  function startAutoClick(botInstance) {
    if (autoClickTimer && autoClickBot === botInstance) return;
    if (autoClickTimer) stopAutoClick();
    autoClickBot = botInstance;
    
    console.log(`[AutoClick] START: enabled=${clickerState.enabled}, manualCooldownMs=${clickerState.manualCooldownMs}, bot=${botInstance.username}`);
    
    let swordEquipped = false;
    
    const tick = async () => {
      console.log(`[AutoClick] TICK: enabled=${clickerState.enabled}, hasEntity=${!!(botInstance && botInstance.entity)}, swordEquipped=${swordEquipped}`);
      
      if (!botInstance || !botInstance.entity) { 
        console.log(`[AutoClick] Нет entity, жду 500мс`);
        autoClickTimer = setTimeout(tick, 500); 
        return; 
      }
      if (!clickerState.enabled) { 
        console.log(`[AutoClick] Остановлен: clickerState.enabled=false`);
        stopAutoClick(); return; 
      }
      
      const baseDelay = clickerState.manualCooldownMs || Math.round(1000 / getAttackSpeed(botInstance));
      const jitter = Math.floor(Math.random() * 200) - 100;
      const delay = Math.max(200, baseDelay + jitter);
      
      try {
        // Debug: log all nearby entities once per tick
        const nearby = botInstance.entities ? Object.values(botInstance.entities)
          .filter(e => e && e.position && botInstance.entity.position.distanceTo(e.position) <= 5)
          .map(e => ({ name: e.name, kind: e.kind, type: e.type, pos: e.position, dist: botInstance.entity.position.distanceTo(e.position).toFixed(1) }))
          : [];
        if (nearby.length > 0) {
          console.log('[AutoClick] Nearby entities:', JSON.stringify(nearby));
        }
        
        const target = botInstance.nearestEntity((e) => {
          if (!e || !e.position) return false;
          // More flexible armor_stand matching (case-insensitive, allows variants)
          const entityName = (e.name || '').toLowerCase();
          if (!entityName.includes('armor') && !entityName.includes('stand')) return false;
          return botInstance.entity.position.distanceTo(e.position) <= 3.0;
        });
        
        if (target) {
          console.log(`[AutoClick] Цель найдена: armor_stand на дистанции ${botInstance.entity.position.distanceTo(target.position).toFixed(1)} блоков`);
          const targetPos = target.position.offset(0, target.height || 1.8, 0);
          await botInstance.lookAt(targetPos, true);
          
          if (!swordEquipped) {
            console.log(`[AutoClick] Экипирую меч...`);
            swordEquipped = await equipSword(botInstance);
            console.log(`[AutoClick] Результат экипировки: ${swordEquipped}`);
          }
          
          console.log(`[AutoClick] Атакую...`);
          botInstance.attack(target);
        } else {
          console.log(`[AutoClick] Цель не найдена (armor_stand в радиусе 3 блоков)`);
          swordEquipped = false;
        }
      } catch (e) {
        console.error(`[AutoClick] Ошибка в тике: ${e.message}`);
        swordEquipped = false;
      }
      autoClickTimer = setTimeout(tick, delay);
    };
    
    const baseDelay = clickerState.manualCooldownMs || Math.round(1000 / getAttackSpeed(botInstance));
    autoClickTimer = setTimeout(tick, baseDelay);
  }


  function checkMeow(botInstance, message, sender) {
    const msg = message.toLowerCase();
    if (!msg.includes('мяу')) return;

    const now = Date.now();
    if (botInstance._lastMeowMsg === message && now - (botInstance._lastMeowTime || 0) < 3000) {
      return;
    }
    botInstance._lastMeowMsg = message;
    botInstance._lastMeowTime = now;

    if (!meowState.enabled) {
      return;
    }
    const timeSinceLast = now - meowState.lastMeowed;
    const cooldownMs = meowState.cooldownMs || (5 * 60 * 1000);
    if (timeSinceLast < cooldownMs) {
      return;
    }

    meowState.lastMeowed = now;
    setTimeout(() => botInstance.chat(`!${pickMeow()}`), Math.random() * 2000 + 500);
  }

  async function handleDropAll(botInstance, chatId) {
    try {
      if (!botInstance || botInstance !== bot || !botInstance.inventory) {
        sendToHub({ type: 'response', text: `❌ Твинк ${config.username} не в игре — дропнуть нечего.`, chatId });
        return;
      }
      const items = botInstance.inventory.items().map(i => ({ name: i.name, count: i.count }));
      if (items.length === 0) {
        sendToHub({ type: 'response', text: formatDropResult(config.username, []), chatId });
        return;
      }
      await dropAll(botInstance);
      sendToHub({ type: 'response', text: formatDropResult(config.username, items), chatId });
      console.log(`[${config.username}] [Command Received] dropAll: выброшено ${items.length} стаков`);
    } catch (e) {
      sendToHub({ type: 'response', text: `❌ Ошибка дропа: ${e.message}`, chatId });
    }
  }

  function sendToHub(payload) {
    if (!shouldSend(hubSocket)) return;
    try {
      hubSocket.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    } catch (e) {
      console.error('[WebSocket] Ошибка отправки в хаб:', e);
    }
  }

  function finishPendingOnline() {
    const pending = pendingOnline;
    if (!pending) return;
    pendingOnline = null;
    clearTimeout(pending.timer);
    const data = parseOnlineReply(pending.lines, pending.player);
    sendToHub({ type: 'online_report', reqId: pending.reqId, player: pending.player, data });
  }

  // ponytail: WebSocket соединение для получения команд из хаба; сокет живёт независимо от бота
  function connectToHub() {
    if (hubSocket && (hubSocket.readyState === WebSocket.OPEN || hubSocket.readyState === WebSocket.CONNECTING)) {
      console.log(`[WebSocket] Соединение с Hub уже активно (readyState=${hubSocket.readyState}). Новый сокет не создаётся.`);
      return hubSocket;
    }
    const botName = config.username.toLowerCase();
    const token = process.env.BOT_TOKEN || '';
    const host = process.env.HUB_HOST || 'localhost';
    const port = process.env.HUB_PORT || '8089';
    const base = process.env.HUB_WS_URL;
    const url = base ? `${base}?bot=${botName}` : `ws://${host}:${port}?bot=${botName}`;
    const ws = new WebSocket(url);
    hubSocket = ws;

    let chatQueue = [];
    let isSendingChat = false;

    function processChatQueue() {
      if (isSendingChat || chatQueue.length === 0) return;
      if (!bot) return;
      isSendingChat = true;
      const text = chatQueue.shift();
      try {
        bot.chat(text);
        console.log(`[Telegram Chat] Отправлено в игру: "${text}"`);
      } catch (e) {
        console.error(`[Telegram Chat] ОШИБКА отправки в игру "${text}": ${e.message}`);
      }
      setTimeout(() => {
        isSendingChat = false;
        processChatQueue();
      }, 700);
    }

    ws.on('open', () => {
      reconnectScheduled = false;
      console.log(`[WebSocket] Бот ${botName} подключен к Hub.`);
      ws.send(JSON.stringify({ type: 'auth', token }));
    });

    ws.on('message', (data) => {
      try {
        const rawStr = data.toString();
        const command = JSON.parse(rawStr);
        // ponytail: по умолчанию молчим — сырые дампы WS только при DEBUG_WS=1
        if (process.env.DEBUG_WS) {
          console.log(`[WebSocket Debug] [${config.username}] Received raw WS message:`, rawStr);
          console.log(`[WebSocket Debug] [${config.username}] Parsed command object:`, JSON.stringify(command, null, 2));
        }

        if (command.action === 'chat') {
          if (!bot) {
            sendToHub({ type: 'response', text: '❌ Мейн не в игре.', chatId: command.chatId });
          } else {
            chatQueue.push(command.text);
            processChatQueue();
          }
        } else if (command.action === 'players') {
            if (!bot) {
              if (command.reqId) {
                sendToHub({ type: 'players_report', reqId: command.reqId, data: null });
              } else {
                sendToHub({ type: 'response', text: '❌ Мейн не в игре.', chatId: command.chatId });
              }
            } else {
              const players = Object.keys(bot.players || {});
              if (command.reqId) {
                sendToHub({ type: 'players_report', reqId: command.reqId, data: { players } });
              } else {
                let msg = `👥 Игроки онлайн (${players.length}): ${players.join(', ')}`;
                if (lastTabHeader) {
                  const cleanHeader = lastTabHeader.replace(/[\ufffd\uFFFD]/g, '');
                  msg = `📌 Header: ${cleanHeader}\n\n` + msg;
                }
                if (lastTabFooter) {
                  const cleanFooter = lastTabFooter.replace(/[\ufffd\uFFFD]/g, '');
                  msg = msg + `\n\n📌 Footer: ${cleanFooter}`;
                }
                sendToHub({ type: 'response', text: msg, chatId: command.chatId });
              }
            }
        } else if (command.action === 'online') {
            const reqId = command.reqId;
            const player = String(command.player || '').trim();
            if (!bot || !player) {
              sendToHub({ type: 'online_report', reqId, player, data: null, error: 'bot_offline' });
            } else {
              if (pendingOnline) clearTimeout(pendingOnline.timer);
              pendingOnline = { reqId, player, lines: [] };
              pendingOnline.timer = setTimeout(finishPendingOnline, 7000);
              bot.chat(`/online ${player}`);
            }
        } else if (command.action === 'switchServer') {
            const { host, port } = command;
            if (host && port) {
              console.log(`[Система] Переключение на сервер: ${host}:${port}`);
              config.host = host;
              config.port = parseInt(port);
              isManualQuit = false;
              if (bot) {
                bot.quit();
              } else {
                createBotInstance();
              }
            }
        } else if (command.action === 'reloadSpam') {
            reloadSpamTasks(1000);
            console.log(`[${config.username}] Перезагрузка спама из хаба`);
        } else if (command.action === 'addSpam') {
            if (spamTasks.length >= 20) {
                sendToHub({ type: 'response', text: '❌ Лимит спама: 20 задач.', chatId: command.chatId });
            } else {
                const interval = setInterval(()=>{if(bot){try{bot.chat(command.msg)}catch(e){}}}, Math.max(1000, parseInt(command.delay||10)*1000));
                spamTasks.push({ msg: command.msg, interval, delay: command.delay||10 });
                saveSpamTasks(spamTasks);
                sendToHub({ type: 'response', text: formatSpamList(spamTasks), chatId: command.chatId });
            }
        } else if (command.action === 'delSpam') {
            const index = parseInt(command.index);
            if (isNaN(index) || index < 1 || index > spamTasks.length) {
                sendToHub({ type: 'response', text: '❌ Неверный номер задачи.', chatId: command.chatId });
            } else {
                clearInterval(spamTasks[index-1].interval);
                spamTasks.splice(index-1,1);
                saveSpamTasks(spamTasks);
                sendToHub({ type: 'response', text: formatSpamList(spamTasks), chatId: command.chatId });
            }
        } else if (command.action === 'setSpamTasks') {
            replaceSpamTasks(command.tasks);
            sendToHub({ type: 'response', text: formatSpamList(spamTasks), chatId: command.chatId });
        } else if (command.action === 'getSpamList') {
            sendToHub({ type: 'response', text: formatSpamList(spamTasks), chatId: command.chatId });
        } else if (command.action === 'stopSpam') {
            spamTasks.forEach(t=>clearInterval(t.interval));
            spamTasks=[];
            saveSpamTasks([]);
            sendToHub({ type: 'response', text: '✅ Спам остановлен.', chatId: command.chatId });
        } else if (command.action === 'setSwing' || command.action === 'setswing') {
            const manualCooldownMs = command.manualCooldownMs !== undefined ? command.manualCooldownMs : (command.ms !== undefined ? command.ms : null);
            clickerState.manualCooldownMs = manualCooldownMs;
            saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
            console.log(`[${config.username}] [Command Received] setSwing / setswing: manualCooldownMs=${manualCooldownMs}`);
        } else if (command.action === 'setMeow') {
            if (command.enabled !== undefined) {
              meowState.enabled = command.enabled;
            }
            if (command.cooldownMs !== undefined) {
              meowState.cooldownMs = command.cooldownMs;
            }
            saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
            console.log(`[${config.username}] [Command Received] setMeow: enabled=${meowState.enabled}, cooldownMs=${meowState.cooldownMs}`);
        } else if (command.action === 'setAutoRespect') {
            if (command.enabled !== undefined) {
              autoRespectEnabled = command.enabled;
            }
            saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
            console.log(`[${config.username}] [Command Received] setAutoRespect: enabled=${autoRespectEnabled}`);
        } else if (command.action === 'setAutoClick' || command.action === 'autoclickon' || command.action === 'autoclickoff') {
            const enabled = command.enabled !== undefined ? command.enabled : (command.action === 'autoclickon');
            clickerState.enabled = enabled;
            saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
            if (enabled && bot) {
              startAutoClick(bot);
            } else if (!enabled) {
              stopAutoClick();
            }
            console.log(`[${config.username}] [Command Received] setAutoClick: enabled=${clickerState.enabled}`);
        } else if (command.action === 'pos') {
            if (bot && bot.entity && bot.entity.position) {
              const p = bot.entity.position;
              const f = (n) => Math.floor(n);
              const x = f(p.x);
              const y = f(p.y);
              const z = f(p.z);
              const netherX = f(p.x / 8);
              const netherZ = f(p.z / 8);

              const cleanFooter = lastTabFooter ? normalizeFooter(lastTabFooter.replace(/§[0-9a-fk-or]/gi, '').replace(/[\ufffd\uFFFD]/g, '')) : '';
              let worldName = 'Неизвестный мир';
              // Extract world from footer: "сервер: мир ферм #2" -> use as-is
              const worldMatch = cleanFooter.match(/сервер:\s*мир\s+([^✂]+)/i);
              if (worldMatch) {
                worldName = 'Мир ' + worldMatch[1].charAt(0).toUpperCase() + worldMatch[1].slice(1);
              } else {
                // Fallback: check header/footer for known worlds (normalized)
                const cleanHeader = lastTabHeader ? lastTabHeader.replace(/§[0-9a-fk-or]/gi, '').replace(/[\ufffd\uFFFD]/g, '') : '';
                const tabText = `${cleanHeader} ${cleanFooter}`;
                if (tabText.includes('Мир ферм')) worldName = 'Мир ферм';
                else if (tabText.includes('Мир построек')) worldName = 'Мир построек';
                else if (tabText.includes('Мир артов')) worldName = 'Мир артов';
              }

              const msg = `📍 *Координаты твинка ${config.username}*\nМир: ${worldName}\n\n🌍 Обычный мир: X: ${x}, Y: ${y}, Z: ${z}\n🔥 Ад (Nether): X: ${netherX}, Z: ${netherZ}`;

              if (command.chatId) {
                sendToHub({ type: 'response', text: msg, chatId: command.chatId });
              } else {
                sendToHub({ type: 'response', text: msg });
              }
              console.log(`[${config.username}] Координаты отправлены`);
            } else {
              const msg = `❌ Твинк ${config.username} не спавнился или координаты недоступны.`;
              if (command.chatId) {
                sendToHub({ type: 'response', text: msg, chatId: command.chatId });
              } else {
                sendToHub({ type: 'response', text: msg });
              }
            }

        } else if (command.action === 'start') {
            if (!bot) {
                isManualQuit = false;
                createBotInstance();
                console.log(`[Command] Received start command, creating bot instance.`);
            } else {
                console.log(`[Command] Received start command, already running.`);
            }
        } else if (command.action === 'dropAll') {
            handleDropAll(bot, command.chatId).catch(() => {});
        } else if (command.action === 'stoptwin') {
            if (bot) { isManualQuit = true; bot.quit(); }
        }
      } catch (e) {
        console.error('[WebSocket] Ошибка обработки команды:', e);
      }
    });

    ws.on('close', () => {
      if (hubSocket === ws) hubSocket = null;
      const hasOpenSocket = !!(hubSocket && (hubSocket.readyState === WebSocket.OPEN || hubSocket.readyState === WebSocket.CONNECTING));
      if (!shouldScheduleReconnect({ hubSocketState: hubSocket && hubSocket.readyState, hasOpenSocket, reconnectScheduled })) {
        console.log(`[WebSocket] Бот ${botName} отключен. Реконнект не требуется.`);
        return;
      }
      reconnectScheduled = true;
      console.log(`[WebSocket] Бот ${botName} отключен. Реконнект через 5 сек...`);
      setTimeout(() => {
        reconnectScheduled = false;
        connectToHub();
      }, 5000);
    });

    ws.on('error', (e) => {
        console.error('[WebSocket] Ошибка:', e);
    });

    return ws;
  }


  // ponytail: проверка авто-респекта с рандомным интервалом от 5 до 10 минут
  function scheduleAutoRespectCheck() {
    const delayMs = 5 * 60 * 1000; // фиксированные 5 минут
    setTimeout(() => {
      if (bot) {
        try {
          console.log('[Respect] auto tick: enabled=' + autoRespectEnabled + ', cdLeftMin=' + Math.max(0, Math.ceil((nextRespectTime - Date.now()) / 60000)));
          if (autoRespectEnabled && Date.now() >= nextRespectTime) {
            tryRespect(getMainAccount(), true);
          }
        } catch(e){}
      }
      scheduleAutoRespectCheck();
    }, delayMs);
  }
  scheduleAutoRespectCheck();

  function handleCommand(botInstance, input) {
    const parts = input.split(' ');
    const command = parts[0].toLowerCase();
    const replyCmd = '/r'; // ponytail: после T16 команды только с терминала — ответ в последний ЛС
    if (command === 'autoclickon') {
      if (clickerState.enabled) {
        botInstance.chat(`${replyCmd} Автокликер уже включен`);
      } else {
        clickerState.enabled = true;
        saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
        startAutoClick(botInstance);
        botInstance.chat(`${replyCmd} Автокликер включен`);
      }
      return true;
    }
    if (command === 'autoclickoff') {
      clickerState.enabled = false;
      saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
      stopAutoClick();
      botInstance.chat(`${replyCmd} Автокликер выключен`);
      return true;
    }
    if (command === 'setswing') {
      const val = parts[1];
      if (!val || val.toLowerCase() === 'auto' || val === '0') {
        clickerState.manualCooldownMs = null;
        saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
        botInstance.chat(`${replyCmd} Тайминг удара: авто (по оружию)`);
      } else {
        const ms = parseInt(val, 10);
        if (isNaN(ms) || ms <= 0) {
          botInstance.chat(`${replyCmd} Ошибка: укажи мс > 0 или auto`);
          return false;
        }
        clickerState.manualCooldownMs = ms;
        saveFeatureState(config.username, { clicker: clickerState, meow: { enabled: meowState.enabled, cooldownMs: meowState.cooldownMs }, autoRespectEnabled });
        botInstance.chat(`${replyCmd} Тайминг удара: ${ms} мс (вручную)`);
      }
      return true;
    }
    if (command === 'respect') {
      tryRespect(getMainAccount(), false);
      return true;
    }
    if (command === 'debugquit') { isManualQuit = true; botInstance.quit(); botInstance = null; return true; }
    if (command === 'dropall') {
      try {
        dropAll(botInstance);
        console.log(`[Команда] Успешно выполнено: ${command}`);
        return true;
      } catch (err) {
        console.log(`[Команда] Ошибка выполнения ${command}: ${err.message}`);
        return false;
      }
    }
    if (command === 'stopspam') {
        spamTasks.forEach(task => clearInterval(task.interval));
        spamTasks = []; 
        saveSpamTasks([]);
        console.log(`[Команда] Успешно выполнено: ${command} (остановлено всё)`);
        return true;
    }
    if (command === 'spam') {
      const delay = parseInt(parts[1]) * 1000;
      const msg = parts.slice(2).join(' ');
      if (isNaN(delay) || delay <= 0) {
        console.log(`[Команда] Ошибка выполнения ${command}: неверные аргументы`);
        return false;
      }
      const interval = setInterval(() => { if (bot) { try { bot.chat(msg); } catch (e) {} } }, delay);
      spamTasks.push({ msg, interval, delay: parts[1] });
      saveSpamTasks(spamTasks);
      console.log(`[Команда] Успешно выполнено: ${command} с задержкой ${parts[1]}с`);
      return true;
    }
    if (command === 'time') {
      let timeText = "Время в игре не найдено";
      if (lastTabFooter) {
        // ponytail: ищем строку вида "наигᴘᴀʜᴏ: Xч." или извлекаем наигранные часы
        const match = lastTabFooter.match(/ʜᴀигᴘᴀʜᴏ:\s*([^\s|]+)/i) || lastTabFooter.match(/наиграно:\s*([^\s|]+)/i) || lastTabFooter.match(/([0-9]+\s*ч\.[^|]*)/i);
        if (match) {
          timeText = `Наиграно: ${match[1].trim()}`;
        } else {
          timeText = `Footer: ${lastTabFooter}`;
        }
      }
      botInstance.chat(`${replyCmd} ${timeText}`);
      return true;
    }
    if (command === 'spamlist') {
        let textToSend = "Спам не запущен.";
        if (spamTasks.length > 0) {
            // ponytail: формат с тире: 1:/cookie - 310 сек
            const list = spamTasks.map((t, i) => `${i+1}:${t.msg} - ${t.delay} сек`).join(' | ');
            textToSend = `Спам: ${list}`;
        }
        
        console.log(`[DEBUG] Пытаюсь ответить через ${replyCmd}: ${textToSend}`);
        botInstance.chat(`${replyCmd} ${textToSend}`);
        return true;
    }
    if (command === 'traffic') {
        const stats = getTraffic();
        const total = Object.entries(stats).map(([name, bytes]) => 
            `${name}:${(bytes / 1024 / 1024).toFixed(2)}МБ`
        ).join(' | ');
        botInstance.chat(`/r Трафик ботов: ${total}`);
        return true;
    }
    
    // ponytail: любой другой текст просто пишем в чат
    botInstance.chat(input);
    console.log(`[Команда] Сообщение в чат: "${input}"`);
    return true;
  }

  function tryRespect(username = getMainAccount(), isAuto = false) {
    if (!username) return; // ponytail: env-мейн не задан — молча пропускаем (getMainAccount уже предупредил)
    const now = Date.now();
    if (now < nextRespectTime) {
      if (!isAuto) {
        const remaining = Math.ceil((nextRespectTime - now) / 1000 / 60);
        bot.chat(`/r КД на респект: ${remaining} мин.`);
      }
      return;
    }

    try {
      console.log('[Respect] attempt:', username, 'auto=' + isAuto);
      respectTarget = { username, isAuto };
      bot.chat(`/respect ${username}`);
    } catch (err) { 
      bot.chat(`/msg ${getMainAccount()} Ошибка при отправке респекта: ${err.message}`); 
      respectTarget = null;
    }
  }

  // ponytail: точный планировщик перезагрузки по МСК
  function scheduleNextRestart() {
    const now = new Date();
    const msk = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + 10800000);
    const target = new Date(msk);
    target.setHours(11, 58, 0, 0);
    if (msk >= target) target.setDate(target.getDate() + 1);

    setTimeout(() => {
      console.log('[Scheduler] Время 11:58 МСК. Выполняю плановый выход.');
      const wasOnline = !!bot; // ponytail: фиксируем до quit — иначе bot уже null
      isManualQuit = true;
      if (bot) {
        try { bot.quit(); } catch (e) {}
        bot = null;
      }
      setTimeout(() => {
        console.log('[Scheduler] Время 12:12 МСК. Выполняю плановое подключение.');
        isManualQuit = false;
        const shouldReconnect = wasOnline || startOptions.autoConnect !== false;
        if (shouldReconnect) {
          createBotInstance();
        } else {
          console.log('[Scheduler] main idle — reconnect skipped');
        }
        scheduleNextRestart();
      }, 14 * 60 * 1000); // 14 минут (12:12 МСК)
    }, target.getTime() - msk.getTime());
  }

  scheduleNextRestart();

  function createBotInstance() {
    console.log(`[Система] Попытка создания бота для ${config.username}...`);
    // ponytail: старый живой инстанс должен закончиться до создания нового — иначе
    // сервер кикает новый ("You are already connected to this proxy!").
    if (bot) {
      isManualQuit = true;
      try { bot.quit(); } catch (e) {}
      bot = null;
      isManualQuit = false;
    }
    let self = null; // ponytail: идентичность своего инстанса — для догорающих 'end' и watchdog'а
    
    // ponytail: Watchdog таймер — увеличиваем до 3 минут при Microsoft auth (device code flow требует времени)
    const isMicrosoftAuth = config.auth === microsoftAuthWrapper;
    const watchdogTimeout = isMicrosoftAuth ? 180000 : 60000; // 3 мин для Microsoft, 1 мин обычно
    let spawnTimeout = setTimeout(() => {
        if (bot && bot === self) {
            console.log('[Watchdog] Бот завис при входе. Принудительный перезапуск.');
            bot.end('watchdog timeout');
            bot = null;
        }
    }, watchdogTimeout);

    // ponytail: один end на инстанс — mineflayer ре-эмитит ошибку клиента на bot.on('error').
    let protocolDesyncEnded = false;
    const failFastOnProtocolDesync = (err) => {
      if (protocolDesyncEnded || !isProtocolDesyncError(err)) return;
      protocolDesyncEnded = true;
      console.error(`[Система] Похоже на рассинхрон протокола (version=${config.version}). Проверь, что сервер принимает эту версию; перезапуск.`);
      if (!bot || !bot._client) return;
      try { bot._client.end('protocol-desync'); } catch (e) {}
    };

    try {
      bot = mineflayer.createBot(config);
      self = bot;
      connectToHub();
      bot.physicsEnabled = false; // ponytail: отключаем физику до спавна (1.21 config phase)
      
      // ponytail: tick_end wrapper for 26.3+ servers (protocol 777)
      // Server requires client_tick_end every tick to reset receivedPositionThisTick flag.
      // Without it, 2nd position packet = kick "Invalid move player packet received".
      // mineflayer 4.39.0 (npm) lacks this; master has it via physics.js:81-98.
      // Ceiling: if packet write path is buffered upstream, pairing breaks.
      // Upgrade: move emission to physics tick loop when mineflayer upgrades.
      // FIX: bot.supportFeature is assigned async via setTimeout(0) in loader.js after inject_allowed.
      // Move setup to inject_allowed handler to avoid TypeError.
      bot.once('inject_allowed', () => {
        if (bot.supportFeature('sendsClientTickEndPacket')) {
          const origWrite = bot._client.write.bind(bot._client);
          bot._client.write = (name, packet) => {
            const result = origWrite(name, packet);
            if (['position', 'position_look', 'look', 'flying'].includes(name)) {
              try { origWrite('tick_end', {}); } catch (e) {}
            }
            return result;
          };
        }
      });
      
      // ponytail: ловим абсолютно всё, что происходит с сокетом
      bot._client.on('error', (err) => { console.log('[DEBUG] Socket error:', err); failFastOnProtocolDesync(err); });
      
      // ponytail: дебаг пакетов для поиска "обжоры" трафика
      let packetStats = {};
      let recentPackets = [];
      bot._client.on('packet', (data, meta, buffer) => {
          if (buffer) sessionBytes += buffer.length;
          recentPackets.push(meta.name);
          if (recentPackets.length > 20) recentPackets.shift();
          
          if (meta.name === 'disconnect') {
              console.log('[DEBUG] Последние пакеты перед киком:', recentPackets);
              console.log('[DEBUG] Сервер прислал пакет disconnect!');
              try {
                  const reason = typeof data.reason === 'string' ? JSON.parse(data.reason) : data.reason;
                  console.log('[DEBUG] ПРИЧИНА КИКА:', JSON.stringify(reason, null, 2));
              } catch (e) {
                  console.log('[DEBUG] ПРИЧИНА КИКА (сырая):', data.reason);
              }
          }
      });
    } catch (err) {
      clearTimeout(spawnTimeout);
      console.error('[Система] КРИТИЧЕСКАЯ ОШИБКА при создании бота:', err);
      return;
    }

    bot.on('error', (err) => {
        console.error('[Система] Ошибка mineflayer:', err);
        failFastOnProtocolDesync(err);
    });

    bot.on('login', () => {
        console.log('[Система] Успешный логин.');
    });

    bot.on('tabHeader', (header, footer) => {
      try {
        lastTabHeader = header ? formatTabComponent(header) : null;
        lastTabFooter = footer ? formatTabComponent(footer) : null;
      } catch(e){}
    });

    bot._client.on('playerlist_header', (packet) => {
      try {
        if (packet.header) lastTabHeader = formatTabComponent(packet.header);
        if (packet.footer) lastTabFooter = formatTabComponent(packet.footer);
      } catch(e){}
    });

    bot._client.on('add_resource_pack', (packet) => {
        setTimeout(() => {
            if (bot && bot._client) {
                sendResourcePackAck(bot._client, packet.uuid, RESOURCE_PACK_RESPONSE_NAMES, RESULT_SUCCESS);
            }
        }, 1000);
    });

    bot.on('spawn', () => {
      clearTimeout(spawnTimeout); // ponytail: вход успешный, watchdog не нужен
      reconnectDelayMs = 30000;
      sendToHub({ type: 'status', online: true, username: config.username });

      // ponytail: проверка состояния кликера
      if (clickerState.enabled) {
        startAutoClick(bot);
      }

      // ponytail: включаем физику через 3 секунды после спавна (1.21 config phase)
      setTimeout(() => {
        if (bot) {
          bot.physicsEnabled = true;
        }
      }, 3000);



      // ponytail: проверка и автопривязка мейн-бота к Telegram через БД
      try {
        const mainsPending = get('mains_pending', {});
        const uname = config.username.toLowerCase();
        if (mainsPending[uname]) {
          const { chatId } = mainsPending[uname];
          delete mainsPending[uname];
          set('mains_pending', mainsPending);

          const mainsApproved = get('mains_approved', {});
          const linksApproved = get('links_approved', {});

          let isOwnedElsewhere = false;
          for (const [ownerChatId, bots] of Object.entries(mainsApproved)) {
            if (bots.some(b => b.toLowerCase() === config.username.toLowerCase()) && ownerChatId !== chatId.toString()) {
              isOwnedElsewhere = true;
              break;
            }
          }
          if (!isOwnedElsewhere) {
            for (const [ownerChatId, bots] of Object.entries(linksApproved)) {
              if (bots.some(b => b.toLowerCase() === config.username.toLowerCase()) && ownerChatId !== chatId.toString()) {
                isOwnedElsewhere = true;
                break;
              }
            }
          }

          if (isOwnedElsewhere) {
            console.log(`[Telegram] Мейн-бот ${config.username} уже привязан к другому Telegram аккаунту. Привязка отклонена.`);
            return;
          }

          if (!mainsApproved[chatId]) mainsApproved[chatId] = [];
          if (mainsApproved[chatId].length >= 1) {
            console.log(`[Telegram] Лимит (1 мейн-аккаунт) исчерпан для чата ${chatId}. Привязка отклонена.`);
            return;
          }

          const alreadyLinked = mainsApproved[chatId].some(b => b.toLowerCase() === config.username.toLowerCase());
          if (!alreadyLinked) {
            mainsApproved[chatId].push(config.username);
            set('mains_approved', mainsApproved);
          }

          console.log(`[Telegram] Мейн-бот ${config.username} успешно привязан к Telegram Chat ID: ${chatId}`);

          if (process.env.TG_BOT_TOKEN) {
            fetch(`https://api.telegram.org/bot${process.env.TG_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id: chatId,
                text: `✅ Мейн-бот *${config.username}* успешно запущен и привязан!`,
                parse_mode: 'Markdown'
              })
            }).catch(() => {});
          }
        }
      } catch (e) {}

      // ponytail: восстановление спама из файла с задержкой 10с (после логина)
      reloadSpamTasks(10000);
      
      setTimeout(() => {
        if (bot && clickerState.enabled) startAutoClick(bot);
      }, 10000);

      // ponytail: уведомление об обновлении (если файл обновлен менее 2 минут назад)
      const updateFlag = path.join(__dirname, '.just_updated');
      if (fs.existsSync(updateFlag)) {
          try {
              const stats = fs.statSync(updateFlag);
              const fileAge = Date.now() - stats.mtimeMs;
              if (fileAge < 120000 && !bot._hasNotifiedUpdate) {
                  bot._hasNotifiedUpdate = true;
                  setTimeout(() => {
                      if (!config.isMain && bot) {
                          const mainAccount = getMainAccount();
                          if (mainAccount) bot.chat(`/msg ${mainAccount} Я обновился!`);
                      }
                  }, 5000);
              }
          } catch(e) {}
      }

      if (!config.isMain) {
        startMainWatchdog(bot, config.username, process.env.ADMIN_TG_ID, sendToHub);
      }
    });

    bot.on('messagestr', (message) => {
      if (pendingOnline && (/Игрок|прошло|последний (вход|выход)/i.test(message) || message.toLowerCase().includes(pendingOnline.player.toLowerCase()))) {
        pendingOnline.lines.push(message);
        if (/Последний\s+вход/i.test(message)) finishPendingOnline();
        return;
      }
      const msg = message.trim().toLowerCase();
      if (msg.includes('/login') || msg.includes('авторизуйтесь')) {
        bot.chat(`/login ${PASSWORD}`);
      } else if (msg.includes('/register') || msg.includes('зарегистрируйтесь')) {
        bot.chat(`/register ${PASSWORD} ${PASSWORD}`);
      } else if (msg.includes('ʀ | отлично! вы отправили респект')) {
        if (respectTarget) {
          const { username, isAuto } = respectTarget;
          if (!isAuto) {
            bot.chat(`!успешно выдан респект игроку:${username}`);
          }
          respectTarget = null;
        }
        nextRespectTime = Date.now() + RESPECT_COOLDOWN;
        console.log('[Respect] success confirmed, next CD=60m');
      } else if (
        msg.includes('ʀ | вы сможете отправить следующий /respect') ||
        msg.includes('ʀ | через')
      ) {
        const cdMs = parseCooldown(message);
        nextRespectTime = Date.now() + (cdMs || RESPECT_COOLDOWN);
        respectTarget = null;
        console.log('[Respect] cooldown set +' + Math.round(cdMs / 60000) + ' min');
      } else {
        if (!msg.startsWith('/login') && !msg.startsWith('/register')) {
          sendToHub({ type: 'chat', isMain: !!config.isMain, text: message });
        }
      }
    });

    bot.on('end', (reason) => {
      if (bot !== null && self !== bot) return; // ponytail: 'end' от устаревшего инстанса — новый уже живёт
      stopAutoClick();
      spamTasks.forEach(t => clearInterval(t.interval));
      spamTasks = [];
      if (pendingOnline) {
        sendToHub({ type: 'online_report', reqId: pendingOnline.reqId, player: pendingOnline.player, data: null, error: 'bot_offline' });
        clearTimeout(pendingOnline.timer);
        pendingOnline = null;
      }
      // ponytail: принудительно убиваем сокет, чтобы сервер не держал соединение
      if (bot && bot._client) {
          try { bot._client.end(); } catch (e) {}
      }
      clearTimeout(spawnTimeout);
      const deadBot = bot || self;
      if (deadBot) {
          sendToHub({ type: 'status', online: false, username: deadBot.username || config.username });
      }
      bot = null;
      console.log(`[Система] Соединение закрыто. Причина: ${reason}`);
      if (!isManualQuit) {
        const jitter = reconnectDelayMs * 0.5 + Math.random() * reconnectDelayMs; // 50%-150% of base delay
        console.log(`[Система] Запуск реконнекта через ${(jitter / 1000).toFixed(1)} сек...`);
        setTimeout(() => { if (!bot) { try { createBotInstance(); } catch (e) {} } }, jitter);
        reconnectDelayMs = Math.min(reconnectDelayMs * 2, 240000);
      }
    });

    bot.on('message', (jsonMsg) => {
      const text = jsonMsg.toString();
      if (!text.trim()) return;

      console.log(`[Debug] Raw message: ${text}`);
      if (text.includes(' › ')) {
        const parts = text.split(' › ');
        checkMeow(bot, parts.slice(1).join(' › '), parts[0].trim());
      } else if (text.startsWith('<') && text.includes('> ')) {
        // ponytail: формат "<Имя> Сообщение"
        const parts = text.split('> ');
        const sender = parts[0].substring(1); // убираем <
        const content = parts.slice(1).join('> ');
        console.log(`[Debug] Чат (формат угловые скобки): "${content}" от "${sender}"`);
        checkMeow(bot, content, sender);
      } else if (text.includes(': ')) {
        // ... (previous logic)
      }
    });
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('line', (line) => {
    const input = line.trim().toLowerCase();
    if (input === 'disconnect') { isManualQuit = true; if(bot) bot.quit(); }
    else if (input === 'connect') { isManualQuit = false; createBotInstance(); }
    else if (bot && handleCommand(bot, input)) console.log(`[Терминал] Команда выполнена: "${input}"`);
  });

  if (startOptions.autoConnect === false) {
    console.log(`[Система] ${config.username}: idle — hub подключён, ожидаю /startmain.`);
    connectToHub();
  } else {
    createBotInstance();
  }
}

module.exports = { startBot, stopAutoClick, getAutoClickTimer: () => autoClickTimer, pickMeow, MEOW_VARIANTS, isProtocolDesyncError };
