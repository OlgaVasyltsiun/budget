'use strict';
// Суми зберігаються цілими числами в копійках, щоб не було похибок округлення.
const CURRENCIES = ['UAH', 'USD', 'EUR', 'PLN', 'GBP'];

function parseAmount(text) {
  const s = String(text).replace(/\s/g, '').replace(',', '.');
  if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

function balances(data) {
  const result = new Map(data.wallets.map(w => [w.id, w.initial]));
  for (const op of data.ops) {
    const sign = op.type === 'income' ? 1 : -1;
    result.set(op.walletId, result.get(op.walletId) + sign * op.amount);
    if (op.type === 'transfer') result.set(op.toWalletId, result.get(op.toWalletId) + op.toAmount);
  }
  return result;
}

// Перевіряє дані перед завантаженням, щоб пошкоджений файл не замінив записи.
function isValid(d) {
  if (!d || d.version !== 1 || !Array.isArray(d.wallets) || !Array.isArray(d.ops)) return false;
  const ids = new Set();
  for (const w of d.wallets) {
    if (!w || typeof w.id !== 'string' || ids.has(w.id) || typeof w.name !== 'string' ||
        !CURRENCIES.includes(w.currency) || !Number.isSafeInteger(w.initial)) return false;
    ids.add(w.id);
  }
  // Категорій немає в копіях, зроблених першою версією.
  const categories = new Map();
  if (d.categories !== undefined) {
    if (!Array.isArray(d.categories)) return false;
    for (const c of d.categories) {
      if (!c || typeof c.id !== 'string' || categories.has(c.id) || typeof c.name !== 'string' ||
          (c.type !== 'expense' && c.type !== 'income')) return false;
      categories.set(c.id, c.type);
    }
    // Підкатегорія може лежати лише в категорії верхнього рівня того самого типу.
    const top = new Map(d.categories.filter(c => c.parentId === undefined).map(c => [c.id, c.type]));
    if (!d.categories.every(c => c.parentId === undefined || top.get(c.parentId) === c.type)) return false;
  }
  const positive = n => Number.isSafeInteger(n) && n > 0;
  return d.ops.every(o => o && typeof o.id === 'string' && ids.has(o.walletId) && positive(o.amount) &&
    /^\d{4}-\d{2}-\d{2}$/.test(o.date) && typeof o.note === 'string' &&
    (o.categoryId === undefined || categories.get(o.categoryId) === o.type) &&
    (o.type === 'income' || o.type === 'expense' ||
      (o.type === 'transfer' && ids.has(o.toWalletId) && o.toWalletId !== o.walletId && positive(o.toAmount))));
}

// Дати у форматі РРРР-ММ-ДД, тому їх можна порівнювати як рядки. Порожня межа означає «без обмеження».
function periodRange(period, today, from, to) {
  const [y, m, d] = today.split('-').map(Number);
  const iso = date => date.toISOString().slice(0, 10);
  const day = (year, month, date) => iso(new Date(Date.UTC(year, month, date)));
  if (period === 'today') return { from: today, to: today };
  if (period === 'week') return { from: day(y, m - 1, d - 6), to: today };
  if (period === 'month') return { from: day(y, m - 1, 1), to: day(y, m, 0) };
  if (period === 'prevMonth') return { from: day(y, m - 2, 1), to: day(y, m - 1, 0) };
  if (period === 'year') return { from: `${y}-01-01`, to: `${y}-12-31` };
  if (period === 'custom') return { from, to };
  return { from: '', to: '' };
}

function filterOps(ops, { type, walletId, from, to }) {
  return ops.filter(o => (!type || o.type === type) &&
    (!walletId || o.walletId === walletId || o.toWalletId === walletId) &&
    (!from || o.date >= from) && (!to || o.date <= to));
}

// Доходи й витрати окремо по валютах. Перекази не є ні тим, ні іншим.
function totalsByCurrency(ops, currencyOf) {
  const result = { income: {}, expense: {} };
  for (const o of ops) {
    if (o.type === 'transfer') continue;
    const c = currencyOf(o.walletId);
    result[o.type][c] = (result[o.type][c] || 0) + o.amount;
  }
  return result;
}

// Суми за категоріями; сума категорії включає її підкатегорії.
function categoryBreakdown(ops, categories, currencyOf, type, currency) {
  const byId = new Map(categories.map(c => [c.id, c]));
  const groups = new Map();
  for (const o of ops) {
    if (o.type !== type || currencyOf(o.walletId) !== currency) continue;
    const c = byId.get(o.categoryId);
    const topId = c ? (c.parentId || c.id) : '';
    const group = groups.get(topId) || { name: topId ? byId.get(topId).name : 'Без категорії', total: 0, children: new Map() };
    groups.set(topId, group);
    group.total += o.amount;
    const childName = c && c.parentId ? c.name : '';
    group.children.set(childName, (group.children.get(childName) || 0) + o.amount);
  }
  const bySum = (a, b) => b.total - a.total;
  return [...groups.values()].sort(bySum).map(g => ({
    name: g.name,
    total: g.total,
    children: g.children.size === 1 && g.children.has('') ? [] :
      [...g.children].map(([name, total]) => ({ name: name || 'без підкатегорії', total })).sort(bySum)
  }));
}

// Дні місяця «РРРР-ММ» з порожніми клітинками на початку; тиждень починається з понеділка.
function monthCells(month) {
  const [y, m] = month.split('-').map(Number);
  const blanks = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [...Array(blanks).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)];
}

function shiftMonth(month, step) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + step, 1)).toISOString().slice(0, 7);
}
