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

function tab(name) {
  for (const b of document.querySelectorAll('[data-tab]')) b.hidden = b.dataset.tab === name;
  $('home').hidden = name !== 'home';
  $('prefs').hidden = name !== 'prefs';
}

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
  name.textContent = r.label || r.name || 'جهاز';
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

function render(s) {
  const first = !st;
  st = s;
  $('myid').textContent = pretty(s.id);
  $('status').textContent = s.online ? 'متصل بالإنترنت' : s.configured ? 'لا يوجد إنترنت، الشبكة المحلية فقط' : 'جاهز على الشبكة المحلية';
  const good = s.online || !s.configured;
  $('status').classList.toggle('on', good);
  $('ready').textContent = good ? 'جاهز' : 'الشبكة المحلية فقط';
  $('ready').parentElement.classList.toggle('on', good);
  $('norecent').hidden = s.recents.length > 0;
  if (!editing) $('recents').replaceChildren(...s.recents.map(tile));
  $('myname').textContent = s.name;
  $('installbox').hidden = !s.system.windows || s.system.installed;
  $('printbox').hidden = !s.system.windows || s.system.printer;
  $('syscard').hidden = !s.system.windows;
  $('printerstate').textContent = s.system.printer ? 'الطابعة مضافة' : '';
  $('adminstate').textContent = s.system.admin ? 'يعمل الآن كمسؤول' : '';
  $('admin').disabled = !!s.system.admin;
  const view = ['grid', 'list', 'strip'].includes(s.view) ? s.view : 'grid';
  $('recentbox').className = s.recents.length ? view : 'empty';
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-checked', b.dataset.view === view);
  $('pwshort').textContent = s.hasPassword ? 'الدخول بكلمة مرور مفعّل.' : 'الدخول بكلمة مرور غير مفعّل.';
  $('gopw').textContent = s.hasPassword ? 'تغييرها' : 'تعيين كلمة مرور';
  $('pwstate').textContent = s.hasPassword ? 'كلمة المرور مفعّلة.' : 'لا توجد كلمة مرور، وكل اتصال يحتاج إلى موافقتك.';
  $('pwclear').hidden = !s.hasPassword;
  $('askpw').checked = s.askWithPassword;
  for (const c of document.querySelectorAll('[data-perm]')) c.checked = s.perms[c.dataset.perm];
  $('autostart').checked = s.autostart;
  $('version').textContent = `v${s.version}`;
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
$('askpw').addEventListener('change', () => desk.call('main:set', { askWithPassword: $('askpw').checked }));
$('autostart').addEventListener('change', () => desk.call('main:set', { autostart: $('autostart').checked }));
$('name').addEventListener('change', () => desk.call('main:set', { name: $('name').value }));
for (const c of document.querySelectorAll('[data-perm]')) {
  c.addEventListener('change', () => desk.call('main:set', { perms: Object.fromEntries([...document.querySelectorAll('[data-perm]')].map((x) => [x.dataset.perm, x.checked])) }));
}
setMode('control');
desk.on('state', render);
desk.call('main:state').then(render);
for (const t of ['dragover', 'drop']) window.addEventListener(t, (e) => e.preventDefault());
