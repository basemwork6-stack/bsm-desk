'use strict';
// Capturing a screen: used by the host window, and by the small window that
// each further screen gets.
const QUALITY = {
  smooth: { rate: 2.5e6, scale: 1.5 },
  balanced: { rate: 8e6, scale: 1 },
  sharp: { rate: 16e6, scale: 1 },
};
const RATES = [5, 8, 11, 15, 20, 30]; // pictures a second

// The first of these that both computers have. AV1 needs a fraction of the
// data of the others for text and windows, which decides on a mobile network.
function preferCodecs(transceiver) {
  const all = RTCRtpSender.getCapabilities('video').codecs;
  const order = desk.phone ? ['video/VP8', 'video/H264'] : ['video/AV1', 'video/VP9', 'video/VP8']; // a phone's processor is weaker
  const rank = (c) => (order.indexOf(c.mimeType) + order.length + 1) % (order.length + 1);
  transceiver.setCodecPreferences([...all].sort((a, b) => rank(a) - rank(b)));
}

// Sends a screen as fast as the network takes it. Too many pictures for a slow
// network wait in line, and everything is then seen seconds late; so the
// number of pictures follows how long they wait before they leave.
class ScreenSender {
  constructor(pc, transceiver) {
    this.pc = pc;
    this.sender = transceiver.sender;
    this.quality = 'balanced';
    this.active = true;
    this.step = 3;
    this.calm = 0;
    this.ticks = 0;
    preferCodecs(transceiver);
    this.timer = setInterval(() => { if (pc.connectionState === 'closed') clearInterval(this.timer); else this.watch().catch(() => {}); }, 1000);
  }

  async tune() {
    const q = QUALITY[this.quality];
    // 'detail' keeps letters sharp and lowers the number of pictures instead
    if (this.sender.track) this.sender.track.contentHint = 'detail';
    const p = this.sender.getParameters();
    if (!p.encodings?.length) return;
    Object.assign(p.encodings[0], { active: this.active, maxBitrate: q.rate, maxFramerate: RATES[this.step], scaleResolutionDownBy: q.scale });
    if (this.codec) p.encodings[0].codec = this.codec;
    p.degradationPreference = 'maintain-resolution';
    await this.sender.setParameters(p);
  }

  async watch() {
    const all = await this.pc.getStats();
    let out;
    let pair;
    for (const r of (await this.sender.getStats()).values()) if (r.type === 'outbound-rtp') out = r;
    for (const r of all.values()) if (r.type === 'candidate-pair' && r.nominated) pair = r;
    if (!out || !pair) return;
    const was = this.was || out;
    this.was = out;
    const packets = out.packetsSent - was.packetsSent;
    const frames = out.framesEncoded - was.framesEncoded;
    const wait = packets > 0 ? ((out.totalPacketSendDelay - was.totalPacketSendDelay) / packets) * 1000 : 0;
    const work = frames > 0 ? ((out.totalEncodeTime - was.totalEncodeTime) / frames) * 1000 : 0;
    const codec = all.get(out.codecId)?.mimeType || '';
    let step = this.step;
    if (this.ticks < 4) { /* the first picture always waits */ }
    else if (wait > 500) step -= 2;
    else if (wait > 150 || work * RATES[step] > 800) step--;
    // Faster again only when it was busy and nothing waited for a while
    if (step < this.step) this.calm = 0;
    else if (wait < 100 && work * RATES[step] < 500 && frames > RATES[step] * 0.6 && ++this.calm >= (wait < 20 ? 1 : 3)) { step++; this.calm = 0; }
    step = Math.min(RATES.length - 1, Math.max(0, step));
    // A computer too weak for this codec gets the lightest one
    this.slow = work > 120 ? (this.slow || 0) + 1 : 0;
    const light = this.slow >= 4 && !this.codec && codec !== 'video/VP8' && this.sender.getParameters().codecs?.find((c) => c.mimeType === 'video/VP8');
    if (light) { this.codec = light; desk.call('session:log', `screen: ${codec} takes ${Math.round(work)} ms a picture, using VP8`); }
    if (step !== this.step || light) { this.step = step; await this.tune(); }
    if (this.ticks++ % 20 === 5 || light) {
      const kind = (id) => all.get(id)?.candidateType;
      desk.call('session:log', `screen: ${codec} ${out.frameWidth}x${out.frameHeight} ${frames}/${RATES[this.step]} fps, ${Math.round(((out.bytesSent - was.bytesSent) * 8) / 1000)} of ${Math.round((pair.availableOutgoingBitrate || 0) / 1000)} kbit/s, waits ${Math.round(wait)} ms, encodes ${Math.round(work)} ms, round trip ${Math.round((pair.currentRoundTripTime || 0) * 1000)} ms, ${kind(pair.localCandidateId)}-${kind(pair.remoteCandidateId)}, ${out.encoderImplementation || ''} ${out.qualityLimitationReason}`);
    }
  }
}

// The screen of this phone. A web view can't capture it, so the program does
// and gives one picture after the other; here they become a video track.
async function phoneScreen() {
  const canvas = document.createElement('canvas');
  let track;
  let writer;
  let paint;
  if (window.MediaStreamTrackGenerator) {
    track = new MediaStreamTrackGenerator({ kind: 'video' });
    writer = track.writable.getWriter();
  } else {
    paint = canvas.getContext('2d');
    [track] = canvas.captureStream(0).getVideoTracks();
  }
  let seen = 0;
  let last;
  const step = async () => {
    const r = await fetch(`picture?after=${seen}`);
    if (r.status === 200) {
      seen = Number(r.headers.get('X-Picture'));
      const next = await createImageBitmap(await r.blob());
      last?.close();
      last = next;
    } else if (r.status !== 204) return false;
    if (!last) return true;
    // Sent again when nothing moved, for one who has just come or missed a part
    if (writer) await writer.write(new VideoFrame(last, { timestamp: Math.round(performance.now() * 1000) }));
    else {
      if (canvas.width !== last.width || canvas.height !== last.height) Object.assign(canvas, { width: last.width, height: last.height });
      paint.drawImage(last, 0, 0);
      track.requestFrame();
    }
    return true;
  };
  // Nobody takes pictures from the track before it is being sent, so this isn't waited for
  (async () => {
    try { while (track.readyState === 'live' && await step()); } catch (e) { desk.call('session:log', `phone screen: ${e}`); }
    last?.close();
    if (track.readyState === 'live') { track.stop(); track.dispatchEvent(new Event('ended')); }
  })();
  return { track, noise: null };
}

// Needs a user gesture, which the program provides after its own approval step
async function grabScreen(withSound) {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: 'monitor', frameRate: { ideal: 30, max: 30 } }, audio: withSound && { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: withSound ? 'include' : 'exclude' });
  const [track] = stream.getVideoTracks();
  const [noise] = stream.getAudioTracks();
  const s = track.getSettings();
  if ((s.displaySurface || 'monitor') !== 'monitor') { track.stop(); noise?.stop(); throw new Error('not a screen'); }
  await desk.call('capture:source', s.deviceId || '', s.width || 0, s.height || 0);
  return { track, noise };
}
