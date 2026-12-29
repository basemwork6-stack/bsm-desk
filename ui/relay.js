'use strict';
// Where the two networks allow no direct path, this computer's own program
// stands in for the other device and carries the packets through the server.
// ch: 0 is the session, 1 a further screen.
function relayWhenNeeded(pc, ch) {
  let used = false;
  let timer = 0;
  const add = async () => {
    timer = 0;
    if (pc.signalingState === 'closed' || pc.connectionState === 'connected' || !pc.remoteDescription) return;
    const list = await desk.call('session:relay', ch).catch(() => []);
    used = list.length > 0;
    for (const candidate of list) await pc.addIceCandidate({ candidate, sdpMid: '0', sdpMLineIndex: 0 }).catch(console.error);
  };
  const soon = (ms) => { clearTimeout(timer); timer = setTimeout(add, ms); };
  pc.addEventListener('signalingstatechange', () => { if (pc.signalingState === 'stable') soon(used ? 0 : 2500); });
  pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'disconnected') soon(used ? 6000 : 1500); });
}
