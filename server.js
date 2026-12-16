'use strict';
// Telegram-бот на long polling, без внешних библиотек.
const fs = require('fs'), path = require('path');
const TX = require('./texts');

const TOKEN = process.env.BOT_TOKEN || '';
const API = (process.env.TG_API_BASE || 'https://api.telegram.org') + '/bot' + TOKEN + '/';
const WEBAPP_URL = (() => {
  let u = String(process.env.WEBAPP_URL || '').trim() ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? process.env.RAILWAY_PUBLIC_DOMAIN : '');
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u; // без https:// Telegram кнопку не принимает
  return u.replace(/^http:\/\//i, 'https://').replace(/\/+$/, '');
})();

class TgError extends Error { constructor(m, code) { super(m); this.code = code; } }
async function tg(method, params, ms) {
  const r = await fetch(API + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params || {}), signal: AbortSignal.timeout(ms || 20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) { const e = new TgError(method + ': ' + (j.description || r.status), j.error_code || r.status); e.retry = j.parameters && j.parameters.retry_after; throw e; }
  return j.result;
}

const esc = s => String(s == null ? '' : s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const langOf = code => (String(code || '').toLowerCase().startsWith('uk') ? 'uk' : 'ru');

let store; // { db, saveSoon }

function remember(from, extra) {
  if (!from || from.is_bot) return null;
  const users = store.db.users;
  const u = users[from.id] || (users[from.id] = { id: from.id, joinedAt: new Date().toISOString() });
  u.username = from.username || '';
  u.name = [from.first_name, from.last_name].filter(Boolean).join(' ');
  if (from.language_code) u.lang = langOf(from.language_code);
  u.lastSeen = new Date().toISOString();
  Object.assign(u, extra);
  store.saveSoon();
  return u;
}

function mainKeyboard(L) {
  const t = TX[L], rows = [];
  if (WEBAPP_URL) rows.push([{ text: t.btnShop, web_app: { url: WEBAPP_URL } }]);
  rows.push([{ text: t.btnAbout, callback_data: 'about' }, { text: t.btnSupport, callback_data: 'support' }]);
  return { inline_keyboard: rows };
}
function aboutKeyboard(L) {
  const t = TX[L], rows = [];
  if (WEBAPP_URL) rows.push([{ text: t.btnShop, web_app: { url: WEBAPP_URL } }]);
  rows.push([{ text: t.btnSupport, callback_data: 'support' }]);
  rows.push([{ text: t.btnBack, callback_data: 'menu' }]);
  return { inline_keyboard: rows };
}
function supportKeyboard(L) {
  const t = TX[L], rows = [];
  rows.push([{ text: t.btnWrite, url: 'https://t.me/' + TX.SUPPORT }]);
  if (WEBAPP_URL) rows.push([{ text: t.btnShop, web_app: { url: WEBAPP_URL } }]);
  rows.push([{ text: t.btnBack, callback_data: 'menu' }]);
  return { inline_keyboard: rows };
}
// Клавиатура запроса отзыва: кнопка ведёт в мини-апп сразу на раздел «Отзывы».
function reviewKeyboard(L) {
  const t = TX[L], rows = [];
  if (WEBAPP_URL) rows.push([{ text: t.btnReview, web_app: { url: WEBAPP_URL + '#reviews' } }]);
  return { inline_keyboard: rows };
}

// Экраны бота: у каждого своя картинка (assets/*.jpg), текст и кнопки.
const SCREENS = {
  menu:    { photo: 'welcome', text: L => TX[L].welcome, kb: mainKeyboard },
  about:   { photo: 'about',   text: L => TX[L].about,   kb: aboutKeyboard },
  support: { photo: 'support', text: L => TX[L].support, kb: supportKeyboard },
};
const fileIds = {}; // кэш file_id: после первой отправки Telegram хранит картинку у себя
function photoBlob(name) {
  return new Blob([fs.readFileSync(path.join(__dirname, 'assets', name + '.jpg'))], { type: 'image/jpeg' });
}
async function tgForm(method, fields, name) {
  const fd = new FormData();
  for (const k of Object.keys(fields)) fd.append(k, typeof fields[k] === 'object' ? JSON.stringify(fields[k]) : String(fields[k]));
  fd.append('photo', photoBlob(name), name + '.jpg');
  const r = await fetch(API + method, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) { const e = new TgError(method + ': ' + (j.description || r.status), j.error_code || r.status); throw e; }
  return j.result;
}
function rememberFileId(name, msg) {
  const ph = msg && msg.photo;
  if (ph && ph.length) fileIds[name] = ph[ph.length - 1].file_id;
}
async function sendScreen(chat, key, L) {
  const sc = SCREENS[key], caption = sc.text(L), markup = sc.kb(L);
  try {
    const f = { chat_id: chat, caption, parse_mode: 'HTML', reply_markup: markup };
    const m = fileIds[sc.photo]
      ? await tg('sendPhoto', Object.assign({ photo: fileIds[sc.photo] }, f))
      : await tgForm('sendPhoto', f, sc.photo);
    rememberFileId(sc.photo, m);
  } catch (e) {
    if (e.code === 403) throw e;
    console.error('sendPhoto:', e.message);
    await tg('sendMessage', { chat_id: chat, text: caption, parse_mode: 'HTML', reply_markup: markup, link_preview_options: { is_disabled: true } });
  }
}
async function showScreen(chat, mid, key, L, wasPhoto) {
  const sc = SCREENS[key], caption = sc.text(L), markup = sc.kb(L);
  try {
    if (!wasPhoto) throw new TgError('not a photo message', 400);
    if (fileIds[sc.photo]) {
      await tg('editMessageMedia', { chat_id: chat, message_id: mid, reply_markup: markup,
        media: { type: 'photo', media: fileIds[sc.photo], caption, parse_mode: 'HTML' } });
    } else {
      const m = await tgForm('editMessageMedia', { chat_id: chat, message_id: mid, reply_markup: markup,
        media: { type: 'photo', media: 'attach://photo', caption, parse_mode: 'HTML' } }, sc.photo);
      rememberFileId(sc.photo, m);
    }
  } catch (e) {
    if (/not modified/i.test(e.message)) return;
    await sendScreen(chat, key, L);
    await tg('deleteMessage', { chat_id: chat, message_id: mid }).catch(() => {});
  }
}

async function onMessage(m) {
  if (!m.chat || m.chat.type !== 'private') return;
  const u = remember(m.from, { blocked: false });
  if (!u) return;
  const L = u.lang || 'ru';
  await sendScreen(m.chat.id, 'menu', L)
    .catch(e => { if (e.code === 403) { remember(m.from, { blocked: true }); return; } throw e; });
}

async function onCallback(c) {
  const u = remember(c.from, { blocked: false });
  const L = (u && u.lang) || 'ru';
  const chat = c.message && c.message.chat && c.message.chat.id, mid = c.message && c.message.message_id;
  if (!chat) return;

  // callback от кнопки «⭐ Попросить отзыв» в сообщении менеджеру:
  // data = 'rv_<userId>_<lang>'
  if (c.data && c.data.startsWith('rv_')) {
    const parts = c.data.split('_');
    const targetId = Number(parts[1]);
    const targetLang = parts[2] === 'uk' ? 'uk' : 'ru';
    if (!Number.isFinite(targetId) || targetId <= 0) {
      await tg('answerCallbackQuery', { callback_query_id: c.id, text: 'Некорректный ID', show_alert: false }).catch(() => {});
      return;
    }
    const ok = await askReview(targetId, targetLang);
    await tg('answerCallbackQuery', {
      callback_query_id: c.id,
      text: ok ? '✅ Запрос отзыва отправлен покупателю' : '❌ Не удалось отправить (возможно, заблокировал бота)',
      show_alert: !ok
    }).catch(() => {});
    // Помечаем кнопку как использованную (убираем её, чтобы не спамить)
    if (ok && mid) {
      try {
        await tg('editMessageReplyMarkup', { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: [[
          { text: '✅ Отзыв запрошен', callback_data: 'noop' }
        ]] } });
      } catch (_) {}
    }
    return;
  }

  if (c.data === 'noop') {
    await tg('answerCallbackQuery', { callback_query_id: c.id }).catch(() => {});
    return;
  }

  await tg('answerCallbackQuery', { callback_query_id: c.id }).catch(() => {});
  const key = c.data === 'about' ? 'about' : c.data === 'support' ? 'support' : 'menu';
  await showScreen(chat, mid, key, L, !!(c.message.photo && c.message.photo.length));
}

function onMyChatMember(x) {
  if (!x.chat || x.chat.type !== 'private') return;
  const st = x.new_chat_member && x.new_chat_member.status;
  if (st === 'kicked' || st === 'left') remember(x.from, { blocked: true });
  else if (st === 'member') remember(x.from, { blocked: false });
}

async function handle(u) {
  if (u.message) return onMessage(u.message);
  if (u.callback_query) return onCallback(u.callback_query);
  if (u.my_chat_member) return onMyChatMember(u.my_chat_member);
}

let running = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function loop() {
  let offset = 0;
  while (running) {
    try {
      const ups = await tg('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'callback_query', 'my_chat_member'] }, 45000);
      for (const u of ups) {
        offset = u.update_id + 1;
        handle(u).catch(e => console.error('bot:', e.message));
      }
    } catch (e) {
      if (!running) break;
      console.error('bot poll:', e.message);
      await sleep(e.code === 409 ? 5000 : 3000);
    }
  }
}

async function start(s) {
  store = s;
  if (!TOKEN) { console.warn('! BOT_TOKEN не задан: бот не запущен'); return; }
  if (!WEBAPP_URL) console.warn('! Не знаю адрес магазина: задайте WEBAPP_URL (https://...). Без него кнопки «Открыть магазин» не будет');
  try {
    const me = await tg('getMe');
    console.log('Бот @' + me.username + ' запущен');
    await tg('deleteWebhook');
    await tg('setMyCommands', { commands: [{ command: 'start', description: 'Главное меню' }] });
    if (WEBAPP_URL) await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Магазин', web_app: { url: WEBAPP_URL } } });
  } catch (e) { console.error('Не удалось подключиться к Telegram:', e.message); }
  running = true; loop();
}
function stop() { running = false; }

async function sendTo(ids, text, markup) {
  let ok = false;
  for (const id of ids) {
    try { await tg('sendMessage', { chat_id: id, text, parse_mode: 'HTML', reply_markup: markup, link_preview_options: { is_disabled: true } }); ok = true; }
    catch (e) {
      if (markup && /BUTTON/i.test(e.message)) {
        try { await tg('sendMessage', { chat_id: id, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }); ok = true; continue; } catch (e2) { e = e2; }
      }
      console.error('Не доставлено ' + id + ': ' + e.message);
    }
  }
  return ok;
}

/* ============================================================
   Запрос отзыва у покупателя
   ============================================================ */

/**
 * Отправляет покупателю просьбу оставить отзыв с кнопкой, ведущей в раздел «Отзывы».
 * @param {number|string} chatId — Telegram ID покупателя
 * @param {string}        lang   — "ru" | "uk"
 * @returns {Promise<boolean>}
 */
async function askReview(chatId, lang) {
  if (!chatId) return false;
  if (!WEBAPP_URL) {
    console.warn('[askReview] WEBAPP_URL не задан — кнопка не сработает');
  }
  const L = (lang === 'uk') ? 'uk' : 'ru';
  const t = TX[L];
  try {
    await tg('sendMessage', {
      chat_id: chatId,
      text: t.reviewAsk,
      parse_mode: 'HTML',
      reply_markup: reviewKeyboard(L),
      link_preview_options: { is_disabled: true }
    });
    return true;
  } catch (e) {
    if (e.code === 403) {
      try {
        if (store && store.db && store.db.users && store.db.users[chatId]) {
          store.db.users[chatId].blocked = true;
          store.saveSoon();
        }
      } catch (_) {}
    }
    console.error('[askReview] send failed:', e.message);
    return false;
  }
}

module.exports = {
  start, stop, tg, sendTo, askReview, esc, langOf,
  enabled: !!TOKEN, webappUrl: WEBAPP_URL
};
