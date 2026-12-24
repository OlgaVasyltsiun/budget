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
  }
  const positive = n => Number.isSafeInteger(n) && n > 0;
  return d.ops.every(o => o && typeof o.id === 'string' && ids.has(o.walletId) && positive(o.amount) &&
    /^\d{4}-\d{2}-\d{2}$/.test(o.date) && typeof o.note === 'string' &&
    (o.categoryId === undefined || categories.get(o.categoryId) === o.type) &&
    (o.type === 'income' || o.type === 'expense' ||
      (o.type === 'transfer' && ids.has(o.toWalletId) && o.toWalletId !== o.walletId && positive(o.toAmount))));
}
