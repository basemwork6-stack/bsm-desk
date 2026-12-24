'use strict';
const $ = (id) => document.getElementById(id);
const pretty = (id) => String(id).replace(/(\d{3})(?=\d)/g, '$1 ');
const digits = (t) => t.replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x660).replace(/\D/g, '').slice(0, 9);
let st;

function tab(name) {
  for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', b.dataset.tab === name);
  $('home').hidden = name !== 'home';
  $('prefs').hidden = name !== 'prefs';
}

async function connect(id, mode) { $('dialerr').textContent = await desk.call('main:connect', id, mode); }

function render(s) {
  const first = !st;
  st = s;
  $('myid').textContent = pretty(s.id);
  $('status').textContent = s.online ? 'متصل بالإنترنت' : s.configured ? 'لا يوجد إنترنت، الشبكة المحلية فقط' : 'جاهز على الشبكة المحلية';
  $('status').classList.toggle('on', s.online || !s.configured);
  $('recentbox').hidden = !s.recents.length;
  $('recents').replaceChildren(...s.recents.map((r) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'grow';
    name.textContent = r.name || 'جهاز';
    const num = document.createElement('span');
    num.className = 'num mute';
    num.textContent = pretty(r.id);
    const go = document.createElement('button');
    go.textContent = 'اتصال';
    go.addEventListener('click', () => connect(r.id, 'control'));
    const del = document.createElement('button');
    del.className = 'link';
    del.textContent = 'إزالة';
    del.addEventListener('click', () => desk.call('main:forget', r.id));
    li.append(name, num, go, del);
    return li;
  }));
  $('pwstate').textContent = s.hasPassword ? 'كلمة المرور مفعّلة.' : 'لا توجد كلمة مرور، وكل اتصال يحتاج إلى موافقتك.';
  $('pwclear').hidden = !s.hasPassword;
  $('askpw').checked = s.askWithPassword;
  for (const c of document.querySelectorAll('[data-perm]')) c.checked = s.perms[c.dataset.perm];
  $('autostart').checked = s.autostart;
  $('version').textContent = `v${s.version}`;
  if (first) { $('server').value = s.server; $('name').value = s.name; }
}

for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => tab(b.dataset.tab));
$('copy').addEventListener('click', async () => {
  await desk.call('main:copy', st.id);
  $('copy').textContent = 'تم النسخ';
  setTimeout(() => { $('copy').textContent = 'نسخ الرقم'; }, 1500);
});
$('peer').addEventListener('input', () => { $('peer').value = pretty(digits($('peer').value)); $('dialerr').textContent = ''; });
$('dial').addEventListener('submit', (e) => { e.preventDefault(); connect(digits($('peer').value), e.submitter?.dataset.mode || 'control'); });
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
desk.on('state', render);
desk.call('main:state').then(render);
for (const t of ['dragover', 'drop']) window.addEventListener(t, (e) => e.preventDefault());
