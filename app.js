'use strict';
const KEY = 'budget-data';
const BACKUP_KEY = 'budget-last-export';
const RATES_KEY = 'budget-rates';
const RATES_URL = 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json';
let nbu = { date: '', rates: {} }; // останній завантажений курс НБУ
const $ = id => document.getElementById(id);
const opForm = $('opForm');
const walletForm = $('walletForm');
const categoryForm = $('categoryForm');
const filterForm = $('filterForm');
const groupForm = $('groupForm');
let view = 'days';
let calMonth = '';
let selectedDay = '';
const openLists = new Set(); // які списки категорій користувач розгорнув
let data = { version: 1, wallets: [], groups: [], categories: [], ops: [] };
let locked = false; // true, якщо збережені дані не читаються: тоді нічого не перезаписуємо

function showAlert(text) { $('alert').textContent = text; $('alert').hidden = !text; }

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return;
    const parsed = JSON.parse(raw);
    if (!isValid(parsed)) throw new Error('invalid');
    data = ensureGroups(parsed);
  } catch {
    locked = true;
    showAlert('Не вдалося прочитати збережені дані. Вони не змінені. Відновіть їх із резервної копії.');
  }
}

function save(next) {
  next = ensureGroups(next);
  try { localStorage.setItem(KEY, JSON.stringify(next)); }
  catch { showAlert('Не вдалося зберегти: сховище недоступне або переповнене.'); return false; }
  data = next;
  showAlert('');
  render();
  return true;
}

const money = (minor, currency) =>
  new Intl.NumberFormat('uk-UA', { style: 'currency', currency }).format(minor / 100);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const wallet = id => data.wallets.find(w => w.id === id);

// Свій курс, якщо заданий, має перевагу над курсом НБУ.
const currentRates = () => ({ ...nbu.rates, ...data.manualRates });

function walletValue(w, minor) {
  const own = money(minor, w.currency);
  const rate = currentRates()[w.currency];
  return w.currency === 'UAH' || !rate ? own : `${own} ≈ ${money(Math.round(minor * rate), 'UAH')}`;
}

function renderRates() {
  const manual = data.manualRates || {};
  const form = $('rateForm').elements;
  for (const c of RATE_CURRENCIES) {
    form[c].value = manual[c] ? String(manual[c]).replace('.', ',') : '';
    form[c].placeholder = nbu.rates[c] ? `НБУ: ${String(nbu.rates[c]).replace('.', ',')}` : 'курс НБУ ще не завантажено';
  }
  $('rateInfo').textContent = nbu.date ? `Курс НБУ на ${nbu.date}.` : 'Курс НБУ ще не завантажено.';
}

async function updateRates() {
  $('rateInfo').textContent = 'Завантажую курс…';
  try {
    const response = await fetch(RATES_URL, { cache: 'no-store' });
    const next = response.ok ? parseRates(await response.json()) : null;
    if (!next) throw new Error('bad response');
    nbu = next;
    try { localStorage.setItem(RATES_KEY, JSON.stringify(next)); } catch { /* курс лишиться до закриття */ }
    render();
  } catch {
    renderRates();
    $('rateInfo').textContent += ' Не вдалося оновити.';
  }
}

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

const categoryName = c => c.parentId ? `${category(c.parentId).name} → ${c.name}` : c.name;
// Категорії за абеткою, кожна зі своїми підкатегоріями одразу після неї.
const categoryTree = type => sortedCategories(type).filter(c => !c.parentId)
  .flatMap(c => [c, ...sortedCategories(type).filter(x => x.parentId === c.id)]);

function fillCategories() {
  const select = opForm.elements.categoryId;
  const old = select.value;
  const list = categoryTree(opForm.elements.type.value);
  select.replaceChildren(new Option('Без категорії', ''), ...list.map(c => new Option(categoryName(c), c.id)));
  if (list.some(c => c.id === old)) select.value = old;
}

function fillParents() {
  const select = categoryForm.elements.parentId;
  const old = select.value;
  const list = sortedCategories(categoryForm.elements.type.value).filter(c => !c.parentId);
  select.replaceChildren(new Option('— це основна категорія —', ''), ...list.map(c => new Option(c.name, c.id)));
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
  const grouped = data.groups.length > 0;
  $('wallets').replaceChildren(...(grouped ? [] : data.wallets.map(w => row(w.name, walletValue(w, bal.get(w.id))))));
  $('walletGroups').replaceChildren(...(grouped ? groupBlocks('home', data.wallets, bal) : []));
  $('noWallets').hidden = data.wallets.length > 0;
  renderWalletSettings(bal);
  const newGroup = walletForm.elements.groupId.value;
  walletForm.elements.groupId.replaceChildren(...groupOptions());
  if (data.groups.some(g => g.id === newGroup)) walletForm.elements.groupId.value = newGroup;

  for (const type of ['expense', 'income']) {
    $(type + 'Categories').replaceChildren(...categoryTree(type).map(c => {
      const li = row(c.name, '', () => {
        if (data.categories.some(x => x.parentId === c.id)) return showAlert('Спочатку видаліть підкатегорії.');
        if (data.ops.some(o => o.categoryId === c.id))
          return showAlert('Ця категорія вже є в операціях. Спочатку видаліть їх.');
        if (confirm(`Видалити категорію «${categoryName(c)}»?`))
          save({ ...data, categories: data.categories.filter(x => x.id !== c.id) });
      });
      if (c.parentId) li.classList.add('child');
      return li;
    }));
  }
  fillParents();

  renderRates();
  renderOps();
  fill(opForm.elements.walletId);
  fill(opForm.elements.toWalletId);
  syncForm();
  const last = localStorage.getItem(BACKUP_KEY);
  $('backupInfo').textContent = last ? 'Останній експорт: ' + new Date(last).toLocaleString('uk-UA') : 'Копію ще не експортували.';
}

const currencyOf = id => wallet(id).currency;
const shortDate = iso => iso.split('-').reverse().join('.');
const monthName = month => {
  const name = new Intl.DateTimeFormat('uk-UA', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(month + '-01T00:00:00Z'));
  return name[0].toUpperCase() + name.slice(1).replace(/\s*р\.$/, '');
};
// Коротка сума для клітинки календаря; точна показується під календарем.
const compact = minor => new Intl.NumberFormat('uk-UA', minor >= 1000000
  ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 0 }).format(minor / 100);

function element(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function totalRows(ops) {
  const totals = totalsByCurrency(ops, currencyOf);
  return [['income', 'Доходи'], ['expense', 'Витрати']].flatMap(([type, label]) =>
    Object.entries(totals[type]).map(([c, v]) => {
      const li = row(label, money(v, c));
      li.classList.add(type);
      return li;
    }));
}

function opRow(o) {
  const from = wallet(o.walletId), to = wallet(o.toWalletId);
  let title = `${shortDate(o.date)} · ${from.name}`;
  let value = (o.type === 'income' ? '+' : '−') + money(o.amount, from.currency);
  if (o.type === 'transfer') {
    title += ' → ' + to.name;
    value = money(o.amount, from.currency) +
      (from.currency !== to.currency ? ' → ' + money(o.toAmount, to.currency) : '');
  }
  if (o.categoryId) title += ' · ' + categoryName(category(o.categoryId));
  if (o.note) title += ' · ' + o.note;
  return row(title, value, () => {
    if (confirm('Видалити цю операцію?')) save({ ...data, ops: data.ops.filter(x => x.id !== o.id) });
  });
}

function renderBreakdown(ops) {
  const totals = totalsByCurrency(ops, currencyOf);
  const blocks = [];
  for (const [type, label] of [['expense', 'Витрати'], ['income', 'Доходи']]) {
    for (const currency of Object.keys(totals[type])) {
      const list = element('ul');
      for (const group of categoryBreakdown(ops, data.categories, currencyOf, type, currency)) {
        list.append(row(group.name, money(group.total, currency)));
        for (const child of group.children) {
          const li = row(child.name, money(child.total, currency));
          li.classList.add('child');
          list.append(li);
        }
      }
      const key = type + currency;
      const details = element('details');
      details.open = openLists.has(key);
      details.ontoggle = () => { if (details.open) openLists.add(key); else openLists.delete(key); };
      details.append(element('summary', type, `${label} за категоріями, ${currency}`), list);
      blocks.push(details);
    }
  }
  $('breakdown').replaceChildren(...blocks);
}

// Залишок на початок і на кінець показаного періоду. Фільтр за типом на нього не впливає.
function renderBalance(walletId, from, to) {
  const wallets = data.wallets.filter(w => !walletId || w.id === walletId);
  for (const [id, title, keep] of [
    ['balanceBefore', 'Залишок до', o => from !== '' && o.date < from],
    ['balanceAfter', 'Залишок після', o => to === '' || o.date <= to]
  ]) {
    const bal = balances({ wallets: data.wallets, ops: data.ops.filter(keep) });
    // Без груп показуємо самі гаманці, щоб блок не був порожнім.
    let blocks = data.groups.length ? groupBlocks(id, wallets, bal) : [];
    if (!data.groups.length && wallets.length) {
      const list = element('ul');
      list.append(...wallets.map(w => row(w.name, walletValue(w, bal.get(w.id)))));
      blocks = [list];
    }
    $(id).replaceChildren(...(blocks.length ? [element('h3', '', title), ...blocks] : []));
  }
}

// Групи згорнуті; усередині кожної видно залишки її гаманців.
function groupBlocks(prefix, wallets, bal) {
  return walletsByGroup(wallets, data.groups).map(group => {
    const key = prefix + ':' + group.id;
    const details = element('details', 'group');
    details.open = openLists.has(key);
    details.ontoggle = () => { if (details.open) openLists.add(key); else openLists.delete(key); };
    const summary = element('summary');
    // Без курсу показуємо суми окремо по валютах, щоб нічого не загубити.
    const uah = totalInUah(group.wallets, bal, currentRates());
    const total = uah === null ? sumByCurrency(group.wallets, bal).map(([c, v]) => money(v, c)).join(' · ')
      : (group.wallets.some(w => w.currency !== 'UAH') ? '≈ ' : '') + money(uah, 'UAH');
    summary.append(element('span', '', group.name), element('b', '', total));
    const list = element('ul');
    list.append(...group.wallets.map(w => {
      const li = row(w.name, walletValue(w, bal.get(w.id)));
      li.classList.add('child');
      return li;
    }));
    details.append(summary, list);
    return details;
  });
}

const sortedGroups = () => [...data.groups].sort((a, b) => a.name.localeCompare(b.name, 'uk'));
// Поки груп немає, перший гаманець потрапить у групу «Інші».
const groupOptions = () => data.groups.length ? sortedGroups().map(g => new Option(g.name, g.id))
  : [new Option(DEFAULT_GROUP, '')];

// Усі групи, і порожні теж, а всередині кожної її гаманці.
function renderWalletSettings(bal) {
  $('walletSettings').replaceChildren(...sortedGroups().map(g => {
    const wallets = data.wallets.filter(w => w.groupId === g.id);
    const title = row('📂 ' + g.name, '', () => {
      if (wallets.length) return showAlert('Спочатку перенесіть гаманці в іншу групу або видаліть їх.');
      if (confirm(`Видалити групу «${g.name}»?`)) save({ ...data, groups: data.groups.filter(x => x.id !== g.id) });
    });
    title.classList.add('groupTitle');
    const list = element('ul');
    list.append(title, ...wallets.map(w => {
      const li = row(w.name, money(bal.get(w.id), w.currency), () => {
        if (data.ops.some(o => o.walletId === w.id || o.toWalletId === w.id))
          return showAlert('Спочатку видаліть операції цього гаманця.');
        if (confirm(`Видалити гаманець «${w.name}»?`))
          save({ ...data, wallets: data.wallets.filter(x => x.id !== w.id) });
      });
      li.classList.add('child');
      // Список груп з'являється лише після натискання на значок перенесення.
      if (data.groups.length > 1) {
        const move = element('button', 'del', '📁');
        move.type = 'button';
        move.setAttribute('aria-label', 'Перенести в іншу групу: ' + w.name);
        move.setAttribute('aria-expanded', 'false');
        const select = groupSelect(w);
        select.hidden = true;
        move.onclick = () => {
          select.hidden = !select.hidden;
          move.setAttribute('aria-expanded', !select.hidden);
        };
        li.lastElementChild.before(move);
        li.append(select);
      }
      return li;
    }));
    return list;
  }));
}

function withGroup(w, groupId) {
  const next = { ...w, groupId };
  if (!groupId) delete next.groupId;
  return next;
}

function groupSelect(w) {
  const select = element('select');
  select.setAttribute('aria-label', 'Група гаманця ' + w.name);
  select.append(...groupOptions());
  select.value = w.groupId || '';
  select.onchange = () => save({ ...data, wallets: data.wallets.map(x => x.id === w.id ? withGroup(x, select.value) : x) });
  return select;
}

function renderCalendar(ops, currency) {
  $('monthTitle').textContent = monthName(calMonth);
  const cells = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'].map(d => element('span', 'weekday', d));
  for (const day of monthCells(calMonth)) {
    if (!day) { cells.push(element('span')); continue; }
    const dayOps = ops.filter(o => o.date === day);
    const totals = totalsByCurrency(dayOps, currencyOf);
    const button = element('button', 'day');
    button.type = 'button';
    button.dataset.day = day;
    button.setAttribute('aria-pressed', day === selectedDay);
    if (day === today()) button.classList.add('today');
    button.append(element('span', '', String(Number(day.slice(8)))));
    const { income, expense } = totals;
    if (income[currency]) button.append(element('small', 'income', '+' + compact(income[currency])));
    if (expense[currency]) button.append(element('small', 'expense', '−' + compact(expense[currency])));
    // Крапка: є перекази або суми в іншій валюті.
    if (dayOps.length && !income[currency] && !expense[currency]) button.append(element('small', '', '•'));
    button.onclick = () => { closeDayForm(); selectedDay = selectedDay === day ? '' : day; renderOps(); };
    cells.push(button);
  }
  $('calendar').replaceChildren(...cells);
}

function renderMonths(ops) {
  const months = [...new Set(ops.map(o => o.date.slice(0, 7)))].sort().reverse();
  $('months').replaceChildren(...months.map(month => {
    const li = element('li', 'month');
    const open = element('button', 'link', monthName(month) + ' ›');
    open.type = 'button';
    open.onclick = () => { calMonth = month; selectedDay = ''; setView('days'); };
    const totals = element('ul');
    const rows = totalRows(ops.filter(o => o.date.startsWith(month)));
    totals.append(...(rows.length ? rows : [row('Лише перекази', '')]));
    li.append(open, totals);
    return li;
  }));
}

// Форма операції одна: з календаря вона тимчасово переїжджає під вибраний день.
function closeDayForm() {
  if ($('newOp').parentElement.id !== 'dayOpSlot') return;
  $('homeOpSlot').append($('newOp'));
  $('newOpTitle').textContent = 'Нова операція';
  $('cancelDayOp').hidden = true;
  opForm.elements.date.value = today();
  showAlert('');
}

function openDayForm() {
  opForm.reset();
  opForm.elements.date.value = selectedDay;
  fill(opForm.elements.walletId);
  fill(opForm.elements.toWalletId);
  syncForm();
  $('saved').textContent = '';
  $('newOpTitle').textContent = 'Операція за ' + shortDate(selectedDay);
  $('cancelDayOp').hidden = false;
  $('dayOpSlot').append($('newOp'));
  $('addOnDay').hidden = true;
  $('newOp').scrollIntoView({ block: 'nearest' });
}

function renderOps() {
  const f = filterForm.elements;
  const select = f.walletId, old = select.value;
  select.replaceChildren(new Option('Усі гаманці', ''), ...data.wallets.map(w => new Option(`${w.name} (${w.currency})`, w.id)));
  if (wallet(old)) select.value = old;

  const currencies = [...new Set(data.wallets.filter(w => !select.value || w.id === select.value).map(w => w.currency))];
  const oldCurrency = f.currency.value;
  f.currency.replaceChildren(...currencies.map(c => new Option(c)));
  if (currencies.includes(oldCurrency)) f.currency.value = oldCurrency;

  const days = view === 'days';
  filterForm.querySelector('.period').hidden = days;
  for (const el of filterForm.querySelectorAll('.range')) el.hidden = days || f.period.value !== 'custom';
  filterForm.querySelector('.currency').hidden = !days || currencies.length < 2;
  $('calendarBox').hidden = !days;
  $('months').hidden = view !== 'months';

  const range = days ? { from: calMonth + '-01', to: calMonth + '-31' }
    : periodRange(f.period.value, today(), f.from.value, f.to.value);
  let shown = filterOps(data.ops, { type: f.type.value, walletId: select.value, ...range });
  let title = days ? 'Разом за місяць' : 'Разом';
  if (days) {
    renderCalendar(shown, f.currency.value);
    if (selectedDay) {
      shown = shown.filter(o => o.date === selectedDay);
      title = 'Разом за ' + shortDate(selectedDay);
    }
  }
  if (view === 'months') renderMonths(shown);
  const oneDay = days && selectedDay;
  renderBalance(select.value, oneDay ? selectedDay : range.from, oneDay ? selectedDay : range.to);
  $('addOnDay').hidden = !days || !selectedDay || $('newOp').parentElement.id === 'dayOpSlot';
  if (selectedDay) $('addOnDay').textContent = '+ Додати операцію за ' + shortDate(selectedDay);

  $('scopeTitle').textContent = title;
  $('summary').replaceChildren(...totalRows(shown));
  renderBreakdown(shown);
  $('opsCount').textContent = `Список операцій (${shown.length})`;
  const sorted = [...shown].reverse().sort((a, b) => b.date.localeCompare(a.date));
  $('ops').replaceChildren(...sorted.map(opRow));
}

function setView(next) {
  closeDayForm();
  view = next;
  for (const button of document.querySelectorAll('[data-view]'))
    button.setAttribute('aria-pressed', button.dataset.view === view);
  renderOps();
}

for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => setView(button.dataset.view);
$('addOnDay').onclick = openDayForm;
$('cancelDayOp').onclick = () => { closeDayForm(); renderOps(); };
$('prevBtn').onclick = () => { closeDayForm(); calMonth = shiftMonth(calMonth, -1); selectedDay = ''; renderOps(); };
$('nextBtn').onclick = () => { closeDayForm(); calMonth = shiftMonth(calMonth, 1); selectedDay = ''; renderOps(); };

filterForm.onchange = renderOps;
filterForm.onsubmit = e => e.preventDefault();

for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    closeDayForm();
    renderOps();
    for (const other of document.querySelectorAll('nav button')) {
      other.setAttribute('aria-pressed', other === button);
      $(other.dataset.tab).hidden = other !== button;
    }
    showAlert(locked ? $('alert').textContent : '');
    scrollTo(0, 0);
  };
}

$('rateForm').onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const manualRates = {};
  if (data.manualRates && data.manualRates.GBP) manualRates.GBP = data.manualRates.GBP;
  for (const c of RATE_CURRENCIES) {
    const text = e.target.elements[c].value.trim().replace(',', '.');
    if (!text) continue;
    if (!/^\d{1,6}(\.\d{1,6})?$/.test(text) || !(Number(text) > 0)) return showAlert(`Перевірте курс ${c}.`);
    manualRates[c] = Number(text);
  }
  save({ ...data, manualRates });
};
$('rateBtn').onclick = updateRates;
window.addEventListener('online', updateRates);

groupForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const name = groupForm.elements.name.value.trim();
  if (!name) return showAlert('Вкажіть назву групи.');
  if (data.groups.some(g => g.name.toLowerCase() === name.toLowerCase())) return showAlert('Така група вже є.');
  if (save({ ...data, groups: [...data.groups, { id: newId(), name }] })) groupForm.reset();
};

walletForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = walletForm.elements;
  const name = f.name.value.trim();
  const initial = parseAmount(f.initial.value || '0');
  if (!name || initial === null) return showAlert('Перевірте назву й залишок.');
  const item = withGroup({ id: newId(), name, currency: f.currency.value, initial }, f.groupId.value);
  if (save({ ...data, wallets: [...data.wallets, item] })) walletForm.reset();
};

categoryForm.elements.type.onchange = fillParents;

categoryForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = categoryForm.elements;
  const name = f.name.value.trim();
  const type = f.type.value;
  if (!name) return showAlert('Вкажіть назву категорії.');
  if (data.categories.some(c => c.type === type && (c.parentId || '') === f.parentId.value && c.name.toLowerCase() === name.toLowerCase()))
    return showAlert('Така категорія вже є.');
  const item = { id: newId(), name, type };
  if (f.parentId.value) item.parentId = f.parentId.value;
  if (save({ ...data, categories: [...data.categories, item] })) f.name.value = '';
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
  if (save({ ...data, ops: [...data.ops, op] })) {
    f.amount.value = f.toAmount.value = f.note.value = '';
    $('saved').textContent = `Збережено: ${money(amount, from.currency)}, ${from.name}`;
    if ($('newOp').parentElement.id === 'dayOpSlot') {
      // Показуємо день, на який записано операцію, навіть якщо дату змінили у формі.
      selectedDay = op.date;
      calMonth = op.date.slice(0, 7);
      closeDayForm();
      renderOps();
    }
  }
};
opForm.onchange = syncForm;
opForm.oninput = () => { $('saved').textContent = ''; };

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
try {
  const saved = JSON.parse(localStorage.getItem(RATES_KEY));
  if (saved && saved.rates) nbu = saved;
} catch { /* пошкоджений кеш курсу замінить наступне завантаження */ }
opForm.elements.date.value = today();
calMonth = today().slice(0, 7);
render();
updateRates();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
