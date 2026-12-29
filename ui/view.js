'use strict';
let peer;
let info;
let perms = { control: false };
let ended = false;
let older = '';
window.addEventListener('focus', () => desk.call('session:focus'));
let wakeUntil = 0;
let takesPw = false; // the other side takes a password while it shows the request (2.10)
let redial = null; // a password for an older one, which needs a new connection
let clicked = false;
let told = false;
let lost;
const note = (t) => desk.call('session:log', t);
let mode = 'dial';
let drawing = false;
let scr = null; // the connection of a further screen
let screens = { n: 1, list: [] };
const video = $('video');
const area = $('screen');
let toPhone = false; // the other device is a phone: touched, and without keys and windows

function overlay(title, detail = '', { pw = false, go = '' } = {}) {
  $('over').hidden = false;
  $('title').textContent = title;
  $('detail').textContent = detail;
  $('pw').hidden = !pw;
  $('go').hidden = !go;
  $('go').textContent = go;
  if (pw) $('pw').focus();
}

// A phone's owner answers Android's own question before the screen is seen
function phoneState(m) {
  toPhone = m.phone === true;
  document.body.classList.toggle('to-phone', toPhone);
  $('phonebar').hidden = !toPhone;
  $('phonewait').hidden = !toPhone || m.sharing === 'on' || info.mode !== 'control';
  $('phonewaittext').textContent = m.sharing === 'no' ? 'شاشة الجوال الآخر غير معروضة الآن.' : 'بانتظار أن يسمح صاحب الجوال الآخر بعرض شاشته. يظهر له الآن سؤال من أندرويد.';
  $('askshare').hidden = m.sharing !== 'no';
}

const STATUS = {
  waiting: ['بانتظار الموافقة', 'ظهر طلبك على الجهاز الآخر، وتدخل فور الموافقة عليه. وإن كنت تعرف كلمة مروره فاكتبها لتدخل مباشرة.'],
  denied: ['لم تأتِ الموافقة', 'رُفض الطلب أو لم يرد عليه أحد. حاول مرة أخرى، أو ادخل بكلمة المرور.'],
  busy: ['الجهاز الآخر مشغول', 'النسخ الأقدم من 2.11 تقبل جهازًا واحدًا فقط في الوقت نفسه. حدّث البرنامج على الجهاز الآخر، أو حاول بعد قليل.'],
  badpass: ['كلمة المرور غير صحيحة', 'أعد كتابتها، أو انتظر الموافقة من الجهاز الآخر.'],
  locked: ['محاولات خاطئة كثيرة', 'أوقف الجهاز الآخر الدخول بكلمة المرور لخمس دقائق. ما زال يستطيع الموافقة على طلبك.'],
};
const CLOSED = {
  limit: ['بلغت عدد الجلسات المسموح', 'أغلق جلسة مفتوحة مع جهاز آخر، أو فعّل ترخيصًا أكبر من الإعدادات.'],
  offline: ['تعذّر الوصول إلى الجهاز', 'تأكد من الرقم، ومن أن البرنامج مفتوح على الجهاز الآخر ومتصل بالإنترنت أو بالشبكة نفسها.'],
  noserver: ['هذا الجهاز غير متصل بخادم الأرقام', 'لا يمكن الوصول إلى أجهزة خارج شبكتك الآن. السبب مكتوب في الشاشة الرئيسية تحت رقم هذا الجهاز.'],
  absent: ['الجهاز الآخر غير متصل الآن', 'لا يراه خادم الأرقام. افتح BSM Desk على الجهاز الآخر، وتأكد أن النقطة بجانب «هذا الجهاز» خضراء. إن كانت حمراء فالسبب مكتوب تحت الرقم هناك.'],
  denied: STATUS.denied,
  network: ['تعذّر الاتصال بين الجهازين', 'لم ينجح الطريق المباشر ولا الطريق عبر الخادم. تأكد أن الجهازين بالنسخة 2.11.1 أو أحدث، ثم حاول من جديد.'],
};

function dial(pw) {
  mode = 'dial';
  ended = false;
  overlay('جارٍ الاتصال…', 'يجري البحث عن الجهاز برقمه.');
  desk.call('session:dial', pw);
}

// The program over there starts again as administrator; the session goes on by itself
let resuming = { until: 0, token: '' };
function closeSession() {
  clearTimeout(lost);
  if (document.fullscreenElement) document.exitFullscreen();
  $('bar').hidden = true;
  $('side').hidden = true;
  peer?.hangUp?.();
  stopRecording();
  closeScreen();
  draw(false);
  peer?.pc.close();
  $('tunnellist').replaceChildren();
  $('files2').hidden = true;
}
let again;
function carryOn() {
  if (!$('bar').hidden) closeSession();
  overlay('جارٍ إعادة الاتصال…', 'يبدأ البرنامج على الجهاز الآخر من جديد بصلاحيات المدير.');
  clearTimeout(again);
  again = setTimeout(() => desk.call('session:resume', resuming.token), 1500);
}

function finish(reason) {
  if (redial !== null) { const pw = redial; redial = null; setTimeout(() => dial(pw), 700); return; }
  if (Date.now() < resuming.until) { carryOn(); return; }
  if ((reason === 'offline' || reason === 'absent') && Date.now() < wakeUntil) { // it is still starting up
    setTimeout(() => { if (Date.now() < wakeUntil) desk.call('session:dial'); else finish('offline'); }, 2000);
    return;
  }
  if (ended) return;
  ended = true;
  wakeUntil = 0;
  closeSession();
  const [t, d] = CLOSED[reason] || ['انتهى الاتصال', ''];
  if (reason === 'denied' && !peer) { mode = 'dial'; overlay(t, d, { pw: true, go: 'اتصال من جديد' }); return; }
  mode = 'again';
  if ((reason === 'offline' || reason === 'absent') && info.canWake) { mode = 'wake'; overlay(t, 'قد يكون الجهاز في وضع السكون. يمكن إيقاظه إذا كان على شبكتك نفسها وكان كرت الشبكة فيه يسمح بذلك.', { go: 'إيقاظ الجهاز والاتصال' }); return; }
  overlay(t, d, { go: 'اتصال من جديد' });
}

function start() {
  let live = false;
  peer = new Peer(info);
  overlay('تمت الموافقة', 'يجري فتح الشاشة…');
  setupCall(peer);
  peer.pc.ontrack = ({ track, transceiver }) => { if (transceiver === peer.pc.getTransceivers()[0]) { transceiver.receiver.jitterBufferTarget = 0; // shown as soon as it arrives
    mainPicture = new MediaStream([track]); video.srcObject = mainPicture; }
    if (transceiver === peer.pc.getTransceivers()[3]) $('noise').srcObject = new MediaStream([track]); };
  peer.pc.onconnectionstatechange = () => {
    const s = peer.pc.connectionState;
    if (s === 'connected') { live = true; clearTimeout(peer.dead); }
    if ((s === 'disconnected' || s === 'failed') && Date.now() < resuming.until) { desk.call('session:hangup'); finish(''); return; }
    // The other side restarts the connection; give it time before giving up
    if (s === 'failed') peer.dead = setTimeout(() => { finish(live ? '' : 'network'); desk.call('session:hangup'); }, live ? 25000 : 12000);
  };
  peer.addEventListener('open', () => { $('bar').hidden = false;
    $('over').hidden = true;
    if (older && !desk.phone) {
      togglePanel(true);
      peer.say(`الجهاز الآخر يعمل بنسخة مختلفة (${older})، وهذا الجهاز بالنسخة ${info.version}. شغّل النسخة نفسها على الجهازين.`, 'sys');
    }
    if (info.mode === 'control') return area.focus();
    if (info.mode === 'commands') return openTerm();
    togglePanel(true);
    if (info.mode !== 'files') peer.startCall(info.mode === 'video');
    else if (perms.browse) browse(true);
    else if (perms.files) $('pick').focus();
  });
  peer.addEventListener('activity', () => { togglePanel(true); desk.call('session:attention'); });
  peer.addEventListener('sent', ({ detail: to }) => { if (to && to === places.path) go(to); });
  peer.addEventListener('ctl', ({ detail: m }) => {
    if (m.k === 'info') {
      perms = m.perms;
      note(`allowed ${JSON.stringify(perms)}`);
      $('viewonly').hidden = perms.control || info.mode !== 'control';
      if (!perms.control) video.style.cursor = area.style.cursor = '';
      for (const b of document.querySelectorAll('.needs-control')) b.disabled = !perms.control;
      if (!perms.control) draw(false);
      phoneState(m);
      showRights(m);
      if (m.screens) showScreens(m.screens);
      $('sound').disabled = !m.sound;
      $('rec').disabled = !perms.record;
      $('lock').disabled = !perms.lock;
      $('restart').disabled = $('signout').disabled = !perms.restart;
      $('tunnel').disabled = !perms.tunnel;
      $('browse').disabled = !perms.browse;
      if (!perms.browse) $('files2').hidden = true;
      $('elevate').disabled = !perms.control || m.admin !== false;
      $('elevate').title = m.admin ? 'البرنامج هناك يعمل بصلاحيات المدير فعلًا' : '';
      for (const [id, ok] of [['sound', m.sound], ['rec', perms.record], ['lock', perms.lock], ['restart', perms.restart], ['signout', perms.restart], ['tunnel', perms.tunnel], ['browse', perms.browse]]) if (!ok) $(id).title = 'غير مسموح على الجهاز الآخر';
    } else if (m.k === 'screens') showScreens(m);
    else if (m.k === 'ls' || m.k === 'get-no') onFiles(m);
    else if (m.k === 'scr') onScreen(m.m).catch((e) => note(`screen: ${e}`));
    else if (m.k === 'scr-no') { closeScreen(); togglePanel(true); peer.say('تعذّر عرض تلك الشاشة', 'sys'); }
    else if (m.k === 'cursor' && !drawing && /^[a-z-]{1,20}$/.test(m.c)) video.style.cursor = area.style.cursor = perms.control ? m.c : '';
    else if (m.k === 'arrived') {
      note(`arrived ${JSON.stringify(m.a)}`);
      if (m.a?.clicks > 0) clearTimeout(lost);
      if (m.a?.refused && !told) { told = true; togglePanel(true); peer.say('وصل الماوس إلى الجهاز الآخر، لكن ويندوز هناك رفضه. قد يكون برنامج حماية يمنع التحكم، أو تكون الشاشة مقفلة.', 'sys'); }
    } else if (m.k === 'switch-ask') askSwap('يطلب الجهاز الآخر أن يتحكم بجهازك. إذا وافقت فسيرى شاشتك ويتحكم بها.', true);
    else if (m.k === 'blocked') { togglePanel(true); peer.say('توجد على الجهاز الآخر نافذة تعمل بصلاحيات المدير، ولا يسمح ويندوز بالتحكم بها. للتحكم بكل النوافذ شغّل BSM Desk على ذلك الجهاز بالزر الأيمن ثم «تشغيل كمسؤول».', 'sys'); }
    else if (m.k === 'output' && typeof m.t === 'string') print(m.t);
    else if (m.k === 'command-no') print('\n[تعذّر تنفيذ الأمر على الجهاز الآخر]\n');
    else if (m.k === 'locked') { $('lock').setAttribute('aria-pressed', m.on === true); peer.say(m.on === true ? 'الماوس ولوحة المفاتيح على الجهاز الآخر مقفلان الآن، ولا يعمل إلا تحكمك' : 'فُتح قفل الإدخال على الجهاز الآخر', 'sys'); }
    else if (m.k === 'restarting') { togglePanel(true); peer.say('سيُعاد تشغيل الجهاز الآخر بعد 10 ثوانٍ. يعود البرنامج للعمل هناك بعد تسجيل الدخول إلى ويندوز، إذا كان مثبتًا.', 'sys'); }
    else if (m.k === 'action-no') { togglePanel(true); peer.say('لم ينفّذ الجهاز الآخر هذا الإجراء', 'sys'); }
    else if (m.k === 'elevating' && typeof m.token === 'string') { resuming = { until: Date.now() + 150000, token: m.token }; togglePanel(true); peer.say('ظهرت نافذة ويندوز على الجهاز الآخر، ولا يستطيع الموافقة عليها إلا من يجلس أمامه. بعد أن يضغط «نعم» يعود الاتصال وحده.', 'sys'); }
    else if (m.k === 'elevate-no') { resuming.until = 0; togglePanel(true); peer.say('لم تُقبل صلاحيات المدير على الجهاز الآخر', 'sys'); }
    else if (m.k === 'restart-no') { togglePanel(true); peer.say('تعذّرت إعادة تشغيل الجهاز الآخر', 'sys'); }
    else if (m.k === 'nocapture') { togglePanel(true); peer.say('تعذّر على الجهاز الآخر التقاط شاشته', 'sys'); }
  });
  window.dispatchEvent(new Event('peer'));
}

desk.on('signal', (m) => {
  if (m.type === 'status') {
    if (m.status === 'busy' && Date.now() < resuming.until) { carryOn(); return; }
    resuming.until = 0;
    if (m.status === 'accepted') { $('who').textContent = (m.name || '') + (info.mode === 'commands' ? ' · نافذة الأوامر' : ''); perms = m.perms; if (m.version !== info.version) older = m.version || 'أقدم من 2.2'; start(); }
    else if (m.status === 'denied' && m.why === 'phone') { mode = 'again'; overlay(info.mode === 'commands' ? 'الأوامر لا تعمل على الجوال' : 'نسخة قديمة على الجوال الآخر', info.mode === 'commands' ? 'الأوامر للكمبيوتر فقط. اختر «تحكم» لرؤية شاشة الجوال.' : 'حدّث BSM Desk على الجوال الآخر إلى 2.12 أو أحدث ليظهر الطلب عليه وتُعرض شاشته.', { go: 'محاولة أخرى' }); }
    else if (m.status === 'waiting') { mode = 'waiting'; takesPw = m.password === true; if (m.password === false) overlay(STATUS.waiting[0], 'ظهر طلبك على الجوال الآخر، وتدخل فور موافقة صاحبه.'); else overlay(...STATUS.waiting, { pw: true, go: 'دخول بكلمة المرور' }); }
    else if (m.status === 'badpass' || m.status === 'locked') { if (mode !== 'waiting') mode = 'dial'; overlay(...STATUS[m.status], { pw: true, go: mode === 'waiting' ? 'دخول بكلمة المرور' : 'اتصال' }); $('pw').select(); }
    else if (STATUS[m.status]) { mode = 'again'; overlay(...STATUS[m.status], { go: 'محاولة أخرى' }); }
  } else if (m.type === 'closed') finish(m.reason);
  else peer?.signal(m).catch(console.error);
});

$('box').addEventListener('submit', (e) => {
  e.preventDefault();
  if (mode === 'wake') {
    ended = false;
    wakeUntil = Date.now() + 75000;
    overlay('جارٍ إيقاظ الجهاز…', 'قد يستغرق ذلك نحو دقيقة. سيبدأ الاتصال فور استيقاظه.');
    desk.call('session:wake');
    desk.call('session:dial');
    return;
  }
  const pw = $('pw').value;
  $('pw').value = '';
  if (mode === 'waiting') {
    if (!pw) { $('pw').focus(); return; }
    if (takesPw) { overlay('جارٍ التحقق…', 'يتحقق الجهاز الآخر من كلمة المرور.'); desk.call('session:dial', pw); }
    else { redial = pw; desk.call('session:hangup'); }
    return;
  }
  if (mode === 'again') { if (peer) location.reload(); else dial(); return; }
  dial(pw);
});
$('askcontrol').addEventListener('click', () => { if (peer.send({ k: 'control-ask' })) { $('askcontrol').disabled = true; setTimeout(() => { $('askcontrol').disabled = false; }, 5000); } });
for (const id of ['cancel', 'end']) $(id).addEventListener('click', () => { resuming.until = 0; clearTimeout(again); desk.call('session:end'); });

// ---- the screens of the other computer ----
let mainPicture;
let carried; // the screen that the session itself carries
let earlyIce = [];
function showScreens(x) {
  if (!Array.isArray(x.list)) return;
  const first = !screens.list.length;
  if (!first && x.n !== screens.n) stopRecording(); // a recording is of one screen
  screens = { n: x.n, list: x.list.slice(0, 16) };
  if (first) carried = x.n;
  if (x.n === carried) closeScreen();
  $('screens').replaceChildren(...screens.list.map((d) => {
    const b = document.createElement('button');
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', d.n === screens.n);
    b.textContent = d.n;
    b.title = `الشاشة ${d.n}، ${d.w}×${d.h}${d.main ? '، الرئيسية' : ''}`;
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => { if (d.n !== screens.n) send({ k: 'screen', n: d.n }); area.focus(); });
    return b;
  }));
}
function closeScreen() {
  if (!scr) return;
  scr.close();
  scr = null;
  video.srcObject = mainPicture;
}
async function onScreen(m) {
  if (m?.type === 'sdp') {
    scr?.close();
    earlyIce = [];
    const pc = scr = new RTCPeerConnection({ iceServers: info.ice });
    relayWhenNeeded(pc, 1);
    pc.onicecandidate = ({ candidate }) => { if (candidate && scr === pc) send({ k: 'scr', m: { type: 'ice', c: candidate.toJSON() } }); };
    pc.ontrack = ({ track, receiver }) => { receiver.jitterBufferTarget = 0; if (scr === pc) video.srcObject = new MediaStream([track]); };
    await pc.setRemoteDescription(m.d);
    for (const c of earlyIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
    await pc.setLocalDescription();
    send({ k: 'scr', m: { type: 'sdp', d: pc.localDescription.toJSON() } });
  } else if (m?.type === 'ice') {
    if (scr?.remoteDescription) await scr.addIceCandidate(m.c).catch(() => {});
    else earlyIce.push(m.c);
  }
}

const RIGHTS = { control: 'الماوس ولوحة المفاتيح', clipboard: 'النسخ واللصق', files: 'نقل الملفات', browse: 'تصفح الملفات وأخذها', tunnel: 'النفق (TCP)', sound: 'سماع الصوت', record: 'تسجيل الجلسة', restart: 'إعادة التشغيل', lock: 'قفل الإدخال', camera: 'الكاميرا', commands: 'سطر الأوامر' };
function showRights(m) {
  $('rightslist').replaceChildren(...Object.entries(RIGHTS).map(([k, t]) => {
    const li = document.createElement('li');
    const ok = !!m.perms[k];
    li.className = ok ? 'yes' : 'no';
    li.textContent = `${ok ? '✓' : '✗'} ${t}`;
    return li;
  }));
}

// ---- drawing over the other screen ----
let ink = '#ef4444';
function draw(on) {
  drawing = on;
  $('palette').hidden = !on;
  $('draw').setAttribute('aria-pressed', on);
  if (on) release();
  video.style.cursor = area.style.cursor = on ? 'crosshair' : '';
}
function line(e, begin) {
  const p = spot(e);
  if (p?.inside) send({ k: 'draw', b: begin ? 1 : 0, x: +p.x.toFixed(4), y: +p.y.toFixed(4), c: parseInt(ink.slice(1), 16) });
}
$('draw').addEventListener('click', () => { draw(!drawing); area.focus(); });
$('undraw').addEventListener('click', () => { draw(false); area.focus(); });
$('wipe').addEventListener('click', () => send({ k: 'draw' }));
for (const b of document.querySelectorAll('.ink')) {
  b.style.background = b.dataset.ink;
  b.addEventListener('click', () => { ink = b.dataset.ink; for (const x of document.querySelectorAll('.ink')) x.setAttribute('aria-pressed', x === b); });
}
let penDown = false;
area.addEventListener('pointerdown', (e) => { if (drawing && e.button === 0 && !e.target.closest('.palette')) { penDown = true; area.setPointerCapture(e.pointerId); line(e, true); } });
area.addEventListener('pointermove', (e) => { if (drawing && penDown) line(e, false); });
for (const t of ['pointerup', 'pointercancel']) area.addEventListener(t, () => { penDown = false; });

// ---- mouse and keyboard ----
const can = () => !drawing && perms.control && !ended && peer && $('over').hidden && !$('confirm').open;
const send = (m) => peer.send(m);

function spot(e) {
  const r = video.getBoundingClientRect();
  if (!video.videoWidth) return null;
  const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const [w, h] = [video.videoWidth * k, video.videoHeight * k];
  const x = (e.clientX - r.left - (r.width - w) / 2) / w;
  const y = (e.clientY - r.top - (r.height - h) / 2) / h;
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}

let pending = null;
const flush = () => { if (pending) { send({ k: 'm', ...pending }); pending = null; } };
const held = new Set();
area.addEventListener('pointermove', (e) => {
  if (!can()) return;
  const p = spot(e);
  if (!p || (!p.inside && !held.size)) return;
  if (!pending) requestAnimationFrame(flush);
  pending = { x: p.x, y: p.y };
});
area.addEventListener('pointerdown', (e) => {
  if (!can()) return;
  const p = spot(e);
  if (!p?.inside) return;
  // No preventDefault here: it would stop the mousedown and mouseup below
  area.focus();
  area.setPointerCapture(e.pointerId);
});
// mousedown and mouseup, because pointer events fire once when several buttons are held
area.addEventListener('mousedown', (e) => {
  if (!can()) { if (peer && !ended && !drawing) note(`click not sent: control ${perms.control}, cover ${!$('over').hidden}, question ${$('confirm').open}`); return; }
  const p = spot(e);
  if (!p?.inside) return;
  e.preventDefault();
  pending = { x: p.x, y: p.y };
  flush();
  held.add(e.button);
  send({ k: 'b', b: e.button, d: 1 });
  if (!clicked) {
    clicked = true;
    note(`first click sent at ${p.x.toFixed(3)},${p.y.toFixed(3)}, channel ${peer.ctl.readyState}, waiting ${peer.ctl.bufferedAmount}`);
    lost = setTimeout(() => { note('first click not confirmed'); togglePanel(true); peer.say('لم يؤكد الجهاز الآخر وصول النقر. أعد الاتصال، وإن تكرر ذلك فأرسل سجل الأعطال من الإعدادات.', 'sys'); }, 4000);
  }
});
window.addEventListener('mouseup', (e) => {
  if (!held.delete(e.button) || !can()) return;
  const p = spot(e);
  if (p) { pending = { x: p.x, y: p.y }; flush(); }
  send({ k: 'b', b: e.button, d: 0 });
});
area.addEventListener('contextmenu', (e) => e.preventDefault());
area.addEventListener('wheel', (e) => {
  if (!can()) return;
  e.preventDefault();
  const u = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1.2;
  flush();
  send({ k: 'w', x: e.deltaX * u, y: e.deltaY * u });
}, { passive: false });
for (const type of ['keydown', 'keyup']) {
  area.addEventListener(type, (e) => {
    if (!can() || !e.code) return;
    e.preventDefault();
    // A phone gets letters, in the language they are typed in here
    if (toPhone && [...e.key].length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { if (type === 'keydown') send({ k: 't', t: e.key }); return; }
    send({ k: 'k', c: e.code, d: type === 'keydown' ? 1 : 0 });
  });
}
for (const b of document.querySelectorAll('[data-nav]')) b.addEventListener('click', () => { send({ k: 'nav', n: b.dataset.nav }); area.focus(); });
$('askshare').addEventListener('click', () => { if (send({ k: 'share-ask' })) { $('askshare').disabled = true; setTimeout(() => { $('askshare').disabled = false; }, 5000); } });
const release = () => { held.clear(); if (peer) send({ k: 'up' }); };
area.addEventListener('blur', release);
window.addEventListener('blur', release);

const press = (...codes) => {
  for (const c of codes) send({ k: 'k', c, d: 1 });
  for (const c of codes.reverse()) send({ k: 'k', c, d: 0 });
  area.focus();
};
for (const b of document.querySelectorAll('[data-keys]')) b.addEventListener('click', () => press(...b.dataset.keys.split(' ')));
$('taskmgr').addEventListener('click', () => { $('cad').close(); press('ControlLeft', 'ShiftLeft', 'Escape'); });
$('sas').addEventListener('click', () => { release(); $('cad').showModal(); });
$('lockscreen').addEventListener('click', () => { $('cad').close(); send({ k: 'lockscreen' }); });
$('signout').addEventListener('click', () => { $('cad').close(); send({ k: 'signout' }); });
$('elevate').addEventListener('click', () => { send({ k: 'elevate' }); area.focus(); });
$('shot').addEventListener('click', async () => {
  const c = document.createElement('canvas');
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  togglePanel(true);
  try {
    const r = await fetch('shot', { method: 'POST', body: await new Promise((done) => { c.toBlob(done, 'image/png'); }) });
    if (!r.ok) throw new Error(await r.text());
    peer.say(`حُفظت الصورة في التنزيلات، مجلد BSM Desk: ${await r.json()}`, 'sys');
  } catch (e) { note(`screenshot: ${e}`); peer.say('تعذّر حفظ الصورة', 'sys'); }
  area.focus();
});

// ---- tunnels ----
$('tunnel').addEventListener('click', () => { release(); $('tunnels').showModal(); });
desk.on('tunnel-call', ({ key, to }) => joinTunnel(peer.pc.createDataChannel('tcp', { protocol: to }), `call=${key}`));
$('tunnelform').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('tunnelerr').textContent = '';
  try {
    const t = await desk.call('tunnel:open', $('tohost').value.trim(), Number($('toport').value), Number($('fromport').value) || 0);
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'grow num';
    text.textContent = `127.0.0.1:${t.local} → ${t.to}`;
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'link';
    stop.textContent = 'إيقاف';
    stop.addEventListener('click', () => { desk.call('tunnel:close', t.id); li.remove(); });
    li.append(text, stop);
    $('tunnellist').append(li);
    $('toport').value = $('fromport').value = '';
  } catch (err) { $('tunnelerr').textContent = { port: 'هذا المنفذ مستخدم على جهازك. اختر رقمًا آخر أو اتركه فارغًا.', address: 'تأكد من العنوان ورقم المنفذ.' }[err.message] || 'تعذّر فتح النفق'; }
});
for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => b.closest('dialog').close());

// ---- commands ----
const past = [];
let at = 0;
let waitingText = '';
function print(t) {
  if (!waitingText) setTimeout(show, 50);
  waitingText = (waitingText + t).slice(-100000);
}
// Written a few times a second at most, and only the latest part is kept
function show() {
  const o = $('output');
  const low = o.scrollHeight - o.scrollTop - o.clientHeight < 40;
  o.textContent = (o.textContent + waitingText).slice(-100000);
  waitingText = '';
  if (low) o.scrollTop = o.scrollHeight;
}
function openTerm() {
  if (!perms.commands) { overlay('الأوامر غير متاحة', 'الجهاز الآخر يستخدم نسخة أقدم من البرنامج. ثبّت عليه النسخة نفسها ثم حاول من جديد.'); return; }
  $('term').hidden = false;
  send({ k: 'command', t: '' });
  $('cmd').focus();
}
$('cmdform').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('cmd').value.trim().slice(0, 1500);
  if (!t || ended || !send({ k: 'command', t })) return;
  past.push(t);
  at = past.length;
  $('cmd').value = '';
  $('output').scrollTop = $('output').scrollHeight;
});
$('cmd').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  e.preventDefault();
  at = Math.min(past.length, Math.max(0, at + (e.key === 'ArrowUp' ? -1 : 1)));
  $('cmd').value = past[at] || '';
});
$('cmdstop').addEventListener('click', () => { send({ k: 'command-stop' }); $('cmd').focus(); });

// ---- recording, kept on this computer ----
let recorder;
let recorded = Promise.resolve();
async function startRecording() {
  const name = await desk.call('rec:begin');
  const tracks = [...video.srcObject.getTracks(), ...($('noise').srcObject && !$('sound').disabled ? $('noise').srcObject.getTracks() : [])];
  recorder = new MediaRecorder(new MediaStream(tracks), { videoBitsPerSecond: 4e6 });
  recorder.ondataavailable = ({ data }) => { if (data.size) recorded = recorded.then(() => fetch('rec', { method: 'POST', body: data })).catch(console.error); };
  recorder.onstop = () => {
    recorder = null;
    recorded = recorded.then(() => desk.call('rec:end')).catch(console.error);
    $('rec').setAttribute('aria-pressed', 'false');
    $('rec').title = 'تسجيل الجلسة';
    peer.say(`حُفظ التسجيل في التنزيلات، مجلد BSM Desk: ${name}`, 'sys');
  };
  recorder.start(1000);
  send({ k: 'recording', on: true });
  $('rec').setAttribute('aria-pressed', 'true');
  $('rec').title = 'إيقاف التسجيل';
}
function stopRecording() { if (recorder?.state === 'recording') { recorder.stop(); peer.send({ k: 'recording', on: false }); } }

// ---- toolbar ----
$('rec').addEventListener('click', () => {
  if (recorder) { stopRecording(); togglePanel(true); } else startRecording().catch((e) => { note(`recording: ${e}`); togglePanel(true); peer.say('تعذّر بدء التسجيل', 'sys'); });
  area.focus();
});
$('sound').addEventListener('click', () => { $('noise').muted = !$('noise').muted; $('sound').setAttribute('aria-pressed', !$('noise').muted); area.focus(); });
function menu(id) {
  for (const b of document.querySelectorAll('[data-menu]')) {
    const on = b.dataset.menu === id;
    $(b.dataset.menu).hidden = !on;
    b.setAttribute('aria-expanded', on);
  }
}
for (const b of document.querySelectorAll('[data-menu]')) {
  b.addEventListener('click', () => menu($(b.dataset.menu).hidden ? b.dataset.menu : ''));
  $(b.dataset.menu).addEventListener('click', (e) => { if (e.target.closest('button')) menu(''); });
}
window.addEventListener('pointerdown', (e) => { if (!e.target.closest('.menu')) menu(''); });
window.addEventListener('blur', () => menu(''));
$('sendfiles').addEventListener('click', () => $('pick').click());
$('sendprint').addEventListener('click', () => $('print').click());
if (desk.phone) $('deskprinter').remove();
else $('deskprinter').addEventListener('click', () => desk.call('session:printer'));
$('gotfiles').addEventListener('click', () => desk.call('file:folder'));
$('star').addEventListener('click', async () => starred(await desk.call('session:star')));
function starred(on) { $('star').setAttribute('aria-pressed', on); $('star').title = on ? 'إزالة من دفتر العناوين' : 'إضافة إلى دفتر العناوين'; }
$('actual').addEventListener('click', () => {
  const on = area.classList.toggle('actual');
  $('actual').setAttribute('aria-pressed', on);
  area.focus();
});
$('lock').addEventListener('click', () => { send({ k: 'lock', on: $('lock').getAttribute('aria-pressed') !== 'true' }); area.focus(); });
$('restart').addEventListener('click', () => askSwap('سيُعاد تشغيل الجهاز الآخر بعد 10 ثوانٍ، وقد يضيع ما لم يُحفظ هناك.', false, 'restart'));
function togglePanel(on) { $('side').hidden = !on; $('panel').setAttribute('aria-pressed', on); }
$('panel').addEventListener('click', () => togglePanel($('side').hidden));
for (const b of document.querySelectorAll('[data-q]')) {
  b.addEventListener('click', () => {
    for (const x of document.querySelectorAll('[data-q]')) x.setAttribute('aria-checked', x === b);
    send({ k: 'quality', q: b.dataset.q });
    area.focus();
  });
}
$('full').addEventListener('click', async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
  // Alt+Tab, the Windows key and Esc go to the other computer while full screen
  // The page around this tab has to ask
  await parent.navigator.keyboard?.lock?.().catch(() => {});
  area.focus();
});
document.addEventListener('fullscreenchange', () => {
  $('full').textContent = document.fullscreenElement ? 'خروج من ملء الشاشة' : 'ملء الشاشة';
  desk.call('session:fullscreen', !!document.fullscreenElement);
  if (!document.fullscreenElement) parent.navigator.keyboard?.unlock?.();
});

let asked = false;
let question = 'swap';
function askSwap(text, byPeer, what = 'swap') { asked = byPeer; question = what; release(); $('confirmtitle').textContent = what === 'swap' ? 'تبديل الأدوار' : 'إعادة تشغيل الجهاز الآخر'; $('yes').textContent = what === 'swap' ? 'تبديل' : 'إعادة التشغيل'; $('confirmtext').textContent = text; if (!$('confirm').open) $('confirm').showModal(); }
$('swap').addEventListener('click', () => askSwap('سيرى الجهاز الآخر شاشتك ويتحكم بجهازك، وينتهي تحكمك به.', false));
$('no').addEventListener('click', () => $('confirm').close());
$('confirm').addEventListener('close', () => { if (asked) send({ k: 'switch-no' }); asked = false; });
$('yes').addEventListener('click', async () => {
  asked = false;
  $('confirm').close();
  if (question === 'restart') { send({ k: 'restart' }); return; }
  const token = await desk.call('switch:grant');
  if (token) send({ k: 'switch-token', token });
});

let depth = 0;
const hasFiles = (e) => e.dataTransfer?.types.includes('Files') && peer && $('over').hidden;
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { depth++; $('drop').hidden = false; } });
window.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('drop').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); depth = 0; $('drop').hidden = true; if (!hasFiles(e)) return; if (!$('files2').hidden && places.path) putThere([...e.dataTransfer.files]); else peer.sendFiles([...e.dataTransfer.files]); });

setInterval(async () => {
  if (!peer || ended || $('bar').hidden) return;
  let fps = 0;
  let rtt = 0;
  if (scr) for (const r of (await scr.getStats()).values()) if (r.type === 'inbound-rtp') fps = Math.round(r.framesPerSecond || 0);
  for (const r of (await peer.pc.getStats()).values()) {
    if (!scr && r.type === 'inbound-rtp' && r.kind === 'video' && r.mid === peer.pc.getTransceivers()[0].mid) fps = Math.round(r.framesPerSecond || 0);
    if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime) rtt = Math.round(r.currentRoundTripTime * 1000);
  }
  $('stats').textContent = info.mode === 'control' ? `${rtt} ms · ${fps} fps` : `${rtt} ms`;
}, 2000);

desk.call('session:info').then((i) => {
  info = i;
  $('number').textContent = i.peerId.replace(/(\d{3})(?=\d)/g, '$1 ');
  starred(i.starred);
  document.body.classList.toggle('talk', i.mode !== 'control' && i.mode !== 'commands');
  for (const e of document.querySelectorAll('.only-control')) e.hidden = i.mode !== 'control' && !(i.mode === 'commands' && e.classList.contains('only-commands'));
  document.body.classList.toggle('commands', i.mode === 'commands');
  dial(); // the request shows over there at once; a password can be given meanwhile
});
