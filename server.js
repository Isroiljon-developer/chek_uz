const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT_DIR = __dirname;
loadEnvFile(path.join(ROOT_DIR, ".env"));

const PORT = Number(process.env.PORT) || 5500;
const HOST = process.env.HOST || "127.0.0.1";
const ESKIZ_BASE_URL = "https://notify.eskiz.uz/api";
const MAX_BODY_BYTES = 64 * 1024;

const PUBLIC_FILES = new Map([
  ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
  ["/style.css", { file: "style.css", type: "text/css; charset=utf-8" }],
  ["/script.js", { file: "script.js", type: "application/javascript; charset=utf-8" }],
]);

let cachedToken = null;
let cachedTokenAt = 0;

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error("So'rov hajmi juda katta."));
        return;
      }
      raw += chunk.toString("utf8");
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("JSON formati noto'g'ri."));
      }
    });
    req.on("error", reject);
  });
}

function formatNumber(num) {
  return Math.round(num)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function buildReceiptMessage(date, items) {
  let total = 0;
  const lines = ["XARID CHEKI"];
  if (date) lines.push(String(date).slice(0, 20));
  lines.push("---");

  for (const item of items) {
    const sum = item.qty * item.price;
    total += sum;
    lines.push(`${item.name} x${item.qty} = ${formatNumber(sum)} so'm`);
  }

  lines.push("---");
  lines.push(`Jami: ${formatNumber(total)} so'm`);
  lines.push("Xaridingiz uchun rahmat!");
  return lines.join("\n");
}

async function getEskizToken(forceRefresh = false) {
  const maxAgeMs = 20 * 24 * 60 * 60 * 1000; // Refresh well before 30-day expiry
  if (!forceRefresh && cachedToken && Date.now() - cachedTokenAt < maxAgeMs) {
    return cachedToken;
  }

  const email = process.env.ESKIZ_EMAIL;
  const password = process.env.ESKIZ_PASSWORD;

  const form = new FormData();
  form.append("email", email);
  form.append("password", password);

  const response = await fetch(`${ESKIZ_BASE_URL}/auth/login`, {
    method: "POST",
    body: form,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.data?.token) {
    const reason = data?.message || `HTTP ${response.status}`;
    throw new Error(`Eskiz login xatosi: ${reason}`);
  }

  cachedToken = data.data.token;
  cachedTokenAt = Date.now();
  return cachedToken;
}

async function sendViaEskiz(phone, message, retried = false) {
  const token = await getEskizToken(retried);

  const form = new FormData();
  form.append("mobile_phone", phone);
  form.append("message", message);
  form.append("from", process.env.ESKIZ_FROM || "4546");
  if (process.env.ESKIZ_CALLBACK_URL) {
    form.append("callback_url", process.env.ESKIZ_CALLBACK_URL);
  }

  const response = await fetch(`${ESKIZ_BASE_URL}/message/sms/send`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });

  if (response.status === 401 && !retried) {
    return sendViaEskiz(phone, message, true);
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason =
      data?.message ||
      (typeof data?.error === "string" ? data.error : null) ||
      `HTTP ${response.status}`;
    throw new Error(`Eskiz SMS xatosi: ${reason}`);
  }

  return data;
}

async function handleSendSms(req, res) {
  if (!process.env.ESKIZ_EMAIL || !process.env.ESKIZ_PASSWORD) {
    return sendJson(res, 503, {
      error:
        "SMS sozlanmagan. .env faylida ESKIZ_EMAIL va ESKIZ_PASSWORD ni kiriting (.env.example ga qarang) va serverni qayta ishga tushiring.",
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: err.message });
  }

  const phone = String(body.phone || "").replace(/\D/g, "");
  if (!/^998\d{9}$/.test(phone)) {
    return sendJson(res, 400, {
      error: "Telefon raqam noto'g'ri. Namuna: 998901234567",
    });
  }

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return sendJson(res, 400, { error: "Chek bo'sh. Avval mahsulot qo'shing." });
  }

  const cleanItems = body.items
    .map((item) => ({
      name: String(item?.name || "").trim().slice(0, 60),
      qty: Number(item?.qty),
      price: Number(item?.price),
    }))
    .filter(
      (item) =>
        item.name &&
        Number.isFinite(item.qty) &&
        item.qty > 0 &&
        Number.isFinite(item.price) &&
        item.price > 0
    );

  if (cleanItems.length === 0) {
    return sendJson(res, 400, { error: "Mahsulot ma'lumotlari noto'g'ri." });
  }

  const message = buildReceiptMessage(body.date, cleanItems);

  try {
    const result = await sendViaEskiz(phone, message);
    return sendJson(res, 200, {
      ok: true,
      message: `Chek +${phone} raqamiga SMS yuborishga topshirildi!`,
      id: result?.id || null,
      status: result?.status || "waiting",
    });
  } catch (err) {
    console.error("SMS yuborish xatosi:", err);
    return sendJson(res, 502, {
      error: err.message || "SMS yuborib bo'lmadi.",
    });
  }
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (req.method === "POST" && urlPath === "/api/send-sms") {
    handleSendSms(req, res);
    return;
  }

  if (req.method === "GET" || req.method === "HEAD") {
    const entry = PUBLIC_FILES.get(urlPath);
    if (!entry) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Topilmadi");
      return;
    }

    const filePath = path.join(ROOT_DIR, entry.file);
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Faylni o'qishda xatolik");
        return;
      }
      res.writeHead(200, { "Content-Type": entry.type });
      if (req.method === "HEAD") {
        res.end();
      } else {
        res.end(data);
      }
    });
    return;
  }

  res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Method Not Allowed");
});

server.listen(PORT, HOST, () => {
  const configured = Boolean(process.env.ESKIZ_EMAIL && process.env.ESKIZ_PASSWORD);
  console.log(`Savdo Kalkulyatori ishlayapti: http://${HOST}:${PORT}`);
  console.log(
    configured
      ? "Eskiz SMS: sozlangan"
      : "Eskiz SMS: sozlanmagan (.env fayliga ESKIZ_EMAIL va ESKIZ_PASSWORD kiriting)"
  );
});
