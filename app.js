'use strict';
const KEY = 'budget-data';
const BACKUP_KEY = 'budget-last-export';
const $ = id => document.getElementById(id);
const opForm = $('opForm');
const walletForm = $('walletForm');
const categoryForm = $('categoryForm');
const filterForm = $('filterForm');
let data = { version: 1, wallets: [], categories: [], ops: [] };
let locked = false; // true, якщо збережені дані не читаються: тоді нічого не перезаписуємо

function showAlert(text) { $('alert').textContent = text; $('alert').hidden = !text; }

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return;
    const parsed = JSON.parse(raw);
    if (!isValid(parsed)) throw new Error('invalid');
    data = { categories: [], ...parsed };
  } catch {
    locked = true;
    showAlert('Не вдалося прочитати збережені дані. Вони не змінені. Відновіть їх із резервної копії.');
  }
}

function save(next) {
  try { localStorage.setItem(KEY, JSON.stringify(next)); }
  catch { showAlert('Не вдалося зберегти: сховище недоступне або переповнене.'); return false; }
  data = { categories: [], ...next };
  showAlert('');
  render();
  return true;
}

const money = (minor, currency) =>
  new Intl.NumberFormat('uk-UA', { style: 'currency', currency }).format(minor / 100);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const wallet = id => data.wallets.find(w => w.id === id);

function row(title, value, onDelete) {
  const li = document.createElement('li');
  const a = document.createElement('span'); a.textContent = title;
  const b = document.createElement('b'); b.textContent = value;
  li.append(a, b);
  if (onDelete) {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'del'; btn.textContent = '✕';
    btn.setAttribute('aria-label', 'Видалити ' + title);
    btn.onclick = onDelete;
    li.append(btn);
  }
  return li;
}

function fill(select) {
  const old = select.value;
  select.replaceChildren(...data.wallets.map(w => new Option(`${w.name} (${w.currency})`, w.id)));
  if (wallet(old)) select.value = old;
}

const category = id => data.categories.find(c => c.id === id);
const sortedCategories = type =>
  data.categories.filter(c => c.type === type).sort((a, b) => a.name.localeCompare(b.name, 'uk'));

function fillCategories() {
  const select = opForm.elements.categoryId;
  const old = select.value;
  const list = sortedCategories(opForm.elements.type.value);
  select.replaceChildren(new Option('Без категорії', ''), ...list.map(c => new Option(c.name, c.id)));
  if (list.some(c => c.id === old)) select.value = old;
}

function syncForm() {
  const f = opForm.elements;
  const transfer = f.type.value === 'transfer';
  if (transfer && f.toWalletId.value === f.walletId.value) {
    const other = data.wallets.find(w => w.id !== f.walletId.value);
    if (other) f.toWalletId.value = other.id;
  }
  const from = wallet(f.walletId.value), to = wallet(f.toWalletId.value);
  const exchange = transfer && from && to && from.currency !== to.currency;
  document.querySelector('.transfer').hidden = !transfer;
  document.querySelector('.exchange').hidden = !exchange;
  f.toAmount.required = !!exchange;
  $('fromLabel').textContent = transfer ? 'Звідки' : 'Гаманець';
  document.querySelector('.category').hidden = transfer;
  fillCategories();
}

function render() {
  const bal = balances(data);
  const totals = {};
  for (const w of data.wallets) totals[w.currency] = (totals[w.currency] || 0) + bal.get(w.id);
  $('totals').replaceChildren(...Object.entries(totals).map(([c, v]) => row(c, money(v, c))));
  $('wallets').replaceChildren(...data.wallets.map(w => row(w.name, money(bal.get(w.id), w.currency))));
  $('noWallets').hidden = data.wallets.length > 0;
  $('walletSettings').replaceChildren(...data.wallets.map(w => row(w.name, money(bal.get(w.id), w.currency), () => {
    if (data.ops.some(o => o.walletId === w.id || o.toWalletId === w.id))
      return showAlert('Спочатку видаліть операції цього гаманця.');
    if (confirm(`Видалити гаманець «${w.name}»?`))
      save({ ...data, wallets: data.wallets.filter(x => x.id !== w.id) });
  })));

  for (const type of ['expense', 'income']) {
    $(type + 'Categories').replaceChildren(...sortedCategories(type).map(c => row(c.name, '', () => {
      if (data.ops.some(o => o.categoryId === c.id))
        return showAlert('Ця категорія вже є в операціях. Спочатку видаліть їх.');
      if (confirm(`Видалити категорію «${c.name}»?`))
        save({ ...data, categories: data.categories.filter(x => x.id !== c.id) });
    })));
  }

  renderOps();
  fill(opForm.elements.walletId);
  fill(opForm.elements.toWalletId);
  syncForm();
  const last = localStorage.getItem(BACKUP_KEY);
  $('backupInfo').textContent = last ? 'Останній експорт: ' + new Date(last).toLocaleString('uk-UA') : 'Копію ще не експортували.';
}

function renderOps() {
  const f = filterForm.elements;
  const select = f.walletId, old = select.value;
  select.replaceChildren(new Option('Усі гаманці', ''), ...data.wallets.map(w => new Option(`${w.name} (${w.currency})`, w.id)));
  if (wallet(old)) select.value = old;
  const custom = f.period.value === 'custom';
  for (const el of filterForm.querySelectorAll('.range')) el.hidden = !custom;
  const range = periodRange(f.period.value, today(), f.from.value, f.to.value);
  const shown = filterOps(data.ops, { type: f.type.value, walletId: select.value, ...range });

  // Підсумки окремо по кожній валюті; перекази не є ні доходом, ні витратою.
  const sums = [];
  for (const [type, label] of [['income', 'Доходи'], ['expense', 'Витрати']]) {
    const byCurrency = {};
    for (const o of shown.filter(o => o.type === type)) {
      const c = wallet(o.walletId).currency;
      byCurrency[c] = (byCurrency[c] || 0) + o.amount;
    }
    sums.push(...Object.entries(byCurrency).map(([c, v]) => row(label, money(v, c))));
  }
  $('summary').replaceChildren(...sums);
  $('opsCount').textContent = `Показано операцій: ${shown.length} з ${data.ops.length}`;

  const sorted = [...shown].reverse().sort((a, b) => b.date.localeCompare(a.date));
  $('ops').replaceChildren(...sorted.map(o => {
    const from = wallet(o.walletId), to = wallet(o.toWalletId);
    let title = `${o.date.split('-').reverse().join('.')} · ${from.name}`;
    let value = (o.type === 'income' ? '+' : '−') + money(o.amount, from.currency);
    if (o.type === 'transfer') {
      title += ' → ' + to.name;
      value = money(o.amount, from.currency) +
        (from.currency !== to.currency ? ' → ' + money(o.toAmount, to.currency) : '');
    }
    if (o.categoryId) title += ' · ' + category(o.categoryId).name;
    if (o.note) title += ' · ' + o.note;
    return row(title, value, () => {
      if (confirm('Видалити цю операцію?')) save({ ...data, ops: data.ops.filter(x => x.id !== o.id) });
    });
  }));

}

filterForm.onchange = renderOps;
filterForm.onsubmit = e => e.preventDefault();

for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    for (const other of document.querySelectorAll('nav button')) {
      other.setAttribute('aria-pressed', other === button);
      $(other.dataset.tab).hidden = other !== button;
    }
    showAlert(locked ? $('alert').textContent : '');
    scrollTo(0, 0);
  };
}

walletForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = walletForm.elements;
  const name = f.name.value.trim();
  const initial = parseAmount(f.initial.value || '0');
  if (!name || initial === null) return showAlert('Перевірте назву й залишок.');
  if (save({ ...data, wallets: [...data.wallets, { id: newId(), name, currency: f.currency.value, initial }] })) walletForm.reset();
};

categoryForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = categoryForm.elements;
  const name = f.name.value.trim();
  const type = f.type.value;
  if (!name) return showAlert('Вкажіть назву категорії.');
  if (data.categories.some(c => c.type === type && c.name.toLowerCase() === name.toLowerCase()))
    return showAlert('Така категорія вже є.');
  if (save({ ...data, categories: [...data.categories, { id: newId(), name, type }] })) f.name.value = '';
};

opForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = opForm.elements;
  const from = wallet(f.walletId.value);
  if (!from) return showAlert('Спочатку додайте гаманець.');
  const amount = parseAmount(f.amount.value);
  if (!(amount > 0)) return showAlert('Сума має бути більшою за нуль (не більше двох знаків після коми).');
  const op = { id: newId(), type: f.type.value, date: f.date.value, walletId: from.id, amount, note: f.note.value.trim() };
  if (op.type === 'transfer') {
    const to = wallet(f.toWalletId.value);
    if (!to || to.id === from.id) return showAlert('Для переказу потрібні два різні гаманці.');
    op.toWalletId = to.id;
    op.toAmount = to.currency === from.currency ? amount : parseAmount(f.toAmount.value);
    if (!(op.toAmount > 0)) return showAlert('Вкажіть, скільки зараховано.');
  }
  if (op.type !== 'transfer' && f.categoryId.value) op.categoryId = f.categoryId.value;
  if (save({ ...data, ops: [...data.ops, op] })) { f.amount.value = f.toAmount.value = f.note.value = ''; }
};
opForm.onchange = syncForm;

$('exportBtn').onclick = async () => {
  // Якщо дані не читаються, віддаємо їх як є, щоб нічого не загубити.
  const text = locked ? localStorage.getItem(KEY) : JSON.stringify(data, null, 2);
  const file = new File([text], `budget-${today()}.json`, { type: 'application/json' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file); a.download = file.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    localStorage.setItem(BACKUP_KEY, new Date().toISOString());
    render();
  } catch (err) {
    if (err.name !== 'AbortError') showAlert('Не вдалося експортувати: ' + err.message);
  }
};

$('importInput').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  let next;
  try { next = JSON.parse(await file.text()); } catch { next = null; }
  if (!isValid(next)) return showAlert('Це не файл копії бюджету або він пошкоджений. Дані не змінені.');
  const question = `У копії: гаманців ${next.wallets.length}, операцій ${next.ops.length}.\n` +
    `Зараз тут: гаманців ${data.wallets.length}, операцій ${data.ops.length}.\n` +
    'Замінити поточні дані копією?';
  if (confirm(question) && save(next)) locked = false;
};

load();
opForm.elements.date.value = today();
render();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
