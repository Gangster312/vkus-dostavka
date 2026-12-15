// ===== Общее для сайта (app.js) и панели ресторана (admin.js) =====
// Данные хранит сервер (server.js), здесь — запросы к нему и утилиты.

// Статусы заказа. Владелец переводит заказ по цепочке new → cooking → delivering → delivered,
// либо отменяет его (cancelled).
const STATUSES = {
  new:        { icon: "📝", text: "Заказ принят",  next: "cooking",    action: "Начать готовить", eta: 30 },
  cooking:    { icon: "👨‍🍳", text: "Готовим",       next: "delivering", action: "Передать курьеру", eta: 25 },
  delivering: { icon: "🛵", text: "Курьер в пути", next: "delivered",  action: "Доставлен",        eta: 12 },
  delivered:  { icon: "✅", text: "Доставлено" },
  cancelled:  { icon: "❌", text: "Отменён" },
};
const FLOW = ["new", "cooking", "delivering", "delivered"];
const ACTIVE = ["new", "cooking", "delivering"];

// ===== Запросы к серверу =====
class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch("/api" + path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError("Нет связи с сервером", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || "Ошибка сервера", res.status, data);
  return data;
}

// Живые обновления: сервер сообщает «поменялось меню» или «поменялся заказ №…».
// Если соединение рвётся, браузер переподключается сам; onReconnect — чтобы догнать пропущенное.
function listenServer(onEvent, onReconnect) {
  const es = new EventSource("/api/events");
  let wasOpen = false;
  es.onmessage = (e) => {
    try { onEvent(JSON.parse(e.data)); } catch { /* пропускаем битое сообщение */ }
  };
  es.onopen = () => {
    if (wasOpen && onReconnect) onReconnect();
    wasOpen = true;
  };
  return es;
}

// ===== Утилиты =====
const rub = (n) => Math.round(n).toLocaleString("ru-RU") + " ₽";

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function formatDate(iso) {
  return new Date(iso).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
}

// Фото: номер снимка Unsplash или полная ссылка на своё фото
function photoUrl(d, w, h) {
  if (!d.photo) return "";
  if (/^https?:\/\//.test(d.photo)) return d.photo;
  return `https://images.unsplash.com/photo-${d.photo}?w=${w}&h=${h}&q=70&auto=format&fit=crop`;
}

function dishPhoto(d, w, h, cls) {
  const src = photoUrl(d, w, h);
  const retina = /^https?:\/\//.test(d.photo || "") ? "" : `srcset="${escapeHtml(photoUrl(d, w * 2, h * 2))} 2x"`;
  return `<div class="${cls}${src ? "" : " no-photo"}" data-emoji="${escapeHtml(d.emoji || "🍽️")}">
     ${src ? `<img src="${escapeHtml(src)}" ${retina} alt="${escapeHtml(d.title)}" loading="lazy"
          onerror="this.parentNode.classList.add('no-photo'); this.remove();" />` : ""}
   </div>`;
}
