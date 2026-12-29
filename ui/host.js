'use strict';
let peer;
let sender;
let out; // the screen on its way
let perms;
let quality = 'balanced';
let restarts = 0;
let failed = '';
let mode;
let shape = '';
let away = false; // the visitor looks at another screen, so this one isn't sent
let base = 0;
let screens = { n: 1, list: [] };
const tune = () => { out.quality = quality; out.active = !away; return out.tune(); };

let captured;
let withSound = false;
let noise = null; // what this computer plays, if the other side may hear it
window.startCapture = async () => {
  try {
    const got = await grabScreen(withSound);
    const { track } = got;
    noise = got.noise;
    desk.call('session:log', `capture: ${track.label} ${JSON.stringify(track.getSettings())}`);
    sender.track?.stop();
    await sender.replaceTrack(track);
    if (noise) { noise.contentHint = 'music'; await peer.pc.getTransceivers()[3].sender.replaceTrack(noise); }
    await tune();
    // Someone may stop the sharing from the system's own bar
    track.onended = () => desk.call('session:end');
    captured.resolve();
  } catch (e) { captured.reject(e); }
};

async function offer(opts) {
  await peer.pc.setLocalDescription(await peer.pc.createOffer(opts));
  desk.call('session:signal', { type: 'sdp', d: peer.pc.localDescription.toJSON() });
}

let device = null; // what the owner of this phone allowed in its settings
let sharing = '';
const sendInfo = () => peer.send({ k: 'info', perms: { ...perms, control: perms.control && (!desk.phone || !!device?.touch) }, sound: !!noise, screens, text: true, admin: info.admin, phone: desk.phone, sharing });
let drew = false;
let recording = false;
let looked = false;
// A file on this computer's disk, read piece by piece as it is sent
const diskFile = ({ id, name, size }) => ({ name, size, slice: (from, to) => ({ arrayBuffer: async () => {
  if (from >= size) return new ArrayBuffer(0);
  const r = await fetch(`give?id=${id}`, { headers: { Range: `bytes=${from}-${Math.min(to, size) - 1}` } });
  if (r.status !== 206) throw new Error(`reading: ${r.status}`);
  return r.arrayBuffer();
} }) });
let locked = false;
function showState() {
  const t = [locked && 'قفل الجهاز الآخر الماوس ولوحة المفاتيح هنا. اضغط Esc ثلاث ثوانٍ لفتحهما.', recording && 'الجهاز الآخر يسجّل هذه الجلسة.'].filter(Boolean);
  $('state').textContent = t.join(' ');
  $('state').hidden = !t.length;
}

// This phone's screen: its owner answers Android's own question first
function sharePhone() {
  if (sharing === 'asking' || sharing === 'on') return;
  const say = (x) => { sharing = x; phoneRows?.(); sendInfo(); };
  desk.on('shared', async (on) => {
    if (!on) { say('no'); return; }
    if (sharing === 'on') return;
    say('on');
    try {
      const { track } = await phoneScreen();
      sender.track?.stop();
      await sender.replaceTrack(track);
      await tune();
    } catch (e) { desk.call('session:log', `phone screen failed: ${e}`); say('no'); }
  });
  say('asking');
  desk.call('host:capture').catch(() => say('no'));
}
let phoneRows; // set by phone.js

async function capture() {
  try {
    await new Promise((resolve, reject) => {
      captured = { resolve, reject };
      setTimeout(() => reject(new Error('timeout')), 60000);
      desk.call('host:capture').catch(reject);
    });
  } catch (e) {
    if (withSound) { withSound = false; desk.call('session:log', `capture with sound failed: ${e}`); await capture(); return; }
    desk.call('session:log', `capture failed: ${e}`); failed = String(e); peer.say(`تعذّر التقاط الشاشة (${e.name || e})`, 'sys'); }
}

function showPerms() {
  $('control').checked = perms.control;
  $('what').textContent = mode === 'commands' ? 'ينفّذ أوامر على جهازك، وتظهر هنا كلها' : mode !== 'control' ? 'لا يرى شاشتك ولا يتحكم بها' : perms.control && (!desk.phone || device?.touch) ? 'يرى شاشتك ويتحكم بها' : 'يرى شاشتك فقط';
}

let info;
(async () => {
  info = await desk.call('session:info');
  ({ perms, mode } = info);
  $('ctlrow').hidden = mode !== 'control';
  $('who').textContent = info.name || `الجهاز ${info.peerId}`;
  $('who').title = info.peerId;
  showPerms();
  peer = new Peer(info);
  const first = peer.pc.addTransceiver('video', { direction: 'sendonly' });
  sender = first.sender;
  out = new ScreenSender(peer.pc, first);
  peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
  peer.pc.addTransceiver('video', { direction: 'sendrecv' });
  peer.pc.addTransceiver('audio', { direction: 'sendonly' });
  peer.noCamera = !perms.camera;
  setupCall(peer);
  if (info.byPerson && (mode === 'voice' || mode === 'video')) peer.expectCall();
  desk.on('signal', (m) => peer.signal(m).catch(console.error));
  desk.on('cursor', (c) => { shape = c; peer.send({ k: 'cursor', c }); });
  desk.on('locked', (on) => { locked = on; showState(); peer.send({ k: 'locked', on }); });
  desk.on('screen', (x) => {
    screens = x;
    away = base !== 0 && x.n !== base;
    base ||= x.n;
    tune().catch(() => {});
    peer.send({ k: 'screens', ...x });
  });
  desk.on('screen-signal', (m) => peer.send({ k: 'scr', m }));
  desk.on('screen-failed', () => peer.send({ k: 'scr-no' }));
  desk.on('elevate-no', () => peer.send({ k: 'elevate-no' }));
  const reached = new Set();
  peer.pc.ondatachannel = ({ channel }) => {
    if (channel.label !== 'tcp' || !perms.tunnel) { channel.close(); return; }
    if (!reached.has(channel.protocol) && reached.size < 50) { reached.add(channel.protocol); peer.say(`فتح الجهاز الآخر نفقًا إلى ${channel.protocol}`, 'sys'); }
    joinTunnel(channel, `to=${encodeURIComponent(channel.protocol)}`);
  };
  desk.on('arrived', (a) => peer.send({ k: 'arrived', a }));
  desk.on('blocked', () => peer.send({ k: 'blocked' }));
  desk.on('output', async (t) => {
    // Sent in small pieces, and only as fast as the other side takes them
    for (let i = 0; i < t.length; i += 4000) peer.send({ k: 'output', t: t.slice(i, i + 4000) });
    while (peer.ctl.readyState === 'open' && peer.ctl.bufferedAmount > 256 * 1024) await new Promise((r) => { setTimeout(r, 50); });
    desk.call('host:output-ok');
  });
  peer.addEventListener('open', () => {
    sendInfo();
    if (shape) peer.send({ k: 'cursor', c: shape });
    if (info.peerVersion !== info.version) peer.say(`الجهاز المتصل يعمل بنسخة مختلفة (${info.peerVersion || 'أقدم من 2.2'})، وهذا الجهاز بالنسخة ${info.version}. النسخ الأقدم من 2.0.2 لا ترسل نقر الماوس. شغّل النسخة نفسها على الجهازين.`, 'sys');
    if (failed) peer.send({ k: 'nocapture' }); });
  peer.addEventListener('ctl', async ({ detail: m }) => {
    if ('mbwkt'.includes(m.k) || m.k === 'up') desk.input(m);
    else if (m.k === 'nav') desk.call('host:nav', m.n).catch(() => {});
    else if (m.k === 'share-ask' && desk.phone) { if (sharing === 'no') { peer.say('يطلب الجهاز الآخر رؤية شاشتك. اضغط «عرض شاشتي» إن كنت موافقًا.', 'sys'); } }
    else if (m.k === 'screen') desk.call('host:screen', m.n).then(() => desk.call('host:screen-signal', { type: 'quality', q: quality }), () => peer.send({ k: 'scr-no' }));
    else if (m.k === 'scr' && m.m) desk.call('host:screen-signal', m.m);
    else if (m.k === 'draw') { if (!drew) { drew = true; peer.say('الجهاز الآخر يرسم على شاشتك', 'sys'); } desk.call('host:draw', { begin: m.b === 1, clear: m.x === undefined, x: m.x, y: m.y, color: m.c }); }
    else if (m.k === 'lock') desk.call('host:lock', m.on === true).then((on) => { if (on !== (m.on === true)) peer.send({ k: 'locked', on }); });
    else if (m.k === 'restart') desk.call('host:restart').then(() => { peer.say('طلب الجهاز الآخر إعادة تشغيل هذا الجهاز', 'sys'); peer.send({ k: 'restarting' }); }, () => peer.send({ k: 'restart-no' }));
    else if (m.k === 'ls') {
      const no = () => peer.send({ k: 'ls', n: m.n, no: true });
      desk.call('host:list', String(m.p || '')).then((r) => {
        if (!looked) { looked = true; peer.say('يتصفح الجهاز الآخر ملفات هذا الجهاز', 'sys'); }
        // In parts, as one message can't hold a very large folder
        for (let i = 0; i === 0 || i < r.list.length; i += 200) peer.send({ k: 'ls', n: m.n, list: r.list.slice(i, i + 200), more: i + 200 < r.list.length, path: r.path, up: r.up, cut: r.cut });
      }).catch(no);
    } else if (m.k === 'get' && Array.isArray(m.p)) {
      for (const p of m.p.slice(0, 1000)) {
        try { peer.sendFiles([diskFile(await desk.call('host:give', String(p)))]); }
        catch { peer.send({ k: 'get-no', name: String(p).split(/[\\/]/).pop() }); }
      }
    }
    else if (m.k === 'lockscreen') desk.call('host:lockscreen').then(() => peer.say('أقفل الجهاز الآخر شاشة هذا الجهاز', 'sys'), () => peer.send({ k: 'action-no' }));
    else if (m.k === 'signout') desk.call('host:signout').catch(() => peer.send({ k: 'action-no' }));
    else if (m.k === 'elevate') desk.call('host:elevate').then((token) => { peer.send({ k: 'elevating', token }); peer.say('يطلب الجهاز الآخر تشغيل البرنامج هنا بصلاحيات المدير. إن وافقت فاضغط «نعم» في نافذة ويندوز.', 'sys'); }, () => peer.send({ k: 'action-no' }));
    else if (m.k === 'recording') { recording = m.on === true; showState(); peer.say(recording ? 'بدأ الجهاز الآخر تسجيل الجلسة' : 'توقف تسجيل الجلسة', 'sys'); }
    else if (m.k === 'quality' && Object.hasOwn(QUALITY, m.q)) { quality = m.q; tune(); desk.call('host:screen-signal', { type: 'quality', q: quality }); }
    else if (m.k === 'command' && typeof m.t === 'string') {
      if (m.t) peer.say(`نُفّذ الأمر: ${m.t.slice(0, 4000)}`, 'sys');
      desk.call('host:command', m.t).catch(() => peer.send({ k: 'command-no' }));
    } else if (m.k === 'command-stop') { peer.say('أوقف الجهاز الآخر الأمر الجاري', 'sys'); desk.call('host:command-stop'); }
    else if (m.k === 'control-ask' && desk.phone && !device?.touch) peer.say('يطلب الجهاز الآخر التحكم بهذا الجوال. إن وافقت فاضغط «تفعيل اللمس» في أعلى هذه الصفحة.', 'sys');
    else if (m.k === 'control-ask' && !perms.control) peer.say('يطلب الجهاز الآخر التحكم بهذا الجهاز. إن وافقت فضع علامة على «السماح بالتحكم» في أعلى هذه النافذة.', 'sys');
    else if (m.k === 'switch-token') desk.call('switch:take', m.token);
    else if (m.k === 'switch-no') { $('swap').disabled = false; peer.say('لم يوافق الجهاز الآخر على تبديل الأدوار', 'sys'); }
  });
  peer.pc.onconnectionstatechange = async () => {
    const s = peer.pc.connectionState;
    if (s === 'connected') { restarts = 0; tune(); }
    if (s === 'failed') { if (restarts++ < 2) await offer({ iceRestart: true }); else desk.call('session:end'); }
  };
  if (desk.phone && mode === 'control') {
    device = await desk.call('phone:state');
    desk.on('phone', (s) => { device = s; phoneRows?.(); sendInfo(); });
    await offer(); // files and messages work while the owner is being asked
    sharePhone();
  } else {
    if (mode === 'control') { withSound = perms.sound; await capture(); }
    await offer();
  }

  $('end').addEventListener('click', () => desk.call('session:end'));
  $('control').addEventListener('change', async () => {
    perms = await desk.call('host:perms', { ...perms, control: $('control').checked });
    showPerms();
    sendInfo();
  });
  $('swap').addEventListener('click', () => { if (peer.send({ k: 'switch-ask' })) { $('swap').disabled = true; peer.say('أُرسل طلب التبديل، بانتظار الموافقة', 'sys'); } });
})();
