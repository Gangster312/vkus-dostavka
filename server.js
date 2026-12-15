// Сервер «ВкусДоставки»: сайт, панель ресторана и API.
//
//   node server.js                       — запустить (http://localhost:3000)
//   node server.js --set-password НОВЫЙ  — сменить пароль владельца
//
// Переменные окружения:
//   PORT            порт (по умолчанию 3000)
//   HOST            адрес (по умолчанию 0.0.0.0)
//   DATABASE_URL    адрес Postgres; без него данные хранятся в файле data/restaurant.db (SQLite)
//   ADMIN_PASSWORD  начальный пароль владельца. Применяется при первом запуске и каждый раз,
//                   когда его значение меняют в настройках хостинга; смена пароля в панели его не трогает
//   TRUST_PROXY=1   сервер стоит за прокси хостинга (Render): адрес посетителя брать из заголовков

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { openDatabase, DATA_DIR } = require("./db");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const PUBLIC_DIR = path.join(__dirname, "public");
const PASSWORD_FILE = path.join(DATA_DIR, "admin-password.txt");
const SESSION_DAYS = 30;
const TRUST_PROXY = process.env.TRUST_PROXY === "1";

const DELIVERY = { price: 199, freeFrom: 1500 };

// Статусы и разрешённые переходы
const NEXT = { new: "cooking", cooking: "delivering", delivering: "delivered" };
const ACTIVE = ["new", "cooking", "delivering"];
const STATUS_LIST = ["new", "cooking", "delivering", "delivered", "cancelled"];

let db; // открывается в main()

const getSetting = async (key) => (await db.get("SELECT value FROM settings WHERE key = ?", [key]))?.value;
const setSetting = (key, value) =>
  db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);

const MENU_COLUMNS = `title, "desc", cat, price, weight, emoji, photo`;

async function seedMenu() {
  if ((await db.get("SELECT COUNT(*) AS n FROM menu")).n > 0 || (await getSetting("menu_seeded"))) return;
  const seed = [
    ["Маргарита", "Томаты, моцарелла, базилик", "Пицца", 490, "450 г", "🍕", "1574071318508-1cdbab80d002"],
    ["Пепперони", "Острая колбаса пепперони, сыр", "Пицца", 590, "480 г", "🍕", "1628840042765-356cda07504e"],
    ["Чизбургер", "Говядина, чеддер, соус, огурчики", "Бургеры", 390, "280 г", "🍔", "1568901346375-23c9450c58cd"],
    ["Двойной бургер", "Две котлеты, бекон, лук фри", "Бургеры", 520, "380 г", "🍔", "1553979459-d2229ba7433b"],
    ["Филадельфия", "Лосось, сливочный сыр, огурец", "Суши", 650, "8 шт", "🍣", "1579871494447-9811cf80d66c"],
    ["Калифорния", "Краб, авокадо, икра масаго", "Суши", 540, "8 шт", "🍱", "1611143669185-af224c5e3252"],
    ["Цезарь", "Курица, романо, пармезан, гренки", "Салаты", 360, "250 г", "🥗", "1550304943-4f24f54ddde9"],
    ["Греческий", "Овощи, фета, оливки", "Салаты", 320, "230 г", "🥗", "1540420773420-3366772f4999"],
    ["Картофель фри", "Хрустящий, с соусом на выбор", "Закуски", 170, "150 г", "🍟", "1573080496219-bb080dd4f877"],
    ["Наггетсы", "9 штук, соус барбекю", "Закуски", 260, "180 г", "🍗", "1562967914-608f82629710"],
    ["Чизкейк", "Нью-Йорк, ягодный соус", "Десерты", 280, "130 г", "🍰", "1533134242443-d4fd215305ad"],
    ["Лимонад", "Домашний, мята и лайм", "Напитки", 190, "0,5 л", "🍋", "1621263764928-df1444c5e859"],
  ];
  for (const row of seed) {
    await db.run(`INSERT INTO menu (${MENU_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`, row);
  }
  await setSetting("menu_seeded", "1");
}

// ===== Пароль владельца =====
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
async function checkPassword(password) {
  const stored = await getSetting("password_hash");
  if (!stored || typeof password !== "string" || password.length > 200) return false;
  const [salt, hash] = stored.split(":");
  const test = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, "hex"));
}
async function setPassword(pw, { keepSession } = {}) {
  await setSetting("password_hash", hashPassword(pw));
  // все остальные входы становятся недействительными
  if (keepSession) await db.run("DELETE FROM sessions WHERE token <> ?", [keepSession]);
  else await db.run("DELETE FROM sessions");
}
const PW_MIN = 8, PW_MAX = 200;

async function setupPassword() {
  const envPw = process.env.ADMIN_PASSWORD;
  if (envPw) {
    // Пароль задан в настройках хостинга. Применяем его, только если само значение переменной
    // поменялось с прошлого раза, — иначе пароль, сменённый в панели, сбрасывался бы при каждом перезапуске.
    if (envPw.length < PW_MIN) throw new Error(`ADMIN_PASSWORD должен быть не короче ${PW_MIN} символов`);
    const mark = crypto.createHash("sha256").update("vkus-env:" + envPw).digest("hex");
    if ((await getSetting("env_password_mark")) !== mark || !(await getSetting("password_hash"))) {
      await setPassword(envPw);
      await setSetting("env_password_mark", mark);
      console.log("Пароль владельца взят из переменной ADMIN_PASSWORD.");
    }
    return;
  }
  if (await getSetting("password_hash")) return;
  // Первый запуск без ADMIN_PASSWORD: придумываем пароль и кладём в файл, в консоль не печатаем
  const pw = crypto.randomBytes(9).toString("base64url");
  await setSetting("password_hash", hashPassword(pw));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(
    PASSWORD_FILE,
    `Пароль владельца для панели /admin.html:\n${pw}\n\nСменить: node server.js --set-password НОВЫЙ_ПАРОЛЬ (этот файл тогда удалится).\n`
  );
}

// ===== Сессии =====
async function createSession() {
  const token = crypto.randomBytes(32).toString("hex");
  await db.run("INSERT INTO sessions (token, expires) VALUES (?, ?)", [token, Date.now() + SESSION_DAYS * 86400e3]);
  return token;
}
function getCookie(req, name) {
  const m = (req.headers.cookie || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? m[1] : null;
}
async function isOwner(req) {
  const token = getCookie(req, "sid");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return false;
  const row = await db.get("SELECT expires FROM sessions WHERE token = ?", [token]);
  return !!row && row.expires > Date.now();
}

// ===== Защита для работы в интернете =====
// Настоящий адрес посетителя.
// • За Cloudflare Tunnel на этом компьютере все запросы приходят с 127.0.0.1, адрес клиента — в CF-Connecting-IP.
// • На хостинге (TRUST_PROXY=1) — в CF-Connecting-IP или первым в X-Forwarded-For.
function clientIp(req) {
  const remote = req.socket.remoteAddress || "";
  const cf = req.headers["cf-connecting-ip"];
  if (TRUST_PROXY) {
    if (typeof cf === "string" && cf) return cf;
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff) return xff.split(",")[0].trim();
    return remote;
  }
  const local = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  return local && typeof cf === "string" && cf ? cf : remote;
}
const isHttps = (req) =>
  req.headers["x-forwarded-proto"] === "https" || /"scheme":"https"/.test(req.headers["cf-visitor"] || "");

// Ограничение частоты: не больше limit событий за windowMs по ключу
const hits = new Map();
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  return list.length > limit;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of hits) if (!list.some((t) => now - t < 3600e3)) hits.delete(k);
}, 600e3).unref();

const LIMITS = {
  loginPerIp: [5, 60e3],          // попытки входа с одного адреса в минуту
  loginTotal: [30, 60e3],         // попытки входа со всех адресов вместе в минуту
  ordersPerIp: [5, 10 * 60e3],    // заказов с одного адреса за 10 минут
  apiPerIp: [300, 60e3],          // любых запросов к API с одного адреса в минуту
};
const MAX_LISTENERS = 1000;       // одновременных подписок на живые обновления

// ===== Живые обновления (Server-Sent Events) =====
// В событиях только тип и номер заказа — без личных данных.
const listeners = new Set();
function broadcast(event) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  listeners.forEach((res) => res.write(data));
}
setInterval(() => listeners.forEach((res) => res.write(": ping\n\n")), 25e3).unref();

// ===== Данные =====
const menuRow = (r) => ({ ...r, available: !!r.available });
const getMenu = async () => (await db.all("SELECT * FROM menu ORDER BY id")).map(menuRow);
const getDish = async (id) => {
  const r = await db.get("SELECT * FROM menu WHERE id = ?", [id]);
  return r && menuRow(r);
};
const getOrderRow = (id) => db.get("SELECT * FROM orders WHERE id = ?", [id]);

function orderRow(r, { forOwner = false } = {}) {
  const o = {
    id: "#" + r.id,
    num: r.id,
    lines: JSON.parse(r.lines),
    subtotal: r.subtotal,
    delivery: r.delivery,
    total: r.total,
    customer: JSON.parse(r.customer),
    status: r.status,
    statusLog: JSON.parse(r.status_log),
    createdAt: r.created_at,
  };
  if (forOwner) o.demo = !!r.demo;
  return o;
}

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

function validateCustomer(c = {}) {
  const customer = {
    name: str(c.name, 60),
    phone: str(c.phone, 30),
    address: str(c.address, 200),
    comment: str(c.comment, 300),
    pay: c.pay === "cash" ? "cash" : "card",
  };
  const errors = [];
  if (customer.name.length < 2) errors.push("Укажите имя");
  const digits = customer.phone.replace(/\D/g, "").length;
  if (digits < 10 || digits > 12) errors.push("Проверьте телефон");
  if (customer.address.length < 5) errors.push("Укажите адрес");
  return { customer, errors };
}

function validateDish(b = {}) {
  const dish = {
    title: str(b.title, 80),
    desc: str(b.desc, 200),
    cat: str(b.cat, 40),
    price: Math.round(Number(b.price)),
    weight: str(b.weight, 30),
    emoji: str(b.emoji, 8) || "🍽️",
    photo: str(b.photo, 500),
  };
  const errors = [];
  if (!dish.title) errors.push("название");
  if (!dish.cat) errors.push("категорию");
  if (!(dish.price > 0 && dish.price < 1e6)) errors.push("цену");
  if (dish.photo && !/^(https?:\/\/\S+|[\w-]+)$/.test(dish.photo)) errors.push("корректное фото");
  return { dish, errors: errors.length ? ["Укажите " + errors.join(", ")] : [] };
}
const dishParams = (d) => [d.title, d.desc, d.cat, d.price, d.weight, d.emoji, d.photo];

async function createOrder(body) {
  const items = body && typeof body.items === "object" && body.items ? body.items : {};
  const entries = Object.entries(items).slice(0, 50);
  if (!entries.length) return { status: 400, error: "Корзина пуста" };

  const { customer, errors } = validateCustomer(body.customer);
  if (errors.length) return { status: 400, error: errors.join(" · ") };

  // Цены и наличие берём из базы, а не из браузера
  const menu = new Map((await getMenu()).map((d) => [d.id, d]));
  const lines = [];
  const unavailable = [];
  for (const [id, qtyRaw] of entries) {
    const qty = Math.floor(Number(qtyRaw));
    const d = menu.get(Number(id));
    if (!(qty >= 1 && qty <= 99)) return { status: 400, error: "Неверное количество" };
    if (!d || !d.available) { unavailable.push(Number(id)); continue; }
    lines.push({ id: d.id, title: d.title, emoji: d.emoji, price: d.price, qty });
  }
  if (unavailable.length) return { status: 409, error: "Часть блюд закончилась — проверьте корзину", unavailable };

  const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
  const delivery = subtotal >= DELIVERY.freeFrom ? 0 : DELIVERY.price;
  const now = new Date().toISOString();
  const token = crypto.randomBytes(16).toString("hex");
  const id = await db.insertId(
    `INSERT INTO orders (token, lines, subtotal, delivery, total, customer, status, status_log, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?) RETURNING id`,
    [token, JSON.stringify(lines), subtotal, delivery, subtotal + delivery, JSON.stringify(customer),
      JSON.stringify([{ status: "new", at: now }]), now]
  );
  broadcast({ type: "order", id: "#" + id, created: true });
  return { status: 201, data: { order: orderRow(await getOrderRow(id)), token } };
}

async function setOrderStatus(num, status) {
  const row = await getOrderRow(num);
  if (!row) return { status: 404, error: "Заказ не найден" };
  const allowed = status === "cancelled" ? ACTIVE.includes(row.status) : NEXT[row.status] === status;
  if (!STATUS_LIST.includes(status) || !allowed) return { status: 409, error: "Нельзя перевести заказ в этот статус" };
  const log = JSON.parse(row.status_log);
  log.push({ status, at: new Date().toISOString() });
  // Условие на старый статус — защита от двух одновременных нажатий
  const r = await db.run("UPDATE orders SET status = ?, status_log = ? WHERE id = ? AND status = ?",
    [status, JSON.stringify(log), num, row.status]);
  if (!r.changes) return { status: 409, error: "Статус заказа уже изменился — обновите страницу" };
  broadcast({ type: "order", id: "#" + num });
  return { status: 200, data: orderRow(await getOrderRow(num), { forOwner: true }) };
}

async function seedDemo() {
  const menu = await getMenu();
  if (!menu.length) return 0;
  const names = ["Анна", "Иван", "Мария", "Дмитрий", "Ольга", "Сергей", "Елена", "Алексей", "Наталья", "Павел"];
  const streets = ["ул. Ленина", "пр. Мира", "ул. Гагарина", "ул. Пушкина", "Садовая ул.", "ул. Советская"];
  const rnd = (n) => Math.floor(Math.random() * n);
  const rows = [];
  for (let day = 29; day >= 0; day--) {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - day);
    const weekend = [0, 5, 6].includes(date.getDay());
    const count = 4 + rnd(6) + (weekend ? 5 : 0);
    for (let i = 0; i < count; i++) {
      const at = new Date(date.getTime() + (11 + rnd(11)) * 3600e3 + rnd(60) * 60e3);
      if (at > new Date()) continue;
      const lines = [];
      for (let k = 0; k < 1 + rnd(4); k++) {
        const d = menu[rnd(menu.length)];
        const ex = lines.find((l) => l.id === d.id);
        if (ex) ex.qty++;
        else lines.push({ id: d.id, title: d.title, emoji: d.emoji, price: d.price, qty: 1 });
      }
      const subtotal = lines.reduce((s, l) => s + l.price * l.qty, 0);
      const delivery = subtotal >= DELIVERY.freeFrom ? 0 : DELIVERY.price;
      const ageMin = (Date.now() - at) / 60000;
      const status = Math.random() < 0.05 ? "cancelled" : ageMin < 15 ? "new" : ageMin < 30 ? "cooking" : ageMin < 50 ? "delivering" : "delivered";
      const customer = {
        name: names[rnd(names.length)],
        phone: `+7 9${rnd(10)}${rnd(10)} ${100 + rnd(900)}-${10 + rnd(90)}-${10 + rnd(90)}`,
        address: `${streets[rnd(streets.length)]}, ${1 + rnd(120)}, кв. ${1 + rnd(200)}`,
        comment: Math.random() < 0.15 ? "Позвоните за 5 минут" : "",
        pay: Math.random() < 0.7 ? "card" : "cash",
      };
      rows.push([crypto.randomBytes(16).toString("hex"), JSON.stringify(lines), subtotal, delivery, subtotal + delivery,
        JSON.stringify(customer), status, JSON.stringify([{ status, at: at.toISOString() }]), at.toISOString()]);
    }
  }
  rows.sort((a, b) => a[8].localeCompare(b[8]));
  // Вставляем пачками по 50 строк — быстро и в SQLite, и в Postgres
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    await db.run(
      `INSERT INTO orders (token, lines, subtotal, delivery, total, customer, status, status_log, created_at, demo)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, 1)").join(", ")}`,
      chunk.flat()
    );
  }
  broadcast({ type: "orders" });
  return rows.length;
}

// ===== HTTP =====
function send(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!(req.headers["content-type"] || "").includes("application/json")) return reject(new Error("Нужен JSON"));
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 100 * 1024) { reject(new Error("Слишком большой запрос")); req.destroy(); }
      else chunks.push(c);
    });
    req.on("end", () => {
      try {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        resolve(body && typeof body === "object" ? body : {});
      } catch { reject(new Error("Неверный JSON")); }
    });
    req.on("error", reject);
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "application/javascript; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, { error: "Неверный адрес" }); }
  if (rel === "/") rel = "/index.html";
  if (rel === "/admin") rel = "/admin.html";
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, { error: "Запрещено" });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: "Не найдено" });
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(buf);
  });
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;
  const ip = clientIp(req);

  // Проверка работоспособности для хостинга — без ограничения частоты
  if (method === "GET" && pathname === "/api/health") {
    await db.get("SELECT 1 AS ok");
    return send(res, 200, { ok: true });
  }

  if (rateLimited("api:" + ip, ...LIMITS.apiPerIp)) {
    return send(res, 429, { error: "Слишком много запросов. Подождите немного." });
  }

  // --- Для всех ---
  if (method === "GET" && pathname === "/api/menu") return send(res, 200, { menu: await getMenu(), delivery: DELIVERY });

  if (method === "GET" && pathname === "/api/events") {
    if (listeners.size >= MAX_LISTENERS) return send(res, 503, { error: "Сервер перегружен" });
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // чтобы прокси хостинга не копил события
    });
    res.write("retry: 3000\n\n");
    listeners.add(res);
    req.on("close", () => listeners.delete(res));
    return;
  }

  if (method === "POST" && pathname === "/api/orders") {
    const body = await readJson(req);
    if (rateLimited("order:" + ip, ...LIMITS.ordersPerIp)) {
      return send(res, 429, { error: "Слишком много заказов подряд. Если это ошибка — позвоните нам." });
    }
    const r = await createOrder(body);
    return send(res, r.status, r.data || { error: r.error, unavailable: r.unavailable });
  }

  // Клиент видит только свои заказы — по секретным токенам, которые получил при оформлении
  if (method === "POST" && pathname === "/api/orders/lookup") {
    const { tokens } = await readJson(req);
    const list = (Array.isArray(tokens) ? tokens : []).filter((t) => typeof t === "string" && /^[a-f0-9]{32}$/.test(t)).slice(0, 100);
    if (!list.length) return send(res, 200, { orders: [] });
    const rows = await db.all(`SELECT * FROM orders WHERE token IN (${list.map(() => "?").join(",")}) ORDER BY id`, list);
    return send(res, 200, { orders: rows.map((r) => orderRow(r)) });
  }

  // --- Вход владельца ---
  if (method === "POST" && pathname === "/api/login") {
    if (rateLimited("login:" + ip, ...LIMITS.loginPerIp) || rateLimited("login:all", ...LIMITS.loginTotal)) {
      return send(res, 429, { error: "Слишком много попыток. Подождите минуту." });
    }
    const { password } = await readJson(req);
    if (!(await checkPassword(password))) return send(res, 401, { error: "Неверный пароль" });
    const token = await createSession();
    // Через HTTPS cookie помечаем Secure — браузер не отправит её по незащищённому соединению
    const secure = isHttps(req) ? "; Secure" : "";
    return send(res, 200, { ok: true }, {
      "Set-Cookie": `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`,
    });
  }
  if (method === "POST" && pathname === "/api/logout") {
    const token = getCookie(req, "sid");
    if (token) await db.run("DELETE FROM sessions WHERE token = ?", [token]);
    return send(res, 200, { ok: true }, { "Set-Cookie": "sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0" });
  }
  if (method === "GET" && pathname === "/api/me") return send(res, 200, { owner: await isOwner(req) });

  // --- Только для владельца ---
  if (pathname.startsWith("/api/admin/")) {
    if (!(await isOwner(req))) return send(res, 401, { error: "Нужно войти" });
    const sub = pathname.slice("/api/admin".length);
    let m;

    if (method === "POST" && sub === "/password") {
      if (rateLimited("login:" + ip, ...LIMITS.loginPerIp)) {
        return send(res, 429, { error: "Слишком много попыток. Подождите минуту." });
      }
      const { current, next } = await readJson(req);
      if (!(await checkPassword(current))) return send(res, 403, { error: "Текущий пароль неверный" });
      if (typeof next !== "string" || next.length < PW_MIN) return send(res, 400, { error: `Новый пароль — не короче ${PW_MIN} символов` });
      if (next.length > PW_MAX) return send(res, 400, { error: "Слишком длинный пароль" });
      if (next === current) return send(res, 400, { error: "Новый пароль совпадает с текущим" });
      await setPassword(next, { keepSession: getCookie(req, "sid") });
      fs.rmSync(PASSWORD_FILE, { force: true }); // старый пароль в файле больше не нужен
      return send(res, 200, { ok: true });
    }
    if (method === "GET" && sub === "/orders") {
      const rows = await db.all("SELECT * FROM orders ORDER BY id");
      return send(res, 200, { orders: rows.map((r) => orderRow(r, { forOwner: true })) });
    }
    if (method === "POST" && (m = sub.match(/^\/orders\/(\d+)\/status$/))) {
      const { status } = await readJson(req);
      const r = await setOrderStatus(Number(m[1]), status);
      return send(res, r.status, r.data || { error: r.error });
    }
    if (method === "POST" && sub === "/menu") {
      const { dish, errors } = validateDish(await readJson(req));
      if (errors.length) return send(res, 400, { error: errors.join(" · ") });
      const id = await db.insertId(`INSERT INTO menu (${MENU_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`, dishParams(dish));
      broadcast({ type: "menu" });
      return send(res, 201, await getDish(id));
    }
    if ((m = sub.match(/^\/menu\/(\d+)$/))) {
      const id = Number(m[1]);
      if (!(await getDish(id))) return send(res, 404, { error: "Блюдо не найдено" });
      if (method === "PUT") {
        const body = await readJson(req);
        // Можно прислать только { available } — для переключателя стоп-листа
        if (Object.keys(body).length === 1 && "available" in body) {
          await db.run("UPDATE menu SET available = ? WHERE id = ?", [body.available ? 1 : 0, id]);
        } else {
          const { dish, errors } = validateDish(body);
          if (errors.length) return send(res, 400, { error: errors.join(" · ") });
          await db.run(`UPDATE menu SET title=?, "desc"=?, cat=?, price=?, weight=?, emoji=?, photo=? WHERE id=?`, [...dishParams(dish), id]);
        }
        broadcast({ type: "menu" });
        return send(res, 200, await getDish(id));
      }
      if (method === "DELETE") {
        await db.run("DELETE FROM menu WHERE id = ?", [id]); // старые заказы хранят копию названия и цены
        broadcast({ type: "menu" });
        return send(res, 200, { ok: true });
      }
    }
    if (sub === "/demo" && method === "POST") return send(res, 201, { added: await seedDemo() });
    if (sub === "/demo" && method === "DELETE") {
      const r = await db.run("DELETE FROM orders WHERE demo = 1");
      broadcast({ type: "orders" });
      return send(res, 200, { removed: r.changes });
    }
  }

  return send(res, 404, { error: "Не найдено" });
}

async function main() {
  db = await openDatabase();

  const setPwIndex = process.argv.indexOf("--set-password");
  if (setPwIndex !== -1) {
    const pw = process.argv[setPwIndex + 1];
    if (!pw || pw.length < PW_MIN) {
      console.error("Пароль должен быть не короче 8 символов: node server.js --set-password НОВЫЙ_ПАРОЛЬ");
      process.exit(1);
    }
    await setPassword(pw);
    fs.rmSync(PASSWORD_FILE, { force: true });
    console.log("Пароль владельца изменён. Все устройства нужно будет войти заново.");
    process.exit(0);
  }

  await seedMenu();
  await setupPassword();
  setInterval(() => db.run("DELETE FROM sessions WHERE expires < ?", [Date.now()]).catch(() => {}), 3600e3).unref();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    // Защитные заголовки для всех ответов
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY"); // сайт нельзя встроить в чужую страницу
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (isHttps(req)) res.setHeader("Strict-Transport-Security", "max-age=15552000");
    try {
      if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "Метод не поддерживается" });
      serveStatic(req, res, url.pathname);
    } catch (err) {
      const known = /JSON|запрос/.test(err.message);
      if (!known) console.error(err);
      if (!res.headersSent) send(res, known ? 400 : 500, { error: known ? err.message : "Ошибка сервера" });
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`\n🍽️  ВкусДоставка запущена (база: ${db.kind})`);
    console.log(`   Сайт:    http://localhost:${PORT}/`);
    console.log(`   Панель:  http://localhost:${PORT}/admin.html`);
    if (!TRUST_PROXY) {
      const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal);
      lan.forEach((i) => console.log(`   В локальной сети: http://${i.address}:${PORT}/`));
    }
    if (fs.existsSync(PASSWORD_FILE)) console.log(`   Пароль владельца лежит в файле data/admin-password.txt`);
    console.log("");
  });
}

main().catch((err) => {
  console.error("Сервер не запустился:", err.message);
  process.exit(1);
});
