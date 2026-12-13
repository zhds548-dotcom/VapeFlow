'use strict';
// Рассылка подписчикам бота. Хранение — тот же небольшой файл db.json (никакой базы данных).
const bot = require('./bot');
const TX = require('./texts');
const CATALOG = require('./catalog.json');

const TZ = process.env.BROADCAST_TZ || 'Europe/Kyiv'; // в каком часовом поясе писать время в сообщениях
const CATS = {
  ru: { berry: 'Ягоды', fruit: 'Фрукты', ice: 'Ice', drink: 'Напитки' },
  uk: { berry: 'Ягоди', fruit: 'Фрукти', ice: 'Ice', drink: 'Напої' },
};
const NAMES = new Map([...CATALOG.liquids, ...CATALOG.pods].map(x => [x.id, x.en]));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let store, running = false;

function fmt(iso, L) {
  const o = { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false };
  const d = new Date(iso), loc = L === 'uk' ? 'uk-UA' : 'ru-RU';
  const day = x => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(x);
  const hm = new Intl.DateTimeFormat(loc, o).format(d);
  if (day(d) === day(new Date())) return hm;
  return new Intl.DateTimeFormat(loc, { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d) + ' ' + hm;
}

// Текст рассылки из акции (обычный текст, перед отправкой экранируется).
function draft(p) {
  const out = {};
  for (const L of ['ru', 'uk']) {
    const ru = L === 'ru', g = p.target, now = Date.now();
    const nm = (!ru && p.nameUk) ? p.nameUk : p.name;
    const cats = () => g.cats.map(c => CATS[L][c]).join(', ');
    const items = () => g.items.slice(0, 5).map(i => NAMES.get(i) || i).join(', ') + (g.items.length > 5 ? (ru ? ' и ещё ' : ' та ще ') + (g.items.length - 5) : '');
    let what;
    if (p.kind === 'percent') {
      const tg = g.type === 'all' ? (ru ? 'на весь каталог' : 'на весь каталог')
        : g.type === 'liquids' ? (ru ? 'на все жидкости' : 'на всі рідини')
        : g.type === 'pods' ? (ru ? 'на все поды' : 'на всі поди')
        : g.type === 'cats' ? (ru ? 'на категории: ' : 'на категорії: ') + cats()
        : (ru ? 'на: ' : 'на: ') + items();
      what = (ru ? 'Скидка −' : 'Знижка −') + p.percent + '% ' + tg;
    } else {
      const tg = g.type === 'liquids' ? (ru ? 'на жидкости' : 'на рідини') : (ru ? 'на поды' : 'на поди');
      const unit = g.type === 'liquids' ? (ru ? 'банок' : 'банок') : (ru ? 'подов' : 'подів');
      what = (ru ? 'Опт от ' : 'Гурт від ') + p.minQty + ' ' + unit + ' ' + tg;
    }
    let when = '';
    const fromF = p.from && Date.parse(p.from) > now, to = p.to;
    if (fromF && to) when = (ru ? 'С ' : 'З ') + fmt(p.from, L) + (ru ? ' до ' : ' до ') + fmt(to, L);
    else if (fromF) when = (ru ? 'Начало: ' : 'Початок: ') + fmt(p.from, L);
    else if (to) {
      const same = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(to)) === new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
      when = (same ? (ru ? 'Только сегодня, до ' : 'Лише сьогодні, до ') : (ru ? 'Акция до ' : 'Акція до ')) + fmt(to, L);
    }
    out[L] = (p.kind === 'percent' ? '🔥 ' : '📦 ') + nm + '\n\n' + what + (when ? '\n⏳ ' + when : '') + '\n\n' + (ru ? 'Заходите в магазин 👇' : 'Заходьте в магазин 👇');
  }
  return out;
}

const esc = bot.esc;
function kb(L) {
  return bot.webappUrl ? { inline_keyboard: [[{ text: TX[L].btnShop, web_app: { url: bot.webappUrl } }]] } : undefined;
}
const audience = db => Object.values(db.users).filter(u => !u.blocked);

function state() {
  const db = store.db, all = Object.values(db.users);
  return {
    audience: all.filter(u => !u.blocked).length,
    blocked: all.filter(u => u.blocked).length,
    active: db.broadcasts.some(j => j.status === 'sending'),
    jobs: db.broadcasts.slice(0, 15).map(j => ({ id: j.id, at: j.at, status: j.status, total: j.total, sent: j.sent, failed: j.failed, blocked: j.blocked, preview: j.preview })),
  };
}

function check(ru, uk) {
  ru = String(ru || '').trim(); uk = String(uk || '').trim();
  if (!ru) throw new Error('Напишите текст рассылки');
  if (ru.length > 3500 || uk.length > 3500) throw new Error('Текст слишком длинный (до 3500 символов)');
  return { ru: esc(ru), uk: esc(uk) };
}

async function test(adminId, ru, uk) {
  if (!bot.enabled) throw new Error('Бот не запущен: проверьте BOT_TOKEN');
  const t = check(ru, uk), u = store.db.users[adminId], L = (u && u.lang) || 'ru';
  try {
    await bot.tg('sendMessage', { chat_id: adminId, text: L === 'uk' && t.uk ? t.uk : t.ru, parse_mode: 'HTML', reply_markup: kb(L), link_preview_options: { is_disabled: true } });
  } catch (e) { throw new Error('Не получилось отправить вам тест. Откройте бота и нажмите Start. (' + e.message + ')'); }
}

function send(adminId, ru, uk) {
  if (!bot.enabled) throw new Error('Бот не запущен: проверьте BOT_TOKEN');
  const db = store.db;
  if (db.broadcasts.some(j => j.status === 'sending')) throw new Error('Сейчас уже идёт другая рассылка. Дождитесь её окончания');
  const t = check(ru, uk), ids = audience(db).map(u => u.id);
  if (!ids.length) throw new Error('Пока некому слать: никто не нажимал Start у бота');
  const job = { id: Date.now().toString(36), at: new Date().toISOString(), by: adminId, status: 'sending', total: ids.length, sent: 0, failed: 0, blocked: 0,
    ru: t.ru, uk: t.uk, preview: String(ru).trim().slice(0, 80), pending: ids };
  db.broadcasts.unshift(job); if (db.broadcasts.length > 30) db.broadcasts.length = 30;
  store.save(); run();
  return job;
}

async function run() {
  if (running) return; running = true;
  try {
    for (;;) {
      const db = store.db, job = db.broadcasts.find(j => j.status === 'sending');
      if (!job) break;
      let n = 0;
      while (job.pending.length) {
        const id = job.pending[0], u = db.users[id], L = (u && u.lang) || 'ru';
        try {
          await bot.tg('sendMessage', { chat_id: id, text: L === 'uk' && job.uk ? job.uk : job.ru, parse_mode: 'HTML', reply_markup: kb(L), link_preview_options: { is_disabled: true } });
          job.sent++; job.pending.shift();
        } catch (e) {
          if (e.retry) { await sleep(e.retry * 1000 + 300); continue; } // Telegram просит притормозить
          if (e.code === 403) { if (u) u.blocked = true; job.blocked++; } else job.failed++;
          job.pending.shift();
        }
        if (++n % 40 === 0) store.saveSoon();
        await sleep(45); // ~22 сообщения в секунду, лимит Telegram — 30
      }
      job.status = 'done'; job.doneAt = new Date().toISOString(); delete job.pending;
      store.save();
    }
  } finally { running = false; }
}

function start(s) { store = s; if (!store.db.broadcasts) store.db.broadcasts = []; if (bot.enabled) run(); } // продолжить после перезапуска

module.exports = { start, draft, state, test, send };
