// Панель ресторана. Данные — на сервере (server.js), общие утилиты — в data.js.

const $ = (s) => document.querySelector(s);
const DAY = 24 * 60 * 60 * 1000;
const PAY = { card: "картой курьеру", cash: "наличными" };

let orders = [];
let menu = [];
let periodDays = 1;
let orderFilter = "active";
let orderQuery = "";
let knownIds = null; // номера заказов, которые панель уже видела
const freshIds = new Set();

// ===== Вход =====
async function boot() {
  let owner = false;
  try {
    owner = (await api("/me")).owner;
  } catch (e) {
    $("#login").hidden = false;
    $("#loginError").textContent = e.message;
    return;
  }
  if (!owner) return showLogin();
  $("#login").hidden = true;
  $("#app").hidden = false;
  $("#logout").hidden = false;
  $("#changePw").hidden = false;
  await Promise.all([loadOrders(), loadMenu()]);
  const startTab = ["overview", "orders", "menu"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "overview";
  showTab(startTab);
  startLive();
}

function showLogin() {
  $("#app").hidden = true;
  $("#logout").hidden = true;
  $("#changePw").hidden = true;
  document.querySelectorAll(".modal").forEach((m) => (m.hidden = true));
  $("#login").hidden = false;
  $("#loginForm").password.focus();
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#loginError").textContent = "";
  try {
    await api("/login", { method: "POST", body: { password: e.target.password.value } });
    e.target.reset();
    boot();
  } catch (err) {
    $("#loginError").textContent = err.message;
  }
});

$("#logout").addEventListener("click", async () => {
  await api("/logout", { method: "POST" }).catch(() => {});
  location.reload();
});

// ===== Смена пароля =====
$("#changePw").addEventListener("click", () => {
  $("#pwForm").reset();
  $("#pwError").textContent = "";
  $("#pwModal").hidden = false;
  $("#pwForm").current.focus();
});

$("#pwForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const err = (t) => ($("#pwError").textContent = t);
  err("");
  if (!f.current.value) return err("Введите текущий пароль");
  if (f.next.value.length < 8) return err("Новый пароль — не короче 8 символов");
  if (f.next.value !== f.repeat.value) return err("Новые пароли не совпадают");
  const btn = e.target.querySelector("[type=submit]");
  btn.disabled = true;
  try {
    await api("/admin/password", { method: "POST", body: { current: f.current.value, next: f.next.value } });
    e.target.reset();
    $("#pwModal").hidden = true;
    toast("Пароль изменён. На других устройствах нужно войти заново.");
  } catch (ex) {
    if (ex.status === 401) showLogin();
    else err(ex.message);
  } finally {
    btn.disabled = false;
  }
});

// Любой запрос владельца: если сессия истекла — показываем вход
async function ownerApi(path, opts) {
  try {
    return await api(path, opts);
  } catch (e) {
    if (e.status === 401) showLogin();
    else toast(e.message);
    throw e;
  }
}

// ===== Загрузка =====
async function loadOrders() {
  orders = (await ownerApi("/admin/orders")).orders;
  checkNewOrders();
}
async function loadMenu() {
  menu = (await api("/menu")).menu;
}

// ===== Живые обновления =====
let live;
function startLive() {
  if (live) return;
  let ordersTimer;
  const refreshOrders = () => {
    // Несколько событий подряд — один запрос
    clearTimeout(ordersTimer);
    ordersTimer = setTimeout(async () => {
      await loadOrders().catch(() => {});
      renderAll();
    }, 150);
  };
  live = listenServer(
    async (ev) => {
      if (ev.type === "order" || ev.type === "orders") refreshOrders();
      if (ev.type === "menu") {
        await loadMenu().catch(() => {});
        renderAll();
      }
    },
    async () => {
      await Promise.all([loadOrders(), loadMenu()]).catch(() => {});
      renderAll();
    }
  );
  // Плашка, если связь с сервером пропала
  live.addEventListener("error", () => setOffline(true));
  live.addEventListener("open", () => setOffline(false));
}

function setOffline(on) {
  let el = $(".offline");
  if (on && !el) {
    el = document.createElement("div");
    el.className = "offline";
    el.textContent = "Нет связи с сервером — переподключаемся…";
    document.body.append(el);
  }
  if (!on && el) el.remove();
}

// ===== Вкладки =====
function showTab(name) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".panel").forEach((p) => (p.hidden = p.id !== "tab-" + name));
  history.replaceState(null, "", "#" + name);
  renderAll();
}

// ===== Период =====
function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}
function periodStart(days) {
  if (!days) return new Date(0);
  return new Date(startOfDay(Date.now()).getTime() - (days - 1) * DAY);
}
const inRange = (o, from, to = new Date(8.64e15)) => {
  const t = new Date(o.createdAt);
  return t >= from && t < to;
};
const paid = (o) => o.status !== "cancelled";

// ===== Обзор =====
function renderOverview() {
  const from = periodStart(periodDays);
  const inPeriod = orders.filter((o) => inRange(o, from));
  const ok = inPeriod.filter(paid);
  const revenue = ok.reduce((s, o) => s + o.total, 0);
  const cancelled = inPeriod.length - ok.length;

  // Сравнение с предыдущим таким же периодом
  let compare = "";
  if (periodDays) {
    const prevFrom = new Date(from.getTime() - periodDays * DAY);
    const prevRev = orders.filter((o) => paid(o) && inRange(o, prevFrom, from)).reduce((s, o) => s + o.total, 0);
    const label = periodDays === 1 ? "вчера" : `предыдущие ${periodDays} дн.`;
    compare = `${label}: ${rub(prevRev)}`;
  }

  const kpi = (label, value, sub = "") =>
    `<div class="kpi"><div class="kpi__label">${label}</div><div class="kpi__value">${value}</div><div class="kpi__sub">${sub || "&nbsp;"}</div></div>`;
  $("#kpis").innerHTML =
    kpi("Выручка", rub(revenue), compare) +
    kpi("Заказы", ok.length, `${ok.reduce((s, o) => s + o.lines.reduce((a, l) => a + l.qty, 0), 0)} блюд`) +
    kpi("Средний чек", ok.length ? rub(revenue / ok.length) : "—") +
    kpi("Отмены", cancelled, inPeriod.length ? `${Math.round((cancelled / inPeriod.length) * 100)}% заказов` : "");

  renderRevenueChart();
  renderPipeline();
  renderTopDishes(ok);
  const hasDemo = orders.some((o) => o.demo);
  $("#seedDemo").textContent = hasDemo ? "Удалить тестовые заказы" : "Добавить тестовые заказы за 30 дней";
}

// «Круглый» максимум оси, чтобы деления были ровными
function niceMax(v) {
  if (v <= 0) return 1000;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

function renderRevenueChart() {
  let buckets;
  const title = $("#revenueChart").previousElementSibling.firstChild;
  if (periodDays === 1) {
    // Сегодня — по часам
    const day = startOfDay(Date.now());
    buckets = Array.from({ length: 24 }, (_, h) => ({
      from: new Date(day.getTime() + h * 3600e3),
      to: new Date(day.getTime() + (h + 1) * 3600e3),
      label: `${h}:00`,
      tip: `Сегодня, ${h}:00–${h + 1}:00`,
    }));
    $("#chartRange").textContent = "сегодня";
    title.textContent = "Выручка по часам ";
  } else {
    let n = periodDays;
    if (!n) {
      const first = orders.reduce((m, o) => Math.min(m, new Date(o.createdAt)), Date.now());
      n = Math.min(60, Math.round((startOfDay(Date.now()) - startOfDay(first)) / DAY) + 1);
    }
    const start = periodStart(n);
    buckets = Array.from({ length: n }, (_, i) => {
      const f = new Date(start.getTime() + i * DAY);
      return {
        from: f,
        to: new Date(f.getTime() + DAY),
        // Месяц пишем у первой подписи и там, где начинается новый месяц
        label:
          i === 0 || f.getDate() <= Math.ceil(n / 10)
            ? f.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "")
            : String(f.getDate()),
        tip: f.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" }),
      };
    });
    $("#chartRange").textContent = periodDays ? `последние ${n} дн.` : n === 60 ? "последние 60 дн." : "";
    title.textContent = "Выручка по дням ";
  }

  buckets.forEach((b) => {
    const list = orders.filter((o) => paid(o) && inRange(o, b.from, b.to));
    b.sum = list.reduce((s, o) => s + o.total, 0);
    b.count = list.length;
  });
  const max = niceMax(Math.max(...buckets.map((b) => b.sum)));
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const every = Math.ceil(buckets.length / 10); // не больше ~10 подписей по оси X

  $("#revenueChart").innerHTML = `
    <div class="chart__plot">
      <div class="chart__grid">
        ${ticks
          .map((t) => `<div class="chart__gridline" style="bottom:${t * 100}%"><span class="chart__gridlabel">${t ? shortRub(max * t) : "0"}</span></div>`)
          .join("")}
      </div>
      ${buckets
        .map(
          (b, i) => `<div class="chart__col ${b.sum ? "" : "chart__col--empty"}" data-i="${i}">
            <div class="chart__bar" style="height:${(b.sum / max) * 100}%"></div></div>`
        )
        .join("")}
    </div>
    <div class="chart__baseline"></div>
    <div class="chart__x">${buckets.map((b, i) => `<span>${i % every === 0 ? b.label : ""}</span>`).join("")}</div>`;

  // Подсказка при наведении на столбец
  $("#revenueChart").querySelectorAll(".chart__col").forEach((col) => {
    const b = buckets[col.dataset.i];
    col.addEventListener("mousemove", (e) =>
      showTip(e, `${b.tip}<br/>Выручка: <b>${rub(b.sum)}</b><br/>Заказов: <b>${b.count}</b>`)
    );
    col.addEventListener("mouseleave", hideTip);
  });
}

function shortRub(n) {
  if (n >= 1e6) return (n / 1e6).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + " млн";
  if (n >= 1e3) return (n / 1e3).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + " тыс";
  return String(Math.round(n));
}

function showTip(e, html) {
  const tip = $("#tooltip");
  tip.innerHTML = html;
  tip.hidden = false;
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  tip.style.left = x + "px";
  tip.style.top = e.clientY - tip.offsetHeight - 12 + "px";
}
const hideTip = () => ($("#tooltip").hidden = true);

function renderPipeline() {
  const count = (s) => orders.filter((o) => o.status === s).length;
  const today = startOfDay(Date.now());
  const deliveredToday = orders.filter((o) => o.status === "delivered" && inRange(o, today)).length;
  const row = (s, n, alert) =>
    `<div class="pipe ${alert && n ? "pipe--alert" : ""}"><span>${STATUSES[s].icon} ${STATUSES[s].text}</span><b>${n}</b></div>`;
  $("#pipeline").innerHTML =
    row("new", count("new"), true) +
    row("cooking", count("cooking")) +
    row("delivering", count("delivering")) +
    `<div class="pipe"><span>✅ Доставлено сегодня</span><b>${deliveredToday}</b></div>` +
    `<button class="btn btn--ghost btn--block" data-goto="orders" style="margin-top:12px">Перейти к заказам →</button>`;
}

function renderTopDishes(okOrders) {
  const agg = {};
  okOrders.forEach((o) =>
    o.lines.forEach((l) => {
      const k = l.title;
      agg[k] = agg[k] || { title: l.title, emoji: l.emoji, qty: 0, sum: 0 };
      agg[k].qty += l.qty;
      agg[k].sum += l.qty * l.price;
    })
  );
  const top = Object.values(agg).sort((a, b) => b.sum - a.sum).slice(0, 8);
  if (!top.length) {
    $("#topDishes").innerHTML = `<p class="empty">За этот период продаж нет</p>`;
    return;
  }
  const max = top[0].sum;
  $("#topDishes").innerHTML = `
    <div class="top">
      <span class="top__head">Блюдо</span><span class="top__head">Выручка</span>
      <span class="top__head top__qty">Продано</span><span class="top__head top__sum">Сумма</span>
      ${top
        .map(
          (d) => `
        <span class="top__name">${escapeHtml(d.emoji)} ${escapeHtml(d.title)}</span>
        <div class="top__track"><div class="top__bar" style="width:${(d.sum / max) * 100}%"></div></div>
        <span class="top__qty">${d.qty} шт</span>
        <span class="top__sum">${rub(d.sum)}</span>`
        )
        .join("")}
    </div>`;
}

// ===== Заказы =====
const FILTERS = [
  { key: "active", label: "В работе", test: (o) => ACTIVE.includes(o.status) },
  { key: "new", label: "Новые", test: (o) => o.status === "new" },
  { key: "cooking", label: "Готовятся", test: (o) => o.status === "cooking" },
  { key: "delivering", label: "В пути", test: (o) => o.status === "delivering" },
  { key: "delivered", label: "Доставлены", test: (o) => o.status === "delivered" },
  { key: "cancelled", label: "Отменены", test: (o) => o.status === "cancelled" },
  { key: "all", label: "Все", test: () => true },
];

function timeAgo(iso) {
  const min = Math.floor((Date.now() - new Date(iso)) / 60000);
  if (min < 1) return "только что";
  if (min < 60) return `${min} мин назад`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} ч назад`;
  return formatDate(iso);
}

function renderOrders() {
  $("#orderFilters").innerHTML = FILTERS.map(
    (f) => `<button class="chip ${f.key === orderFilter ? "active" : ""}" data-filter="${f.key}">${f.label}<span class="n">${orders.filter(f.test).length}</span></button>`
  ).join("");

  const q = orderQuery.trim().toLowerCase();
  const f = FILTERS.find((x) => x.key === orderFilter);
  let list = orders.filter(f.test).filter((o) => {
    if (!q) return true;
    const c = o.customer || {};
    return [o.id, c.name, c.phone].some((v) => String(v || "").toLowerCase().includes(q));
  });
  // В работе — сначала самые старые (их надо отдать раньше), в архиве — самые новые
  const oldestFirst = orderFilter === "active" || ACTIVE.includes(orderFilter);
  list.sort((a, b) => (a.num - b.num) * (oldestFirst ? 1 : -1));
  const total = list.length;
  list = list.slice(0, 100);

  if (!list.length) {
    $("#ordersList").innerHTML = `<p class="empty empty--box">${q ? "Ничего не найдено" : "Здесь пока пусто"}</p>`;
    return;
  }
  $("#ordersList").innerHTML =
    list.map(orderCard).join("") +
    (total > list.length ? `<p class="empty empty--box">Показаны первые 100 из ${total}. Уточните поиск.</p>` : "");
}

function orderCard(o) {
  const st = STATUSES[o.status];
  const c = o.customer || {};
  const lines = o.lines
    .map((l) => `<li><span>${escapeHtml(l.emoji)} ${escapeHtml(l.title)} × ${l.qty}</span><span>${rub(l.price * l.qty)}</span></li>`)
    .join("");
  const badgeCls = o.status === "delivered" ? "badge--done" : o.status === "cancelled" ? "badge--off" : "";
  const active = ACTIVE.includes(o.status);
  const last = (o.statusLog || []).slice(-1)[0];
  return `
    <article class="aorder ${o.status === "new" ? "aorder--new" : ""} ${freshIds.has(o.num) ? "aorder--fresh" : ""}">
      <div class="aorder__head">
        <div><span class="aorder__id">${o.id}</span> <span class="aorder__time">· ${new Date(o.createdAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}, ${timeAgo(o.createdAt)}</span></div>
        <span class="badge ${badgeCls}">${st.icon} ${st.text}</span>
      </div>
      <div class="aorder__customer">
        👤 ${escapeHtml(c.name || "—")} · <a href="tel:${escapeHtml((c.phone || "").replace(/[^\d+]/g, ""))}">${escapeHtml(c.phone || "")}</a><br/>
        📍 ${escapeHtml(c.address || "—")}<br/>
        💳 ${PAY[c.pay] || "—"}
      </div>
      ${c.comment ? `<div class="aorder__comment">💬 ${escapeHtml(c.comment)}</div>` : ""}
      <ul class="aorder__lines">
        ${lines}
        <li class="muted"><span>Доставка</span><span>${o.delivery ? rub(o.delivery) : "бесплатно"}</span></li>
      </ul>
      <div class="aorder__total"><span>Итого</span><span>${rub(o.total)}</span></div>
      ${
        active
          ? `<div class="aorder__actions">
               <button class="btn btn--primary" data-advance="${o.num}">${st.action} →</button>
               <button class="btn btn--danger" data-cancel="${o.num}">Отменить</button>
             </div>`
          : last
          ? `<div class="muted">${st.text}: ${formatDate(last.at)}</div>`
          : ""
      }
    </article>`;
}

async function setStatus(num, status, btn) {
  if (btn) btn.disabled = true;
  try {
    const updated = await ownerApi(`/admin/orders/${num}/status`, { method: "POST", body: { status } });
    orders = orders.map((o) => (o.num === updated.num ? updated : o));
    freshIds.delete(num);
    toast(`${updated.id}: ${STATUSES[status].text.toLowerCase()}`);
    renderAll();
  } catch {
    if (btn) btn.disabled = false;
    await loadOrders().catch(() => {}); // мог поменять кто-то другой — показываем актуальное
    renderAll();
  }
}

// Новые заказы: звук, подсветка, счётчик во вкладке браузера
function checkNewOrders() {
  const incoming = knownIds ? orders.filter((o) => !knownIds.has(o.num) && o.status === "new" && !o.demo) : [];
  knownIds = new Set(orders.map((o) => o.num));
  if (incoming.length) {
    incoming.forEach((o) => freshIds.add(o.num));
    toast(incoming.length === 1 ? `Новый заказ ${incoming[0].id} на ${rub(incoming[0].total)}` : `Новых заказов: ${incoming.length}`);
    beep();
  }
  const n = orders.filter((o) => o.status === "new").length;
  $("#newCount").hidden = !n;
  $("#newCount").textContent = n;
  document.title = (n ? `(${n}) ` : "") + "Панель ресторана — ВкусДоставка";
}

function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.18].forEach((t) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.15, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.15);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + t);
      osc.stop(ctx.currentTime + t + 0.16);
    });
  } catch {
    /* браузер не дал воспроизвести звук без клика — не страшно */
  }
}

// ===== Меню =====
function renderMenuTable() {
  $("#catList").innerHTML = [...new Set(menu.map((d) => d.cat))].map((c) => `<option value="${escapeHtml(c)}">`).join("");
  if (!menu.length) {
    $("#menuTable").innerHTML = `<p class="empty">В меню пока нет блюд</p>`;
    return;
  }
  $("#menuTable").innerHTML = menu
    .map(
      (d) => `
      <div class="mrow ${d.available ? "" : "mrow--off"}">
        ${dishPhoto(d, 112, 112, "cart-item__photo")}
        <div><div class="mrow__title">${escapeHtml(d.title)}</div><div class="mrow__desc">${escapeHtml(d.desc)} · ${escapeHtml(d.weight)}</div></div>
        <div class="mrow__cat">${escapeHtml(d.cat)}</div>
        <div class="mrow__price">${rub(d.price)}</div>
        <label class="switch"><input type="checkbox" data-avail="${d.id}" ${d.available ? "checked" : ""} /> ${d.available ? "В продаже" : "Нет"}</label>
        <div class="mrow__btns">
          <button class="btn btn--small btn--ghost" data-edit="${d.id}">Изменить</button>
          <button class="btn btn--small btn--danger" data-del="${d.id}" aria-label="Удалить">🗑</button>
        </div>
      </div>`
    )
    .join("");
}

function replaceDish(dish) {
  const i = menu.findIndex((d) => d.id === dish.id);
  if (i === -1) menu.push(dish);
  else menu[i] = dish;
  renderMenuTable();
}

function openDishForm(id) {
  const d = id ? menu.find((x) => x.id === Number(id)) : null;
  const f = $("#dishForm").elements;
  $("#dishModalTitle").textContent = d ? "Изменить блюдо" : "Новое блюдо";
  f.id.value = d ? d.id : "";
  f.title.value = d?.title || "";
  f.desc.value = d?.desc || "";
  f.cat.value = d?.cat || "";
  f.price.value = d?.price || "";
  f.weight.value = d?.weight || "";
  f.emoji.value = d?.emoji || "";
  f.photo.value = d?.photo || "";
  $("#dishError").textContent = "";
  updatePhotoPreview();
  $("#dishModal").hidden = false;
  f.title.focus();
}

function updatePhotoPreview() {
  const f = $("#dishForm").elements;
  const d = { photo: f.photo.value.trim(), emoji: f.emoji.value || "🍽️", title: f.title.value };
  $("#photoPreview").innerHTML = dishPhoto(d, 600, 240, "dish__img");
}

async function saveDish(e) {
  e.preventDefault();
  const f = e.target.elements;
  const body = {
    title: f.title.value, desc: f.desc.value, cat: f.cat.value, price: f.price.value,
    weight: f.weight.value, emoji: f.emoji.value, photo: f.photo.value,
  };
  const btn = e.target.querySelector("[type=submit]");
  btn.disabled = true;
  try {
    const dish = f.id.value
      ? await api(`/admin/menu/${f.id.value}`, { method: "PUT", body })
      : await api("/admin/menu", { method: "POST", body });
    replaceDish(dish);
    $("#dishModal").hidden = true;
    toast(f.id.value ? "Блюдо обновлено" : "Блюдо добавлено — уже на сайте");
  } catch (err) {
    if (err.status === 401) showLogin();
    $("#dishError").textContent = err.message; // ошибки проверки показываем прямо в форме
  } finally {
    btn.disabled = false;
  }
}

// ===== Тестовые заказы =====
async function toggleDemo() {
  if (orders.some((o) => o.demo)) {
    if (!confirm("Удалить все тестовые заказы? Настоящие заказы останутся.")) return;
    const { removed } = await ownerApi("/admin/demo", { method: "DELETE" });
    toast(`Удалено тестовых заказов: ${removed}`);
  } else {
    const { added } = await ownerApi("/admin/demo", { method: "POST" });
    toast(`Добавлено тестовых заказов: ${added}`);
  }
  await loadOrders();
  renderAll();
}

// ===== Уведомления =====
let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("show"), 2800);
}

// ===== Отрисовка =====
function renderAll() {
  if ($("#app").hidden) return;
  if (!$("#tab-overview").hidden) renderOverview();
  if (!$("#tab-orders").hidden) renderOrders();
  if (!$("#tab-menu").hidden) renderMenuTable();
}
// «N мин назад» и график «сегодня» — раз в минуту
setInterval(renderAll, 60000);

// ===== События =====
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, .modal") || e.target;
  if (t.dataset.tab) showTab(t.dataset.tab);
  if (t.dataset.goto) showTab(t.dataset.goto);
  if (t.dataset.days !== undefined) {
    periodDays = Number(t.dataset.days);
    document.querySelectorAll("#period button").forEach((b) => b.classList.toggle("active", b === t));
    renderOverview();
  }
  if (t.dataset.filter) { orderFilter = t.dataset.filter; renderOrders(); }
  if (t.dataset.advance) {
    const o = orders.find((x) => x.num === Number(t.dataset.advance));
    if (o && STATUSES[o.status].next) setStatus(o.num, STATUSES[o.status].next, t);
  }
  if (t.dataset.cancel) {
    const num = Number(t.dataset.cancel);
    if (confirm(`Отменить заказ #${num}? Клиент увидит, что заказ отменён.`)) setStatus(num, "cancelled", t);
  }
  if (t.dataset.edit) openDishForm(t.dataset.edit);
  if (t.dataset.del) {
    const d = menu.find((x) => x.id === Number(t.dataset.del));
    if (d && confirm(`Удалить «${d.title}» из меню? Старые заказы и отчёты сохранятся.`)) {
      await ownerApi(`/admin/menu/${d.id}`, { method: "DELETE" });
      menu = menu.filter((x) => x.id !== d.id);
      renderMenuTable();
      toast(`«${d.title}» удалено`);
    }
  }
  if (t.hasAttribute?.("data-close")) t.closest(".modal").hidden = true;
  if (t.classList?.contains("modal") && e.target === t) t.hidden = true;
});

document.addEventListener("change", async (e) => {
  const id = e.target.dataset.avail;
  if (!id) return;
  const on = e.target.checked;
  try {
    replaceDish(await ownerApi(`/admin/menu/${id}`, { method: "PUT", body: { available: on } }));
    toast(on ? "Блюдо снова в продаже" : "Блюдо в стоп-листе — на сайте «Временно нет»");
  } catch {
    e.target.checked = !on;
  }
});

$("#orderSearch").addEventListener("input", (e) => { orderQuery = e.target.value; renderOrders(); });
$("#addDish").addEventListener("click", () => openDishForm(null));
$("#dishForm").addEventListener("submit", saveDish);
$("#dishForm").photo.addEventListener("input", updatePhotoPreview);
$("#dishForm").emoji.addEventListener("input", updatePhotoPreview);
$("#seedDemo").addEventListener("click", () => toggleDemo().catch(() => {}));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll(".modal").forEach((m) => (m.hidden = true));
});

// ===== Старт =====
boot();
