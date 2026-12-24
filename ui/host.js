'use strict';
let peer;
let sender;
let perms;
let quality = 'balanced';
let restarts = 0;
let failed = '';
let mode;
let shape = '';
const QUALITY = {
  smooth: { hint: 'motion', rate: 2.5e6, scale: 1.5, fps: 30 },
  balanced: { hint: 'motion', rate: 8e6, scale: 1, fps: 30 },
  sharp: { hint: 'detail', rate: 16e6, scale: 1, fps: 30 },
};

async function tune() {
  const q = QUALITY[quality];
  if (sender.track) sender.track.contentHint = q.hint;
  const p = sender.getParameters();
  if (!p.encodings?.length) return;
  Object.assign(p.encodings[0], { maxBitrate: q.rate, maxFramerate: q.fps, scaleResolutionDownBy: q.scale });
  p.degradationPreference = quality === 'smooth' ? 'maintain-framerate' : 'maintain-resolution';
  await sender.setParameters(p);
}

let captured;
let withSound = false;
let noise = null; // what this computer plays, if the other side may hear it
window.startCapture = async () => {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'monitor', frameRate: { ideal: 30, max: 30 } }, audio: withSound && { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: withSound ? 'include' : 'exclude' });
    [noise] = stream.getAudioTracks();
    const [track] = stream.getVideoTracks();
    desk.call('session:log', `capture: ${track.label} ${JSON.stringify(track.getSettings())}`);
    if ((track.getSettings().displaySurface || 'monitor') !== 'monitor') { track.stop(); noise?.stop(); throw new Error('not a screen'); }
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

const sendInfo = () => peer.send({ k: 'info', perms, sound: !!noise });
let recording = false;
let locked = false;
function showState() {
  const t = [locked && 'قفل الجهاز الآخر الماوس ولوحة المفاتيح هنا. اضغط Esc ثلاث ثوانٍ لفتحهما.', recording && 'الجهاز الآخر يسجّل هذه الجلسة.'].filter(Boolean);
  $('state').textContent = t.join(' ');
  $('state').hidden = !t.length;
}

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
  $('what').textContent = mode === 'commands' ? 'ينفّذ أوامر على جهازك، وتظهر هنا كلها' : mode !== 'control' ? 'لا يرى شاشتك ولا يتحكم بها' : perms.control ? 'يرى شاشتك ويتحكم بها' : 'يرى شاشتك فقط';
}

(async () => {
  const info = await desk.call('session:info');
  ({ perms, mode } = info);
  $('ctlrow').hidden = mode !== 'control';
  $('who').textContent = info.name || `الجهاز ${info.peerId}`;
  $('who').title = info.peerId;
  showPerms();
  peer = new Peer(info);
  sender = peer.pc.addTransceiver('video', { direction: 'sendonly' }).sender;
  peer.pc.addTransceiver('audio', { direction: 'sendrecv' });
  peer.pc.addTransceiver('video', { direction: 'sendrecv' });
  peer.pc.addTransceiver('audio', { direction: 'sendonly' });
  peer.noCamera = !perms.camera;
  setupCall(peer);
  if (info.byPerson && (mode === 'voice' || mode === 'video')) peer.expectCall();
  desk.on('signal', (m) => peer.signal(m).catch(console.error));
  desk.on('cursor', (c) => { shape = c; peer.send({ k: 'cursor', c }); });
  desk.on('locked', (on) => { locked = on; showState(); peer.send({ k: 'locked', on }); });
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
    if ('mbwk'.includes(m.k) || m.k === 'up') desk.input(m);
    else if (m.k === 'lock') desk.call('host:lock', m.on === true).then((on) => { if (on !== (m.on === true)) peer.send({ k: 'locked', on }); });
    else if (m.k === 'restart') desk.call('host:restart').then(() => { peer.say('طلب الجهاز الآخر إعادة تشغيل هذا الجهاز', 'sys'); peer.send({ k: 'restarting' }); }, () => peer.send({ k: 'restart-no' }));
    else if (m.k === 'recording') { recording = m.on === true; showState(); peer.say(recording ? 'بدأ الجهاز الآخر تسجيل الجلسة' : 'توقف تسجيل الجلسة', 'sys'); }
    else if (m.k === 'quality' && Object.hasOwn(QUALITY, m.q)) { quality = m.q; tune(); }
    else if (m.k === 'command' && typeof m.t === 'string') {
      if (m.t) peer.say(`نُفّذ الأمر: ${m.t.slice(0, 4000)}`, 'sys');
      desk.call('host:command', m.t).catch(() => peer.send({ k: 'command-no' }));
    } else if (m.k === 'command-stop') { peer.say('أوقف الجهاز الآخر الأمر الجاري', 'sys'); desk.call('host:command-stop'); }
    else if (m.k === 'control-ask' && !perms.control) peer.say('يطلب الجهاز الآخر التحكم بهذا الجهاز. إن وافقت فضع علامة على «السماح بالتحكم» في أعلى هذه النافذة.', 'sys');
    else if (m.k === 'switch-token') desk.call('switch:take', m.token);
    else if (m.k === 'switch-no') { $('swap').disabled = false; peer.say('لم يوافق الجهاز الآخر على تبديل الأدوار', 'sys'); }
  });
  peer.pc.onconnectionstatechange = async () => {
    const s = peer.pc.connectionState;
    if (s === 'connected') { restarts = 0; tune(); }
    if (s === 'failed') { if (restarts++ < 2) await offer({ iceRestart: true }); else desk.call('session:end'); }
  };
  if (mode === 'control') { withSound = perms.sound; await capture(); }
  await offer();

  $('end').addEventListener('click', () => desk.call('session:end'));
  $('control').addEventListener('change', async () => {
    perms = await desk.call('host:perms', { ...perms, control: $('control').checked });
    showPerms();
    sendInfo();
  });
  $('swap').addEventListener('click', () => { if (peer.send({ k: 'switch-ask' })) { $('swap').disabled = true; peer.say('أُرسل طلب التبديل، بانتظار الموافقة', 'sys'); } });
})();
