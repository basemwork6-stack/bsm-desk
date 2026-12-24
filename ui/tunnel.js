'use strict';
// One connection of a tunnel: passes on what the program's socket and the
// connection between the two computers say to each other, see tunnel.go.
function joinTunnel(channel, query) {
  const ws = new WebSocket(new URL(`tunnel?${query}`, location.href.replace(/^http/, 'ws')));
  channel.binaryType = ws.binaryType = 'arraybuffer';
  const pass = (from, to, open) => {
    const held = [];
    const send = (d) => { try { to.send(d); } catch { from.close(); to.close(); } };
    from.addEventListener('message', ({ data }) => { if (open()) send(data); else held.push(data); });
    to.addEventListener('open', () => { for (const d of held.splice(0)) send(d); });
    from.addEventListener('close', () => to.close());
  };
  pass(ws, channel, () => channel.readyState === 'open');
  pass(channel, ws, () => ws.readyState === WebSocket.OPEN);
}
