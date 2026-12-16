'use strict';
// Telegram-бот на long polling, без внешних библиотек.
const fs = require('fs'), path = require('path');
const TX = require('./texts'), pricing = require('./pricing'), { formatAuthor } = require('./reviews');

const TOKEN = process.env.BOT_TOKEN || '';
const API = (process.env.TG_API_BASE || 'https://api.telegram.org') + '/bot' + TOKEN + '/';
const WEBAPP_URL = (() => {
  let u = String(process.env.WEBAPP_URL || '').trim() ||
    (process.env.RAILWAY_PUBLIC_DOMAIN ? process.env.RAILWAY_PUBLIC_DOMAIN : '');
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u; // без https:// Telegram кнопку не принимает
  return u.replace(/^http:\/\//i, 'https://').replace(/\/+$/, '');
})();
const REVIEWS_URL = WEBAPP_URL ? WEBAPP_URL + '?tab=reviews' : '';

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

let store; // { db, saveSoon, save, isMgr }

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
  if (WEBAPP_URL) {
    rows.push([{ text: t.btnShop, web_app: { url: WEBAPP_URL } }]);
    rows.push([{ text: t.btnReviews, web_app: { url: REVIEWS_URL } }]);
  }
  rows.push([{ text: t.btnAbout, callback_data: 'about' }, { text: t.btnSupport, callback_data: 'support' }]);
  return { inline_keyboard: rows };
}
function aboutKeyboard(L) {
  const t = TX[L], rows = [];
  if (WEBAPP_URL) {
    rows.push([{ text: t.btnShop, web_app: { url: WEBAPP_URL } }]);
    rows.push([{ text: t.btnReviews, web_app: { url: REVIEWS_URL } }]);
  }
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

// Экраны бота: у каждого своя картинка (assets/*.jpg), текст и кнопки.
const SCREENS = {
  menu:    { photo: 'welcome', text: L => TX[L].welcome, kb: mainKeyboard },
  about:   { photo: 'about',   text: L => TX[L].about,   kb: aboutKeyboard },
  support: { photo: 'support', text: L => TX[L].support, kb: supportKeyboard },
};
const fileIds = {}; // кэш file_id: после первой отправки Telegram хранит картинку у себя
function photoBlob(name) {
  const p = fs.existsSync(path.join(__dirname, 'assets', name + '.jpg'))
    ? path.join(__dirname, 'assets', name + '.jpg')
    : path.join(__dirname, name + '.jpg');
  return new Blob([fs.readFileSync(p)], { type: 'image/jpeg' });
}
// Запрос к Telegram с загрузкой файла (multipart), нужен для отправки фото с диска.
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
// Отправить экран новым сообщением (фото + подпись + кнопки). Если фото не вышло — просто текст.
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
// Заменить картинку и текст в том же сообщении (кнопки «О нас», «Поддержка», «Назад»).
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
    // Старое текстовое сообщение (до обновления бота) нельзя превратить в фото: шлём новое и убираем старое.
    await sendScreen(chat, key, L);
    await tg('deleteMessage', { chat_id: chat, message_id: mid }).catch(() => {});
  }
}

function stripTgUrls(markup) {
  if (!markup || !Array.isArray(markup.inline_keyboard)) return undefined;
  const rows = markup.inline_keyboard
    .map(r => r.filter(b => !(b.url && b.url.startsWith('tg://'))))
    .filter(r => r.length);
  return rows.length ? { inline_keyboard: rows } : undefined;
}

function orderMgrText(order, statusLine) {
  const lines = (order.lines || []).map(pricing.lineText).join('\n');
  const sum = pricing.totalText({ usd: order.usd, uah: order.uah });
  const head = '🛒 <b>Новый заказ #' + order.id + '</b>' + (statusLine ? '\n' + statusLine : '');
  return head + '\n\n👤 ' + esc(order.name) + '\n🔗 ' + (order.username ? '@' + esc(order.username) : 'без username, ID ' + order.userId) +
    '\n\n<b>Товары:</b>\n' + esc(lines) + '\n\n<b>Сумма:</b> ' + esc(sum);
}

function orderMgrMarkup(order) {
  const rows = [[{ text: '✉️ Написать клиенту', url: order.username ? 'https://t.me/' + order.username : 'tg://user?id=' + order.userId }]];
  if (!order.reviewRequested) {
    rows.push([{ text: '✅ Принял и написал · Запросить отзыв', callback_data: 'rev_req:' + order.id }]);
  }
  return { inline_keyboard: rows };
}

function orderTag(order) {
  if (!order || !Array.isArray(order.lines) || !order.lines.length) return '';
  const hasPod = order.lines.some(l => String(l.id).startsWith('pod'));
  const hasLiq = order.lines.some(l => !String(l.id).startsWith('pod'));
  if (hasPod && hasLiq) return 'Поды + жидкости';
  if (hasPod) return order.lines[0].name;
  const totalQty = order.lines.reduce((a, l) => a + (l.qty || 0), 0);
  return 'Жидкости · ' + (totalQty || 10) + ' шт.';
}

function reviewPromptMarkup(orderId, L) {
  const stars = [5, 4, 3, 2, 1].map(n => ({ text: n + '⭐', callback_data: 'rev_star:' + n + ':' + orderId }));
  return { inline_keyboard: [stars, [{ text: TX[L].revSkipBtn, callback_data: 'rev_skip:' + orderId }]] };
}

async function requestOrderReview(order, actorId) {
  if (!TOKEN) return { ok: false, error: 'Бот не запущен' };
  const users = store.db.users;
  const u = users[order.userId] || (users[order.userId] = {
    id: order.userId,
    username: order.username || '',
    name: order.name || '',
    lang: order.lang || 'ru',
    joinedAt: new Date().toISOString(),
  });
  const L = order.lang || u.lang || 'ru';
  const text = TX[L].revPrompt.replace('{id}', order.id);
  try {
    await tg('sendMessage', {
      chat_id: order.userId,
      text,
      parse_mode: 'HTML',
      reply_markup: reviewPromptMarkup(order.id, L),
      link_preview_options: { is_disabled: true },
    });
    u.blocked = false;
    u.awaitingReview = { orderId: order.id, stars: 5, requestedAt: Date.now() };
    order.accepted = true;
    order.acceptedAt = order.acceptedAt || new Date().toISOString();
    order.acceptedBy = actorId || order.acceptedBy || null;
    order.reviewRequested = true;
    store.save();
    return { ok: true };
  } catch (e) {
    if (e.code === 403) { u.blocked = true; store.saveSoon(); }
    return { ok: false, error: e.message };
  }
}

async function onMessage(m) {
  if (!m.chat || m.chat.type !== 'private') return;
  const u = remember(m.from, { blocked: false });
  if (!u) return;
  const L = u.lang || 'ru';
  const txt = typeof m.text === 'string' ? m.text.trim() : '';

  if (/^\/(start|menu)\b/i.test(txt)) {
    if (u.awaitingReview) { delete u.awaitingReview; store.saveSoon(); }
    await sendScreen(m.chat.id, 'menu', L)
      .catch(e => { if (e.code === 403) { remember(m.from, { blocked: true }); return; } throw e; });
    return;
  }

  if (u.awaitingReview) {
    if (!txt) {
      await tg('sendMessage', { chat_id: m.chat.id, text: TX[L].revNeedText, parse_mode: 'HTML' }).catch(() => {});
      return;
    }
    const cleanText = txt.replace(/\s+/g, ' ').slice(0, 600);
    const order = (store.db.orders || []).find(o => o.id === u.awaitingReview.orderId);
    const rev = {
      id: 'u_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      author: formatAuthor(m.from),
      stars: Math.min(5, Math.max(1, Number(u.awaitingReview.stars) || 5)),
      tag: orderTag(order),
      text: cleanText,
      userId: m.from.id,
      orderId: u.awaitingReview.orderId || null,
    };
    if (!Array.isArray(store.db.reviews)) store.db.reviews = [];
    store.db.reviews.unshift(rev);
    if (order) order.reviewLeft = true;
    delete u.awaitingReview;
    store.save();
    const markup = WEBAPP_URL
      ? { inline_keyboard: [[{ text: TX[L].btnGoReviews, web_app: { url: REVIEWS_URL } }]] }
      : undefined;
    await tg('sendMessage', {
      chat_id: m.chat.id,
      text: TX[L].revThanks,
      parse_mode: 'HTML',
      reply_markup: markup,
      link_preview_options: { is_disabled: true },
    }).catch(e => { if (e.code === 403) remember(m.from, { blocked: true }); });
    return;
  }

  await sendScreen(m.chat.id, 'menu', L)
    .catch(e => { if (e.code === 403) { remember(m.from, { blocked: true }); return; } throw e; });
}

async function editMgrOrderMsg(chat, mid, order, statusLine) {
  const text = orderMgrText(order, statusLine);
  const markup = orderMgrMarkup(order);
  try {
    await tg('editMessageText', { chat_id: chat, message_id: mid, text, parse_mode: 'HTML', reply_markup: markup, link_preview_options: { is_disabled: true } });
  } catch (e) {
    if (/not modified/i.test(e.message)) return;
    if (/BUTTON/i.test(e.message)) {
      await tg('editMessageText', { chat_id: chat, message_id: mid, text, parse_mode: 'HTML', reply_markup: stripTgUrls(markup), link_preview_options: { is_disabled: true } }).catch(() => {});
    }
  }
}

async function onCallback(c) {
  const u = remember(c.from, { blocked: false });
  const L = (u && u.lang) || 'ru';
  const chat = c.message && c.message.chat && c.message.chat.id, mid = c.message && c.message.message_id;
  const data = String(c.data || '');

  if (data.startsWith('rev_req:')) {
    if (!store.isMgr || !store.isMgr(c.from.id)) {
      await tg('answerCallbackQuery', { callback_query_id: c.id, text: 'Нет доступа', show_alert: true }).catch(() => {});
      return;
    }
    const orderId = Number(data.slice(8));
    const order = (store.db.orders || []).find(o => o.id === orderId);
    if (!order) {
      await tg('answerCallbackQuery', { callback_query_id: c.id, text: 'Заказ не найден', show_alert: true }).catch(() => {});
      return;
    }
    if (order.reviewRequested) {
      await tg('answerCallbackQuery', { callback_query_id: c.id, text: 'Запрос на отзыв уже отправлен' }).catch(() => {});
      if (chat && mid) await editMgrOrderMsg(chat, mid, order, '✅ <b>Заказ принят · Запрос на отзыв отправлен</b>');
      return;
    }
    const res = await requestOrderReview(order, c.from.id);
    if (res.ok) {
      await tg('answerCallbackQuery', { callback_query_id: c.id, text: 'Запрос на отзыв отправлен клиенту ✅' }).catch(() => {});
      if (chat && mid) await editMgrOrderMsg(chat, mid, order, '✅ <b>Заказ принят · Запрос на отзыв отправлен</b>');
    } else {
      await tg('answerCallbackQuery', { callback_query_id: c.id, text: 'Не удалось написать клиенту: ' + res.error, show_alert: true }).catch(() => {});
    }
    return;
  }

  if (data.startsWith('rev_star:')) {
    const parts = data.split(':');
    const stars = Math.min(5, Math.max(1, Number(parts[1]) || 5));
    const orderId = Number(parts[2]) || (u && u.awaitingReview && u.awaitingReview.orderId) || null;
    if (u) {
      u.awaitingReview = { orderId, stars, requestedAt: Date.now() };
      store.saveSoon();
    }
    await tg('answerCallbackQuery', { callback_query_id: c.id, text: '⭐'.repeat(stars) }).catch(() => {});
    if (chat && mid) {
      const txt = TX[L].revStarChosen.replace('{stars}', '⭐'.repeat(stars));
      await tg('editMessageText', {
        chat_id: chat,
        message_id: mid,
        text: txt,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: TX[L].revSkipBtn, callback_data: 'rev_skip:' + (orderId || 0) }]] },
      }).catch(() => {});
    }
    return;
  }

  if (data.startsWith('rev_skip:')) {
    if (u && u.awaitingReview) { delete u.awaitingReview; store.saveSoon(); }
    await tg('answerCallbackQuery', { callback_query_id: c.id }).catch(() => {});
    if (chat && mid) {
      const kb = WEBAPP_URL
        ? { inline_keyboard: [[{ text: TX[L].btnReviews, web_app: { url: REVIEWS_URL } }], [{ text: TX[L].btnShop, web_app: { url: WEBAPP_URL } }]] }
        : undefined;
      await tg('editMessageText', { chat_id: chat, message_id: mid, text: TX[L].revSkipped, parse_mode: 'HTML', reply_markup: kb }).catch(() => {});
    }
    return;
  }

  await tg('answerCallbackQuery', { callback_query_id: c.id }).catch(() => {});
  if (!chat) return;
  const key = data === 'about' ? 'about' : data === 'support' ? 'support' : 'menu';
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
      await sleep(e.code === 409 ? 5000 : 3000); // 409: ещё работает старая копия при передеплое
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

// Отправка сообщения людям; возвращает true, если дошло хотя бы одному.
async function sendTo(ids, text, markup) {
  let ok = false;
  for (const id of ids) {
    try { await tg('sendMessage', { chat_id: id, text, parse_mode: 'HTML', reply_markup: markup, link_preview_options: { is_disabled: true } }); ok = true; }
    catch (e) {
      if (markup && /BUTTON/i.test(e.message)) { // у клиента закрыт профиль для ссылки по ID — оставляем только callback-кнопки или шлём без кнопок
        const fallback = stripTgUrls(markup);
        try { await tg('sendMessage', { chat_id: id, text, parse_mode: 'HTML', reply_markup: fallback, link_preview_options: { is_disabled: true } }); ok = true; continue; } catch (e2) { e = e2; }
      }
      console.error('Не доставлено ' + id + ': ' + e.message);
    }
  }
  return ok;
}

module.exports = { start, stop, tg, sendTo, esc, langOf, orderMgrText, orderMgrMarkup, requestOrderReview, enabled: !!TOKEN, webappUrl: WEBAPP_URL };
