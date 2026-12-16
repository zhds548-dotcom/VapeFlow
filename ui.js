/* Админ-раздел VapeFlow. Отдаётся сервером только админам. Использует глобальные P, PODS, SEC, T, api(), loadCfg() страницы. */
window.ADM = (function () {
  var BS = null, B = { ru: "", uk: "" }, bpoll = null, S = null, tab = "stock", sub = "liq", cat = "all", q = "", F = null, off = 0;
  var root = document.getElementById("admin"), body = function () { return document.getElementById("ap-body"); };
  var TABS = [["stock", "Наличие"], ["prices", "Цены и опт"], ["promo", "Акции"], ["bcast", "Рассылка"], ["orders", "Заказы"], ["reviews", "Отзывы"], ["admins", "Админы"]];
  var timer;

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function toast(m, bad) {
    var t = document.getElementById("ap-toast"); t.textContent = m; t.className = (bad ? "bad " : "") + "on";
    clearTimeout(timer); timer = setTimeout(function () { t.className = ""; }, 2200);
  }
  function ask(msg, cb) {
    var w = window.Telegram && Telegram.WebApp;
    if (w && w.initData && w.showConfirm) w.showConfirm(msg, function (ok) { if (ok) cb(); });
    else if (confirm(msg)) cb();
  }
  function items() {
    return P.map(function (p) { return { id: String(p.id), k: "liq", en: p.en, ru: p.ru, uk: p.uk, cat: p.s }; })
      .concat(PODS.map(function (p) { return { id: p.id, k: "pod", en: p.en, ru: p.sp, uk: "" }; }));
  }
  function nameOf(id) { var f = items().filter(function (x) { return x.id === id; })[0]; return f ? f.en : id; }
  function catName(c) { return T.ru["s_" + c] || c; }
  function now() { return Date.now() + off; }

  function open() { root.classList.add("on"); return load(); }
  function close() { root.classList.remove("on"); stopPoll(); }
  function load() {
    return api("/api/admin/state").then(function (s) { S = s; off = s.now - Date.now(); draw(); })
      .catch(function (e) { toast(e.message, 1); });
  }
  function send(path, b, msg) {
    return api(path, b).then(function (r) { S = r.state; off = S.now - Date.now(); toast(msg || "Сохранено"); loadCfg(); return r; })
      .catch(function (e) { toast(e.message, 1); return null; });
  }

  /* ---------- каркас ---------- */
  function draw() {
    document.getElementById("ap-tabs").innerHTML = TABS.map(function (t) {
      return '<button data-tab="' + t[0] + '" class="' + (t[0] === tab ? "on" : "") + '">' + t[1] + "</button>";
    }).join("");
    if (tab !== "bcast") stopPoll();
    var b = body(); if (!S) { b.innerHTML = '<div class="none">Загрузка…</div>'; return; }
    ({ stock: viewStock, prices: viewPrices, promo: viewPromo, bcast: viewBcast, orders: viewOrders, reviews: viewReviews, admins: viewAdmins })[tab]();
  }

  /* ---------- наличие ---------- */
  function filtered() {
    var s = q.toLowerCase().trim();
    return items().filter(function (x) {
      if (x.k !== sub) return false;
      if (sub === "liq" && cat !== "all" && x.cat !== cat) return false;
      return !s || (x.en + " " + x.ru + " " + x.uk).toLowerCase().indexOf(s) > -1;
    });
  }
  function viewStock() {
    var h = '<div class="aseg"><button data-sub="liq" class="' + (sub === "liq" ? "on" : "") + '">Жидкости</button><button data-sub="pod" class="' + (sub === "pod" ? "on" : "") + '">Поды</button></div>';
    if (sub === "liq") h += '<div class="achips"><button data-cat="all" class="' + (cat === "all" ? "on" : "") + '">Все</button>' +
      SEC.map(function (x) { return '<button data-cat="' + x[0] + '" class="' + (cat === x[0] ? "on" : "") + '">' + esc(catName(x[0])) + "</button>"; }).join("") + "</div>";
    h += '<div class="abulk"><button class="abtn" data-bulk="1">Всё есть в наличии</button><button class="abtn red" data-bulk="0">Всё нет в наличии</button></div>';
    h += '<input class="afi" id="ap-q" type="search" placeholder="Поиск…" value="' + esc(q) + '"><div id="ap-list"></div>';
    body().innerHTML = h; list();
  }
  function list() {
    var l = filtered(), h = "";
    l.forEach(function (x) {
      var out = S.stock[x.id] === false, hid = !!S.hidden[x.id];
      h += '<div class="ar' + (hid ? " dim" : "") + '"><div class="ai"><b>' + esc(x.en) + "</b><small>" + esc(x.ru) +
        (out ? ' · <span class="bad">нет в наличии</span>' : "") + (hid ? " · скрыт" : "") + "</small></div>" +
        '<button class="ahide" data-hid="' + x.id + '">' + (hid ? "Показать" : "Скрыть") + "</button>" +
        '<label class="sw"><input type="checkbox" data-st="' + x.id + '"' + (out ? "" : " checked") + "><i></i></label></div>";
    });
    document.getElementById("ap-list").innerHTML = h || '<div class="none">Ничего не найдено</div>';
  }

  /* ---------- цены и опт ---------- */
  function viewPrices() {
    var s = S.settings;
    var h = '<div class="acard"><h3>Жидкости</h3><div class="g2">' +
      '<label class="f">Цена банки, $<input id="pp-price" type="number" step="0.01" min="0" value="' + s.price + '"></label>' +
      '<label class="f">Цена банки, ₴<input id="pp-uah" type="number" step="1" min="0" value="' + s.uah + '"></label></div>' +
      '<label class="f">Опт: продаём от (банок)<input id="pp-liq" type="number" step="1" min="1" value="' + s.liqMin + '"></label>' +
      '<div class="hint">Меньше этого количества банок заказать нельзя. Поставьте 5 — минимальный заказ станет 5 банок.</div></div>' +
      '<div class="acard"><h3>Поды</h3><label class="f">Оптовая цена от (шт.)<input id="pp-pod" type="number" step="1" min="1" value="' + s.podOpt + '"></label>' +
      '<div class="hint">Начиная с этого количества подов в корзине все поды считаются по оптовой цене.</div>';
    PODS.forEach(function (p) {
      var v = S.pods[p.id] || { r: p.r, o: p.o, rd: p.rd, od: p.od };
      function inp(f, lab) { return '<label class="f">' + lab + '<input type="number" step="0.01" min="0" data-pod="' + p.id + '" data-f="' + f + '" value="' + v[f] + '"></label>'; }
      h += '<div class="apod"><b>' + esc(p.en) + '</b><div class="g4">' + inp("r", "Розница, ₴") + inp("o", "Опт, ₴") + inp("rd", "Розница, $") + inp("od", "Опт, $") + "</div></div>";
    });
    h += '</div><button class="abtn pri full" data-act="saveprices">Сохранить</button>';
    body().innerHTML = h;
  }
  function savePrices() {
    var b = body(), v = function (id) { return b.querySelector("#" + id).value; };
    var pods = {};
    b.querySelectorAll("[data-pod]").forEach(function (i) { var id = i.getAttribute("data-pod"); (pods[id] = pods[id] || {})[i.getAttribute("data-f")] = i.value; });
    send("/api/admin/prices", { settings: { price: v("pp-price"), uah: v("pp-uah"), liqMin: v("pp-liq"), podOpt: v("pp-pod") }, pods: pods }).then(function (r) { if (r) viewPrices(); });
  }

  /* ---------- акции ---------- */
  function status(x) {
    var n = now();
    if (!x.enabled) return ["off", "Выключена"];
    if (x.from && Date.parse(x.from) > n) return ["soon", "Запланирована"];
    if (x.to && Date.parse(x.to) <= n) return ["ended", "Закончилась"];
    return ["on", "Идёт"];
  }
  function dt(iso) { var d = new Date(iso), p = function (n) { return (n < 10 ? "0" : "") + n; }; return p(d.getDate()) + "." + p(d.getMonth() + 1) + " " + p(d.getHours()) + ":" + p(d.getMinutes()); }
  function head(x) { return x.kind === "percent" ? "Скидка −" + x.percent + "%" : "Опт от " + x.minQty + " шт."; }
  function targetText(x) {
    var g = x.target;
    if (g.type === "all") return "весь каталог";
    if (g.type === "liquids") return "все жидкости";
    if (g.type === "pods") return "все поды";
    if (g.type === "cats") return "категории: " + g.cats.map(catName).join(", ");
    var n = g.items.slice(0, 3).map(nameOf).join(", ");
    return "товары: " + n + (g.items.length > 3 ? " и ещё " + (g.items.length - 3) : "");
  }
  function periodText(x) {
    if (!x.from && !x.to) return "без срока";
    return (x.from ? "с " + dt(x.from) + " " : "") + (x.to ? "до " + dt(x.to) : "");
  }
  function viewPromo() {
    if (F) return viewForm();
    var h = '<button class="abtn pri full" data-act="newpromo" style="margin:0 0 12px">+ Новая акция</button>';
    S.promos.forEach(function (x) {
      var st = status(x);
      h += '<div class="pcard ' + st[0] + '"><div class="top2"><div style="flex:1"><b>' + esc(x.name) + '</b><span class="st ' + st[0] + '">' + st[1] + "</span>" +
        '<div class="sub">' + head(x) + " · " + esc(targetText(x)) + "<br>" + periodText(x) + "</div></div>" +
        '<label class="sw"><input type="checkbox" data-pt="' + x.id + '"' + (x.enabled ? " checked" : "") + "><i></i></label></div>" +
        '<div class="acts"><button class="abtn" data-pb="' + x.id + '">📣 Рассылка</button><button class="abtn" data-pe="' + x.id + '">Изменить</button><button class="abtn red" data-pd="' + x.id + '">Удалить</button></div></div>';
    });
    if (!S.promos.length) h += '<div class="none">Акций пока нет</div>';
    body().innerHTML = h;
  }
  function toLocal(d) { var p = function (n) { return (n < 10 ? "0" : "") + n; }; return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes()); }
  function newForm() { return { name: "", nameUk: "", kind: "percent", percent: 10, minQty: 5, tt: "all", cats: [], items: [], from: "", to: "", enabled: true, bc: true }; }
  function editForm(x) {
    return { id: x.id, name: x.name, nameUk: x.nameUk || "", kind: x.kind, percent: x.percent || 10, minQty: x.minQty || 5, tt: x.target.type, cats: x.target.cats.slice(), items: x.target.items.slice(),
      from: x.from ? toLocal(new Date(x.from)) : "", to: x.to ? toLocal(new Date(x.to)) : "", enabled: x.enabled, bc: false };
  }
  function sync() {
    var b = body(); if (!F || !b.querySelector("#pf-name")) return;
    F.name = b.querySelector("#pf-name").value; F.nameUk = b.querySelector("#pf-uk").value;
    var pc = b.querySelector("#pf-pc"); if (pc) F.percent = pc.value;
    var mq = b.querySelector("#pf-mq"); if (mq) F.minQty = mq.value;
    F.from = b.querySelector("#pf-from").value; F.to = b.querySelector("#pf-to").value;
    F.enabled = b.querySelector("#pf-on").checked; F.bc = b.querySelector("#pf-bc").checked;
    if (b.querySelector("[data-fc]")) { F.cats = [].map.call(b.querySelectorAll("[data-fc]:checked"), function (i) { return i.getAttribute("data-fc"); }); }
    if (b.querySelector("[data-fi]")) { F.items = [].map.call(b.querySelectorAll("[data-fi]:checked"), function (i) { return i.getAttribute("data-fi"); }); }
  }
  function viewForm() {
    var keep = body().scrollTop;
    var h = '<div class="acard"><h3>' + (F.id ? "Изменить акцию" : "Новая акция") + "</h3>" +
      '<label class="f">Название (его увидят покупатели)<input id="pf-name" type="text" maxlength="80" placeholder="Скидка на лёд" value="' + esc(F.name) + '"></label>' +
      '<label class="f">Название по-украински (необязательно)<input id="pf-uk" type="text" maxlength="80" value="' + esc(F.nameUk) + '"></label>' +
      '<div class="aseg"><button data-fk="percent" class="' + (F.kind === "percent" ? "on" : "") + '">Скидка %</button><button data-fk="minqty" class="' + (F.kind === "minqty" ? "on" : "") + '">Опт от N штук</button></div>';
    if (F.kind === "percent") {
      h += '<div class="achips">' + [10, 15, 20, 25, 30, 40, 50].map(function (n) { return '<button data-fp="' + n + '" class="' + (+F.percent === n ? "on" : "") + '">' + n + "%</button>"; }).join("") + "</div>" +
        '<label class="f">Своя скидка, %<input id="pf-pc" type="number" min="1" max="90" step="1" value="' + esc(F.percent) + '"></label>' +
        '<label class="f">На что действует</label><div class="aseg three" style="margin-top:-6px">' +
        [["all", "Весь каталог"], ["liquids", "Жидкости"], ["pods", "Поды"]].map(function (t) { return '<button data-ft="' + t[0] + '" class="' + (F.tt === t[0] ? "on" : "") + '">' + t[1] + "</button>"; }).join("") + "</div>" +
        '<div class="aseg"><button data-ft="cats" class="' + (F.tt === "cats" ? "on" : "") + '">Категории вкусов</button><button data-ft="items" class="' + (F.tt === "items" ? "on" : "") + '">Выбрать товары</button></div>';
      if (F.tt === "cats") h += '<div class="pick">' + SEC.map(function (x) { return '<label><input type="checkbox" data-fc="' + x[0] + '"' + (F.cats.indexOf(x[0]) > -1 ? " checked" : "") + ">" + esc(catName(x[0])) + "</label>"; }).join("") + "</div>";
      if (F.tt === "items") {
        h += '<div class="pick"><h4>Жидкости</h4>' + P.map(function (p) { var id = String(p.id); return '<label><input type="checkbox" data-fi="' + id + '"' + (F.items.indexOf(id) > -1 ? " checked" : "") + ">" + esc(p.en) + "</label>"; }).join("") +
          "<h4>Поды</h4>" + PODS.map(function (p) { return '<label><input type="checkbox" data-fi="' + p.id + '"' + (F.items.indexOf(p.id) > -1 ? " checked" : "") + ">" + esc(p.en) + "</label>"; }).join("") + "</div>";
      }
    } else {
      h += '<div class="aseg">' + [["liquids", "Жидкости"], ["pods", "Поды"]].map(function (t) { return '<button data-ft="' + t[0] + '" class="' + (F.tt === t[0] ? "on" : "") + '">' + t[1] + "</button>"; }).join("") + "</div>" +
        '<label class="f">Оптовая цена начинается от (штук)<input id="pf-mq" type="number" min="1" max="1000" step="1" value="' + esc(F.minQty) + '"></label>' +
        '<div class="hint">На время акции этот порог заменяет обычный (сейчас: жидкости от ' + S.settings.liqMin + ', поды от ' + S.settings.podOpt + " шт.).</div>";
    }
    h += '<label class="f" style="margin-top:12px">Срок</label><div class="achips">' +
      [["eod", "До конца дня"], ["24h", "24 часа"], ["3d", "3 дня"], ["7d", "Неделя"], ["inf", "Без срока"]].map(function (t) { return '<button data-fper="' + t[0] + '">' + t[1] + "</button>"; }).join("") + "</div>" +
      '<div><label class="f">Начало (пусто — сразу)<input id="pf-from" type="datetime-local" value="' + esc(F.from) + '"></label>' +
      '<label class="f">Конец (пусто — без срока)<input id="pf-to" type="datetime-local" value="' + esc(F.to) + '"></label></div>' +
      '<div class="ar" style="margin-top:4px"><div class="ai"><b>Акция включена</b><small>Выключенная акция не действует</small></div><label class="sw"><input id="pf-on" type="checkbox"' + (F.enabled ? " checked" : "") + "><i></i></label></div>" +
      '<div class="ar"><div class="ai"><b>Подготовить рассылку</b><small>После сохранения откроется готовый текст для подписчиков</small></div><label class="sw"><input id="pf-bc" type="checkbox"' + (F.bc ? " checked" : "") + "><i></i></label></div></div>" +
      '<button class="abtn pri full" data-act="savepromo">Сохранить акцию</button><button class="abtn full" data-act="cancelpromo">Отмена</button>';
    body().innerHTML = h; body().scrollTop = keep;
  }
  function setPeriod(k) {
    var n = new Date(), e = new Date();
    if (k === "inf") { F.to = ""; return; }
    if (k === "eod") e.setHours(23, 59, 0, 0);
    else if (k === "24h") e = new Date(n.getTime() + 864e5);
    else if (k === "3d") e = new Date(n.getTime() + 3 * 864e5);
    else if (k === "7d") e = new Date(n.getTime() + 7 * 864e5);
    F.to = toLocal(e);
  }
  function savePromo() {
    sync();
    var iso = function (v) { return v ? new Date(v).toISOString() : null; };
    var tg = { type: F.tt, cats: F.cats, items: F.items };
    send("/api/admin/promo", { id: F.id, name: F.name, nameUk: F.nameUk, kind: F.kind, percent: F.percent, minQty: F.minQty, target: tg, from: iso(F.from), to: iso(F.to), enabled: F.enabled }, "Акция сохранена")
      .then(function (r) {
        if (!r) return;
        var bc = F.bc; F = null;
        if (bc) draftFor(r.id); else draw();
      });
  }
  function draftFor(pid) {
    return api("/api/admin/broadcast/draft", { promoId: pid }).then(function (d) { B = { ru: d.ru, uk: d.uk }; tab = "bcast"; draw(); })
      .catch(function (e) { toast(e.message, 1); draw(); });
  }

  /* ---------- рассылка ---------- */
  function stopPoll() { if (bpoll) { clearInterval(bpoll); bpoll = null; } }
  function pollB() {
    if (bpoll) return;
    bpoll = setInterval(function () {
      api("/api/admin/broadcast/state").then(function (s) { var was = BS && BS.active; BS = s; histDraw(); if (!s.active) { stopPoll(); if (was) toast("Рассылка завершена"); drawBtns(); } }).catch(function () {});
    }, 2000);
  }
  function viewBcast() {
    body().innerHTML = '<div class="none">Загрузка…</div>';
    api("/api/admin/broadcast/state").then(function (s) { BS = s; drawB(); if (s.active) pollB(); }).catch(function (e) { toast(e.message, 1); });
  }
  function drawB() {
    body().innerHTML = '<div class="acard"><h3>Рассылка в бота</h3>' +
      '<div class="hint" id="bc-aud"></div>' +
      '<label class="f">Текст (русский)<textarea id="bc-ru" maxlength="3500" placeholder="🔥 Скидка 10% на всё со вкусом лёд!">' + esc(B.ru) + '</textarea></label>' +
      '<label class="f">Текст (украинский). Если пусто, отправим русский<textarea id="bc-uk" maxlength="3500">' + esc(B.uk) + '</textarea></label>' +
      '<div class="hint">Под сообщением будет кнопка «Открыть магазин». Каждый получит текст на своём языке. Чтобы собрать текст из акции, нажмите «📣 Рассылка» на карточке акции.</div>' +
      '<div id="bc-btns"></div></div>' +
      '<div class="acard"><h3>История</h3><div id="bc-hist"></div></div>';
    drawBtns(); histDraw();
  }
  function drawBtns() {
    var el = document.getElementById("bc-btns"); if (!el || !BS) return;
    document.getElementById("bc-aud").innerHTML = "Получат: <b>" + BS.audience + "</b> чел. (нажимали Start" + (BS.blocked ? ", ещё " + BS.blocked + " заблокировали бота и не получат" : "") + ").";
    el.innerHTML = '<button class="abtn full" data-act="btest">Отправить тест мне</button>' +
      '<button class="abtn pri full" data-act="bsend"' + (BS.active || !BS.audience ? " disabled" : "") + ">" + (BS.active ? "Идёт рассылка…" : "Разослать всем (" + BS.audience + ")") + "</button>";
  }
  function histDraw() {
    var el = document.getElementById("bc-hist"); if (!el || !BS) return;
    el.innerHTML = BS.jobs.length ? BS.jobs.map(function (j) {
      var done = j.sent + j.failed + j.blocked;
      var st = j.status === "sending" ? "⏳ Идёт: " + done + " из " + j.total
        : "✅ Доставлено " + j.sent + " из " + j.total + (j.failed ? ", не дошло: " + j.failed : "") + (j.blocked ? ", заблокировали бота: " + j.blocked : "");
      return '<div class="hj">' + esc(j.preview) + "<small>" + dt(j.at) + " · " + st + "</small></div>";
    }).join("") : '<div class="none">Рассылок ещё не было</div>';
    if (BS.active) { var b = document.querySelector('[data-act="bsend"]'); if (b) { b.disabled = true; b.textContent = "Идёт рассылка…"; } }
  }
  function bvals() { var r = document.getElementById("bc-ru"), u = document.getElementById("bc-uk"); B.ru = r ? r.value : B.ru; B.uk = u ? u.value : B.uk; return B; }

  /* ---------- заказы ---------- */
  function viewOrders() {
    var list = S.orders || [];
    if (!list.length) { body().innerHTML = '<div class="none">Заказов пока нет</div>'; return; }
    var h = "";
    list.forEach(function (o) {
      var st = o.reviewLeft ? '<span class="st on">Отзыв оставлен ⭐</span>'
        : o.reviewRequested ? '<span class="st soon">Запрос отправлен</span>'
        : '<span class="st">Новый</span>';
      var link = o.username ? "https://t.me/" + esc(o.username) : "tg://user?id=" + o.userId;
      var itemsTxt = (o.lines || []).map(function (l) { return esc(l.name) + " × " + l.qty; }).join(", ");
      h += '<div class="pcard ' + (o.reviewLeft ? "on" : o.reviewRequested ? "soon" : "off") + '">' +
        '<div class="top2"><div style="flex:1"><b>Заказ #' + o.id + "</b>" + st +
        '<div class="sub">👤 ' + esc(o.name) + (o.username ? " (@" + esc(o.username) + ")" : " (ID " + o.userId + ")") +
        "<br>" + itemsTxt + "<br><b>$" + o.usd + " · " + o.uah + " ₴</b></div></div></div>" +
        '<div class="acts">' +
        '<a class="abtn" href="' + link + '" target="_blank" style="text-align:center;text-decoration:none">✉️ Написать</a>' +
        (o.reviewRequested ? "" : '<button class="abtn pri" data-reqrev="' + o.id + '">✅ Принят · Запросить отзыв</button>') +
        "</div></div>";
    });
    body().innerHTML = h;
  }

  /* ---------- отзывы ---------- */
  function viewReviews() {
    var list = S.reviews || [];
    var h = '<div class="acard"><h3>Добавить отзыв</h3>' +
      '<div class="g2"><label class="f">Имя автора<input id="rv-au" type="text" maxlength="40" placeholder="Максим К."></label>' +
      '<label class="f">Оценка<select id="rv-st"><option value="5">5 ⭐</option><option value="4">4 ⭐</option><option value="3">3 ⭐</option><option value="2">2 ⭐</option><option value="1">1 ⭐</option></select></label></div>' +
      '<label class="f">Покупка (необязательно)<input id="rv-tg" type="text" maxlength="50" placeholder="Жидкости · опт"></label>' +
      '<label class="f">Текст отзыва<textarea id="rv-tx" maxlength="600" style="min-height:80px" placeholder="Отличный магазин, всё приехало быстро!"></textarea></label>' +
      '<button class="abtn pri full" data-act="addrev">Добавить отзыв</button></div>';
    h += '<div class="acard"><h3>Все отзывы (' + list.length + ")</h3>";
    if (!list.length) h += '<div class="none">Отзывов пока нет</div>';
    list.forEach(function (r) {
      var txt = r.text || r.ru || r.uk || "";
      h += '<div class="ar"><div class="ai"><b>' + esc(r.author) + " · " + "★".repeat(r.stars || 5) + "</b>" +
        (r.tag ? "<small>" + esc(r.tag) + "</small>" : "") +
        '<div style="font-size:12px;font-weight:500;color:var(--tx);margin-top:4px;line-height:1.35">' + esc(txt) + "</div></div>" +
        '<button class="abtn red" data-rdel="' + esc(r.id) + '" style="padding:7px 10px;font-size:12px;flex:none">Удалить</button></div>';
    });
    h += "</div>";
    body().innerHTML = h;
  }

  /* ---------- админы ---------- */
  function viewAdmins() {
    var own = S.me.owner;
    var h = '<div class="acard"><h3>Кто может открывать админку</h3>';
    S.owners.forEach(function (id) { h += '<div class="ar"><div class="ai"><b>Владелец</b><small>ID ' + id + (id === S.me.id ? " · это вы" : "") + "</small></div></div>"; });
    S.admins.forEach(function (a) {
      h += '<div class="ar"><div class="ai"><b>' + esc(a.name) + "</b><small>ID " + a.id + (a.id === S.me.id ? " · это вы" : "") + "</small></div>" +
        (own ? '<button class="abtn red" data-ar="' + a.id + '" style="padding:7px 10px;font-size:12px">Убрать</button>' : "") + "</div>";
    });
    h += "</div>";
    if (own) h += '<div class="acard"><h3>Добавить админа</h3><label class="f">Telegram ID (только цифры)<input id="pa-id" type="number" inputmode="numeric" placeholder="123456789"></label>' +
      '<label class="f">Имя (чтобы не забыть, кто это)<input id="pa-name" type="text" maxlength="40"></label>' +
      '<div class="hint">Свой ID человек может узнать у бота @userinfobot — пусть пришлёт вам цифры.</div>' +
      '<button class="abtn pri full" data-act="addadmin">Добавить</button></div>';
    else h += '<div class="hint">Добавлять и убирать админов может только владелец.</div>';
    body().innerHTML = h;
  }

  /* ---------- события ---------- */
  root.addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b || !root.contains(b)) return;
    var d = function (n) { return b.getAttribute(n); };
    if (d("data-tab")) { if (tab === "promo" && F) sync(); if (tab === "bcast") bvals(); tab = d("data-tab"); draw(); }
    else if (d("data-sub")) { sub = d("data-sub"); cat = "all"; q = ""; draw(); }
    else if (d("data-cat")) { cat = d("data-cat"); draw(); }
    else if (d("data-bulk") !== null) {
      var ids = filtered().map(function (x) { return x.id; }), on = d("data-bulk") === "1";
      if (!ids.length) return;
      var go = function () { send("/api/admin/stock", { ids: ids, stock: on }, on ? "Отмечено: в наличии" : "Отмечено: нет в наличии").then(function () { list(); }); };
      if (on) go(); else ask("Отметить «нет в наличии»: " + ids.length + " поз.?", go);
    }
    else if (d("data-hid")) { var id = d("data-hid"); send("/api/admin/hidden", { ids: [id], hidden: !S.hidden[id] }, "Готово").then(function () { list(); }); }
    else if (d("data-act") === "saveprices") savePrices();
    else if (d("data-act") === "newpromo") { F = newForm(); viewPromo(); }
    else if (d("data-act") === "cancelpromo") { F = null; viewPromo(); }
    else if (d("data-act") === "savepromo") savePromo();
    else if (d("data-pe")) { F = editForm(S.promos.filter(function (x) { return x.id === d("data-pe"); })[0]); viewPromo(); }
    else if (d("data-pb")) { draftFor(d("data-pb")); }
    else if (d("data-act") === "btest") { var v = bvals(); api("/api/admin/broadcast/test", { ru: v.ru, uk: v.uk }).then(function () { toast("Тест отправлен вам в бота"); }).catch(function (e) { toast(e.message, 1); }); }
    else if (d("data-act") === "bsend") {
      var w = bvals(); if (!w.ru.trim()) { toast("Напишите текст рассылки", 1); return; }
      ask("Разослать сообщение " + BS.audience + " подписчикам? Отменить будет нельзя.", function () {
        api("/api/admin/broadcast/send", { ru: w.ru, uk: w.uk, confirm: true }).then(function (s) { BS = s; toast("Рассылка запущена"); drawBtns(); histDraw(); pollB(); }).catch(function (e) { toast(e.message, 1); });
      });
    }
    else if (d("data-pd")) { var pid = d("data-pd"); ask("Удалить акцию?", function () { send("/api/admin/promo/delete", { id: pid }, "Акция удалена").then(function () { viewPromo(); }); }); }
    else if (d("data-fk")) { sync(); F.kind = d("data-fk"); F.tt = F.kind === "minqty" ? "liquids" : "all"; viewForm(); }
    else if (d("data-fp")) { sync(); F.percent = +d("data-fp"); viewForm(); }
    else if (d("data-ft")) { sync(); F.tt = d("data-ft"); viewForm(); }
    else if (d("data-fper")) { sync(); setPeriod(d("data-fper")); viewForm(); }
    else if (d("data-act") === "addadmin") {
      send("/api/admin/admins/add", { id: document.getElementById("pa-id").value, name: document.getElementById("pa-name").value }, "Админ добавлен").then(function (r) { if (r) viewAdmins(); });
    }
    else if (d("data-ar")) { var aid = d("data-ar"); ask("Убрать этого админа?", function () { send("/api/admin/admins/remove", { id: aid }, "Админ убран").then(function () { viewAdmins(); }); }); }
    else if (d("data-reqrev")) {
      var oid = +d("data-reqrev");
      send("/api/admin/orders/request-review", { id: oid }, "Запрос на отзыв отправлен клиенту").then(function (r) { if (r) viewOrders(); });
    }
    else if (d("data-act") === "addrev") {
      send("/api/admin/reviews/add", {
        author: document.getElementById("rv-au").value,
        stars: document.getElementById("rv-st").value,
        tag: document.getElementById("rv-tg").value,
        text: document.getElementById("rv-tx").value
      }, "Отзыв добавлен").then(function (r) { if (r) viewReviews(); });
    }
    else if (d("data-rdel")) {
      var rid = d("data-rdel");
      ask("Удалить отзыв?", function () { send("/api/admin/reviews/delete", { id: rid }, "Отзыв удалён").then(function () { viewReviews(); }); });
    }
  });
  root.addEventListener("change", function (e) {
    var i = e.target;
    if (i.getAttribute("data-st")) { var id = i.getAttribute("data-st"); send("/api/admin/stock", { ids: [id], stock: i.checked }, i.checked ? "В наличии" : "Нет в наличии").then(function () { list(); }); }
    else if (i.getAttribute("data-pt")) { send("/api/admin/promo/toggle", { id: i.getAttribute("data-pt"), enabled: i.checked }, i.checked ? "Акция включена" : "Акция выключена").then(function () { viewPromo(); }); }
  });
  root.addEventListener("input", function (e) { if (e.target.id === "ap-q") { q = e.target.value; list(); } });

  return { open: open, close: close };
})();
