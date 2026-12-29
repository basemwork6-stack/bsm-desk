'use strict';
const $ = (id) => document.getElementById(id);
const pretty = (id) => String(id).replace(/(\d{3})(?=\d)/g, '$1 ');
const digits = (t) => t.replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x660).replace(/\D/g, '').slice(0, 9);
let st;
let editing = false;

let mode = 'control';
const HINTS = {
  control: 'ترى شاشة الجهاز الآخر وتتحكم به.',
  files: 'ترسل الملفات وتستقبلها من دون عرض الشاشة.',
  video: 'مكالمة بالصوت والصورة من دون عرض الشاشة.',
  commands: 'تكتب أوامر ويندوز وتُنفّذ على الجهاز الآخر بعد موافقة صاحبه.',
};

const PAGES = { prefs: 'الإعدادات', history: 'سجل الجلسات', book: 'دفتر العناوين' };
let page = 'home';
function tab(name) {
  page = name;
  for (const p of ['home', ...Object.keys(PAGES)]) $(p).hidden = p !== name;
  if (PAGES[name]) { $('pagewin').hidden = false; $('pagewin').dataset.page = name; $('pagetab').textContent = PAGES[name]; }
  showWin(null);
}

// ---- open devices, one tab each ----
const wins = new Map();
let current = null;
function showWin(id) {
  current = wins.has(id) ? id : null;
  document.body.classList.toggle('session', current !== null);
  $('frames').hidden = wins.size === 0;
  $('hometab').setAttribute('aria-selected', current === null && page === 'home');
  $('pagetab').setAttribute('aria-selected', current === null && page !== 'home');
  for (const [key, w] of wins) {
    const on = key === current;
    w.frame.classList.toggle('on', on);
    w.frame.inert = !on;
    w.button.setAttribute('aria-selected', on);
    if (on) { w.button.classList.remove('news'); w.button.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  if (current !== null) wins.get(current).frame.contentWindow.focus();
  else window.focus();
}
desk.on('tab-open', ({ id, url, title }) => {
  const box = document.createElement('div');
  box.className = 'win';
  const button = document.createElement('button');
  button.setAttribute('role', 'tab');
  button.dir = 'auto';
  button.textContent = button.title = title;
  button.addEventListener('click', () => showWin(id));
  box.append(button, iconButton('x', 'إنهاء الجلسة', () => desk.call('tab:close', id)));
  const frame = document.createElement('iframe');
  frame.allow = 'camera; microphone; fullscreen; keyboard-lock';
  frame.title = title;
  frame.src = url;
  wins.set(id, { box, button, frame });
  $('newtab').before(box);
  $('frames').append(frame);
  frame.addEventListener('load', () => { if (current === id) frame.contentWindow.focus(); });
  showWin(id);
});
desk.on('tab-show', showWin);
desk.on('tab-title', ({ id, title }) => { const w = wins.get(id); if (w) w.button.textContent = w.button.title = w.frame.title = title; });
desk.on('tab-mark', (id) => { if (id !== current) wins.get(id)?.button.classList.add('news'); });
desk.on('tab-close', (id) => {
  const w = wins.get(id);
  if (!w) return;
  const keys = [...wins.keys()];
  const next = keys[keys.indexOf(id) + 1] ?? keys[keys.indexOf(id) - 1] ?? null;
  wins.delete(id);
  w.box.remove();
  w.frame.remove();
  showWin(current === id ? next : current);
});
$('hometab').addEventListener('click', () => tab('home'));
$('pagetab').addEventListener('click', () => tab($('pagewin').dataset.page));
$('pageclose').addEventListener('click', () => { $('pagewin').hidden = true; if (page !== 'home') { const at = current; tab('home'); showWin(at); } });
$('newtab').addEventListener('click', () => { tab('home'); $('peer').focus(); $('peer').select(); });
const mainMenu = (on) => { $('mainpop').hidden = !on; $('mainmenu').setAttribute('aria-expanded', on); };
$('mainmenu').addEventListener('click', () => mainMenu($('mainpop').hidden));
$('mainpop').addEventListener('click', () => mainMenu(false));
window.addEventListener('pointerdown', (e) => { if (!e.target.closest('.menu')) mainMenu(false); });
window.addEventListener('blur', () => mainMenu(false));
$('menuguests').addEventListener('click', () => { tab('home'); document.querySelector('[data-low=guests]').click(); $('guests').scrollIntoView({ block: 'nearest' }); });
$('menufolder').addEventListener('click', () => desk.call('main:folder'));
$('menumail').addEventListener('click', () => desk.call('main:mail'));

// ---- history and address book ----
const MODES = { control: 'تحكم', files: 'ملفات', video: 'مكالمة فيديو', voice: 'مكالمة صوتية', commands: 'أوامر' };
const lasted = (s) => (s < 60 ? `${s} ث` : s < 3600 ? `${Math.floor(s / 60)} د` : `${Math.floor(s / 3600)} س ${Math.floor((s % 3600) / 60)} د`);
async function openFrom(id, how) { tab('home'); setPeer(id); await connect(id, how); }
function record(iconName, cls, title, id, below, ...acts) {
  const li = document.createElement('li');
  const i = icon(iconName);
  i.classList.add(cls);
  const what = document.createElement('div');
  what.className = 'what';
  const a = document.createElement('span');
  a.dir = 'auto';
  a.textContent = title;
  const b = document.createElement('span');
  b.className = 'mute';
  const n = document.createElement('bdi');
  n.className = 'num';
  n.textContent = pretty(id);
  b.append(n, below ? `، ${below}` : '');
  what.append(a, b);
  li.append(i, what, ...acts);
  return li;
}
function renderRecords(s) {
  const visits = s.history || [];
  const book = s.book || [];
  $('nohistory').hidden = visits.length > 0;
  $('clearhistory').hidden = !visits.length;
  $('visits').replaceChildren(...visits.map((v) => {
    const when = new Date(v.start * 1000).toLocaleString('ar-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
    return record(v.in ? 'in' : 'out', v.in ? 'in' : 'out', v.name === v.id ? 'جهاز' : v.name, v.id, `${v.in ? 'اتصل بك' : 'اتصلت به'}، ${MODES[v.mode] || ''}، ${when}${v.secs ? `، ${lasted(v.secs)}` : ''}`,
      iconButton('screen', 'اتصال', () => openFrom(v.id, 'control')));
  }));
  $('nobook').hidden = book.length > 0;
  $('contacts').replaceChildren(...book.map((c) => record('screen', 'out', c.name || 'جهاز', c.id, c.note,
    iconButton('screen', 'اتصال وتحكم', () => openFrom(c.id, 'control')),
    iconButton('file', 'ملفات', () => openFrom(c.id, 'files')),
    iconButton('pen', 'تعديل', () => { $('bookid').value = pretty(c.id); $('bookname').value = c.name; $('booknote').value = c.note || ''; $('bookname').focus(); }),
    iconButton('x', 'إزالة', () => desk.call('main:unbook', c.id)))));
}
$('clearhistory').addEventListener('click', () => desk.call('main:clear-history'));
$('bookid').addEventListener('input', () => { $('bookid').value = pretty(digits($('bookid').value)); });
$('bookform').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('bookerr').textContent = await desk.call('main:book', { id: digits($('bookid').value), name: $('bookname').value, note: $('booknote').value });
  if (!$('bookerr').textContent) $('bookform').reset();
});

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function iconButton(name, label, run) {
  const b = document.createElement('button');
  b.className = 'ico';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(icon(name));
  b.addEventListener('click', run);
  return b;
}

function setMode(m) {
  mode = m;
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-checked', b.dataset.mode === m);
  $('modehint').textContent = HINTS[m];
  $('voicerow').hidden = m !== 'video';
}

async function connect(id, how) {
  $('dialerr').textContent = await desk.call('main:connect', id, how);
  if (!$('dialerr').textContent) setMode('control'); // the next connection starts from the usual kind again
}

function tile(r) {
  const li = document.createElement('li');
  const go = document.createElement('button');
  go.className = 'open';
  go.title = 'اتصال وتحكم';
  const text = document.createElement('span');
  const num = document.createElement('span');
  num.className = 'num';
  num.textContent = pretty(r.id);
  const name = document.createElement('span');
  name.className = 'mute';
  name.dir = 'auto';
  name.textContent = (st.book || []).find((c) => c.id === r.id)?.name || r.label || r.name || 'جهاز';
  text.append(num, name);
  go.append(icon('screen'), text);
  go.addEventListener('click', () => connect(r.id, 'control'));
  const acts = document.createElement('div');
  acts.append(
    iconButton('pen', 'تعديل الاسم', () => rename(r, li)),
    iconButton('file', 'ملفات', () => connect(r.id, 'files')),
    iconButton('camera', 'مكالمة فيديو', () => connect(r.id, 'video')),
    iconButton('x', 'إزالة من القائمة', () => desk.call('main:forget', r.id)),
  );
  li.append(go, acts);
  return li;
}

// The name is edited in place; an empty one brings back the device's own name
function rename(r, li) {
  const form = document.createElement('form');
  const input = document.createElement('input');
  input.maxLength = 60;
  input.value = r.label || r.name;
  input.setAttribute('aria-label', 'اسم الجهاز');
  const ok = document.createElement('button');
  ok.className = 'primary';
  ok.textContent = 'حفظ';
  form.append(input, ok);
  form.addEventListener('submit', (e) => { e.preventDefault(); editing = false; desk.call('main:rename', r.id, input.value); });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { editing = false; render(st); } });
  editing = true;
  li.replaceChildren(form);
  input.select();
}

// ---- what visitors may do ----
const permBoxes = [...document.querySelectorAll('[data-perm]')];
let open = false; // the lock against changes by accident
let manual = false;
function renderPerms() {
  for (const c of permBoxes) c.checked = st.perms[c.dataset.perm];
  const on = permBoxes.filter((c) => c.checked).length;
  const preset = manual ? 'manual' : on === permBoxes.length ? 'full' : on === 0 ? 'view' : 'manual';
  for (const b of document.querySelectorAll('[data-preset]')) { b.setAttribute('aria-checked', b.dataset.preset === preset); b.disabled = !open; }
  for (const c of permBoxes) c.disabled = !open;
  $('unlock').setAttribute('aria-pressed', open);
  $('unlock').lastElementChild.textContent = open ? 'قفل التعديل' : 'فتح القفل للتعديل';
  $('permhint').textContent = {
    full: 'يشمل تنفيذ الأوامر وإعادة التشغيل. من يدخل بكلمة المرور يستطيع ذلك من دون سؤالك.',
    view: 'يرى الزائر شاشتك فقط، ولا يستطيع تغيير شيء.',
    manual: 'هذه الأذونات تُطبّق على من يدخل بكلمة المرور، ويمكنك تغييرها عند كل طلب تراه.',
  }[preset];
}
function setPerms(p) { st.perms = p; renderPerms(); desk.call('main:set', { perms: p }); }
for (const b of document.querySelectorAll('[data-preset]')) {
  b.addEventListener('click', () => {
    manual = b.dataset.preset === 'manual';
    if (manual) renderPerms();
    else setPerms(Object.fromEntries(permBoxes.map((c) => [c.dataset.perm, b.dataset.preset === 'full'])));
  });
}
for (const c of permBoxes) c.addEventListener('change', () => { manual = false; setPerms(Object.fromEntries(permBoxes.map((x) => [x.dataset.perm, x.checked]))); });
$('unlock').addEventListener('click', () => { open = !open; renderPerms(); });
$('newonce').addEventListener('click', () => desk.call('main:once'));
$('copyonce').addEventListener('click', async () => {
  await desk.call('main:copy', st.once);
  $('copyonce').textContent = 'تم النسخ';
  setTimeout(() => { $('copyonce').textContent = 'نسخ'; }, 1500);
});

const sessionsText = (n) => n === 0 ? 'بلا حد' : n === 1 ? 'جلسة واحدة' : n === 2 ? 'جلستان' : n <= 10 ? `${n} جلسات` : `${n} جلسة`;

function renderLicense(l) {
  $('licform').hidden = $('issuecard').hidden = true;
  if (l.off) return;
  $('licstate').textContent = l.max === 0 ? 'هذه نسخة بلا حد لعدد الجلسات.' : `المسموح في الوقت نفسه: ${sessionsText(l.max)}.`;
  $('licform').hidden = l.owner;
  $('issuecard').hidden = !l.owner;
  $('issued').replaceChildren(...(l.issued || []).map((x) => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'grow';
    text.textContent = `${x.name || 'عميل'}، ${sessionsText(x.sessions)}، ${x.date}، `;
    const num = document.createElement('bdi');
    num.className = 'num';
    num.textContent = pretty(x.id);
    text.append(num);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.textContent = 'نسخ الرمز';
    copy.addEventListener('click', () => { desk.call('main:copy', x.code); copy.textContent = 'تم النسخ'; });
    li.append(text, copy);
    return li;
  }));
}

// ---- the "BSM Desk" printer ----
let adding = false;
function renderPrinter() {
  const there = !!st.system.printer;
  $('printtext').textContent = adding ? 'وافق على نافذة ويندوز ثم انتظر. قد يستغرق التثبيت دقيقة أو أكثر.'
    : there ? 'مثبتة. اخترها من قائمة الطابعات في أي برنامج أثناء الاتصال، فتُطبع الورقة عند الجهاز الآخر.'
      : 'ثبّتها لتظهر في قائمة الطابعات. ما تطبعه عليها أثناء الاتصال يُطبع عند الجهاز الآخر. سيطلب ويندوز موافقتك.';
  $('printerstate').textContent = adding ? 'جارٍ التثبيت…' : there ? 'الطابعة مثبتة' : '';
  for (const id of ['printer', 'addprinter']) {
    $(id).textContent = adding ? 'جارٍ التثبيت…' : there ? 'إعادة التثبيت' : 'تثبيت الطابعة';
    $(id).disabled = adding;
  }
}
desk.on('printer', ({ busy, problem }) => {
  adding = busy;
  $('printerr').textContent = $('printererr').textContent = problem;
  renderPrinter();
});
desk.on('printer-show', () => {
  showWin(null);
  tab('home');
  $('printbox').scrollIntoView({ block: 'center' });
  $('addprinter').focus();
});

// Why devices on other networks can't reach this one, and what to do about it
const WHY = {
  internet: 'لا يوجد إنترنت على هذا الجهاز الآن. يعود الاتصال وحده عندما يعود الإنترنت.',
  clock: 'تاريخ هذا الجهاز أو ساعته غير صحيح، فيرفض الاتصال الآمن. اضبط الوقت تلقائيًا من إعدادات الجهاز.',
  filter: 'برنامج حماية أو الشبكة نفسها يعترض الاتصال الآمن بخادم الأرقام. اسمح لبرنامج BSM Desk في برنامج الحماية، أو جرّب شبكة أخرى مثل نقطة اتصال الجوال.',
  proxy: 'تطلب هذه الشبكة اسم مستخدم وكلمة مرور للخروج إلى الإنترنت (بروكسي)، ولا يدعم البرنامج ذلك. جرّب شبكة أخرى مثل نقطة اتصال الجوال.',
  server: 'وصل الجهاز إلى خادم الأرقام لكنه لم يقبل الاتصال الآن. سيحاول البرنامج من جديد وحده.',
  blocked: 'الإنترنت يعمل، لكن هذه الشبكة أو جدار الحماية يمنع الوصول إلى خادم الأرقام. جرّب شبكة أخرى مثل نقطة اتصال الجوال، أو شغّل VPN على هذا الجهاز.',
};

function render(s) {
  const first = !st;
  st = s;
  $('myid').textContent = pretty(s.id);
  $('status').textContent = s.online ? 'متصل بالإنترنت' : s.configured ? 'غير متصل بخادم الأرقام، الشبكة المحلية فقط' : 'جاهز على الشبكة المحلية';
  const good = s.online || !s.configured;
  $('status').classList.toggle('on', good);
  $('ready').textContent = good ? 'جاهز' : 'الشبكة المحلية فقط';
  $('ready').parentElement.classList.toggle('on', good);
  $('noserver').hidden = good || !s.why;
  $('whytext').textContent = WHY[s.why] || '';
  $('norecent').hidden = s.recents.length > 0;
  if (!editing) $('recents').replaceChildren(...s.recents.map(tile));
  $('myname').textContent = s.name;
  $('installbox').hidden = !s.system.windows || s.system.installed;
  $('printbox').hidden = !s.system.windows;
  $('syscard').hidden = !s.system.windows;
  renderPrinter();
  $('adminstate').textContent = s.system.admin ? 'يعمل الآن كمسؤول' : '';
  $('admin').disabled = !!s.system.admin;
  const view = ['grid', 'list', 'strip'].includes(s.view) ? s.view : 'grid';
  $('recentbox').className = s.recents.length ? view : 'empty';
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-checked', b.dataset.view === view);
  $('pwshort').textContent = s.hasPassword ? 'الدخول بكلمة مرور مفعّل.' : 'الدخول بكلمة مرور غير مفعّل.';
  $('gopw').textContent = s.hasPassword ? 'تغييرها' : 'تعيين كلمة مرور';
  $('pwstate').textContent = s.hasPassword ? 'كلمة المرور مفعّلة.' : 'لا توجد كلمة مرور، وكل اتصال يحتاج إلى موافقتك.';
  $('pwclear').hidden = !s.hasPassword;
  $('once').textContent = s.once;
  renderPerms();
  $('autostart').checked = s.autostart;
  $('keepawake').checked = s.keepAwake;
  renderLicense(s.license);
  renderRecords(s);
  window.onState?.(s); // phone.js
  $('version').textContent = `v${s.version}${s.system.build ? `.${s.system.build}` : ''}`;
  if (first) { $('server').value = s.server; $('name').value = s.name; }
}

for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => tab(b.dataset.tab));
for (const b of document.querySelectorAll('[data-mode]')) b.addEventListener('click', () => { setMode(b.dataset.mode); $('peer').focus(); });
for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => desk.call('main:set', { view: b.dataset.view }));
for (const b of document.querySelectorAll('[data-low]')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('[data-low]')) x.setAttribute('aria-selected', x === b);
    $('recentbox').hidden = $('styles').hidden = b.dataset.low !== 'recent';
    $('guests').hidden = b.dataset.low !== 'guests';
    open = false;
    renderPerms();
    fold(false);
  });
}
function fold(closed) {
  $('lowbody').hidden = closed;
  $('fold').setAttribute('aria-expanded', !closed);
  $('fold').title = closed ? 'توسيع القائمة' : 'طي القائمة';
  $('fold').setAttribute('aria-label', $('fold').title);
}
$('fold').addEventListener('click', () => fold(!$('lowbody').hidden));
// The list runs from right to left, so "next" scrolls towards the left
$('prev').addEventListener('click', () => $('recents').scrollBy({ left: 260, behavior: 'smooth' }));
$('next').addEventListener('click', () => $('recents').scrollBy({ left: -260, behavior: 'smooth' }));
$('gopw').addEventListener('click', () => { tab('prefs'); $('pw').focus(); });
$('goname').addEventListener('click', () => { tab('prefs'); $('name').select(); });
$('install').addEventListener('click', async () => {
  $('install').disabled = true;
  $('installtext').textContent = 'جارٍ التثبيت…';
  $('installtext').textContent = await desk.call('main:install') || 'تم التثبيت. يُفتح البرنامج المثبّت الآن.';
  $('install').disabled = false;
});
for (const id of ['printer', 'addprinter']) $(id).addEventListener('click', () => desk.call('main:printer'));
$('retry').addEventListener('click', () => { $('whytext').textContent = 'جارٍ الاتصال بخادم الأرقام…'; desk.call('main:retry'); });
$('admin').addEventListener('click', () => desk.call('main:admin'));
window.addEventListener('focus', () => desk.call('main:state').then(render));
$('folder').addEventListener('click', () => desk.call('main:folder'));
$('copy').addEventListener('click', async () => {
  await desk.call('main:copy', st.id);
  $('copy').replaceChildren(icon('check'));
  setTimeout(() => $('copy').replaceChildren(icon('copy')), 1500);
});
const setPeer = (t) => { $('peer').value = pretty(digits(t)); $('dialerr').textContent = ''; };
$('peer').addEventListener('input', () => setPeer($('peer').value));
$('paste').addEventListener('click', async () => {
  const t = await desk.call('main:paste');
  if (digits(t).length === 9) setPeer(t); else $('dialerr').textContent = 'لا يوجد رقم جهاز في النص المنسوخ';
});
$('dial').addEventListener('submit', (e) => { e.preventDefault(); connect(digits($('peer').value), mode === 'video' && $('voiceonly').checked ? 'voice' : mode); });
$('serverform').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('servererr').textContent = await desk.call('main:server', $('server').value);
});
$('pwform').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('pw').value) return;
  $('pwerr').textContent = await desk.call('main:password', $('pw').value);
  if (!$('pwerr').textContent) $('pw').value = '';
});
$('logs').addEventListener('click', () => desk.call('main:logs'));
$('pwclear').addEventListener('click', () => desk.call('main:password', ''));
$('autostart').addEventListener('change', () => desk.call('main:set', { autostart: $('autostart').checked }));
$('keepawake').addEventListener('change', () => desk.call('main:set', { keepAwake: $('keepawake').checked }));
$('sendmail').addEventListener('click', () => desk.call('main:mail'));
$('copymail').addEventListener('click', async () => {
  await desk.call('main:copy', $('mail').textContent);
  $('copymail').textContent = 'تم النسخ';
  setTimeout(() => { $('copymail').textContent = 'نسخ البريد'; }, 1500);
});
$('licform').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('licerr').textContent = await desk.call('main:license', $('liccode').value);
  if (!$('licerr').textContent) $('liccode').value = '';
});
$('custopen').addEventListener('change', () => { $('custcount').disabled = $('custopen').checked; });
$('custid').addEventListener('input', () => { $('custid').value = pretty(digits($('custid').value)); });
$('issueform').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('issuedone').textContent = '';
  const r = await desk.call('main:issue', $('custname').value, digits($('custid').value), $('custopen').checked ? 0 : Number($('custcount').value) || -1);
  $('issueerr').textContent = r.problem;
  if (r.problem) return;
  await desk.call('main:copy', r.code);
  $('issuedone').textContent = 'تم النسخ. أرسل الرمز إلى العميل.';
  $('custname').value = $('custid').value = '';
});
$('name').addEventListener('change', () => desk.call('main:set', { name: $('name').value }));
setMode('control');
desk.on('state', render);
desk.call('main:state').then(render);
for (const t of ['dragover', 'drop']) window.addEventListener(t, (e) => e.preventDefault());
