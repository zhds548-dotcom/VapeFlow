'use strict';
// VapeFlow: сервер мини-аппа и админки. Без внешних зависимостей (только Node 18+).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib');

const PORT = +process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || '';
// ADMIN_ID: Telegram ID владельца (можно несколько через запятую). Владелец может добавлять других админов.
const OWNERS = (process.env.ADMIN_ID || '').split(/[\s,;]+/).filter(x => /^\d+$/.test(x)).map(Number);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
// MANAGER_ID: Telegram ID менеджера(ов), кому бот присылает заказы (по умолчанию — владельцы).
const MANAGERS = (process.env.MANAGER_ID || '').split(/[\s,;]+/).filter(x => /^\d+$/.test(x)).map(Number);
// DEV-режим только для проверки на своём компьютере: без токена и не на Railway.
const DEV = process.env.DEV === '1' && !BOT_TOKEN && !process.env.RAILWAY_ENVIRONMENT;

const bot = require('./bot'), broadcast = require('./broadcast'), pricing = require('./pricing'), TX = require('./texts'), { SEED_REVIEWS } = require('./reviews');
const CATALOG = JSON.parse(fs.readFileSync(path.join(__dirname, 'catalog.json'), 'utf8'));
const LIQ = new Map(CATALOG.liquids.map(x => [x.id, x]));
const POD = new Map(CATALOG.pods.map(x => [x.id, x]));
const isItem = id => LIQ.has(id) || POD.has(id);

// ---------- хранилище (JSON-файл) ----------
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { settings: Object.assign({}, CATALOG.defaults), stock: {}, hidden: {}, pods: {}, promos: [], admins: [], users: {}, orders: [], orderSeq: 1000, broadcasts: [], reviews: [], reviewsSeeded: false };
try {
  const j = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  db = Object.assign(db, j);
  db.settings = Object.assign({}, CATALOG.defaults, j.settings);
} catch (e) { /* первый запуск */ }
if (!Array.isArray(db.reviews)) db.reviews = [];
if (db.reviewsSeededVer !== 2) {
  const custom = db.reviews.filter(r => !String(r.id || '').startsWith('seed_'));
  db.reviews = custom.concat(SEED_REVIEWS.map(r => Object.assign({}, r)));
  db.reviewsSeeded = true;
  db.reviewsSeededVer = 2;
}
let soon = null;
function saveSoon() { if (!soon) soon = setTimeout(() => { soon = null; save(); }, 1500); }
function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
}

// ---------- проверка Telegram initData ----------
function verifyInit(raw) {
  if (!BOT_TOKEN || typeof raw !== 'string' || raw.length > 4096) return null;
  const p = new URLSearchParams(raw);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => k + '=' + v).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dcs).digest('hex');
  const a = Buffer.from(calc), b = Buffer.from(hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const age = Date.now() / 1000 - Number(p.get('auth_date') || 0);
  if (!(age < 172800)) return null; // не старше 48 часов
  try { const u = JSON.parse(p.get('user') || ''); return u && Number.isInteger(u.id) ? u : null; } catch (e) { return null; }
}
function authUser(req) {
  if (req._u !== undefined) return req._u;
  let u = null;
  const init = req.headers['x-init-data'];
  if (init) u = verifyInit(init);
  const dev = req.headers['x-dev-id'];
  if (!u && DEV && /^\d{1,15}$/.test(dev || '')) u = { id: Number(dev), first_name: String(req.headers['x-dev-name'] || 'Dev').slice(0, 40), username: String(req.headers['x-dev-user'] || '').replace(/\W/g, '').slice(0, 32), language_code: 'ru' };
  return (req._u = u);
}
function userId(req) { const u = authUser(req); return u ? u.id : null; }
function role(id) {
  if (id == null) return { admin: false, owner: false };
  const owner = OWNERS.includes(id);
  return { owner, admin: owner || db.admins.some(a => a.id === id) };
}

// ---------- ответы ----------
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((ok, fail) => {
    let n = 0; const ch = [];
    req.on('data', c => { n += c.length; if (n > 65536) { fail(new HttpError(413, 'Слишком большой запрос')); req.destroy(); } else ch.push(c); });
    req.on('end', () => { try { ok(ch.length ? JSON.parse(Buffer.concat(ch).toString('utf8')) : {}); } catch (e) { fail(new HttpError(400, 'Некорректный запрос')); } });
    req.on('error', fail);
  });
}

// ---------- проверка данных ----------
function num(v, min, max, dec, label) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label}: число от ${min} до ${max}`);
  const k = Math.pow(10, dec); return Math.round(n * k) / k;
}
function str(v, max, label, req) {
  const s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  if (req && !s) throw new HttpError(400, `${label}: заполните`);
  if (s.length > max) throw new HttpError(400, `${label}: не длиннее ${max} символов`);
  return s;
}
function isoOrNull(v, label) {
  if (v == null || v === '') return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t)) throw new HttpError(400, `${label}: неверная дата`);
  return new Date(t).toISOString();
}
function cleanPromo(b, old) {
  const kind = b.kind === 'minqty' ? 'minqty' : b.kind === 'percent' ? 'percent' : null;
  if (!kind) throw new HttpError(400, 'Выберите тип акции');
  const g = b.target || {};
  let target;
  if (kind === 'minqty') {
    if (g.type !== 'liquids' && g.type !== 'pods') throw new HttpError(400, 'Для опта выберите жидкости или поды');
    target = { type: g.type, cats: [], items: [] };
  } else if (['all', 'liquids', 'pods'].includes(g.type)) {
    target = { type: g.type, cats: [], items: [] };
  } else if (g.type === 'cats') {
    const cats = [...new Set((g.cats || []).map(String))].filter(c => CATALOG.cats.includes(c));
    if (!cats.length) throw new HttpError(400, 'Выберите хотя бы одну категорию');
    target = { type: 'cats', cats, items: [] };
  } else if (g.type === 'items') {
    const items = [...new Set((g.items || []).map(String))].filter(isItem);
    if (!items.length) throw new HttpError(400, 'Выберите хотя бы один товар');
    target = { type: 'items', cats: [], items };
  } else throw new HttpError(400, 'Выберите, на что действует акция');
  const p = {
    id: old ? old.id : crypto.randomBytes(4).toString('hex'),
    name: str(b.name, 80, 'Название', true),
    nameUk: str(b.nameUk, 80, 'Название (UA)', false),
    kind, target,
    percent: kind === 'percent' ? Math.round(num(b.percent, 1, 90, 0, 'Скидка, %')) : 0,
    minQty: kind === 'minqty' ? Math.round(num(b.minQty, 1, 1000, 0, 'Опт от, шт.')) : 0,
    from: isoOrNull(b.from, 'Начало'),
    to: isoOrNull(b.to, 'Конец'),
    enabled: b.enabled !== false,
    createdAt: old ? old.createdAt : new Date().toISOString(),
  };
  if (p.from && p.to && Date.parse(p.to) <= Date.parse(p.from)) throw new HttpError(400, 'Конец акции должен быть позже начала');
  return p;
}

// ---------- представления ----------
const pubReviews = () => db.reviews.map(r => ({ id: r.id, author: r.author, stars: r.stars, tag: r.tag || '', text: r.text || '', ru: r.ru || '', uk: r.uk || '' }));
function publicConfig(id) {
  const now = Date.now();
  return {
    now,
    me: role(id),
    settings: db.settings,
    stock: db.stock,
    hidden: db.hidden,
    pods: db.pods,
    // отдаём включённые и ещё не закончившиеся акции; даты проверяет сам мини-апп
    promos: db.promos.filter(p => p.enabled && !(p.to && Date.parse(p.to) <= now)),
    reviews: pubReviews(),
  };
}
function adminState(id) {
  return {
    now: Date.now(),
    me: Object.assign({ id }, role(id)),
    settings: db.settings,
    stock: db.stock,
    hidden: db.hidden,
    pods: db.pods,
    promos: db.promos,
    admins: db.admins,
    owners: OWNERS,
    orders: db.orders.slice(-50).reverse(),
    reviews: pubReviews(),
  };
}

// ---------- маршруты ----------
const routes = {};
const get = (p, fn) => (routes['GET ' + p] = fn);
const post = (p, fn) => (routes['POST ' + p] = fn);
const ADMIN = { admin: true }, OWNER = { owner: true };

get('/api/config', (req, id) => publicConfig(id));
get('/healthz', () => ({ ok: true }));

const pickFile = (...parts) => parts.map(p => path.join(__dirname, ...p)).find(p => fs.existsSync(p)) || path.join(__dirname, ...parts[0]);
get('/api/admin/ui', () => ({
  html: fs.readFileSync(pickFile(['admin', 'ui.html'], ['ui.html']), 'utf8'),
  js: fs.readFileSync(pickFile(['admin', 'ui.js'], ['ui.js']), 'utf8'),
}));
get('/api/admin/state', (req, id) => adminState(id));

post('/api/admin/stock', (b, id) => {
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter(isItem);
  if (!ids.length) throw new HttpError(400, 'Нет товаров');
  ids.forEach(i => { if (b.stock) delete db.stock[i]; else db.stock[i] = false; });
  save(); return { state: adminState(id) };
});
post('/api/admin/hidden', (b, id) => {
  const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).filter(isItem);
  if (!ids.length) throw new HttpError(400, 'Нет товаров');
  ids.forEach(i => { if (b.hidden) db.hidden[i] = true; else delete db.hidden[i]; });
  save(); return { state: adminState(id) };
});
post('/api/admin/prices', (b, id) => {
  const s = b.settings || {};
  const settings = {
    price: num(s.price, 0.01, 10000, 2, 'Цена банки, $'),
    uah: num(s.uah, 1, 1000000, 2, 'Цена банки, ₴'),
    liqMin: Math.round(num(s.liqMin, 1, 1000, 0, 'Опт на жидкости от')),
    podOpt: Math.round(num(s.podOpt, 1, 1000, 0, 'Опт на поды от')),
  };
  const pods = {};
  for (const [pid, v] of Object.entries(b.pods || {})) {
    const def = POD.get(pid); if (!def) continue;
    const o = { r: num(v.r, 1, 1000000, 2, 'Розница ₴'), o: num(v.o, 1, 1000000, 2, 'Опт ₴'), rd: num(v.rd, 0.01, 100000, 2, 'Розница $'), od: num(v.od, 0.01, 100000, 2, 'Опт $') };
    if (o.r !== def.r || o.o !== def.o || o.rd !== def.rd || o.od !== def.od) pods[pid] = o;
  }
  db.settings = settings; db.pods = pods;
  save(); return { state: adminState(id) };
});
post('/api/admin/promo', (b, id) => {
  let old = null;
  if (b.id) { old = db.promos.find(p => p.id === b.id); if (!old) throw new HttpError(404, 'Акция не найдена'); }
  if (!old && db.promos.length >= 200) throw new HttpError(400, 'Слишком много акций, удалите старые');
  const p = cleanPromo(b, old);
  if (old) db.promos[db.promos.indexOf(old)] = p; else db.promos.unshift(p);
  save(); return { state: adminState(id), id: p.id };
});
post('/api/admin/promo/toggle', (b, id) => {
  const p = db.promos.find(x => x.id === b.id); if (!p) throw new HttpError(404, 'Акция не найдена');
  p.enabled = !!b.enabled; save(); return { state: adminState(id) };
});
post('/api/admin/promo/delete', (b, id) => {
  const n = db.promos.length; db.promos = db.promos.filter(x => x.id !== b.id);
  if (db.promos.length === n) throw new HttpError(404, 'Акция не найдена');
  save(); return { state: adminState(id) };
});
post('/api/admin/admins/add', (b, id) => {
  const uid = Number(b.id);
  if (!Number.isInteger(uid) || uid <= 0 || uid > 1e13) throw new HttpError(400, 'Telegram ID — только цифры');
  if (OWNERS.includes(uid) || db.admins.some(a => a.id === uid)) throw new HttpError(400, 'Этот админ уже добавлен');
  if (db.admins.length >= 50) throw new HttpError(400, 'Слишком много админов');
  db.admins.push({ id: uid, name: str(b.name, 40, 'Имя', false) || String(uid), addedAt: new Date().toISOString(), addedBy: id });
  save(); return { state: adminState(id) };
});
post('/api/admin/admins/remove', (b, id) => {
  const uid = Number(b.id), n = db.admins.length;
  db.admins = db.admins.filter(a => a.id !== uid);
  if (db.admins.length === n) throw new HttpError(404, 'Админ не найден');
  save(); return { state: adminState(id) };
});

get('/api/admin/broadcast/state', () => broadcast.state());
post('/api/admin/broadcast/draft', b => {
  const p = db.promos.find(x => x.id === b.promoId); if (!p) throw new HttpError(404, 'Акция не найдена');
  return broadcast.draft(p);
});
post('/api/admin/broadcast/test', async (b, id) => {
  try { await broadcast.test(id, b.ru, b.uk); } catch (e) { throw new HttpError(400, e.message); }
  return { ok: true };
});
post('/api/admin/broadcast/send', (b, id) => {
  if (b.confirm !== true) throw new HttpError(400, 'Нужно подтверждение');
  try { broadcast.send(id, b.ru, b.uk); } catch (e) { throw new HttpError(400, e.message); }
  return broadcast.state();
});
post('/api/admin/orders/request-review', async (b, id) => {
  const orderId = Number(b.id);
  const order = db.orders.find(o => o.id === orderId);
  if (!order) throw new HttpError(404, 'Заказ не найден');
  if (order.reviewRequested) return { state: adminState(id), already: true };
  const r = await bot.requestOrderReview(order, id);
  if (!r.ok) throw new HttpError(400, 'Не удалось написать клиенту: ' + r.error);
  return { state: adminState(id), ok: true };
});
post('/api/admin/reviews/add', (b, id) => {
  const author = str(b.author, 40, 'Имя автора', true);
  const stars = Math.round(num(b.stars == null ? 5 : b.stars, 1, 5, 0, 'Оценка'));
  const tag = str(b.tag, 50, 'Покупка', false);
  const text = str(b.text, 600, 'Текст отзыва', true);
  db.reviews.unshift({ id: 'a_' + crypto.randomBytes(4).toString('hex'), author, stars, tag, text });
  save();
  return { state: adminState(id) };
});
post('/api/admin/reviews/delete', (b, id) => {
  const rid = String(b.id || '');
  const n = db.reviews.length;
  db.reviews = db.reviews.filter(r => r.id !== rid);
  if (db.reviews.length === n) throw new HttpError(404, 'Отзыв не найден');
  save();
  return { state: adminState(id) };
});

const lastOrder = new Map();
const NAME = u => [u.first_name, u.last_name].filter(Boolean).join(' ') || 'без имени';
post('/api/order', async (b, id, req) => {
  if (id == null) throw new HttpError(401, 'Откройте магазин из Telegram, чтобы оформить заказ');
  const now = Date.now();
  if (now - (lastOrder.get(id) || 0) < 8000) throw new HttpError(429, 'Подождите несколько секунд');
  let calc;
  try { calc = pricing.compute(db, b.cart, now); }
  catch (e) { if (e instanceof pricing.OrderError) throw new HttpError(409, e.message); throw e; }
  if (lastOrder.size > 5000) lastOrder.clear();
  lastOrder.set(id, now);
  const u = authUser(req), L = b.lang === 'uk' ? 'uk' : 'ru';
  const num = ++db.orderSeq;
  const order = { id: num, userId: id, username: u.username || '', name: NAME(u), lang: L, lines: calc.lines, usd: calc.usd, uah: calc.uah, createdAt: new Date(now).toISOString(), delivered: false };
  db.orders.push(order); if (db.orders.length > 500) db.orders.splice(0, db.orders.length - 500);

  const lines = calc.lines.map(pricing.lineText).join('\n');
  const custText = TX[L].ord + num + '\n\n' + TX[L].items + '\n' + lines + '\n\n' + TX[L].sum + pricing.totalText(calc);
  const mgrText = bot.orderMgrText(order);
  const targets = MANAGERS.length ? MANAGERS : OWNERS;
  const markup = bot.orderMgrMarkup(order);
  order.delivered = bot.enabled && targets.length ? await bot.sendTo(targets, mgrText, markup) : false;
  if (!order.delivered) console.warn('! Заказ #' + num + ' не доставлен менеджеру (проверьте MANAGER_ID и что менеджер нажал /start у бота)');
  save();
  if (bot.enabled) bot.sendTo([id], TX[L].custDone).catch(() => {});
  return { ok: true, id: num, text: custText, delivered: order.delivered };
});

const NEEDS_OWNER = new Set(['/api/admin/admins/add', '/api/admin/admins/remove']);

// ---------- страница мини-аппа ----------
const INDEX = pickFile(['public', 'index.html'], ['index.html']);
let indexCache = null;
function indexPage() {
  const st = fs.statSync(INDEX);
  if (!indexCache || indexCache.m !== st.mtimeMs) {
    const raw = fs.readFileSync(INDEX);
    indexCache = { m: st.mtimeMs, raw, gz: zlib.gzipSync(raw, { level: 9 }) };
  }
  return indexCache;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      const c = indexPage();
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding' }, gz ? { 'Content-Encoding': 'gzip' } : {}));
      return res.end(gz ? c.gz : c.raw);
    }
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (!p.startsWith('/api/') && p !== '/healthz') { res.writeHead(404); return res.end('Not found'); }
    const key = req.method + ' ' + p;
    const fn = routes[key];
    if (!fn) throw new HttpError(404, 'Не найдено');
    const id = userId(req);
    if (p.startsWith('/api/admin/')) {
      const r = role(id);
      if (!r.admin) throw new HttpError(id == null ? 401 : 403, 'Нет доступа');
      if (NEEDS_OWNER.has(p) && !r.owner) throw new HttpError(403, 'Это может только владелец');
    }
    const arg = req.method === 'POST' ? await readBody(req) : req;
    send(res, 200, await fn(arg, id, req));
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    send(res, e instanceof HttpError ? e.code : 500, { error: e instanceof HttpError ? e.message : 'Ошибка сервера' });
  }
});

if (require.main === module) {
  const bye = () => { try { save(); } catch (e) { /* ничего */ } process.exit(0); };
  process.on('SIGTERM', bye); process.on('SIGINT', bye);
  server.listen(PORT, () => {
    console.log('VapeFlow на порту ' + PORT);
    if (!OWNERS.length) console.warn('! Не задана переменная ADMIN_ID — админки не будет ни у кого');
    if (!MANAGERS.length) console.warn('! Не задана переменная MANAGER_ID: заказы будут приходить владельцам (ADMIN_ID)');
    if (!BOT_TOKEN && !DEV) console.warn('! Не задана переменная BOT_TOKEN — Telegram не сможет подтвердить админа');
    bot.start({ db, saveSoon, save, isMgr: uid => role(uid).admin || MANAGERS.includes(uid) });
    broadcast.start({ db, saveSoon, save });
    if (DEV) console.warn('! DEV-режим: админа можно подделать заголовком. Только для проверки на своём компьютере');
  });
}
module.exports = { server, verifyInit };
