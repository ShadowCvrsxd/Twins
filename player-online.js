'use strict';

function kyivDateParts(ms) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function parseElapsed(str) {
  const text = String(str || '').toLowerCase();
  const h = text.match(/(\d+(?:\.\d+)?)\s*(?:h|ч)/);
  const m = text.match(/(\d+(?:\.\d+)?)\s*(?:m|м|min)/);
  const s = text.match(/(\d+(?:\.\d+)?)\s*(?:s|с|sec)/);
  return (h ? parseFloat(h[1]) * 3600000 : 0)
    + (m ? parseFloat(m[1]) * 60000 : 0)
    + (s ? parseFloat(s[1]) * 1000 : 0);
}

function parseDate(raw) {
  const m = String(raw || '').match(/(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})/);
  if (!m) return null;
  if (m[1].includes('-')) return m[1];
  const [d, mo, y] = m[1].split('.');
  return `${y}-${mo}-${d}`;
}

function parseOnlineReply(lines, expectedPlayer) {
  const text = (Array.isArray(lines) ? lines : []).join('\n');
  const elapsed = [...text.matchAll(/прошло:\s*([^\n]+)/gi)].map(m => parseElapsed(m[1]));
  const loginRaw = (text.match(/Последний\s+вход:\s*([^\n]+)/i) || [])[1] || '';
  const logoutRaw = (text.match(/Последний\s+выход:\s*([^\n]+)/i) || [])[1] || '';
  const world = (text.match(/на мире\s+([^:\n]+)/i) || [])[1] || null;
  const player = (text.match(/Игрок\s+(?:[^\s]+\s+)?([^\s]+)\s+на мире/i) || [])[1] || expectedPlayer || null;
  // ponytail: первый интервал из /online — с последнего входа, второй — с последнего выхода
  return {
    player,
    world: world ? world.trim() : null,
    online: /online/i.test(loginRaw),
    lastLoginRaw: loginRaw.trim(),
    lastLogoutRaw: logoutRaw.trim(),
    sinceLoginMs: elapsed[0] || 0,
    sinceLogoutMs: elapsed[1] || 0
  };
}

function classifyPlayer(data, nowMs) {
  if (!data) return { status: 'no_data', label: 'нет данных', loginAt: '—', logoutAt: '—', durationMs: 0 };
  const today = kyivDateParts(nowMs).date;
  if (data.online) {
    const since = data.sinceLoginMs || 0;
    const login = kyivDateParts(nowMs - since);
    return login.date === today
      ? { status: 'today', label: 'заходил', loginAt: login.time, logoutAt: 'Online', durationMs: since }
      : { status: 'from_yesterday', label: 'с вчера', loginAt: `${login.date} ${login.time}`, logoutAt: 'Online', durationMs: since };
  }
  const loginDate = parseDate(data.lastLoginRaw);
  return loginDate === today
    ? { status: 'today', label: 'заходил', loginAt: data.lastLoginRaw, logoutAt: data.lastLogoutRaw || '—', durationMs: 0 }
    : { status: 'absent', label: 'не был', loginAt: data.lastLoginRaw || '—', logoutAt: data.lastLogoutRaw || '—', durationMs: 0 };
}

function formatDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = s % 60;
  if (h) return `${h}ч ${m}м`;
  if (m) return `${m}м ${sec}с`;
  return `${sec}с`;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatDailyReport(results, date, nowMs = Date.now()) {
  const widths = [16, 12, 12, 12, 10];
  const icons = { today: '✅', from_yesterday: '⚠️', absent: '❌', no_data: '⚠️' };
  const head = ['Игрок', 'Статус', 'Вход', 'Выход', 'В сети'].map((h, i) => h.padEnd(widths[i])).join(' ').trimEnd();
  const sep = '─'.repeat(head.length);
  const rows = (results || []).map(r => {
    const c = classifyPlayer(r.data || null, nowMs);
    const noBot = r.error === 'no_bot';
    const icon = noBot ? '⚠️' : (icons[c.status] || '⚠️');
    const cells = [
      r.player || '?',
      `${icon} ${noBot ? 'нет бота' : c.label}`,
      noBot ? '—' : c.loginAt,
      noBot ? '—' : c.logoutAt,
      noBot || !c.durationMs ? '—' : formatDuration(c.durationMs)
    ];
    return cells.map((v, i) => String(v).slice(0, widths[i]).padEnd(widths[i])).join(' ').trimEnd();
  });
  const table = [head, sep, ...rows].join('\n');
  return `📊 Статистика игроков · ${date} · 23:59 Kyiv\n\n<pre>${escapeHtml(table)}</pre>`;
}

function parseWatchNicks(args) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(args) ? args : []) {
    for (const nick of String(raw || '').split(/\s+/).map(s => s.trim()).filter(Boolean)) {
      const key = nick.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(nick);
    }
  }
  return out;
}

function nextReportDelay(rng = Math.random) {
  return 10000 + Math.round(rng() * 5000);
}

module.exports = {
  kyivDateParts,
  parseElapsed,
  parseOnlineReply,
  classifyPlayer,
  formatDailyReport,
  nextReportDelay,
  parseWatchNicks
};
