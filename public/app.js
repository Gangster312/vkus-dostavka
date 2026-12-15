// Сайт для клиентов. Меню и заказы — на сервере, корзина — в браузере.

// ===== Состояние =====
let menu = [];
let delivery = { price: 0, freeFrom: Infinity };
let cart = JSON.parse(localStorage.getItem("cart") || "{}"); // { id: qty }
// Секретные токены заказов этого клиента: по ним сервер отдаёт только его заказы
let myTokens = JSON.parse(localStorage.getItem("myOrderTokens") || "[]");
let myOrders = [];
let activeCat = "Все";
let query = "";

const $ = (s) => document.querySelector(s);
const saveCart = () => localStorage.setItem("cart", JSON.stringify(cart));
const saveTokens = () => localStorage.setItem("myOrderTokens", JSON.stringify(myTokens));
const findDish = (id) => menu.find((d) => d.id === Number(id));
const canBuy = (id) => findDish(id)?.available;

// ===== Загрузка с сервера =====
async function loadMenu() {
  try {
    const data = await api("/menu");
    menu = data.menu;
    delivery = data.delivery;
    $("#menuEmpty").textContent = "Ничего не найдено 😔";
  } catch (e) {
    $("#menu").innerHTML = "";
    $("#menuEmpty").hidden = false;
    $("#menuEmpty").textContent = "Не удалось загрузить меню. Проверьте, что сервер запущен, и обновите страницу.";
    return false;
  }
  const removed = cleanCart();
  renderCategories();
  renderMenu();
  renderCart();
  return removed;
}

async function loadMyOrders() {
  if (!myTokens.length) { myOrders = []; return; }
  try {
    myOrders = (await api("/orders/lookup", { method: "POST", body: { tokens: myTokens } })).orders;
  } catch {
    /* оставляем то, что было; попробуем позже */
  }
}

// ===== Категории и меню =====
function renderCategories() {
  const cats = ["Все", ...new Set(menu.map((d) => d.cat))];
  if (!cats.includes(activeCat)) activeCat = "Все";
  $("#categories").innerHTML = cats
    .map((c) => `<button class="chip ${c === activeCat ? "active" : ""}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
    .join("");
}

function renderMenu() {
  const q = query.trim().toLowerCase();
  const list = menu
    .filter(
      (d) =>
        (activeCat === "Все" || d.cat === activeCat) &&
        (d.title.toLowerCase().includes(q) || d.desc.toLowerCase().includes(q))
    )
    .sort((a, b) => b.available - a.available); // то, что в стоп-листе, — в конце
  $("#menuEmpty").hidden = list.length > 0;
  $("#menu").innerHTML = list
    .map((d) => {
      const qty = cart[d.id] || 0;
      const control = !d.available
        ? `<span class="soldout">Временно нет</span>`
        : qty
        ? `<div class="qty"><button data-dec="${d.id}">−</button><span>${qty}</span><button data-inc="${d.id}">+</button></div>`
        : `<button class="btn btn--primary" data-inc="${d.id}">В корзину</button>`;
      return `
        <article class="dish ${d.available ? "" : "dish--off"}">
          ${dishPhoto(d, 480, 320, "dish__img")}
          <div class="dish__body">
            <h3 class="dish__title">${escapeHtml(d.title)}</h3>
            <p class="dish__desc">${escapeHtml(d.desc)}</p>
            <span class="dish__meta">${escapeHtml(d.weight)}</span>
            <div class="dish__foot"><span class="price">${rub(d.price)}</span>${control}</div>
          </div>
        </article>`;
    })
    .join("");
}

// ===== Корзина =====
// Итог в корзине — для клиента; окончательную сумму считает сервер по своим ценам
function totals() {
  const subtotal = Object.entries(cart).reduce((s, [id, q]) => s + findDish(id).price * q, 0);
  const deliveryPrice = subtotal === 0 || subtotal >= delivery.freeFrom ? 0 : delivery.price;
  return { subtotal, delivery: deliveryPrice, total: subtotal + deliveryPrice };
}

function renderCart() {
  const entries = Object.entries(cart);
  const count = entries.reduce((s, [, q]) => s + q, 0);
  $("#cartCount").textContent = count;

  $("#cartItems").innerHTML = entries.length
    ? entries
        .map(([id, q]) => {
          const d = findDish(id);
          return `
          <div class="cart-item">
            ${dishPhoto(d, 112, 112, "cart-item__photo")}
            <div class="cart-item__info">
              <div class="cart-item__title">${escapeHtml(d.title)}</div>
              <div class="cart-item__price">${rub(d.price)} × ${q} = ${rub(d.price * q)}</div>
            </div>
            <div class="qty"><button data-dec="${id}">−</button><span>${q}</span><button data-inc="${id}">+</button></div>
          </div>`;
        })
        .join("")
    : `<p class="empty">Корзина пуста.<br/>Добавьте что-нибудь вкусное 🍕</p>`;

  const t = totals();
  $("#subtotal").textContent = rub(t.subtotal);
  $("#delivery").textContent = t.delivery ? rub(t.delivery) : "бесплатно";
  $("#total").textContent = rub(t.total);
  $("#checkoutTotal").textContent = rub(t.total);
  $("#freeHint").textContent =
    t.subtotal > 0 && t.subtotal < delivery.freeFrom
      ? `Добавьте ещё на ${rub(delivery.freeFrom - t.subtotal)} — доставка будет бесплатной`
      : "";
  $("#checkoutBtn").disabled = entries.length === 0;
}

// Убираем из корзины то, что удалили из меню или поставили в стоп-лист
function cleanCart() {
  let removed = 0;
  Object.keys(cart).forEach((id) => {
    if (!canBuy(id)) { removed += cart[id]; delete cart[id]; }
  });
  if (removed) saveCart();
  return removed;
}

function changeQty(id, delta) {
  if (delta > 0 && !canBuy(id)) return toast("Это блюдо сейчас недоступно");
  const next = (cart[id] || 0) + delta;
  if (next <= 0) delete cart[id];
  else cart[id] = Math.min(next, 99);
  saveCart();
  renderMenu();
  renderCart();
  if (delta > 0) {
    $("#cartOpen").classList.remove("bump");
    void $("#cartOpen").offsetWidth;
    $("#cartOpen").classList.add("bump");
  }
}

function openCart() {
  $("#cart").classList.add("open");
  $("#cart").setAttribute("aria-hidden", "false");
  $("#overlay").hidden = false;
}
function closeCart() {
  $("#cart").classList.remove("open");
  $("#cart").setAttribute("aria-hidden", "true");
  $("#overlay").hidden = true;
}

// ===== Оформление =====
function validate(form) {
  const f = form.elements;
  const errors = [];
  const phoneDigits = f.phone.value.replace(/\D/g, "");
  [f.name, f.phone, f.address].forEach((el) => el.classList.remove("invalid"));

  if (f.name.value.trim().length < 2) { errors.push("Укажите имя"); f.name.classList.add("invalid"); }
  if (phoneDigits.length < 10 || phoneDigits.length > 12) { errors.push("Проверьте телефон"); f.phone.classList.add("invalid"); }
  if (f.address.value.trim().length < 5) { errors.push("Укажите адрес"); f.address.classList.add("invalid"); }
  return errors;
}

async function submitOrder(e) {
  e.preventDefault();
  const form = e.target;
  const errors = validate(form);
  $("#formError").textContent = errors.join(" · ");
  if (errors.length) return;

  const btn = form.querySelector("[type=submit]");
  btn.disabled = true;
  try {
    const { order, token } = await api("/orders", {
      method: "POST",
      body: { items: cart, customer: Object.fromEntries(new FormData(form)) },
    });
    myTokens.push(token);
    saveTokens();
    myOrders.push(order);
    cart = {};
    saveCart();
    renderMenu();
    renderCart();
    form.reset();
    $("#checkout").hidden = true;
    startTracking(order.id);
  } catch (err) {
    $("#formError").textContent = err.message;
    if (err.status === 409) {
      // Пока клиент оформлял, что-то закончилось — обновляем меню и корзину
      await loadMenu();
    }
  } finally {
    btn.disabled = false;
  }
}

// ===== Отслеживание =====
// Статус меняет владелец в панели ресторана; здесь мы только показываем его.
let trackedId = null;
let trackedStatus = null;

function startTracking(orderId) {
  trackedId = orderId;
  trackedStatus = null;
  $("#orderId").textContent = orderId;
  $("#tracking").hidden = false;
  drawTracking();
}

function drawTracking() {
  if (!trackedId) return;
  const order = myOrders.find((o) => o.id === trackedId);
  if (!order || order.status === trackedStatus) return;
  const firstDraw = trackedStatus === null;
  trackedStatus = order.status;
  const st = STATUSES[order.status];

  if (order.status === "cancelled") {
    $("#steps").innerHTML = `<li class="current"><span class="dot">❌</span>Заказ отменён рестораном</li>`;
    $("#eta").textContent = "Если есть вопросы — позвоните нам.";
  } else {
    const step = FLOW.indexOf(order.status);
    const done = order.status === "delivered";
    $("#steps").innerHTML = FLOW.map((key, i) => {
      const s = STATUSES[key];
      const cls = i < step || done ? "done" : i === step ? "current" : "";
      return `<li class="${cls}"><span class="dot">${s.icon}</span>${s.text}</li>`;
    }).join("");
    $("#eta").textContent = done ? "Приятного аппетита! 🎉" : `Примерное время доставки: ~${st.eta} мин`;
  }
  if (!firstDraw && !$("#tracking").hidden) toast(`Заказ ${order.id}: ${st.text.toLowerCase()}`);
}

// ===== История заказов =====
function renderHistory() {
  const orders = [...myOrders].reverse(); // новые сверху
  $("#historyClear").hidden = orders.length === 0;
  if (!orders.length) {
    $("#historyList").innerHTML = `<p class="empty">Заказов пока нет.<br/>Самое время что-нибудь заказать 🍔</p>`;
    return;
  }
  $("#historyList").innerHTML = orders
    .map((o) => {
      const st = STATUSES[o.status];
      const active = ACTIVE.includes(o.status);
      const items = o.lines
        .map((l) => `<li><span>${escapeHtml(l.emoji)} ${escapeHtml(l.title)} × ${l.qty}</span><span>${rub(l.price * l.qty)}</span></li>`)
        .join("");
      const deliveryText = o.delivery ? rub(o.delivery) : "бесплатно";
      const badgeCls = o.status === "delivered" ? "badge--done" : o.status === "cancelled" ? "badge--off" : "";
      return `
        <article class="order">
          <div class="order__head">
            <div><span class="order__id">Заказ ${o.id}</span> <span class="order__date">· ${formatDate(o.createdAt)}</span></div>
            <span class="badge ${badgeCls}">${st.icon} ${st.text}</span>
          </div>
          <ul class="order__items">
            ${items}
            <li class="order__addr"><span>Доставка</span><span>${deliveryText}</span></li>
          </ul>
          <div class="order__foot">
            <div>
              <div class="price">${rub(o.total)}</div>
              <div class="order__addr">${escapeHtml(o.customer?.address)}</div>
            </div>
            <div class="order__btns">
              ${active ? `<button class="btn btn--small btn--ghost" data-track="${o.id}">Отследить</button>` : ""}
              <button class="btn btn--small btn--primary" data-repeat="${o.id}">Повторить</button>
            </div>
          </div>
        </article>`;
    })
    .join("");
}

function repeatOrder(orderId) {
  const order = myOrders.find((o) => o.id === orderId);
  if (!order) return;
  let added = 0;
  order.lines.forEach((l) => {
    if (canBuy(l.id)) { cart[l.id] = Math.min((cart[l.id] || 0) + l.qty, 99); added += l.qty; }
  });
  if (!added) return toast("Этих блюд сейчас нет в меню");
  saveCart();
  renderMenu();
  renderCart();
  $("#history").hidden = true;
  openCart();
  toast(`Добавлено в корзину: ${added} шт.`);
}

// ===== Уведомления =====
let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("show"), 2600);
}

// ===== Живые обновления с сервера =====
async function refreshOrders() {
  await loadMyOrders();
  drawTracking();
  if (!$("#history").hidden) renderHistory();
}

listenServer(
  async (ev) => {
    if (ev.type === "menu") {
      if (await loadMenu()) toast("Часть блюд закончилась и убрана из корзины");
    }
    if (ev.type === "order" && myOrders.some((o) => o.id === ev.id)) refreshOrders();
  },
  () => { loadMenu(); refreshOrders(); } // после обрыва связи догоняем пропущенное
);

// ===== События =====
document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.dataset.inc) {
    changeQty(t.dataset.inc, 1);
    if (!t.closest(".drawer") && canBuy(t.dataset.inc)) toast(`${findDish(t.dataset.inc).title} — в корзине`);
  }
  if (t.dataset.dec) changeQty(t.dataset.dec, -1);
  if (t.dataset.cat) {
    activeCat = t.dataset.cat;
    renderCategories();
    renderMenu();
  }
  if (t.dataset.repeat) repeatOrder(t.dataset.repeat);
  if (t.dataset.track) {
    $("#history").hidden = true;
    startTracking(t.dataset.track);
  }
  if (t.hasAttribute("data-close")) t.closest(".modal").hidden = true;
  if (t.classList.contains("modal")) t.hidden = true;
});

$("#search").addEventListener("input", (e) => { query = e.target.value; renderMenu(); });
$("#cartOpen").addEventListener("click", openCart);
$("#cartClose").addEventListener("click", closeCart);
$("#overlay").addEventListener("click", closeCart);
$("#checkoutBtn").addEventListener("click", () => {
  closeCart();
  $("#formError").textContent = "";
  $("#checkout").hidden = false;
});
$("#checkoutForm").addEventListener("submit", submitOrder);
$("#historyOpen").addEventListener("click", async () => {
  closeCart();
  renderHistory();
  $("#history").hidden = false;
  await loadMyOrders();
  renderHistory();
});
$("#historyClear").addEventListener("click", () => {
  if (!confirm("Скрыть все заказы из истории на этом устройстве?")) return;
  myTokens = [];
  myOrders = [];
  saveTokens();
  renderHistory();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeCart();
    document.querySelectorAll(".modal").forEach((m) => (m.hidden = true));
  }
});

// ===== Старт =====
localStorage.removeItem("orders"); // старые данные из версии без сервера
localStorage.removeItem("menu");
loadMenu(); // корзину рисуем после загрузки меню — без него не знаем цен
loadMyOrders();
