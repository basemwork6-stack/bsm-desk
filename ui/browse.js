'use strict';
// The files of the other computer, in a session where that is allowed.
const places = { list: [], path: '', up: '', shown: [], asked: 0 };
const dateText = (t) => (t ? new Date(t * 1000).toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}
const sayThere = (t) => { $('fsnote').textContent = t; };

function browse(on) {
  $('files2').hidden = !on;
  if (on && !places.shown.length) go('');
  if (!on && info.mode === 'control') area.focus();
}
function go(path) {
  places.asked++;
  places.part = [];
  sayThere('جارٍ الفتح…');
  peer.send({ k: 'ls', n: places.asked, p: path });
}
function marked() { return [...$('fslist').querySelectorAll('input:checked')].map((c) => places.shown[c.value]); }
function mark() {
  const list = marked();
  $('fsget').disabled = !list.length;
  $('fsget').textContent = list.length ? `تنزيل المحدد: ${list.length} (\u2066${sizeText(list.reduce((n, f) => n + f.s, 0))}\u2069)` : 'تنزيل المحدد';
}
function take(files) {
  peer.send({ k: 'get', p: files.map((f) => f.p) });
  sayThere(files.length === 1 ? `طُلب «${files[0].n}». يُحفظ في التنزيلات، مجلد BSM Desk` : `طُلب ${files.length} ملفات. تُحفظ في التنزيلات، مجلد BSM Desk`);
  for (const c of $('fslist').querySelectorAll('input:checked')) c.checked = false;
  mark();
}
function drawFolder() {
  $('fspath').textContent = places.path || 'الجهاز الآخر';
  $('fsup').disabled = !places.path;
  $('fsput').disabled = !places.path;
  $('fslist').replaceChildren(...places.shown.map((f, i) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'grow fsname';
    name.dir = 'auto';
    name.textContent = name.title = f.n;
    if (f.d) {
      const b = document.createElement('button');
      b.append(icon('folder'), name);
      b.addEventListener('click', () => go(f.p));
      li.append(b);
      return li;
    }
    const label = document.createElement('label');
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.value = i;
    c.addEventListener('change', mark);
    const size = document.createElement('span');
    size.className = 'mute num';
    size.textContent = sizeText(f.s);
    const time = document.createElement('span');
    time.className = 'mute num fstime';
    time.textContent = dateText(f.t);
    label.append(c, icon('file'), name, time, size);
    label.addEventListener('dblclick', (e) => { e.preventDefault(); take([f]); });
    li.append(label);
    return li;
  }));
  $('fslist').scrollTop = 0;
  sayThere(places.shown.length ? (places.cut ? 'في المجلد ملفات كثيرة، ويظهر جزء منها فقط' : '') : 'المجلد فارغ');
  mark();
}
function onFiles(m) {
  if (m.k === 'get-no') { sayThere(`تعذّر أخذ «${m.name}»`); return; }
  if (m.n !== places.asked) return;
  if (m.no) { sayThere('تعذّر فتح هذا المجلد. قد لا يسمح ويندوز هناك بذلك'); return; }
  if (Array.isArray(m.list)) places.part.push(...m.list);
  if (m.more) return;
  Object.assign(places, { shown: places.part, path: m.path, up: m.up, cut: m.cut });
  drawFolder();
}
$('fsup').addEventListener('click', () => go(places.up));
$('fsagain').addEventListener('click', () => go(places.path));
$('fsget').addEventListener('click', () => take(marked()));
$('fsput').addEventListener('click', () => $('fspick').click());
$('fsclose').addEventListener('click', () => browse(false));
function putThere(files) { peer.sendFiles(files, false, places.path); sayThere(`يجري الإرسال إلى ${places.path}`); }
$('fspick').addEventListener('change', () => { if ($('fspick').files.length) putThere([...$('fspick').files]); $('fspick').value = ''; });
$('browse').addEventListener('click', () => browse($('files2').hidden));
