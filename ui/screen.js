'use strict';
// One further screen, sent to the visitor over a connection of its own.
let quality = 'balanced';
let pc;
let out;
const tune = () => { out.quality = quality; return out.tune(); };
const early = [];
const fail = (e) => desk.call('screen:end', String(e));
window.startCapture = async () => {
  try {
    const { track } = await grabScreen(false);
    track.onended = () => fail('ended');
    const { ice } = await desk.call('screen:info');
    pc = new RTCPeerConnection({ iceServers: ice });
    relayWhenNeeded(pc, 1);
    pc.onicecandidate = ({ candidate }) => { if (candidate) desk.call('screen:signal', { type: 'ice', c: candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') tune();
      if (pc.connectionState === 'failed') fail('connection failed');
    };
    track.contentHint = 'detail';
    out = new ScreenSender(pc, pc.addTransceiver(track, { direction: 'sendonly' }));
    await pc.setLocalDescription();
    desk.call('screen:signal', { type: 'sdp', d: pc.localDescription.toJSON() });
  } catch (e) { fail(e); }
};
desk.on('signal', async (m) => {
  if (m.type === 'quality' && Object.hasOwn(QUALITY, m.q)) { quality = m.q; if (out) tune(); }
  else if (m.type === 'sdp') { await pc.setRemoteDescription(m.d); for (const c of early.splice(0)) await pc.addIceCandidate(c).catch(() => {}); }
  else if (m.type === 'ice') { if (pc?.remoteDescription) await pc.addIceCandidate(m.c).catch(() => {}); else early.push(m.c); }
});
desk.call('screen:capture').catch(fail);
