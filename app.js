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
const chartForm = $('chartForm');
let chartMonth = '';
let chartCurrency = 'UAH';
let chartKind = 'expense';
let chartMode = 'overview';
let applyChartGroup = true;
const groupForm = $('groupForm');
let view = 'calendar';
let calMonth = '';
let sheetDay = ''; // день, відкритий у віконці
let quickAdd = false; // віконце відкрито кнопкою «±» лише заради нової операції
let editingId = ''; // операція, яку зараз редагують
let toastTimer;
let sheetCategory = null; // або категорія, операції якої там показано
let currency = 'UAH'; // валюта сум на вкладці «Операції»
const openMonths = new Set();
const openWeeks = new Set();
let applyDefaultGroup = true; // вибрати групу за замовчуванням під час наступного показу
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

// Кнопка ✎ замінює рядок на поле з новою назвою.
function renameButton(li, name, rename) {
  const button = element('button', 'del edit', '✎');
  button.type = 'button';
  button.setAttribute('aria-label', 'Перейменувати ' + name);
  button.onclick = () => {
    const form = element('form', 'rename');
    const input = element('input');
    input.value = name;
    input.required = true;
    input.maxLength = 40;
    input.setAttribute('aria-label', 'Нова назва');
    const ok = element('button', '', 'Зберегти');
    const cancel = element('button', 'secondary', 'Скасувати');
    cancel.type = 'button';
    cancel.onclick = () => { showAlert(''); render(); };
    form.onsubmit = e => {
      e.preventDefault();
      const next = input.value.trim();
      if (!next) return showAlert('Вкажіть назву.');
      if (!locked) rename(next);
    };
    form.append(input, ok, cancel);
    li.replaceChildren(form);
    input.focus();
  };
  const remove = li.querySelector('button.del');
  if (remove) remove.before(button); else li.append(button);
}

const reordering = { wallets: false, categories: false };

// Рядок у режимі зміни порядку: назва і дві стрілки.
function moveRow(name, key, id, isPeer) {
  const li = element('li', 'moving');
  li.append(element('span', '', name));
  const list = data[key];
  for (const [step, sign, label] of [[-1, '↑', 'Вгору: '], [1, '↓', 'Вниз: ']]) {
    const button = element('button', 'arrow', sign);
    button.type = 'button';
    button.dataset.move = `${id}:${step}`;
    button.setAttribute('aria-label', label + name);
    button.disabled = moveItem(list, id, step, isPeer) === list;
    button.onclick = () => {
      if (locked || !save({ ...data, [key]: moveItem(data[key], id, step, isPeer) })) return;
      // Залишаємо фокус на тій самій стрілці, щоб рухати кілька разів поспіль.
      document.querySelector(`[data-move="${CSS.escape(`${id}:${step}`)}"]`)?.focus();
    };
    li.append(button);
  }
  return li;
}

function syncReorder() {
  for (const button of document.querySelectorAll('[data-reorder]')) {
    const on = reordering[button.dataset.reorder];
    button.textContent = on ? '✓ Готово' : '⇅ Змінити порядок';
    button.setAttribute('aria-pressed', on);
  }
}

// Гаманці у списках вибору згруповані так само, як на балансі.
// З wholeGroup першим пунктом у кожній групі є вся група (для фільтрів).
function walletOptgroups(wholeGroup) {
  return walletsByGroup(data.wallets, data.groups).map(g => {
    const box = document.createElement('optgroup');
    box.label = g.name;
    if (wholeGroup && g.id) box.append(new Option(`Уся група «${g.name}»`, 'g:' + g.id));
    box.append(...g.wallets.map(w => new Option(`${w.name} (${w.currency})`, w.id)));
    return box;
  });
}

function fill(select) {
  const old = select.value;
  const bal = balances(data);
  const groups = walletOptgroups();
  // У формі операції замість валюти показуємо поточний залишок (валюту видно з нього).
  for (const group of groups)
    for (const option of group.children) {
      const w = wallet(option.value);
      option.text = `${w.name} · ${money(bal.get(w.id), w.currency)}`;
    }
  select.replaceChildren(...groups);
  if (wallet(old)) select.value = old;
}

const category = id => data.categories.find(c => c.id === id);
const sortedCategories = type =>
  data.categories.filter(c => c.type === type);

const categoryName = c => c.parentId ? `${categoryName(category(c.parentId))} → ${c.name}` : c.name;
const categoryDepth = c => c.parentId ? categoryDepth(category(c.parentId)) + 1 : 0;
// Категорії в заданому порядку, кожна зі своїми підкатегоріями одразу після неї.
const categoryTree = (type, parentId) => sortedCategories(type).filter(c => c.parentId === parentId)
  .flatMap(c => [c, ...categoryTree(type, c.id)]);

function fillCategories() {
  const select = opForm.elements.categoryId;
  const old = select.value;
  const list = categoryTree(opForm.elements.type.value);
  select.replaceChildren(new Option('Без категорії', ''), ...list.map(c => new Option(categoryName(c), c.id)));
  if (list.some(c => c.id === old)) select.value = old;
  renderCategoryPicker();
}

// Обране зберігається у прихованому полі categoryId, а на кнопці видно весь шлях.
function categoryTone(c) {
  while (c.parentId) c = category(c.parentId);
  return 'tone' + data.categories.filter(x => x.type === c.type && !x.parentId).indexOf(c) % 8;
}

function renderCategoryPicker() {
  const c = category(opForm.elements.categoryId.value);
  $('categoryBtn').textContent = c ? categoryName(c) : 'Без категорії';
}

// Віконце з усім деревом категорій: рівні видно за відступами, вибір — одним натисканням.
function openCategoryPicker() {
  const field = opForm.elements.categoryId;
  openCategoryTree(opForm.elements.type.value, field.value, id => {
    field.value = id;
    renderCategoryPicker();
  });
}

// Дерево категорій одного типу; onPick отримує вибрану (порожній рядок — без категорії).
function openCategoryTree(type, current, onPick) {
  const items = [{ id: '', name: 'Без категорії', depth: 0 },
    ...categoryTree(type)
      .map(c => ({ id: c.id, name: c.name, depth: categoryDepth(c), tone: categoryTone(c) }))];
  let selected;
  $('catTitle').textContent = 'Категорія';
  $('catSearch').hidden = true;
  $('catPicker').classList.remove('searching');
  $('catList').replaceChildren(...items.map(item => {
    const li = element('li', 'level' + item.depth);
    if (item.tone) li.classList.add(item.tone);
    const button = element('button', 'pick', item.name);
    button.type = 'button';
    if (item.id === current) {
      button.setAttribute('aria-current', 'true');
      selected = button;
    }
    button.onclick = () => {
      $('catPicker').close();
      onPick(item.id);
    };
    li.append(button);
    return li;
  }));
  $('catPicker').showModal();
  selected?.scrollIntoView({ block: 'nearest' });
}

// Підкатегорії в налаштуваннях заховані, доки не натиснути на назву категорії.
function foldCategory(li, c) {
  for (let p = category(c.parentId); p; p = category(p.parentId))
    if (!openLists.has('setcat|' + p.id)) li.hidden = true;
  const count = data.categories.filter(x => x.parentId === c.id).length;
  if (!count) return;
  const key = 'setcat|' + c.id;
  const open = openLists.has(key);
  const label = li.querySelector('span');
  const toggle = element('button', 'groupToggle');
  toggle.type = 'button';
  toggle.dataset.fold = c.id;
  toggle.setAttribute('aria-expanded', open);
  toggle.append(element('small', '', open ? '▾' : '▸'), element('span', '', label.textContent), element('small', '', `(${count})`));
  toggle.onclick = () => {
    if (!openLists.delete(key)) openLists.add(key);
    render();
    document.querySelector(`[data-fold="${CSS.escape(c.id)}"]`)?.focus();
  };
  label.replaceChildren(toggle);
}

// Вибір батьківської категорії: спочатку лише основні, глибші рівні відкриваються стрілкою або пошуком.
const openParents = new Set();

function renderParentList() {
  const select = categoryForm.elements.parentId;
  const query = $('catSearch').value.trim().toLocaleLowerCase('uk');
  const allowed = [...select.options].slice(1).map(o => category(o.value));
  const choose = id => {
    select.value = id;
    renderParentButton();
    $('catPicker').close();
  };
  const line = (id, name, depth, tone, childCount) => {
    const li = element('li', 'level' + depth);
    if (tone) li.classList.add(tone);
    if (childCount) {
      const toggle = element('button', 'open', openParents.has(id) ? '▾' : '▸');
      toggle.type = 'button';
      toggle.setAttribute('aria-label', 'Підкатегорії: ' + name);
      toggle.setAttribute('aria-expanded', openParents.has(id));
      toggle.onclick = () => {
        if (!openParents.delete(id)) openParents.add(id);
        renderParentList();
      };
      li.append(toggle);
    }
    const button = element('button', 'pick', name);
    button.type = 'button';
    if (id === select.value) button.setAttribute('aria-current', 'true');
    button.onclick = () => choose(id);
    li.append(button);
    return li;
  };
  let rows;
  if (query) {
    rows = allowed.filter(c => c.name.toLocaleLowerCase('uk').includes(query))
      .map(c => line(c.id, categoryName(c), 0, categoryTone(c), 0));
    if (!rows.length) rows = [element('li', 'none', 'Нічого не знайдено.')];
  } else {
    const branch = parentId => allowed.filter(c => c.parentId === parentId).flatMap(c => {
      const count = allowed.filter(x => x.parentId === c.id).length;
      return [line(c.id, c.name, categoryDepth(c), categoryTone(c), count),
        ...(openParents.has(c.id) ? branch(c.id) : [])];
    });
    rows = [line('', '— це основна категорія —', 0, '', 0), ...branch(undefined)];
  }
  $('catList').replaceChildren(...rows);
}

function openParentPicker() {
  openParents.clear();
  $('catPicker').classList.add('searching');
  $('catTitle').textContent = 'Всередині категорії';
  $('catSearch').value = '';
  $('catSearch').hidden = false;
  renderParentList();
  $('catPicker').showModal();
}

function renderParentButton() {
  const c = category(categoryForm.elements.parentId.value);
  $('parentBtn').textContent = c ? categoryName(c) : '— це основна категорія —';
}

function fillParents() {
  const select = categoryForm.elements.parentId;
  const old = select.value;
  // Витрати мають три рівні, доходи — два.
  const type = categoryForm.elements.type.value;
  const deepest = type === 'expense' ? CATEGORY_LEVELS - 2 : 0;
  const list = categoryTree(type).filter(c => categoryDepth(c) <= deepest);
  select.replaceChildren(new Option('— це основна категорія —', ''), ...list.map(c => new Option(categoryName(c), c.id)));
  if (list.some(c => c.id === old)) select.value = old;
  renderParentButton();
}

function syncForm() {
  const f = opForm.elements;
  const transfer = f.type.value === 'transfer';
  if (transfer && f.toWalletId.value === f.walletId.value) {
    const other = [...f.toWalletId.options].find(o => o.value !== f.walletId.value);
    if (other) f.toWalletId.value = other.value;
  }
  const from = wallet(f.walletId.value), to = wallet(f.toWalletId.value);
  const exchange = transfer && from && to && from.currency !== to.currency;
  opForm.querySelector('.transfer').hidden = !transfer;
  opForm.querySelector('.exchange').hidden = !exchange;
  f.toAmount.required = !!exchange;
  $('fromLabel').textContent = transfer ? 'Звідки' : 'Гаманець';
  opForm.querySelector('.category').hidden = transfer;
  fillCategories();
}

function render() {
  const bal = balances(data);
  const totals = {};
  for (const w of data.wallets) totals[w.currency] = (totals[w.currency] || 0) + bal.get(w.id);
  $('totals').replaceChildren(...Object.entries(totals).map(([c, v]) => row(c, money(v, c))));
  $('grandTotal').textContent = groupTotal(data.wallets, bal);
  const grouped = data.groups.length > 0;
  $('wallets').replaceChildren(...(grouped ? [] : data.wallets.map(w => row(w.name, walletValue(w, bal.get(w.id))))));
  $('walletGroups').replaceChildren(...(grouped ? groupBlocks('home', data.wallets, bal) : []));
  $('noWallets').hidden = data.wallets.length > 0;
  syncReorder();
  renderWalletSettings(bal);
  const newGroup = walletForm.elements.groupId.value;
  walletForm.elements.groupId.replaceChildren(...groupOptions());
  if (data.groups.some(g => g.id === newGroup)) walletForm.elements.groupId.value = newGroup;

  for (const type of ['expense', 'income']) {
    $(type + 'Categories').replaceChildren(...categoryTree(type).map(c => {
      if (reordering.categories) {
        const li = moveRow(c.name, 'categories', c.id,
          (x, item) => x.type === item.type && (x.parentId || '') === (item.parentId || ''));
        if (c.parentId) li.classList.add('child', 'level' + categoryDepth(c));
        foldCategory(li, c);
        li.classList.add(categoryTone(c));
        return li;
      }
      const li = row(c.name, '', () => {
        if (data.categories.some(x => x.parentId === c.id)) return showAlert('Спочатку видаліть підкатегорії.');
        if (data.ops.some(o => o.categoryId === c.id))
          return showAlert('Ця категорія вже є в операціях. Спочатку видаліть їх.');
        if (confirm(`Видалити категорію «${categoryName(c)}»?`))
          save({ ...data, categories: data.categories.filter(x => x.id !== c.id) });
      });
      if (c.parentId) li.classList.add('child', 'level' + categoryDepth(c));
      li.dataset.category = c.id;
      renameButton(li, c.name, name => {
        if (data.categories.some(x => x.id !== c.id && x.type === c.type && x.parentId === c.parentId &&
            x.name.toLowerCase() === name.toLowerCase())) return showAlert('Така категорія вже є.');
        save({ ...data, categories: data.categories.map(x => x.id === c.id ? { ...x, name } : x) });
      });
      foldCategory(li, c);
      li.classList.add(categoryTone(c));
      return li;
    }));
  }
  fillParents();

  renderRates();
  $('defaultGroup').replaceChildren(new Option('Усі гаманці', ''), ...sortedGroups().map(g => new Option(g.name, g.id)));
  $('defaultGroup').value = data.groups.some(g => g.id === data.defaultGroupId) ? data.defaultGroupId : '';
  renderOps();
  renderCharts();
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
// Коротка сума для клітинки календаря; точна показується у віконці дня.
const compact = minor => new Intl.NumberFormat('uk-UA', Math.abs(minor) >= 1000000
  ? { notation: 'compact', maximumFractionDigits: 1 }
  : { minimumFractionDigits: Math.abs(minor) < 100000 ? 2 : 0, maximumFractionDigits: Math.abs(minor) < 100000 ? 2 : 0 })
  .format(minor / 100);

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
  let title = from.name;
  let value = (o.type === 'income' ? '+' : '−') + money(o.amount, from.currency);
  if (o.type === 'transfer') {
    title += ' → ' + to.name;
    value = money(o.amount, from.currency) +
      (from.currency !== to.currency ? ' → ' + money(o.toAmount, to.currency) : '');
  }
  if (o.categoryId) title += ' · ' + categoryName(category(o.categoryId));
  if (o.note) title += ' · ' + o.note;
  const li = row(title, value, () => {
    if (confirm('Видалити цю операцію?')) save({ ...data, ops: data.ops.filter(x => x.id !== o.id) });
  });
  li.classList.add('op', o.type);
  const edit = element('button', 'del edit', '✎');
  edit.type = 'button';
  edit.setAttribute('aria-label', 'Редагувати ' + title);
  edit.onclick = () => editOp(o.id);
  li.querySelector('.del').before(edit);
  return li;
}

// Та сама форма, що й для нової операції, але заповнена; відкривається у віконці.
function editOp(id) {
  const o = data.ops.find(x => x.id === id);
  if (!o || locked) return;
  const standalone = !$('sheet').open;
  if (standalone) openSheet(o.date);
  showSheetForm(o.date);
  editingId = id;
  // Відкрите лише для редагування віконце після нього закривається.
  quickAdd = standalone;
  const f = opForm.elements;
  const input = minor => minor === undefined ? '' : String(minor / 100).replace('.', ',');
  f.type.value = o.type;
  f.walletId.value = o.walletId;
  if (o.toWalletId) f.toWalletId.value = o.toWalletId;
  syncForm();
  f.categoryId.value = o.categoryId || '';
  renderCategoryPicker();
  f.amount.value = input(o.amount);
  showSum();
  f.toAmount.value = input(o.toAmount);
  f.note.value = o.note || '';
  $('newOpTitle').textContent = 'Редагування';
}

const sumsFor = ops => {
  const totals = totalsByCurrency(ops, currencyOf);
  return { income: totals.income[currency] || 0, expense: totals.expense[currency] || 0 };
};

// Три колонки: дохід, витрати і різниця між ними.
function sumColumns(ops, labels) {
  const { income, expense } = sumsFor(ops);
  return [['Дохід', income, 'income'], ['Витр.', expense, 'expense'], ['Різниця', income - expense, '']]
    .map(([label, value, type]) => {
      const cell = element('span', 'col');
      if (labels) cell.append(element('small', '', label));
      cell.append(element('b', type, money(value, currency)));
      return cell;
    });
}

// Натискання на категорію відкриває її операції за той самий період; стрілка розгортає підкатегорії.
function categoryList(ops, type, currencyCode, period) {
  const list = element('ul', 'categories');
  const link = (name, total, ids, title) => {
    const button = element('button', 'catLink');
    button.type = 'button';
    button.append(element('span', '', name), element('b', '', money(total, currencyCode)));
    button.onclick = () => openCategory({ ...period, type, currency: currencyCode, ids, title });
    return button;
  };
  // Рядок категорії; вкладені в неї розгортаються тим самим способом на кожному рівні.
  const item = (node, path, ids, nested) => {
    const li = element('li', nested ? 'cat child' : 'cat');
    const main = link((nested ? '↳ ' : '') + node.name, node.total, ids, path);
    li.append(main);
    if (!node.children.length) return li;
    const key = ['sub', period.scope, type, currencyCode, node.id].join('|');
    const count = node.children.filter(c => c.id !== node.id).length;
    const children = element('ul', 'subs');
    // Дочірній рядок із тим самим id — це суми, записані прямо в цю категорію.
    children.append(...node.children.map(child => child.id === node.id
      ? item(child, `${path} → ${child.name}`, [child.id], true)
      : item(child, `${path} → ${child.name}`, categoryIds(data.categories, child.id), true)));
    const toggle = element('button', 'toggle');
    toggle.type = 'button';
    toggle.setAttribute('aria-label', 'Підкатегорії: ' + node.name);
    const sync = () => {
      const open = openLists.has(key);
      toggle.textContent = `${open ? '▾' : '▸'} ${count}`;
      toggle.setAttribute('aria-expanded', open);
      children.hidden = !open;
    };
    toggle.onclick = () => { if (!openLists.delete(key)) openLists.add(key); sync(); };
    sync();
    main.querySelector('span').append(element('small', '', 'підкатегорії'));
    li.prepend(toggle);
    li.append(children);
    return li;
  };
  // Порожній id означає «Без категорії».
  for (const group of categoryBreakdown(ops, data.categories, currencyOf, type, currencyCode))
    list.append(item(group, group.name, group.id ? categoryIds(data.categories, group.id) : [''], false));
  return list;
}

function renderBreakdown(ops, range) {
  const totals = totalsByCurrency(ops, currencyOf);
  const blocks = [];
  for (const [type, label] of [['expense', 'Витрати'], ['income', 'Доходи']]) {
    for (const currency of Object.keys(totals[type])) {
      const list = categoryList(ops, type, currency, { ...range, scope: 'resume' });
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
function renderBalance(walletIds, from, to) {
  const [before, after] = balanceBlocks('balance', walletIds, from, to);
  $('balanceBefore').replaceChildren(...before);
  $('balanceAfter').replaceChildren(...after);
}

function balanceBlocks(prefix, walletIds, from, to) {
  const wallets = data.wallets.filter(w => !walletIds || walletIds.has(w.id));
  return [
    ['before', 'Залишок до', o => from !== '' && o.date < from],
    ['after', 'Залишок після', o => to === '' || o.date <= to]
  ].map(([side, title, keep]) => {
    const bal = balances({ wallets: data.wallets, ops: data.ops.filter(keep) });
    // Без груп показуємо самі гаманці, щоб блок не був порожнім.
    let blocks = data.groups.length ? groupBlocks(prefix + side, wallets, bal) : [];
    if (!data.groups.length && wallets.length) {
      const list = element('ul');
      list.append(...wallets.map(w => row(w.name, walletValue(w, bal.get(w.id)))));
      blocks = [list];
    }
    if (!blocks.length) return [];
    // Увесь перелік груп захований під заголовком, доки на нього не натиснути.
    const key = 'balance|' + prefix + side;
    const box = element('details', 'balanceBox');
    box.open = openLists.has(key);
    box.ontoggle = () => { if (box.open) openLists.add(key); else openLists.delete(key); };
    box.append(element('summary', '', title), ...blocks);
    return [box];
  });
}

// Групи згорнуті; усередині кожної видно залишки її гаманців.
// Залишок групи в гривнях. Без курсу показуємо суми окремо по валютах, щоб нічого не загубити.
function groupTotal(wallets, bal) {
  const uah = totalInUah(wallets, bal, currentRates());
  if (uah === null) return sumByCurrency(wallets, bal).map(([c, v]) => money(v, c)).join(' · ');
  return (wallets.some(w => w.currency !== 'UAH') ? '≈ ' : '') + money(uah, 'UAH');
}

const GROUP_COLORS = ['Червоний', 'Помаранчевий', 'Жовтий', 'Зелений', 'Бірюзовий', 'Синій', 'Фіолетовий', 'Рожевий'];
function paintGroup(el, groupId) {
  const color = data.groups.find(g => g.id === groupId)?.color;
  if (GROUP_COLORS[color - 1]) el.classList.add('painted', 'gc' + color);
}

// Кнопка 🎨 відкриває під назвою групи ряд кольорів.
function colorButton(li, g) {
  const button = element('button', 'del', '🎨');
  button.type = 'button';
  button.setAttribute('aria-label', 'Колір групи ' + g.name);
  button.setAttribute('aria-expanded', 'false');
  const swatches = element('div', 'swatches');
  swatches.hidden = true;
  swatches.append(...['Без кольору', ...GROUP_COLORS].map((label, color) => {
    const swatch = element('button', color ? 'swatch gc' + color : 'swatch', color ? '' : '∅');
    swatch.type = 'button';
    swatch.setAttribute('aria-label', label);
    swatch.setAttribute('aria-pressed', (g.color || 0) === color);
    swatch.onclick = () => save({ ...data, groups: data.groups.map(x => {
      if (x.id !== g.id) return x;
      const { color: old, ...rest } = x;
      return color ? { ...rest, color } : rest;
    }) });
    return swatch;
  }));
  button.onclick = () => {
    swatches.hidden = !swatches.hidden;
    button.setAttribute('aria-expanded', !swatches.hidden);
  };
  li.querySelector('.del').before(button);
  li.append(swatches);
}

function groupBlocks(prefix, wallets, bal) {
  return walletsByGroup(wallets, data.groups).map(group => {
    const key = prefix + ':' + group.id;
    const details = element('details', 'group');
    details.open = openLists.has(key);
    details.ontoggle = () => { if (details.open) openLists.add(key); else openLists.delete(key); };
    const summary = element('summary');
    summary.append(element('span', '', group.name), element('b', '', groupTotal(group.wallets, bal)));
    const list = element('ul');
    list.append(...group.wallets.map(w => {
      const li = row(w.name, walletValue(w, bal.get(w.id)));
      li.classList.add('child');
      return li;
    }));
    details.append(summary, list);
    paintGroup(details, group.id);
    return details;
  });
}

const sortedGroups = () => data.groups;
// Поки груп немає, перший гаманець потрапить у групу «Інші».
const groupOptions = () => data.groups.length ? sortedGroups().map(g => new Option(g.name, g.id))
  : [new Option(DEFAULT_GROUP, '')];

// Усі групи, і порожні теж, а всередині кожної її гаманці.
// Гаманці групи в налаштуваннях заховані, доки не натиснути на її назву.
function foldGroup(head, rows, groupId, total) {
  const key = 'settings|' + groupId;
  const label = head.querySelector('span');
  const toggle = element('button', 'groupToggle');
  toggle.type = 'button';
  const name = element('span', '', label.textContent);
  const sign = element('small');
  toggle.append(sign, name, element('small', '', `(${rows.length})`), element('b', '', total));
  const sync = () => {
    const open = openLists.has(key);
    sign.textContent = open ? '▾' : '▸';
    toggle.setAttribute('aria-expanded', open);
    for (const li of rows) li.hidden = !open;
  };
  toggle.onclick = () => { if (!openLists.delete(key)) openLists.add(key); sync(); };
  sync();
  label.replaceChildren(toggle);
}

function renderWalletSettings(bal) {
  $('walletSettings').replaceChildren(...sortedGroups().map(g => {
    const wallets = data.wallets.filter(w => w.groupId === g.id);
    if (reordering.wallets) {
      const head = moveRow('📂 ' + g.name, 'groups', g.id, () => true);
      head.classList.add('groupTitle');
      const list = element('ul');
      const rows = wallets.map(w => {
        const li = moveRow(w.name, 'wallets', w.id, (x, item) => x.groupId === item.groupId);
        li.classList.add('child');
        return li;
      });
      list.append(head, ...rows);
      foldGroup(head, rows, g.id, groupTotal(wallets, bal));
      paintGroup(list, g.id);
      return list;
    }
    const title = row('📂 ' + g.name, '', () => {
      if (wallets.length) return showAlert('Спочатку перенесіть гаманці в іншу групу або видаліть їх.');
      if (confirm(`Видалити групу «${g.name}»?`)) save({ ...data, groups: data.groups.filter(x => x.id !== g.id) });
    });
    title.classList.add('groupTitle');
    renameButton(title, g.name, name => {
      if (data.groups.some(x => x.id !== g.id && x.name.toLowerCase() === name.toLowerCase()))
        return showAlert('Така група вже є.');
      save({ ...data, groups: data.groups.map(x => x.id === g.id ? { ...x, name } : x) });
    });
    const list = element('ul');
    const rows = wallets.map(w => {
      const li = row(w.name, money(bal.get(w.id), w.currency), () => {
        if (data.ops.some(o => o.walletId === w.id || o.toWalletId === w.id))
          return showAlert('Спочатку видаліть операції цього гаманця.');
        if (confirm(`Видалити гаманець «${w.name}»?`))
          save({ ...data, wallets: data.wallets.filter(x => x.id !== w.id) });
      });
      li.classList.add('child');
      li.dataset.wallet = w.id;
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
      renameButton(li, w.name, name => save({ ...data, wallets: data.wallets.map(x => x.id === w.id ? { ...x, name } : x) }));
      return li;
    });
    colorButton(title, g);
    list.append(title, ...rows);
    foldGroup(title, rows, g.id, groupTotal(wallets, bal));
    paintGroup(list, g.id);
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

const weekday = iso => new Intl.DateTimeFormat('uk-UA', { weekday: 'short', timeZone: 'UTC' })
  .format(new Date(iso + 'T00:00:00Z'));
const dayMonth = iso => `${iso.slice(8)}.${iso.slice(5, 7)}`;
const newestFirst = ops => [...ops].reverse().sort((a, b) => b.date.localeCompare(a.date));
// У фільтрі можна вибрати всі гаманці, групу («g:…») або один гаманець.
function selectedWallets(value = filterForm.elements.walletId.value) {
  if (!value) return null;
  if (!value.startsWith('g:')) return new Set([value]);
  return new Set(data.wallets.filter(w => w.groupId === value.slice(2)).map(w => w.id));
}

// Фільтри за типом і гаманцем діють на всіх відображеннях.
const filtered = (from = '', to = '') => filterOps(data.ops,
  { type: filterForm.elements.type.value, walletIds: selectedWallets(), from, to });

function renderCalendar() {
  const cells = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'].map(d => element('span', 'weekday', d));
  const ops = filtered();
  for (const week of calendarWeeks(calMonth)) week.forEach((day, column) => {
    const dayOps = ops.filter(o => o.date === day);
    const { income, expense } = sumsFor(dayOps);
    const button = element('button', 'day');
    button.type = 'button';
    button.dataset.day = day;
    if (column === 5) button.classList.add('saturday');
    if (column === 6) button.classList.add('sunday');
    if (!day.startsWith(calMonth)) button.classList.add('other');
    if (day === today()) button.classList.add('today');
    button.append(element('span', 'number', String(Number(day.slice(8)))));
    if (income) button.append(element('small', 'income', compact(income)));
    if (expense) button.append(element('small', 'expense', compact(expense)));
    if (income && expense) button.append(element('small', '', compact(income - expense)));
    // Крапка: є перекази або суми в іншій валюті.
    if (dayOps.length && !income && !expense) button.append(element('small', '', '•'));
    button.onclick = () => openSheet(day);
    cells.push(button);
  });
  $('calendar').replaceChildren(...cells);
}

function renderDays(ops) {
  const days = [...new Set(ops.map(o => o.date))].sort().reverse();
  $('days').replaceChildren(...(days.length ? days.map(day => {
    const li = element('li', 'dayBlock');
    const dayOps = ops.filter(o => o.date === day);
    const head = element('button', 'sumRow');
    head.type = 'button';
    const { income, expense } = sumsFor(dayOps);
    head.append(element('span', 'title', `${dayMonth(day)}, ${weekday(day)}`),
      element('b', 'income', money(income, currency)), element('b', 'expense', money(expense, currency)));
    head.onclick = () => openSheet(day);
    const list = element('ul');
    list.append(...newestFirst(dayOps).map(opRow));
    li.append(head, list);
    return li;
  }) : [element('li', '', 'Операцій немає.')]));
}

function periodButton(title, subtitle, ops, className) {
  const { income, expense } = sumsFor(ops);
  const button = element('button', 'sumRow ' + className);
  button.type = 'button';
  const name = element('span', 'title', title);
  if (subtitle) name.append(element('small', '', subtitle));
  const spent = element('b', 'expense', money(expense, currency));
  spent.append(element('small', '', 'різниця ' + money(income - expense, currency)));
  button.append(name, element('b', 'income', money(income, currency)), spent);
  return button;
}

function weekCategories(ops, period) {
  const box = element('div', 'weekCategories');
  for (const [type, label] of [['income', 'Доходи'], ['expense', 'Витрати']]) {
    if (!sumsFor(ops)[type]) continue;
    box.append(element('h3', type, label), categoryList(ops, type, currency, period));
  }
  if (!box.children.length) box.append(element('p', '', `Доходів і витрат у ${currency} за цей тиждень немає.`));
  return box;
}

function renderMonths() {
  const year = calMonth.slice(0, 4);
  const ops = filtered();
  $('months').replaceChildren(...Array.from({ length: 12 }, (_, i) => `${year}-${String(12 - i).padStart(2, '0')}`).map(month => {
    const li = element('li');
    const weeks = calendarWeeks(month);
    const name = new Intl.DateTimeFormat('uk-UA', { month: 'long', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'));
    const lastDay = weeks.flat().filter(d => d.startsWith(month)).pop();
    const head = periodButton(name, `${dayMonth(month + '-01')} – ${dayMonth(lastDay)}`,
      ops.filter(o => o.date.startsWith(month)), 'monthRow');
    head.dataset.month = month;
    head.setAttribute('aria-expanded', openMonths.has(month));
    head.onclick = () => { if (!openMonths.delete(month)) openMonths.add(month); renderOps(); };
    li.append(head);
    // Тижні розгорнутого місяця; натискання на тиждень показує його категорії.
    if (openMonths.has(month)) for (const week of [...weeks].reverse()) {
      // Тиждень на межі місяців є в обох, тому розгортається окремо в кожному.
      const key = month + ':' + week[0];
      const weekOps = ops.filter(o => o.date >= week[0] && o.date <= week[6]);
      const button = periodButton(`${openWeeks.has(key) ? '▾' : '▸'} ${dayMonth(week[0])} – ${dayMonth(week[6])}`, '',
        weekOps, week.includes(today()) ? 'weekRow current' : 'weekRow');
      button.dataset.week = key;
      button.setAttribute('aria-expanded', openWeeks.has(key));
      button.onclick = () => { if (!openWeeks.delete(key)) openWeeks.add(key); renderOps(); };
      li.append(button);
      if (openWeeks.has(key)) li.append(weekCategories(weekOps, { from: week[0], to: week[6], scope: key }));
    }
    // Залишки на початок і кінець місяця лежать усередині нього.
    if (openMonths.has(month)) {
      const [before, after] = balanceBlocks('month' + month, selectedWallets(), month + '-01', month + '-31');
      const top = element('div', 'monthBalance'), bottom = element('div', 'monthBalance');
      top.append(...before);
      bottom.append(...after);
      head.after(top);
      li.append(bottom);
    }
    return li;
  }));
}

// Форма операції одна: на час роботи з віконцем вона переїжджає в нього.
// Коротке повідомлення, що запис додано: сама форма на той час уже закрита.
function toast(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').textContent = ''; }, 3000);
}

// Відкриваємо список, прокручуємо до щойно доданого й ненадовго його підсвічуємо.
function showAdded(selector) {
  const li = document.querySelector(selector);
  if (!li) return;
  for (let box = li.closest('details'); box; box = box.parentElement.closest('details')) box.open = true;
  li.scrollIntoView({ block: 'center', behavior: 'smooth' });
  li.classList.add('added');
  setTimeout(() => li.classList.remove('added'), 2500);
}

// Після додавання форма закривається.
function finishForm(form, message) {
  form.closest('details').open = false;
  document.activeElement?.blur();
  toast(message);
}

function showSheetForm(date) {
  editingId = '';
  opForm.reset();
  opForm.elements.date.value = date;
  fill(opForm.elements.walletId);
  fill(opForm.elements.toWalletId);
  syncForm();
  $('newOpTitle').textContent = 'Нова операція';
  $('cancelDayOp').hidden = false;
  $('dayOpSlot').append($('newOp'));
  $('sheetList').hidden = true;
}

function closeSheetForm() {
  if ($('newOp').parentElement.id === 'dayOpSlot') {
    $('homeOpSlot').append($('newOp'));
    $('cancelDayOp').hidden = true;
    // Дані редагованої операції не мають лишатися у формі нової.
    if (editingId) { editingId = ''; opForm.reset(); render(); }
    opForm.elements.date.value = today();
    showAlert('');
  }
  $('sheetList').hidden = false;
}

function renderSheet() {
  if (!sheetDay && !sheetCategory) return;
  let ops;
  if (sheetCategory) {
    const { from, to, type, currency: code, ids, title } = sheetCategory;
    // Графіки мають власний вибір гаманців, тому передають його разом із категорією.
    const { walletIds } = sheetCategory;
    const base = walletIds === undefined ? filtered(from, to) : filterOps(data.ops, { walletIds, from, to });
    ops = base.filter(o => o.type === type && currencyOf(o.walletId) === code && ids.includes(o.categoryId || ''));
    const dates = [from && 'з ' + shortDate(from), to && 'по ' + shortDate(to)].filter(Boolean).join(' ');
    // Кінець місяця записаний як 31-ше, тому для місяця пишемо його назву.
    const month = from.endsWith('-01') && to === from.slice(0, 8) + '31';
    $('sheetTitle').textContent = title;
    $('sheetPeriod').textContent = month ? monthName(from.slice(0, 7)) : dates || 'Увесь час';
  } else {
    ops = filtered(sheetDay, sheetDay);
    $('sheetTitle').textContent = `${shortDate(sheetDay)}, ${weekday(sheetDay)}`;
  }
  $('sheetPeriod').hidden = !sheetCategory;
  $('sheetAdd').hidden = !!sheetCategory;
  $('sheetTotals').replaceChildren(...totalRows(ops));
  $('sheetOps').replaceChildren(...newestFirst(ops).map(o => {
    const li = opRow(o);
    // У списку за період потрібна дата кожної операції.
    if (sheetCategory) li.firstChild.textContent = `${shortDate(o.date)} · ${li.firstChild.textContent}`;
    return li;
  }));
  $('sheetEmpty').hidden = ops.length > 0;
}

function showSheet() {
  closeSheetForm();
  renderSheet();
  // Повідомлення про помилки мають бути видні поверх віконця.
  $('sheetAlert').append($('alert'));
  if (!$('sheet').open) $('sheet').showModal();
}

function openSheet(day) {
  sheetCategory = null;
  sheetDay = day;
  showSheet();
}

function openCategory(query) {
  sheetDay = '';
  sheetCategory = query;
  showSheet();
}

function closeSheet() {
  quickAdd = false;
  closeSheetForm();
  sheetDay = '';
  sheetCategory = null;
  document.querySelector('nav').before($('alert'));
  if ($('sheet').open) $('sheet').close();
}

function renderOps() {
  const f = filterForm.elements;
  const select = f.walletId, old = select.value;
  select.replaceChildren(new Option('Усі гаманці', ''), ...walletOptgroups(true));
  select.value = applyDefaultGroup && data.defaultGroupId ? 'g:' + data.defaultGroupId : old;
  if (select.selectedIndex < 0) select.value = '';
  applyDefaultGroup = false;

  // Пропонуємо лише валюти, в яких є доходи чи витрати: інакше всюди були б нулі.
  const ids = selectedWallets();
  const currencies = [...new Set(data.ops.filter(o => o.type !== 'transfer' && (!ids || ids.has(o.walletId)))
    .map(o => currencyOf(o.walletId)))].sort((a, b) => (b === 'UAH') - (a === 'UAH'));
  if (!currencies.includes(currency)) currency = currencies[0] || 'UAH';
  $('currencies').replaceChildren(...(currencies.length < 2 ? [] : currencies.map(c => {
    const button = element('button', '', c);
    button.type = 'button';
    button.setAttribute('aria-pressed', c === currency);
    button.onclick = () => { currency = c; renderOps(); };
    return button;
  })));

  const resume = view === 'resume';
  filterForm.querySelector('.period').hidden = !resume;
  for (const el of filterForm.querySelectorAll('.range')) el.hidden = !resume || f.period.value !== 'custom';
  $('filterBtn').classList.toggle('active', !!(f.type.value || select.value));
  $('scopeName').hidden = !select.value;
  $('scopeName').textContent = select.value ? 'Показано: ' + select.selectedOptions[0].text : '';
  for (const id of ['days', 'calendar', 'months', 'resume']) $(id).hidden = view !== id;

  const period = resume ? f.period.value : 'shown';
  const range = view === 'months' || period === 'year' ? periodRange('year', calMonth + '-01')
    : period === 'shown' ? { from: calMonth + '-01', to: calMonth + '-31' }
    : periodRange(period, today(), f.from.value, f.to.value);
  $('periodTitle').textContent = view === 'months' || period === 'year' ? calMonth.slice(0, 4)
    : period === 'all' ? 'Увесь час' : period === 'custom' ? 'Свої дати' : monthName(calMonth);
  $('prevBtn').disabled = $('nextBtn').disabled = period === 'all' || period === 'custom';

  const shown = filtered(range.from, range.to);
  $('totalsBar').replaceChildren(...sumColumns(shown, true));
  if (view === 'days') renderDays(shown);
  if (view === 'calendar') renderCalendar();
  if (view === 'months') renderMonths();
  // У «Місяцях» залишки показуються всередині місяців, у календарі — обидва під ним.
  if (view === 'calendar') $('calendar').after($('balanceBefore'));
  else $('days').before($('balanceBefore'));
  if (view === 'months') {
    $('balanceBefore').replaceChildren();
    $('balanceAfter').replaceChildren();
  } else renderBalance(ids, range.from, range.to);
  if (resume) renderBreakdown(shown, range);
  renderSheet();
}

function renderCharts() {
  const f = chartForm.elements;
  const select = f.walletId, old = select.value;
  select.replaceChildren(new Option('Усі гаманці', ''), ...walletOptgroups(true));
  select.value = applyChartGroup && data.defaultGroupId ? 'g:' + data.defaultGroupId : old;
  if (select.selectedIndex < 0) select.value = '';
  applyChartGroup = false;
  const walletIds = selectedWallets(select.value);

  for (const button of document.querySelectorAll('[data-mode]'))
    button.setAttribute('aria-pressed', button.dataset.mode === chartMode);
  for (const button of document.querySelectorAll('[data-kind]'))
    button.setAttribute('aria-pressed', button.dataset.kind === chartKind);
  const comparing = chartMode === 'compare';
  $('overview').hidden = comparing;
  $('compare').hidden = !comparing;
  chartForm.querySelector('.chartPeriod').hidden = comparing;
  chartForm.querySelector('.compareOnly').hidden = !comparing;
  for (const el of chartForm.querySelectorAll('.compareRange')) el.hidden = !comparing || f.preset.value !== 'custom';
  if (comparing) {
    for (const el of chartForm.querySelectorAll('.range')) el.hidden = true;
    $('chartNav').hidden = true;
    return renderCompare(walletIds);
  }

  const period = f.period.value;
  for (const el of chartForm.querySelectorAll('.range')) el.hidden = period !== 'custom';
  $('chartNav').hidden = period !== 'month' && period !== 'year';
  const year = chartMonth.slice(0, 4);
  $('chartTitle').textContent = period === 'year' ? year : monthName(chartMonth);
  const range = period === 'month' ? { from: chartMonth + '-01', to: chartMonth + '-31' }
    : periodRange(period, chartMonth + '-01', f.from.value, f.to.value);
  const ops = filterOps(data.ops, { walletIds, ...range });

  renderChartCurrencies(ops);
  const inCurrency = ops.filter(o => currencyOf(o.walletId) === chartCurrency);

  // Межі стовпчиків: для «Увесь час» і порожніх дат беремо перший та останній запис.
  const dates = ops.map(o => o.date).sort();
  const lastDay = `${chartMonth}-${String(new Date(Date.UTC(+year, +chartMonth.slice(5), 0)).getUTCDate()).padStart(2, '0')}`;
  const from = range.from || dates[0] || today();
  const to = period === 'month' ? lastDay : range.to || dates[dates.length - 1] || today();
  renderColumns(chartBuckets(from, to), inCurrency);
  renderBars(inCurrency, { ...range, walletIds });

  $('chartOpsTitle').textContent = `Список операцій (${ops.length})`;
  $('chartOps').replaceChildren(...datedRows(ops));
}

const datedRows = ops => newestFirst(ops).map(o => {
  const li = opRow(o);
  li.firstChild.textContent = `${shortDate(o.date)} · ${li.firstChild.textContent}`;
  return li;
});

function renderChartCurrencies(ops) {
  const currencies = [...new Set(ops.filter(o => o.type !== 'transfer').map(o => currencyOf(o.walletId)))]
    .sort((a, b) => (b === 'UAH') - (a === 'UAH'));
  if (!currencies.includes(chartCurrency)) chartCurrency = currencies[0] || 'UAH';
  $('chartCurrencies').replaceChildren(...(currencies.length < 2 ? [] : currencies.map(c => {
    const button = element('button', '', c);
    button.type = 'button';
    button.setAttribute('aria-pressed', c === chartCurrency);
    button.onclick = () => { chartCurrency = c; renderCharts(); };
    return button;
  })));
}

// Різниця між першим і другим періодом; відсоток рахується від другого.
function changeText(a, b) {
  if (a === b) return 'без змін';
  const percent = b > 0 ? ` (${Math.round(Math.abs(a - b) / b * 100)}%)` : '';
  return `${a > b ? '▲ більше на' : '▼ менше на'} ${money(Math.abs(a - b), chartCurrency)}${percent}`;
}

// Дві смуги одна під одною: перший період яскравий, другий блідий.
function comparePair(title, a, b, type, max, names) {
  const block = element('div', 'pair');
  const head = element('div', 'barHead');
  head.append(element('span', '', title), element('small', '', changeText(a, b)));
  block.append(head);
  [a, b].forEach((value, index) => {
    const line = element('div', 'pairLine');
    const track = element('span', 'track');
    const bar = element('i', index ? type + ' previous' : type);
    bar.style.width = max && value > 0 ? `${Math.max(1, value / max * 100)}%` : '0';
    track.append(bar);
    line.append(element('small', '', names[index]), track, element('b', '', money(value, chartCurrency)));
    block.append(line);
  });
  return block;
}

function renderCompare(walletIds) {
  const f = chartForm.elements;
  const preset = f.preset.value;
  const periods = preset === 'custom'
    ? [{ from: f.aFrom.value, to: f.aTo.value }, { from: f.bFrom.value, to: f.bTo.value }]
    : comparePeriods(preset, today());
  const ready = periods.every(p => p.from && p.to && p.from <= p.to);
  const names = preset === 'custom' ? ['Перший', 'Другий'] : ['Зараз', 'Минулий'];
  const lists = periods.map(p => ready ? filterOps(data.ops, { walletIds, ...p }) : []);
  renderChartCurrencies(lists.flat());

  const dates = p => `${shortDate(p.from)} – ${shortDate(p.to)}`;
  $('compareInfo').textContent = !ready ? 'Вкажіть обидві дати кожного періоду: початок не пізніше кінця.'
    : `${names[0]}: ${dates(periods[0])}. ${names[1]}: ${dates(periods[1])}.` +
      (preset !== 'custom' && periods[0].to > today() ? ' Поточний період ще триває.' : '');

  const inCurrency = lists.map(ops => ops.filter(o => currencyOf(o.walletId) === chartCurrency));
  const sums = inCurrency.map(ops => {
    const t = totalsByCurrency(ops, currencyOf);
    return { income: t.income[chartCurrency] || 0, expense: t.expense[chartCurrency] || 0 };
  });
  const [a, b] = sums;
  const max = Math.max(a.income, a.expense, b.income, b.expense);
  const difference = element('div', 'pair');
  const [now, was] = sums.map(x => x.income - x.expense);
  difference.append(element('div', 'barHead', `Різниця: ${names[0].toLowerCase()} ${money(now, chartCurrency)}, ${names[1].toLowerCase()} ${money(was, chartCurrency)}`));
  $('compareTotals').replaceChildren(...(ready ? [
    comparePair('Доходи', a.income, b.income, 'income', max, names),
    comparePair('Витрати', a.expense, b.expense, 'expense', max, names),
    difference] : []));

  // Категорії з обох періодів, найбільші зверху.
  const rows = new Map();
  inCurrency.forEach((ops, index) => {
    for (const g of categoryBreakdown(ops, data.categories, currencyOf, chartKind, chartCurrency)) {
      const item = rows.get(g.id) || { name: g.name, values: [0, 0] };
      item.values[index] = g.total;
      rows.set(g.id, item);
    }
  });
  const sorted = [...rows.values()].sort((x, y) => Math.max(...y.values) - Math.max(...x.values));
  const top = Math.max(0, ...sorted.flatMap(x => x.values));
  $('compareCategories').replaceChildren(...(sorted.length ? sorted.map(item => {
    const li = element('li', 'barRow');
    li.append(comparePair(item.name, ...item.values, chartKind, top, names));
    return li;
  }) : [element('li', '', 'Немає даних за ці періоди.')]));

  [['opsA', 'opsATitle', 0], ['opsB', 'opsBTitle', 1]].forEach(([list, title, index]) => {
    $(title).textContent = `${names[index]}: операції (${lists[index].length})`;
    $(list).replaceChildren(...datedRows(lists[index]));
  });
}

function renderColumns(buckets, ops) {
  const sums = buckets.map(b => ({ ...b, ...totalsByCurrency(ops.filter(o => o.date >= b.from && o.date <= b.to), currencyOf) }));
  const value = (b, type) => b[type][chartCurrency] || 0;
  const max = Math.max(0, ...sums.flatMap(b => [value(b, 'income'), value(b, 'expense')]));
  $('chartMax').textContent = max ? `Найвищий стовпчик: ${money(max, chartCurrency)}` : 'За цей період доходів і витрат немає.';
  $('columnInfo').textContent = max ? 'Натисніть на стовпчик, щоб побачити суми.' : '';
  $('columns').replaceChildren(...(max ? sums.map(b => {
    const button = element('button', 'column');
    button.type = 'button';
    const info = `${b.label}: доходи ${money(value(b, 'income'), chartCurrency)}, витрати ${money(value(b, 'expense'), chartCurrency)}`;
    button.setAttribute('aria-label', info);
    const plot = element('span', 'plot');
    for (const type of ['income', 'expense']) {
      const bar = element('i', type);
      // Ненульова сума має бути видною, навіть якщо вона мізерна поруч із найбільшою.
      bar.style.height = value(b, type) ? `${Math.max(2, value(b, type) / max * 100)}%` : '0';
      plot.append(bar);
    }
    button.append(plot, element('small', '', b.label));
    button.onclick = () => { $('columnInfo').textContent = info; };
    return button;
  }) : []));
}

function renderBars(ops, query) {
  for (const button of document.querySelectorAll('[data-kind]'))
    button.setAttribute('aria-pressed', button.dataset.kind === chartKind);
  const groups = categoryBreakdown(ops, data.categories, currencyOf, chartKind, chartCurrency);
  const total = groups.reduce((sum, g) => sum + g.total, 0);
  $('bars').replaceChildren(...(groups.length ? groups.map(group => {
    const li = element('li', 'barRow');
    const button = element('button', 'barButton');
    button.type = 'button';
    const head = element('span', 'barHead');
    head.append(element('span', '', group.name),
      element('b', '', `${money(group.total, chartCurrency)} · ${Math.round(group.total / total * 100)}%`));
    const track = element('span', 'track');
    const bar = element('i', chartKind);
    bar.style.width = `${group.total / groups[0].total * 100}%`;
    track.append(bar);
    button.append(head, track);
    const ids = group.id ? categoryIds(data.categories, group.id) : [''];
    button.onclick = () => openCategory({ ...query, type: chartKind, currency: chartCurrency, ids, title: group.name });
    li.append(button);
    return li;
  }) : [element('li', '', 'Немає даних за цей період.')]));
}

chartForm.onchange = renderCharts;
chartForm.onsubmit = e => e.preventDefault();
$('categoryBtn').onclick = openCategoryPicker;
$('parentBtn').onclick = openParentPicker;
$('catSearch').oninput = renderParentList;
$('catClose').onclick = () => $('catPicker').close();
for (const button of document.querySelectorAll('[data-reorder]'))
  button.onclick = () => { reordering[button.dataset.reorder] = !reordering[button.dataset.reorder]; showAlert(''); render(); };
for (const button of document.querySelectorAll('[data-mode]'))
  button.onclick = () => { chartMode = button.dataset.mode; renderCharts(); };
for (const button of document.querySelectorAll('[data-kind]'))
  button.onclick = () => { chartKind = button.dataset.kind; renderCharts(); };
const shiftChart = step => { chartMonth = shiftMonth(chartMonth, chartForm.elements.period.value === 'year' ? step * 12 : step); renderCharts(); };
$('chartPrev').onclick = () => shiftChart(-1);
$('chartNext').onclick = () => shiftChart(1);

function setView(next) {
  view = next;
  for (const button of document.querySelectorAll('[data-view]'))
    button.setAttribute('aria-pressed', button.dataset.view === view);
  renderOps();
}

// Стрілки гортають роки в «Місяцях» і за «Увесь рік», інакше місяці.
function shiftPeriod(step) {
  const yearly = view === 'months' || (view === 'resume' && filterForm.elements.period.value === 'year');
  calMonth = shiftMonth(calMonth, yearly ? step * 12 : step);
  renderOps();
}

for (const button of document.querySelectorAll('[data-view]')) button.onclick = () => setView(button.dataset.view);
$('prevBtn').onclick = () => shiftPeriod(-1);
$('nextBtn').onclick = () => shiftPeriod(1);
$('filterBtn').onclick = () => {
  filterForm.hidden = !filterForm.hidden;
  $('filterBtn').setAttribute('aria-expanded', !filterForm.hidden);
};
$('fab').onclick = () => { openSheet(today()); showSheetForm(today()); quickAdd = true; };
$('sheetAdd').onclick = () => showSheetForm(sheetDay);
$('sheetClose').onclick = closeSheet;
$('cancelDayOp').onclick = () => {
  if (quickAdd) return closeSheet();
  closeSheetForm();
  renderSheet();
};
$('sheet').onclose = () => { if (sheetDay || sheetCategory) closeSheet(); };
$('sheet').onclick = e => { if (e.target === $('sheet')) closeSheet(); };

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

$('defaultGroup').onchange = () => {
  if (locked) return;
  const next = { ...data, defaultGroupId: $('defaultGroup').value };
  if (!next.defaultGroupId) delete next.defaultGroupId;
  applyDefaultGroup = applyChartGroup = true;
  filterForm.elements.walletId.value = chartForm.elements.walletId.value = '';
  save(next);
};

groupForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const name = groupForm.elements.name.value.trim();
  if (!name) return showAlert('Вкажіть назву групи.');
  if (data.groups.some(g => g.name.toLowerCase() === name.toLowerCase())) return showAlert('Така група вже є.');
  if (save({ ...data, groups: [...data.groups, { id: newId(), name }] })) {
    groupForm.reset();
    finishForm(groupForm, `Групу «${name}» додано`);
  }
};

walletForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = walletForm.elements;
  const name = f.name.value.trim();
  let initial = parseAmount(f.initial.value || '0');
  if (!name || initial === null) return showAlert('Перевірте назву й залишок.');
  // На цифровій клавіатурі айфона немає мінуса, тому знак задає позначка.
  if (f.negative.checked) initial = -Math.abs(initial) || 0;
  const item = withGroup({ id: newId(), name, currency: f.currency.value, initial }, f.groupId.value);
  // Звичайний список, а не режим порядку, і група нового гаманця розгорнута.
  reordering.wallets = false;
  openLists.add('settings|' + item.groupId);
  if (save({ ...data, wallets: [...data.wallets, item] })) {
    walletForm.reset();
    finishForm(walletForm, `Гаманець «${name}» додано`);
    showAdded(`#walletSettings [data-wallet="${CSS.escape(item.id)}"]`);
  }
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
  reordering.categories = false; // звичайний список, а не режим порядку
  // Щоб нову підкатегорію було видно, розгортаємо все над нею.
  for (let p = category(item.parentId); p; p = category(p.parentId)) openLists.add('setcat|' + p.id);
  if (save({ ...data, categories: [...data.categories, item] })) {
    f.name.value = '';
    finishForm(categoryForm, `Категорію «${name}» додано`);
    showAdded(`#settings [data-category="${CSS.escape(item.id)}"]`);
  }
};

opForm.onsubmit = e => {
  e.preventDefault();
  if (locked) return;
  const f = opForm.elements;
  const from = wallet(f.walletId.value);
  if (!from) return showAlert('Спочатку додайте гаманець.');
  const amount = parseExpression(f.amount.value);
  if (!(amount > 0)) return showAlert('Перевірте суму: потрібне число або вираз з результатом, більшим за нуль.');
  const op = { id: newId(), type: f.type.value, date: f.date.value, walletId: from.id, amount, note: f.note.value.trim() };
  if (op.type === 'transfer') {
    const to = wallet(f.toWalletId.value);
    if (!to || to.id === from.id) return showAlert('Для переказу потрібні два різні гаманці.');
    op.toWalletId = to.id;
    op.toAmount = to.currency === from.currency ? amount : parseExpression(f.toAmount.value);
    if (!(op.toAmount > 0)) return showAlert('Вкажіть, скільки зараховано.');
  }
  if (op.type !== 'transfer' && f.categoryId.value) op.categoryId = f.categoryId.value;
  const old = data.ops.find(x => x.id === editingId);
  // Решту полів (наприклад, номери банківських операцій) зберігаємо як були.
  if (old) {
    const { toWalletId, toAmount, categoryId, ...kept } = old;
    Object.assign(op, { ...kept, ...op, id: old.id });
  }
  const ops = old ? data.ops.map(x => x.id === old.id ? op : x) : [...data.ops, op];
  if (save({ ...data, ops })) {
    f.amount.value = f.toAmount.value = f.note.value = '';
    showSum();
    const message = `Збережено: ${money(amount, from.currency)}, ${from.name}`;
    if ($('newOp').parentElement.id !== 'dayOpSlot') return finishForm(opForm, message);
    // Показуємо день, на який записано операцію, навіть якщо дату змінили у формі.
    // У списку категорії лишаємося в ньому.
    if (!sheetCategory) {
      sheetDay = op.date;
      calMonth = op.date.slice(0, 7);
    }
    if (quickAdd) closeSheet(); else closeSheetForm();
    renderOps();
    toast(message);
  }
};
opForm.onchange = syncForm;

// Під полем суми показуємо результат виразу ще до збереження.
function showSum() {
  const text = opForm.elements.amount.value.trim();
  const value = /\d\s*[-+*/×÷−]/.test(text) ? parseExpression(text) : null;
  $('sumResult').textContent = value === null ? ''
    : '= ' + new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100);
}
opForm.elements.amount.oninput = showSum;
opForm.addEventListener('reset', () => { $('sumResult').textContent = ''; });
for (const key of document.querySelectorAll('.mathKeys button')) {
  // Клавіатура не має ховатися, коли натискають на знак.
  key.onpointerdown = e => e.preventDefault();
  key.onclick = () => {
    const input = opForm.elements.amount;
    input.focus();
    input.setRangeText(key.textContent, input.selectionStart, input.selectionEnd, 'end');
    showSum();
  };
}

// Нагадування — щоденна подія в календарі телефона: застосунок сам за розкладом сповіщати не може.
const REMIND_KEY = 'budget-remind';
try { $('remindTime').value = localStorage.getItem(REMIND_KEY) || '21:00'; } catch { /* лишається типовий час */ }
$('remindAdd').onclick = () => {
  const time = $('remindTime').value;
  if (!time) return showAlert('Виберіть час.');
  localStorage.setItem(REMIND_KEY, time);
  const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const start = today().replace(/-/g, '') + 'T' + time.replace(':', '') + '00';
  // Однаковий UID: повторне додавання з іншим часом оновлює ту саму подію, а не створює другу.
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//budget//UK', 'BEGIN:VEVENT', 'UID:budget-daily-reminder',
    'DTSTAMP:' + stamp, 'DTSTART:' + start, 'DURATION:PT5M', 'RRULE:FREQ=DAILY', 'SUMMARY:Внести витрати',
    'URL:' + location.origin + location.pathname, 'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Внести витрати', 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }));
  a.download = 'budget-reminder.ics';
  a.target = '_blank';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
};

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
calMonth = chartMonth = today().slice(0, 7);
const [thisMonth, lastMonth] = comparePeriods('month', today());
chartForm.elements.aFrom.value = thisMonth.from;
chartForm.elements.aTo.value = thisMonth.to;
chartForm.elements.bFrom.value = lastMonth.from;
chartForm.elements.bTo.value = lastMonth.to;
openMonths.add(calMonth);
render();
updateRates();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ('serviceWorker' in navigator) {
  // Під час першого встановлення кнопка не потрібна: сторінка й так найновіша.
  const hadVersion = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadVersion) $('updateBtn').hidden = false; });
  navigator.serviceWorker.register('sw.js').then(registration => {
    // Застосунок з початкового екрана може довго не перезавантажуватися, тому перевіряємо й при поверненні в нього.
    document.addEventListener('visibilitychange', () => { if (!document.hidden) registration.update().catch(() => {}); });
  });
}
$('updateBtn').onclick = () => location.reload();

// Свайп по екрану гортає вкладки: вліво — наступна, вправо — попередня.
let swipeStart = null;

// Свайп не заважає набору тексту, віконцю та блокам, які самі гортаються вбік.
// Поле, в якому зараз набирають текст, теж не гортає: там рух пальцем пересуває курсор.
const swipeBlocked = el => !!el.closest?.('dialog') || (el === document.activeElement && el.matches('input, textarea')) ||
  (function scrollsSideways(node) {
    if (!node || node === document.body || node === document.documentElement) return false;
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return true;
    return scrollsSideways(node.parentElement);
  })(el);

document.addEventListener('touchstart', e => {
  const touch = e.touches[0];
  swipeStart = e.touches.length === 1 && !$('sheet').open && !swipeBlocked(e.target)
    ? { x: touch.clientX, y: touch.clientY, time: e.timeStamp } : null;
}, { passive: true });

// Два пальці означають масштабування, а не свайп.
document.addEventListener('touchmove', e => { if (e.touches.length > 1) swipeStart = null; }, { passive: true });
document.addEventListener('touchcancel', () => { swipeStart = null; }, { passive: true });

document.addEventListener('touchend', e => {
  if (!swipeStart) return;
  const dx = e.changedTouches[0].clientX - swipeStart.x;
  const dy = e.changedTouches[0].clientY - swipeStart.y;
  const quick = e.timeStamp - swipeStart.time < 800;
  swipeStart = null;
  // Лише чіткий горизонтальний рух, щоб не спрацьовувати під час прокручування.
  if (!quick || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 2) return;
  const tabs = [...document.querySelectorAll('nav [data-tab]')];
  const current = tabs.findIndex(t => !$(t.dataset.tab).hidden);
  const next = tabs[current + (dx < 0 ? 1 : -1)];
  if (!next) return;
  next.click();
  window.scrollTo(0, 0);
}, { passive: true });
