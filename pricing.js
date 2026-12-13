'use strict';
// Серверный расчёт заказа. Правила те же, что в мини-аппе (public/index.html), но это источник истины.
const CATALOG = require('./catalog.json');
const LIQ = new Map(CATALOG.liquids.map(x => [x.id, x]));
const POD = new Map(CATALOG.pods.map(x => [x.id, x]));

const active = (db, now) => db.promos.filter(x => x.enabled && (!x.from || Date.parse(x.from) <= now) && (!x.to || Date.parse(x.to) > now));
const thr = (promos, base, target) => {
  const a = promos.filter(x => x.kind === 'minqty' && x.target.type === target);
  return a.length ? Math.min(...a.map(x => x.minQty)) : base;
};
const dsc = (v, pc, dec) => { const r = v * (1 - pc / 100); return dec ? Math.round(r * 100) / 100 : Math.round(r); };

class OrderError extends Error { constructor(msg) { super(msg); } }

// cart: { "<id>": qty }
function compute(db, cart, now) {
  now = now || Date.now();
  const promos = active(db, now), s = db.settings;
  const min = thr(promos, s.liqMin, 'liquids'), podOpt = thr(promos, s.podOpt, 'pods');
  const rows = [];
  if (!cart || typeof cart !== 'object') throw new OrderError('Корзина пуста');
  for (const [id, raw] of Object.entries(cart)) {
    const q = Number(raw);
    if (!Number.isInteger(q) || q < 1 || q > 999) throw new OrderError('Некорректное количество');
    const liq = LIQ.get(id), pod = POD.get(id);
    if (!liq && !pod) throw new OrderError('Товар не найден');
    if (db.stock[id] === false || db.hidden[id]) throw new OrderError('Нет в наличии: ' + (liq || pod).en);
    rows.push({ id, q, liq, pod });
  }
  if (!rows.length) throw new OrderError('Корзина пуста');
  const lc = rows.filter(r => r.liq).reduce((a, r) => a + r.q, 0);
  const pc = rows.filter(r => r.pod).reduce((a, r) => a + r.q, 0);
  if (lc && lc < min) throw new OrderError('Минимальный заказ жидкостей — ' + min + ' банок');
  const whole = pc >= podOpt;
  let usd = 0, uah = 0;
  const lines = rows.map(r => {
    let best = 0;
    promos.forEach(x => {
      if (x.kind !== 'percent') return;
      const g = x.target;
      const ok = g.type === 'all' || (g.type === 'liquids' && r.liq) || (g.type === 'pods' && r.pod) ||
        (g.type === 'cats' && r.liq && g.cats.includes(r.liq.cat)) || (g.type === 'items' && g.items.includes(r.id));
      if (ok && x.percent > best) best = x.percent;
    });
    let bu, bh;
    if (r.liq) { bu = s.price; bh = s.uah; }
    else { const o = db.pods[r.id] || r.pod; bu = whole ? o.od : o.rd; bh = whole ? o.o : o.r; }
    const u = dsc(bu, best, 1), h = dsc(bh, best, 0);
    usd += r.q * u; uah += r.q * h;
    return { id: r.id, name: (r.liq || r.pod).en, qty: r.q, usd: Math.round(r.q * u * 100) / 100, uah: r.q * h, pct: best };
  });
  return { lines, usd: Math.round(usd * 100) / 100, uah, liquids: lc, pods: pc, wholesalePods: whole };
}

const fm = n => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const fu = n => n.toFixed(2).replace(/\.00$/, '');
const lineText = l => '• ' + l.name + ' × ' + l.qty + ' — $' + fu(l.usd) + ' / ' + fm(l.uah) + ' ₴' + (l.pct ? ' (−' + l.pct + '%)' : '');
const totalText = o => '$' + fu(o.usd) + ' / ' + fm(o.uah) + ' ₴';

module.exports = { compute, OrderError, lineText, totalText, active };
