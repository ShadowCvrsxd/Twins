'use strict';

const { kyivDateParts } = require('./player-online.js');

// ponytail: потолок на один интервал опроса — защита от простоя/рестарта хаба.
// 15 мин > максимальных 7 мин между опросами; всё, что дольше, — не игровое время.
const MAX_POLL_GAP_MS = 15 * 60 * 1000;

function kyivMidnightMs(ms) {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  const parts = d => Object.fromEntries(dtf.formatToParts(new Date(d)).map(x => [x.type, x.value]));
  const p = parts(ms);
  const localAsUtc = Date.parse(`${p.year}-${p.month}-${p.day}T00:00:00Z`);
  const p2 = parts(localAsUtc);
  const back = Date.parse(`${p2.year}-${p2.month}-${p2.day}T${p2.hour}:${p2.minute}:${p2.second}Z`);
  return localAsUtc - (back - localAsUtc);
}

function freshEntry() {
  return { date: null, accumulatedMs: 0, lastSeenOnline: false, lastPollMs: 0 };
}

function applyPoll(store, nicks, onlineKeys, nowMs) {
  const today = kyivDateParts(nowMs).date;
  const midnight = kyivMidnightMs(nowMs);
  const next = { ...store };
  let changed = false;
  for (const rawNick of nicks) {
    const key = String(rawNick || '').toLowerCase();
    if (!key) continue;
    const prev = next[key] || freshEntry();
    const lastPoll = prev.lastPollMs || nowMs;
    const delta = Math.min(Math.max(0, nowMs - lastPoll), MAX_POLL_GAP_MS);
    const wasOnline = !!prev.lastSeenOnline;
    const isOnline = onlineKeys.has(key);
    let accum = 0;
    if (prev.date === today) {
      accum = (prev.accumulatedMs || 0) + (wasOnline ? delta : 0);
    } else {
      // ponytail: сессия через полночь — в новый день идёт только часть после 00:00 Kyiv
      if (wasOnline) {
        const afterMidnight = lastPoll < midnight && nowMs > midnight
          ? Math.min(nowMs - midnight, delta)
          : (lastPoll >= midnight ? delta : 0);
        accum = afterMidnight;
      }
    }
    const entry = {
      date: today,
      accumulatedMs: Math.round(accum),
      lastSeenOnline: isOnline,
      lastPollMs: nowMs
    };
    if (JSON.stringify(entry) !== JSON.stringify(prev)) {
      next[key] = entry;
      changed = true;
    } else {
      next[key] = prev;
    }
  }
  return { store: next, changed };
}

function totalFor(entry, nowMs) {
  if (!entry) return 0;
  if (entry.date !== kyivDateParts(nowMs).date) return 0;
  let total = entry.accumulatedMs || 0;
  if (entry.lastSeenOnline && entry.lastPollMs) {
    total += Math.min(Math.max(0, nowMs - entry.lastPollMs), MAX_POLL_GAP_MS);
  }
  return total;
}

module.exports = { MAX_POLL_GAP_MS, kyivMidnightMs, freshEntry, applyPoll, totalFor };
