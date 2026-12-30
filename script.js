const STORAGE_KEY = "savdo_kalkulyatori_items";
const DATE_KEY = "savdo_kalkulyatori_date";
const PHONE_KEY = "savdo_kalkulyatori_phone";

const productForm = document.getElementById("product-form");
const nameInput = document.getElementById("product-name");
const qtyInput = document.getElementById("product-qty");
const priceInput = document.getElementById("product-price");
const receiptItemsEl = document.getElementById("receipt-items");
const receiptDateEl = document.getElementById("receipt-date");
const totalSumEl = document.getElementById("total-sum");
const emptyStateEl = document.getElementById("empty-state");
const phoneInput = document.getElementById("customer-phone");
const smsBtn = document.getElementById("sms-btn");
const smsStatusEl = document.getElementById("sms-status");
const printBtn = document.getElementById("print-btn");
const clearBtn = document.getElementById("clear-btn");

let items = loadItems();
let receiptDate = loadDate();

try {
  phoneInput.value = localStorage.getItem(PHONE_KEY) || "";
} catch {
  // ignore storage errors
}

function formatNumber(num) {
  return Math.round(num)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function formatMoney(num) {
  return `${formatNumber(num)} so'm`;
}

function getCurrentTimestamp() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const hours = String(now.getHours()).padStart(2, "0");
  const minutes = String(now.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function loadItems() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error("localStorage'dan o'qishda xatolik:", error);
    return [];
  }
}

function saveItems() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch (error) {
    console.error("localStorage'ga saqlashda xatolik:", error);
  }
}

function loadDate() {
  try {
    return localStorage.getItem(DATE_KEY) || getCurrentTimestamp();
  } catch {
    return getCurrentTimestamp();
  }
}

function saveDate(dateStr) {
  receiptDate = dateStr;
  try {
    localStorage.setItem(DATE_KEY, dateStr);
  } catch (error) {
    console.error("Sanani saqlashda xatolik:", error);
  }
}

function renderReceipt() {
  receiptItemsEl.innerHTML = "";

  if (!items.length) {
    emptyStateEl.style.display = "block";
    totalSumEl.textContent = formatMoney(0);
    receiptDateEl.textContent = receiptDate;
    return;
  }

  emptyStateEl.style.display = "none";
  receiptDateEl.textContent = receiptDate;

  let grandTotal = 0;

  items.forEach((item) => {
    const rowSum = item.qty * item.price;
    grandTotal += rowSum;

    const tr = document.createElement("tr");

    const nameTd = document.createElement("td");
    nameTd.className = "col-name";
    nameTd.textContent = item.name;

    const qtyTd = document.createElement("td");
    qtyTd.className = "col-qty";
    qtyTd.textContent = item.qty;

    const priceTd = document.createElement("td");
    priceTd.className = "col-price";
    priceTd.textContent = formatMoney(item.price);

    const sumTd = document.createElement("td");
    sumTd.className = "col-sum";
    sumTd.textContent = formatMoney(rowSum);

    tr.append(nameTd, qtyTd, priceTd, sumTd);
    receiptItemsEl.appendChild(tr);
  });

  totalSumEl.textContent = formatMoney(grandTotal);
}

productForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const name = nameInput.value.trim();
  const qty = Number(qtyInput.value);
  const price = Number(priceInput.value);

  if (!name || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0) {
    return;
  }

  if (items.length === 0) {
    saveDate(getCurrentTimestamp());
  }

  items.push({
    id: Date.now(),
    name,
    qty,
    price,
  });

  saveItems();
  renderReceipt();

  productForm.reset();
  nameInput.focus();
});

function setSmsStatus(message, type = "") {
  smsStatusEl.textContent = message;
  smsStatusEl.className = type ? `sms-status ${type}` : "sms-status";
}

function normalizeUzPhone(raw) {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 9) {
    digits = `998${digits}`;
  }
  return digits;
}

function formatUzPhoneInput(raw) {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  let local = digits.startsWith("998") ? digits.slice(3) : digits;
  local = local.slice(0, 9);
  if (!local) return "";

  const p1 = local.slice(0, 2);
  const p2 = local.slice(2, 5);
  const p3 = local.slice(5, 7);
  const p4 = local.slice(7, 9);

  return ["+998", p1, p2, p3, p4].filter(Boolean).join(" ");
}

phoneInput.addEventListener("input", () => {
  const formatted = formatUzPhoneInput(phoneInput.value);
  phoneInput.value = formatted;
  try {
    localStorage.setItem(PHONE_KEY, formatted);
  } catch {
    // ignore storage errors
  }
  setSmsStatus("");
});

smsBtn.addEventListener("click", async () => {
  if (!items.length) {
    setSmsStatus("Avval kamida bitta mahsulot qo'shing.", "error");
    nameInput.focus();
    return;
  }

  const normalizedPhone = normalizeUzPhone(phoneInput.value);
  if (!/^998\d{9}$/.test(normalizedPhone)) {
    setSmsStatus("To'g'ri telefon raqam kiriting. Masalan: +998 90 123 45 67", "error");
    phoneInput.focus();
    return;
  }

  smsBtn.disabled = true;
  smsBtn.textContent = "Yuborilmoqda...";
  setSmsStatus("SMS yuborilmoqda...", "loading");

  try {
    const response = await fetch("/api/send-sms", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: normalizedPhone,
        date: receiptDate,
        items,
      }),
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || "SMS yuborishda xatolik yuz berdi.");
    }

    setSmsStatus(data.message || "Chek SMS orqali muvaffaqiyatli yuborildi!", "success");
  } catch (error) {
    const msg =
      error instanceof TypeError
        ? "Server bilan bog'lanib bo'lmadi. Ilovani node server.js orqali oching."
        : error.message;
    setSmsStatus(msg, "error");
  } finally {
    smsBtn.disabled = false;
    smsBtn.textContent = "Chekni SMS yuborish";
  }
});

printBtn.addEventListener("click", () => {
  window.print();
});

clearBtn.addEventListener("click", () => {
  items = [];
  saveItems();
  saveDate(getCurrentTimestamp());
  setSmsStatus("");
  renderReceipt();
  nameInput.focus();
});

renderReceipt();
