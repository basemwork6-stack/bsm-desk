'use strict';
// Voice and video calls inside a session. The microphone and camera open only
// after the person at this computer starts or answers a call.
function setupCall(peer) {
  let state = 'idle'; // idle | calling | ringing | live
  let wantVideo = false;
  let mic = null;
  let cam = null;
  let timer;
  const senders = () => peer.pc.getTransceivers().slice(1, 3).map((t) => t.sender);
  const say = (t) => peer.say(t, 'sys');

  function show(text) {
    $('call').hidden = state === 'idle';
    $('callbar').hidden = state !== 'idle';
    $('ring').hidden = state !== 'ringing';
    $('incall').hidden = state !== 'live' && state !== 'calling';
    $('mute').hidden = $('cam').hidden = state !== 'live';
    if (peer.noCamera) $('cam').hidden = true;
    if (text !== undefined) $('calltext').textContent = text;
  }

  function faces() {
    const theirs = state === 'live' && peer.theirCam;
    $('faces').hidden = !(theirs || cam);
    $('face').classList.toggle('off', !theirs);
    $('self').classList.toggle('off', !cam);
    $('cam').setAttribute('aria-pressed', !!cam);
  }

  async function camera(on) {
    if (on && peer.noCamera) return;
    if (on && !cam) {
      let track;
      try { [track] = (await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { max: 24 } } })).getVideoTracks(); } catch { say('تعذّر فتح الكاميرا على هذا الجهاز'); }
      if (track && (state !== 'live' || cam)) { track.stop(); return; }
      cam = track || null;
    } else if (!on && cam) { cam.stop(); cam = null; }
    await senders()[1].replaceTrack(cam);
    $('self').srcObject = cam && new MediaStream([cam]);
    peer.send({ k: 'call-cam', on: !!cam });
    faces();
  }

  async function begin() {
    clearTimeout(timer);
    state = 'live';
    peer.theirCam = false;
    show('المكالمة جارية');
    const [, audio, video] = peer.pc.getTransceivers();
    $('voice').srcObject = new MediaStream([audio.receiver.track]);
    $('face').srcObject = new MediaStream([video.receiver.track]);
    $('mute').setAttribute('aria-pressed', 'false');
    faces();
    let track;
    try { [track] = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })).getAudioTracks(); } catch { say('تعذّر فتح الميكروفون على هذا الجهاز. ستسمع الطرف الآخر فقط'); }
    if (state !== 'live') { track?.stop(); return; }
    mic = track || null;
    await senders()[0].replaceTrack(mic);
    if (wantVideo) await camera(true);
  }

  function stop(text) {
    if (state === 'idle') return;
    clearTimeout(timer);
    state = 'idle';
    mic?.stop();
    cam?.stop();
    mic = cam = null;
    peer.theirCam = false;
    if (peer.pc.signalingState !== 'closed') for (const s of senders()) s.replaceTrack(null).catch(() => {});
    for (const id of ['voice', 'face', 'self']) $(id).srcObject = null;
    faces();
    show('');
    if (text) say(text);
  }

  function call(video) {
    if (state !== 'idle' || !peer.send({ k: 'call', v: video })) return;
    state = 'calling';
    wantVideo = video;
    show('جارٍ الاتصال بالطرف الآخر…');
    timer = setTimeout(() => { peer.send({ k: 'call-end' }); stop('لم يرد الطرف الآخر'); }, 45000);
  }

  peer.hangUp = () => { if (state !== 'idle') { peer.send({ k: 'call-end' }); stop('انتهت المكالمة'); } };
  // The person already agreed to this call when accepting the connection
  let expected = false;
  peer.expectCall = () => { expected = true; };
  peer.startCall = call;
  $('callvoice').addEventListener('click', () => call(false));
  $('callvideo').addEventListener('click', () => call(true));
  $('hang').addEventListener('click', peer.hangUp);
  $('callno').addEventListener('click', () => { peer.send({ k: 'call-no' }); stop(''); });
  $('callyes').addEventListener('click', () => { if (state === 'ringing' && peer.send({ k: 'call-yes' })) begin(); });
  $('cam').addEventListener('click', () => camera(!cam));
  $('mute').addEventListener('click', () => {
    if (!mic) return;
    mic.enabled = !mic.enabled;
    $('mute').setAttribute('aria-pressed', !mic.enabled);
  });

  peer.addEventListener('ctl', ({ detail: m }) => {
    if (m.k === 'call') {
      // Both called at the same moment: the calls answer each other
      if (state === 'calling') { peer.send({ k: 'call-yes' }); begin(); return; }
      if (state !== 'idle') return;
      state = 'ringing';
      wantVideo = !!m.v;
      if (expected) { expected = false; peer.send({ k: 'call-yes' }); begin(); return; }
      show(m.v && !peer.noCamera ? 'مكالمة فيديو واردة. عند الرد تُفتح الكاميرا والميكروفون.' : 'مكالمة صوتية واردة');
      peer.emit('activity');
    } else if (m.k === 'call-yes' && state === 'calling') begin();
    else if (m.k === 'call-no' && state === 'calling') stop('لم يقبل الطرف الآخر المكالمة');
    else if (m.k === 'call-end') stop('انتهت المكالمة');
    else if (m.k === 'call-cam') { peer.theirCam = !!m.on; faces(); }
  });
  show('');
}
