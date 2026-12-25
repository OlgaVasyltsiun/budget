'use strict';
// Суми зберігаються цілими числами в копійках, щоб не було похибок округлення.
// GBP більше не пропонується, але старі гаманці й копії з ним мають відкриватися.
const CURRENCIES = ['UAH', 'USD', 'EUR', 'PLN', 'GBP'];
const RATE_CURRENCIES = ['USD', 'EUR', 'PLN'];
const CATEGORY_LEVELS = 3;
const DEFAULT_GROUP = 'Інші';

function parseAmount(text) {
  const s = String(text).replace(/\s/g, '').replace(',', '.');
  if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

// Сума або простий вираз на кшталт «500-320,50+2*15»: множення й ділення виконуються першими.
function parseExpression(text) {
  const s = String(text).replace(/\s/g, '').replace(/,/g, '.').replace(/[−–—]/g, '-')
    .replace(/[×хx]/g, '*').replace(/÷/g, '/');
  if (!/^\d+(\.\d+)?([-+*/]\d+(\.\d+)?)*$/.test(s)) return null;
  const value = s.match(/[-+]?[^-+]+/g).reduce((sum, term) => {
    const sign = term[0] === '-' ? -1 : 1;
    const [first, ...rest] = term.replace(/^[-+]/, '').split(/([*/])/);
    let product = Number(first);
    for (let i = 0; i < rest.length; i += 2)
      product = rest[i] === '*' ? product * Number(rest[i + 1]) : product / Number(rest[i + 1]);
    return sum + sign * product;
  }, 0);
  const minor = Math.round(value * 100);
  return Number.isFinite(minor) && Math.abs(minor) < 1e14 ? minor : null;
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
  // Груп гаманців немає в копіях, зроблених старішими версіями.
  const groups = new Set();
  if (d.groups !== undefined) {
    if (!Array.isArray(d.groups)) return false;
    for (const g of d.groups) {
      if (!g || typeof g.id !== 'string' || groups.has(g.id) || typeof g.name !== 'string') return false;
      groups.add(g.id);
    }
  }
  if (d.manualRates !== undefined) {
    if (!d.manualRates || typeof d.manualRates !== 'object' || !Object.entries(d.manualRates)
        .every(([c, r]) => CURRENCIES.includes(c) && Number.isFinite(r) && r > 0)) return false;
  }
  if (d.defaultGroupId !== undefined && typeof d.defaultGroupId !== 'string') return false;
  const ids = new Set();
  for (const w of d.wallets) {
    if (w && w.groupId !== undefined && !groups.has(w.groupId)) return false;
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
    // Не більше трьох рівнів; увесь ланцюжок батьків існує і має той самий тип.
    const byId = new Map(d.categories.map(c => [c.id, c]));
    const fits = c => {
      for (let node = c, depth = 1; node.parentId !== undefined; depth++) {
        node = byId.get(node.parentId);
        if (!node || node.type !== c.type || depth >= CATEGORY_LEVELS) return false;
      }
      return true;
    };
    if (!d.categories.every(fits)) return false;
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
  if (period === 'month') return { from: day(y, m - 1, 1), to: day(y, m, 0) };
  if (period === 'prevMonth') return { from: day(y, m - 2, 1), to: day(y, m - 1, 0) };
  if (period === 'year') return { from: `${y}-01-01`, to: `${y}-12-31` };
  if (period === 'custom') return { from, to };
  return { from: '', to: '' };
}

// walletIds — набір гаманців, які треба показати; без нього показуються всі.
function filterOps(ops, { type, walletIds, from, to }) {
  return ops.filter(o => (!type || o.type === type) &&
    (!walletIds || walletIds.has(o.walletId) || walletIds.has(o.toWalletId)) &&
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
  const own = new Map(), totals = new Map();
  const add = (map, id, amount) => map.set(id, (map.get(id) || 0) + amount);
  for (const o of ops) {
    if (o.type !== type || currencyOf(o.walletId) !== currency) continue;
    let c = byId.get(o.categoryId);
    add(own, c ? c.id : '', o.amount);
    if (!c) add(totals, '', o.amount);
    // Сума підкатегорії входить і в усі категорії над нею.
    for (; c; c = byId.get(c.parentId)) add(totals, c.id, o.amount);
  }
  const bySum = (a, b) => b.total - a.total;
  const node = (id, name) => {
    const children = categories.filter(c => id && c.parentId === id && totals.has(c.id)).map(c => node(c.id, c.name));
    // Один рядок «без підкатегорії» повторював би суму самої категорії.
    if (children.length && own.has(id)) children.push({ id, name: 'без підкатегорії', total: own.get(id), children: [] });
    return { id, name, total: totals.get(id), children: children.sort(bySum) };
  };
  const top = categories.filter(c => !c.parentId && totals.has(c.id)).map(c => node(c.id, c.name));
  if (totals.has('')) top.push(node('', 'Без категорії'));
  return top.sort(bySum);
}

// Повні тижні (з понеділка), що покривають місяць «РРРР-ММ», разом із днями сусідніх місяців.
function calendarWeeks(month) {
  const [y, m] = month.split('-').map(Number);
  const blanks = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: Math.ceil((blanks + days) / 7) }, (_, w) =>
    Array.from({ length: 7 }, (_, d) => new Date(Date.UTC(y, m - 1, 1 - blanks + w * 7 + d)).toISOString().slice(0, 10)));
}

function shiftMonth(month, step) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + step, 1)).toISOString().slice(0, 7);
}

// Гаманці за групами в порядку абетки; гаманці без групи йдуть останніми.
function walletsByGroup(wallets, groups) {
  const result = groups
    .map(g => ({ id: g.id, name: g.name, wallets: wallets.filter(w => w.groupId === g.id) }));
  result.push({ id: '', name: 'Без групи', wallets: wallets.filter(w => !w.groupId) });
  return result.filter(g => g.wallets.length);
}

function sumByCurrency(wallets, bal) {
  const result = {};
  for (const w of wallets) result[w.currency] = (result[w.currency] || 0) + bal.get(w.id);
  return Object.entries(result);
}

// Відповідь НБУ: [{ cc: 'USD', rate: 41.9, exchangedate: '24.12.2026' }, …]
function parseRates(list) {
  if (!Array.isArray(list)) return null;
  const rates = {};
  let date = '';
  for (const item of list) {
    if (!item || item.cc === 'UAH' || !CURRENCIES.includes(item.cc) || !Number.isFinite(item.rate) || item.rate <= 0) continue;
    rates[item.cc] = item.rate;
    date = String(item.exchangedate || '');
  }
  return Object.keys(rates).length ? { date, rates } : null;
}

// Сума гаманців у гривневих копійках; null, якщо для якоїсь валюти немає курсу.
function totalInUah(wallets, bal, rates) {
  let total = 0;
  for (const w of wallets) {
    const rate = w.currency === 'UAH' ? 1 : rates[w.currency];
    if (!rate) return null;
    total += Math.round(bal.get(w.id) * rate);
  }
  return total;
}

// Кожен гаманець має бути в групі: гаманці без групи переходять у «Інші».
function ensureGroups(data) {
  const full = { groups: [], categories: [], ...data };
  // Порядок груп і категорій задає користувач. Старі дані один раз упорядковуємо за абеткою, як вони й показувалися.
  if (!full.ordered) {
    const byName = (a, b) => a.name.localeCompare(b.name, 'uk');
    full.groups = [...full.groups].sort(byName);
    full.categories = [...full.categories].sort(byName);
    full.ordered = true;
  }
  if (full.wallets.every(w => w.groupId)) return full;
  let group = full.groups.find(g => g.name === DEFAULT_GROUP);
  const groups = [...full.groups];
  if (!group) {
    group = { id: groups.some(g => g.id === 'default') ? 'default-' + groups.length : 'default', name: DEFAULT_GROUP };
    groups.push(group);
  }
  return { ...full, groups, wallets: full.wallets.map(w => w.groupId ? w : { ...w, groupId: group.id }) };
}

// Ділить період на стовпчики графіка: дні, тижні, місяці або роки залежно від довжини.
function chartBuckets(from, to) {
  const date = iso => new Date(iso + 'T00:00:00Z');
  const iso = d => d.toISOString().slice(0, 10);
  const days = Math.round((date(to) - date(from)) / 86400000) + 1;
  if (!(days > 0)) return [];
  const months = (date(to).getUTCFullYear() - date(from).getUTCFullYear()) * 12 + date(to).getUTCMonth() - date(from).getUTCMonth() + 1;
  const unit = days <= 10 ? 'day' : days <= 70 ? 'week' : months <= 24 ? 'month' : 'year';
  const short = d => `${d.slice(8)}.${d.slice(5, 7)}`;
  const names = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
  const result = [];
  for (let start = from; start <= to;) {
    const d = date(start);
    const y = d.getUTCFullYear(), m = d.getUTCMonth();
    const next = unit === 'day' ? new Date(Date.UTC(y, m, d.getUTCDate() + 1))
      : unit === 'week' ? new Date(Date.UTC(y, m, d.getUTCDate() + 7 - (d.getUTCDay() + 6) % 7))
      : unit === 'month' ? new Date(Date.UTC(y, m + 1, 1))
      : new Date(Date.UTC(y + 1, 0, 1));
    const last = iso(new Date(next - 86400000));
    const end = last < to ? last : to;
    const label = unit === 'year' ? String(y) : unit === 'month' ? names[m]
      : unit === 'day' || start === end ? short(start) : `${start.slice(8)}–${end.slice(8)}`;
    result.push({ from: start, to: end, label });
    start = iso(next);
  }
  return result;
}

// Поточний і попередній тиждень (з понеділка) або місяць.
function comparePeriods(preset, today) {
  const [y, m, d] = today.split('-').map(Number);
  const day = (year, month, date) => new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10);
  if (preset === 'week') {
    const monday = d - (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
    return [{ from: day(y, m - 1, monday), to: day(y, m - 1, monday + 6) },
      { from: day(y, m - 1, monday - 7), to: day(y, m - 1, monday - 1) }];
  }
  return [{ from: day(y, m - 1, 1), to: day(y, m, 0) }, { from: day(y, m - 2, 1), to: day(y, m - 1, 0) }];
}

// Міняє елемент місцями з найближчим сусідом того самого рівня: step -1 вгору, 1 вниз.
function moveItem(list, id, step, isPeer) {
  const item = list.find(x => x.id === id);
  const peers = list.filter(x => isPeer(x, item));
  const other = peers[peers.indexOf(item) + step];
  if (!other) return list;
  return list.map(x => x === item ? other : x === other ? item : x);
}

// Категорія разом з усіма вкладеними в неї.
function categoryIds(categories, id) {
  return [id, ...categories.filter(c => c.parentId === id).flatMap(c => categoryIds(categories, c.id))];
}

// ---- monobank: перетворення виписки на операції ----
const MONO_CURRENCY = { 980: 'UAH', 840: 'USD', 978: 'EUR', 985: 'PLN', 826: 'GBP' };
const MCC_TRANSFER = 4829;
// За кодом продавця (MCC) шукаємо категорію з відповідним словом у назві.
const MCC_WORDS = [
  [[5411, 5422, 5441, 5451, 5462, 5499], ['продукт', 'супермаркет', 'їжа']],
  [[5812, 5813, 5814], ['кафе', 'ресторан', 'їжа']],
  [[5541, 5542], ['пальне', 'бензин', 'авто']],
  [[5912, 5122], ['аптек', 'ліки', 'здоров']],
  [[4121], ['таксі', 'транспорт']],
  [[4111, 4112, 4131], ['транспорт', 'проїзд']],
  [[4814, 4816], ['зв’язок', "зв'язок", 'мобіл', 'інтернет']],
  [[4900], ['комунал']],
  [[5200, 5211, 5231, 5251, 5712, 5719, 5722], ['ремонт', 'будів', 'дім', 'дому']],
  [[4215], ['доставк', 'пошт']],
  [[5621, 5631, 5651, 5661, 5691, 5699], ['одяг', 'взуття']]
];

const ruleKey = (type, note) => type + '|' + note.trim().toLowerCase();

function guessCategory(categories, rules, type, note, mcc) {
  const learned = rules[ruleKey(type, note)];
  if (categories.some(c => c.id === learned && c.type === type)) return learned;
  const words = (MCC_WORDS.find(([codes]) => codes.includes(mcc)) || [null, []])[1];
  for (const word of type === 'expense' ? words : []) {
    const found = categories.find(c => c.type === type && c.name.toLowerCase().includes(word));
    if (found) return found.id;
  }
  return '';
}

function localDate(seconds) {
  const d = new Date(seconds * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// items: [{ walletId, item }] з виписок прив'язаних рахунків. Повертає лише ще не записані операції.
function monoCandidates(items, data) {
  const bank = data.bank || {};
  const known = new Set([...(bank.skipped || []), ...data.ops.flatMap(o => o.bankIds || [])]);
  const seen = new Set();
  const fresh = items.filter(({ item }) => {
    if (known.has(item.id) || seen.has(item.id) || !item.amount) return false;
    seen.add(item.id);
    return true;
  }).sort((a, b) => a.item.time - b.item.time);
  const used = new Set();
  const result = [];
  for (const out of fresh) {
    if (used.has(out.item.id)) continue;
    const i = out.item;
    // Переказ між своїми картками: списання з однієї і таке саме зарахування на іншу.
    const pair = i.mcc === MCC_TRANSFER && fresh.find(({ walletId, item: j }) => !used.has(j.id) &&
      walletId !== out.walletId && j.mcc === MCC_TRANSFER && Math.sign(j.amount) === -Math.sign(i.amount) &&
      Math.abs(j.time - i.time) <= 60 &&
      (j.amount === -i.amount && j.currency === out.currency ||
        j.currency !== out.currency && Math.abs(j.operationAmount) === Math.abs(i.amount) &&
        Math.abs(i.operationAmount) === Math.abs(j.amount)));
    if (pair) {
      const [from, to] = i.amount < 0 ? [out, pair] : [pair, out];
      used.add(out.item.id).add(pair.item.id);
      result.push({
        bankIds: [from.item.id, to.item.id], type: 'transfer', date: localDate(from.item.time),
        walletId: from.walletId, amount: Math.abs(from.item.amount), toWalletId: to.walletId,
        toAmount: Math.abs(to.item.amount), note: from.item.description.slice(0, 100), hold: false
      });
      continue;
    }
    used.add(i.id);
    const type = i.amount < 0 ? 'expense' : 'income';
    const note = String(i.description || '').replace(/\s+/g, ' ').slice(0, 100);
    result.push({
      bankIds: [i.id], type, date: localDate(i.time), walletId: out.walletId, amount: Math.abs(i.amount),
      note, hold: !!i.hold, categoryId: guessCategory(data.categories, bank.rules || {}, type, note, i.mcc)
    });
  }
  // Схоже на записане вручну: той самий гаманець, тип, сума й день.
  const manual = data.ops.filter(o => !o.bankIds);
  for (const c of result) {
    const index = manual.findIndex(o => o.type === c.type && o.walletId === c.walletId &&
      o.amount === c.amount && o.date === c.date);
    if (index >= 0) { c.duplicate = true; manual.splice(index, 1); }
  }
  // Другий бік переказу, який уже записано з іншої картки.
  const transfers = data.ops.filter(o => o.type === 'transfer');
  for (const c of result) {
    if (c.duplicate || c.type === 'transfer') continue;
    const index = transfers.findIndex(o => o.date === c.date && (c.type === 'income'
      ? o.toWalletId === c.walletId && o.toAmount === c.amount
      : o.walletId === c.walletId && o.amount === c.amount));
    if (index >= 0) { c.duplicate = true; transfers.splice(index, 1); }
  }
  return result.reverse();
}

// ---- Райффайзен: читання виписки CSV з MyRaif ----
function parseRaiffeisen(text) {
  const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.split(';')
    .map(cell => cell.trim().replace(/^"([\s\S]*)"$/, '$1').replace(/""/g, '"')));
  const head = rows.findIndex(r => r[0].startsWith('Дата і час'));
  if (head < 0) return null;
  const column = name => rows[head].findIndex(cell => cell.startsWith(name));
  const col = {
    time: 0, details: column('Деталі'), mcc: column('MCC'), amount: column('Сума у валюті рахунку'),
    fee: column('Сума комісій'), balance: column('Залишок після')
  };
  if (col.details < 0 || col.amount < 0) return null;
  const minor = value => {
    const s = String(value || '').replace(/\s/g, '').replace(',', '.');
    return /^-?\d+(\.\d+)?$/.test(s) ? Math.round(Number(s) * 100) : null;
  };
  const info = label => {
    const line = rows.slice(0, head).map(r => r.join(';')).find(l => l.startsWith(label));
    return line ? line.slice(label.length).replace(/^[\s:]+|[;\s]+$/g, '') : '';
  };
  const operations = [];
  for (const r of rows.slice(head + 1)) {
    const m = /^(\d\d)\.(\d\d)\.(\d{4})(?:\s+(\d\d):(\d\d)(?::(\d\d))?)?$/.exec(r[0]);
    const amount = minor(r[col.amount]);
    if (!m || !amount) continue;
    operations.push({
      stamp: r[0], time: Math.floor(new Date(+m[3], m[2] - 1, +m[1], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0)).getTime() / 1000),
      description: r[col.details], mcc: Number(r[col.mcc]) || 0, amount,
      fee: Math.abs(minor(r[col.fee]) || 0), balance: minor(r[col.balance])
    });
  }
  // Виписка йде від новіших до давніших. Якщо залишки показують, що комісія не входить у суму, додаємо її.
  operations.forEach((o, i) => {
    const older = operations[i + 1];
    if (o.fee && older && o.balance !== null && older.balance !== null && o.balance - older.balance === o.amount - o.fee)
      o.amount -= o.fee;
  });
  // У файлі немає номерів операцій, тому складаємо їх із дати, суми та опису.
  const counts = new Map();
  const currencyCode = info('Валюта рахунку') || 'UAH';
  for (const o of operations) {
    const key = `raif:${currencyCode}:${o.stamp}:${o.amount}:${o.description}`;
    const n = counts.get(key) || 0;
    counts.set(key, n + 1);
    o.id = n ? `${key}#${n}` : key;
    o.operationAmount = o.amount;
  }
  return { bank: 'raif', key: currencyCode, currency: currencyCode, endBalance: minor(info('Баланс на кінець періоду')),
    startBalance: minor(info('Баланс на початок періоду')), operations };
}

// ---- ПриватБанк: рядки виписки XLSX з Приват24 ----
// Повертає по одній виписці на кожну картку у файлі або null, якщо це не виписка.
function parsePrivat(rows) {
  const head = rows.findIndex(r => r[0] === 'Дата' && r.includes('Опис операції'));
  if (head < 0) return null;
  const column = name => rows[head].findIndex(cell => String(cell || '').startsWith(name));
  const col = {
    category: column('Категорія'), card: column('Картка'), details: column('Опис операції'),
    amount: column('Сума в валюті картки'), currency: column('Валюта картки'), balance: column('Залишок')
  };
  if (col.amount < 0 || col.currency < 0) return null;
  const minor = value => {
    const s = String(value ?? '').replace(/\s/g, '').replace(',', '.');
    return s && Number.isFinite(Number(s)) ? Math.round(Number(s) * 100) : null;
  };
  const statements = new Map();
  const counts = new Map();
  for (const r of rows.slice(head + 1)) {
    const m = /^(\d\d)\.(\d\d)\.(\d{4})(?:\s+(\d\d):(\d\d)(?::(\d\d))?)?$/.exec(r[0] || '');
    const amount = minor(r[col.amount]);
    if (!m || !amount) continue;
    const currency = r[col.currency] || 'UAH';
    const card = String(r[col.card] || '').replace(/\s/g, '').slice(-4);
    const key = `${currency}:${card}`;
    if (!statements.has(key))
      statements.set(key, { bank: 'privat', key, card, currency, endBalance: minor(r[col.balance]), operations: [] });
    const description = [r[col.category], r[col.details]].filter(Boolean).join(': ');
    let id = `privat:${key}:${r[0]}:${amount}:${r[col.details] || ''}`;
    const n = counts.get(id) || 0;
    counts.set(id, n + 1);
    if (n) id += '#' + n;
    statements.get(key).operations.push({
      id, time: Math.floor(new Date(+m[3], m[2] - 1, +m[1], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0)).getTime() / 1000),
      description, mcc: 0, amount, operationAmount: amount
    });
  }
  return [...statements.values()];
}
