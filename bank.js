'use strict';
// Інтеграція з monobank. Токен лежить у телефоні лише зашифрованим паролем користувача
// і не потрапляє в дані бюджету та резервні копії.
const MONO_KEY = 'budget-mono';
const MONO_ACCOUNTS_KEY = 'budget-mono-accounts';
const MONO_API = 'https://api.monobank.ua';
const MONO_PAUSE = 61000; // банк дозволяє один запит на хвилину
const MONO_WINDOW = 31 * 24 * 3600;
let monoToken = ''; // розшифрований токен тримаємо тільки в пам'яті, доки застосунок відкритий
let monoRun = 0; // закриття віконця скасовує розпочате завантаження
let monoLast = {}; // коли востаннє зверталися за кожним видом запиту

const toBase64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function monoKeyFrom(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptToken(token, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await monoKeyFrom(password, salt),
    new TextEncoder().encode(token));
  return { v: 1, salt: toBase64(salt), iv: toBase64(iv), data: toBase64(sealed) };
}

async function decryptToken(box, password) {
  const open = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(box.iv) },
    await monoKeyFrom(password, fromBase64(box.salt)), fromBase64(box.data));
  return new TextDecoder().decode(open);
}

const storedJson = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const bankStatus = text => { $('bankStatus').textContent = text; };

function renderBankCard() {
  const saved = !!storedJson(MONO_KEY);
  $('monoSetup').hidden = saved;
  $('monoReady').hidden = !saved;
  $('bankBtn').hidden = !saved;
  // Кнопка виписки з'являється після першого імпорту.
  $('statementBtn').hidden = !(data.bank?.raif || data.bank?.privat);
}

async function monoGet(path, kind, run) {
  for (let attempt = 0; ; attempt++) {
    for (let left; (left = Math.ceil(((monoLast[kind] || 0) + MONO_PAUSE - Date.now()) / 1000)) > 0;) {
      bankStatus(`Банк дозволяє один запит на хвилину. Чекаємо ${left} с…`);
      await new Promise(resolve => setTimeout(resolve, 1000));
      if (run !== monoRun) throw new Error('cancelled');
    }
    bankStatus('Звертаємося до monobank…');
    monoLast[kind] = Date.now();
    let response;
    try { response = await fetch(MONO_API + path, { headers: { 'X-Token': monoToken } }); }
    catch { throw new Error('Не вдалося зв’язатися з monobank. Перевірте інтернет.'); }
    if (run !== monoRun) throw new Error('cancelled');
    if (response.ok) return response.json();
    if (response.status === 429 && attempt < 1) continue;
    throw new Error(response.status === 403 || response.status === 401
      ? 'Банк не прийняв токен. Видаліть його в налаштуваннях і додайте новий.'
      : `monobank відповів помилкою ${response.status}. Спробуйте пізніше.`);
  }
}

// Запускає крок і показує помилку у віконці банку.
async function bankStep(action) {
  const run = ++monoRun;
  for (const button of $('bankBody').querySelectorAll('button')) button.disabled = true;
  try { await action(run); }
  catch (err) {
    if (err.message === 'cancelled') return;
    bankStatus(err.message);
    for (const button of $('bankBody').querySelectorAll('button')) button.disabled = false;
  }
}

function bankForm(submit, ...children) {
  const form = element('form');
  form.append(...children);
  form.onsubmit = e => { e.preventDefault(); submit(form); };
  $('bankBody').replaceChildren(form);
}

function labelled(text, input) {
  const label = element('label', '', text);
  label.append(input);
  return label;
}

function openBank() {
  $('bankTitle').textContent = 'monobank';
  bankStatus('');
  $('bankDialog').showModal();
  if (monoToken) showAccounts(); else showUnlock();
}

function showUnlock() {
  const input = element('input');
  input.type = 'password';
  input.name = 'password';
  input.required = true;
  input.autocomplete = 'current-password';
  bankForm(() => bankStep(async () => {
    bankStatus('Розшифровуємо токен…');
    try { monoToken = await decryptToken(storedJson(MONO_KEY), input.value); }
    catch { throw new Error('Неправильний пароль.'); }
    bankStatus('');
    showAccounts();
  }), labelled('Пароль від токена', input), element('button', '', 'Далі'));
}

const monoAccountName = a => [a.type, (a.maskedPan || [])[0]?.slice(-4).padStart(5, '*'), MONO_CURRENCY[a.currencyCode]]
  .filter(Boolean).join(' · ');

function showAccounts() {
  const accounts = storedJson(MONO_ACCOUNTS_KEY);
  const load = () => bankStep(async run => {
    const info = await monoGet('/personal/client-info', 'info', run);
    localStorage.setItem(MONO_ACCOUNTS_KEY, JSON.stringify(info.accounts
      .filter(a => MONO_CURRENCY[a.currencyCode])
      .map(({ id, type, currencyCode, maskedPan }) => ({ id, type, currencyCode, maskedPan }))));
    bankStatus('');
    showAccounts();
  });
  if (!accounts) {
    bankForm(load, element('button', '', 'Отримати список рахунків'));
    return;
  }
  const bank = data.bank || {};
  const rows = accounts.map(a => {
    const select = element('select');
    select.dataset.account = a.id;
    select.append(new Option('не завантажувати', ''), ...walletOptgroups().map(group => {
      for (const option of [...group.children])
        if (wallet(option.value).currency !== MONO_CURRENCY[a.currencyCode]) option.remove();
      return group;
    }).filter(group => group.children.length));
    const linked = (bank.links || {})[a.id];
    if (wallet(linked)) select.value = linked;
    return labelled(monoAccountName(a) + ' → гаманець', select);
  });
  const since = element('input');
  since.type = 'date';
  since.required = true;
  since.max = today();
  since.value = bank.since || today();
  const refresh = element('button', 'secondary', 'Оновити список рахунків');
  refresh.type = 'button';
  refresh.onclick = load;
  bankForm(form => {
    const links = {};
    for (const select of form.querySelectorAll('select'))
      if (select.value) links[select.dataset.account] = select.value;
    if (!Object.keys(links).length) return bankStatus('Виберіть гаманець хоча б для одного рахунку.');
    if (new Set(Object.values(links)).size < Object.keys(links).length)
      return bankStatus('Кожному рахунку потрібен свій гаманець.');
    // Зміна дати початку означає, що треба перечитати виписку з нової дати.
    const synced = since.value === bank.since ? bank.synced || {} : {};
    if (!save({ ...data, bank: { ...bank, links, since: since.value, synced } })) return;
    fetchStatements(accounts);
  }, ...rows, labelled('Завантажувати операції з дати', since), element('button', '', 'Завантажити операції'), refresh);
}

function fetchStatements(accounts) {
  bankStep(async run => {
    const { links, since, synced = {} } = data.bank;
    const start = Math.floor(new Date(since + 'T00:00:00').getTime() / 1000);
    const now = Math.floor(Date.now() / 1000);
    const items = [], done = {};
    for (const account of accounts) {
      const walletId = links[account.id];
      if (!wallet(walletId)) continue;
      // Три дні із запасом: банк може додати операцію із запізненням. Повтори відсіються.
      let from = Math.max(start, (synced[account.id] || 0) - 3 * 24 * 3600);
      while (from <= now) {
        const end = Math.min(now, from + MONO_WINDOW);
        for (let to = end; ;) {
          const page = await monoGet(`/personal/statement/${encodeURIComponent(account.id)}/${from}/${to}`, 'statement', run);
          items.push(...page.map(item => ({ walletId, item: { ...item, currency: account.currencyCode } })));
          // Банк віддає не більше 500 операцій за раз, від новіших до давніших.
          if (page.length < 500 || page[page.length - 1].time >= to) break;
          to = page[page.length - 1].time;
        }
        from = end + 1;
      }
      done[account.id] = now;
    }
    bankStatus('');
    showReview(monoCandidates(items.map(x => ({ ...x, currency: x.item.currency })), data), done);
  });
}

// Список нових операцій: нічого не записується, доки не натиснути «Зберегти».
function showReview(candidates, done, after) {
  if (!candidates.length) {
    save({ ...data, bank: { ...data.bank, synced: { ...data.bank?.synced, ...done } } });
    if (after) return after('Нових операцій немає.');
    $('bankBody').replaceChildren(element('p', '', 'Нових операцій немає.'));
    return;
  }
  for (const c of candidates) c.include = !c.duplicate;
  const button = element('button');
  const count = () => { button.textContent = `Зберегти (${candidates.filter(c => c.include).length})`; };
  const list = element('ul', 'review');
  const draw = () => list.replaceChildren(...candidates.map(c => {
    const li = element('li');
    const check = element('input');
    check.type = 'checkbox';
    check.checked = c.include;
    check.onchange = () => { c.include = check.checked; count(); };
    const head = element('label', 'check');
    const from = wallet(c.walletId);
    head.append(check, element('span', '', `${shortDate(c.date)} · ${c.note || 'без опису'}`),
      element('b', c.type, (c.type === 'income' ? '+' : c.type === 'expense' ? '−' : '') + money(c.amount, from.currency)));
    li.append(head);
    const notes = [from.name, c.hold && 'ще в обробці банком', c.duplicate && 'схоже, вже записано вручну'];
    if (c.paired) notes.push(`переказ → ${wallet(c.toWalletId).name}`);
    li.append(element('small', '', notes.filter(Boolean).join(' · ')));
    if (c.paired) return li;

    // Витрата чи дохід можуть насправді бути переказом на інший свій гаманець.
    const kind = element('select');
    kind.setAttribute('aria-label', 'Тип операції');
    kind.append(new Option(c.bankType === 'income' ? 'Дохід' : 'Витрата', ''),
      ...data.wallets.filter(w => w.id !== from.id && w.currency === from.currency).map(w =>
        new Option(`Переказ ${c.bankType === 'income' ? 'з' : 'на'}: ${w.name}`, w.id)));
    kind.value = c.other || '';
    kind.onchange = () => {
      c.other = kind.value;
      c.type = c.other ? 'transfer' : c.bankType;
      draw();
    };
    li.append(kind);
    if (!c.other) {
      const pick = element('button', 'pickBtn', c.categoryId ? categoryName(category(c.categoryId)) : 'Без категорії');
      pick.type = 'button';
      pick.onclick = () => openCategoryTree(c.bankType, c.categoryId, id => {
        c.categoryId = id;
        c.chosen = true;
        // Та сама крамниця в цьому списку отримує ту саму категорію.
        for (const other of candidates)
          if (!other.chosen && other.bankType === c.bankType && ruleKey(c.bankType, other.note) === ruleKey(c.bankType, c.note))
            other.categoryId = id;
        draw();
      });
      li.append(pick);
    }
    return li;
  }));
  for (const c of candidates) {
    c.paired = c.type === 'transfer';
    c.bankType = c.type;
    // Якщо таку операцію вже робили переказом (зняття готівки тощо), пропонуємо те саме.
    const other = data.bank?.transfers?.[c.walletId + '|' + ruleKey(c.type, c.note)];
    if (!c.paired && other && wallet(other)) {
      c.other = other;
      c.type = 'transfer';
    }
  }
  draw();
  count();
  bankForm(() => saveImport(candidates, done, after), element('p', '', 'Перевірте список і категорії. Зняті позначки не запишуться й більше не пропонуватимуться.'), list, button);
}

function saveImport(candidates, done, after) {
  const rules = { ...data.bank?.rules };
  const transfers = { ...data.bank?.transfers };
  const skipped = [...(data.bank?.skipped || [])];
  const ops = [];
  for (const c of candidates) {
    if (!c.include) { skipped.push(...c.bankIds); continue; }
    const op = { id: newId(), type: c.type, date: c.date, walletId: c.walletId, amount: c.amount, note: c.note, bankIds: c.bankIds };
    if (c.paired) Object.assign(op, { toWalletId: c.toWalletId, toAmount: c.toAmount });
    else if (c.other) {
      // Зарахування від свого гаманця записується як переказ із нього на картку.
      const incoming = c.bankType === 'income';
      Object.assign(op, { walletId: incoming ? c.other : c.walletId, toWalletId: incoming ? c.walletId : c.other, toAmount: c.amount });
      transfers[c.walletId + '|' + ruleKey(c.bankType, c.note)] = c.other;
    } else {
      delete transfers[c.walletId + '|' + ruleKey(c.bankType, c.note)];
      if (c.categoryId) {
        op.categoryId = c.categoryId;
        rules[ruleKey(c.type, c.note)] = c.categoryId;
      }
    }
    ops.push(op);
  }
  // Найстаріші першими, щоб у списках порядок був як у банку.
  const bank = { ...data.bank, rules, transfers, skipped: skipped.slice(-3000), synced: { ...data.bank?.synced, ...done } };
  if (!save({ ...data, ops: [...data.ops, ...ops.reverse()], bank })) return;
  if (after) return after(`Додано операцій: ${ops.length}.`);
  $('bankDialog').close();
  toast(`Додано операцій: ${ops.length}`);
}

// ---- Імпорт файлу виписки: ПриватБанк (XLSX) і Райффайзен (CSV) ----
const BANK_NAMES = { privat: 'ПриватБанк', raif: 'Райффайзен' };

// XLSX — це zip з XML. Розпаковуємо засобами браузера, без сторонніх бібліотек.
async function unzip(buffer) {
  const view = new DataView(buffer), files = new Map(), decoder = new TextDecoder();
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, at + 46, nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    files.set(name, async () => {
      const raw = new Blob([new Uint8Array(buffer, start, size)]);
      return method ? new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : raw.text();
    });
  }
  return files;
}

// Рядки першого аркуша як масиви текстів.
async function xlsxRows(buffer) {
  const files = await unzip(buffer);
  const xml = async name => new DOMParser().parseFromString(await files.get(name)(), 'application/xml');
  const all = (node, tag) => [...node.getElementsByTagName(tag)];
  const text = node => all(node, 't').map(t => t.textContent).join('');
  const shared = files.has('xl/sharedStrings.xml') ? all(await xml('xl/sharedStrings.xml'), 'si').map(text) : [];
  const sheet = [...files.keys()].filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()[0];
  return all(await xml(sheet), 'row').map(row => {
    const cells = [];
    all(row, 'c').forEach(c => {
      const letters = (c.getAttribute('r') || '').match(/^[A-Z]+/);
      const index = letters ? [...letters[0]].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1 : cells.length;
      const value = all(c, 'v')[0]?.textContent ?? '';
      cells[index] = c.getAttribute('t') === 's' ? shared[value] : c.getAttribute('t') === 'inlineStr' ? text(c) : value;
    });
    return Array.from(cells, cell => String(cell ?? '').trim());
  });
}

// Масив виписок з файлу: по одній на картку.
async function readStatements(file) {
  const bytes = await file.arrayBuffer();
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] === 0x25 && head[1] === 0x50) throw new Error('Це PDF. Потрібен файл CSV або XLSX.');
  if (head[0] === 0xd0 && head[1] === 0xcf) throw new Error('Це старий формат XLS. Потрібен файл CSV або XLSX.');
  let text;
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const rows = await xlsxRows(bytes);
    const privat = parsePrivat(rows);
    if (privat) return privat;
    text = rows.map(r => r.join(';')).join('\n');
  } else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder('windows-1251').decode(bytes); }
  }
  const statement = parseRaiffeisen(text);
  return statement ? [statement] : [];
}

function showStatements(statements) {
  $('bankTitle').textContent = 'Виписка';
  bankStatus('');
  if (!$('bankDialog').open) $('bankDialog').showModal();
  const found = statements.filter(s => s.operations.length);
  if (!found.length) {
    $('bankBody').replaceChildren(element('p', '',
      'У файлі не знайдено операцій. Потрібна виписка з Приват24 (XLSX) або з MyRaif (CSV).'));
    return;
  }
  if (found.length === 1) return showStatement(found[0]);
  $('bankBody').replaceChildren(element('p', '', 'У файлі кілька карток. Імпортуйте їх по черзі.'), ...found.map(s => {
    const button = element('button', 'secondary', `*${s.card} · ${s.currency} · операцій: ${s.operations.length}`);
    button.type = 'button';
    button.onclick = () => showStatement(s);
    return button;
  }));
}

function showStatement(statement) {
  const { bank: source, key, card, currency: code, operations } = statement;
  $('bankTitle').textContent = BANK_NAMES[source] + (card ? ' *' + card : '');
  const dates = operations.map(o => localDate(o.time)).sort();
  const select = element('select');
  select.required = true;
  select.append(new Option('— виберіть гаманець —', ''), ...walletOptgroups().map(group => {
    for (const option of [...group.children]) if (wallet(option.value).currency !== code) option.remove();
    return group;
  }).filter(group => group.children.length));
  const saved = data.bank?.[source]?.[key];
  if (wallet(saved?.wallet)) select.value = saved.wallet;
  const since = element('input');
  since.type = 'date';
  since.required = true;
  since.value = saved?.since || dates[0];
  bankForm(() => {
    const walletId = select.value;
    if (!wallet(walletId)) return bankStatus('Виберіть гаманець.');
    const choices = { ...data.bank?.[source], [key]: { wallet: walletId, since: since.value } };
    if (!save({ ...data, bank: { ...data.bank, [source]: choices } })) return;
    renderBankCard();
    bankStatus('');
    const items = operations.filter(o => localDate(o.time) >= since.value)
      .map(item => ({ walletId, currency: code, item }));
    showReview(monoCandidates(items, data), {}, message => showBalanceCheck(statement, walletId, message));
  }, element('p', '', `У файлі операцій: ${operations.length}, з ${shortDate(dates[0])} по ${shortDate(dates[dates.length - 1])}. Валюта: ${code}.`),
    labelled('Гаманець цієї картки', select), labelled('Брати операції з дати', since), element('button', '', 'Далі'));
  if (!select.options[1]) bankStatus(`Немає гаманця у валюті ${code}. Спочатку створіть його в налаштуваннях.`);
}

// Порівнюємо залишок з банком і за бажанням виправляємо початковий залишок гаманця.
function showBalanceCheck(statement, walletId, message) {
  const w = wallet(walletId);
  const last = localDate(statement.operations[0].time);
  const mine = balances({ wallets: data.wallets, ops: data.ops.filter(o => o.date <= last) }).get(walletId);
  const bank = statement.endBalance;
  const parts = [element('p', '', message)];
  if (bank !== null) {
    parts.push(element('p', '', `Залишок у виписці: ${money(bank, w.currency)}. У застосунку на ${shortDate(last)}: ${money(mine, w.currency)}.`));
    if (bank !== mine) {
      const fix = element('button', 'secondary', 'Вирівняти з банком');
      fix.type = 'button';
      fix.onclick = () => {
        if (!confirm(`Змінити початковий залишок гаманця «${w.name}» на ${money(w.initial + bank - mine, w.currency)}? Операції не зміняться.`)) return;
        if (save({ ...data, wallets: data.wallets.map(x => x.id === walletId ? { ...x, initial: x.initial + bank - mine } : x) }))
          showBalanceCheck(statement, walletId, 'Залишок вирівняно.');
      };
      parts.push(element('p', '', `Різниця: ${money(bank - mine, w.currency)}.`), fix);
    } else parts.push(element('p', '', 'Залишки збігаються ✓'));
  }
  const done = element('button', '', 'Готово');
  done.type = 'button';
  done.onclick = () => $('bankDialog').close();
  $('bankBody').replaceChildren(...parts, done);
}

$('statementFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try { showStatements(await readStatements(file)); }
  catch (err) { showAlert(err.message.startsWith('Це ') ? err.message : 'Не вдалося прочитати файл.'); }
};
$('statementBtn').onclick = () => $('statementFile').click();

$('monoForm').onsubmit = async e => {
  e.preventDefault();
  const f = e.target.elements;
  const token = f.token.value.trim();
  if (token.length < 20 || /\s/.test(token)) return showAlert('Схоже, це не токен. Скопіюйте його повністю.');
  if (f.password.value.length < 6) return showAlert('Пароль має бути не коротшим за 6 символів.');
  if (f.password.value !== f.repeat.value) return showAlert('Паролі не збігаються.');
  try { localStorage.setItem(MONO_KEY, JSON.stringify(await encryptToken(token, f.password.value))); }
  catch { return showAlert('Не вдалося зашифрувати й зберегти токен.'); }
  monoToken = token;
  e.target.reset();
  showAlert('');
  renderBankCard();
  toast('Токен зашифровано і збережено');
};
$('monoRemove').onclick = () => {
  if (!confirm('Видалити токен monobank з цього телефона? Записані операції залишаться.')) return;
  localStorage.removeItem(MONO_KEY);
  localStorage.removeItem(MONO_ACCOUNTS_KEY);
  monoToken = '';
  renderBankCard();
};
$('monoOpen').onclick = $('bankBtn').onclick = openBank;
$('statementOpen').onclick = () => $('statementFile').click();
$('bankClose').onclick = () => $('bankDialog').close();
$('bankDialog').onclose = () => { monoRun++; };
renderBankCard();
