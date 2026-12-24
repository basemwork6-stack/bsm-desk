// BSM Desk numbers server on Cloudflare. It only relays short encrypted
// messages between device numbers; screens, calls and files never pass here.
import { DurableObject } from 'cloudflare:workers';

const ID = /^[1-9]\d{8}$/;

// One object per device number; it holds that device's connections.
export class Device extends DurableObject {
  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    if (this.ctx.getWebSockets().length >= 8) return new Response('busy', { status: 429 });
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify({ op: 'welcome', ice: [] }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > 65536) return ws.close(1009, 'too big');
    // A simple allowance per connection: 100 messages, refilled at 10 a second
    const now = Date.now();
    const a = ws.deserializeAttachment() || { left: 100, at: now };
    a.left = Math.min(100, a.left + (now - a.at) / 100) - 1;
    a.at = now;
    ws.serializeAttachment(a);
    if (a.left < 0) return ws.close(1008, 'rate');
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m?.op !== 'send' || !ID.test(m.to) || !m.msg) return;
    await this.env.DEVICE.get(this.env.DEVICE.idFromName(m.to)).deliver(JSON.stringify({ op: 'msg', msg: m.msg }));
  }

  deliver(text) {
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(text); } catch { /* closing */ } }
  }

  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* closed */ } }
  webSocketError() {}
}

export default {
  async fetch(request, env) {
    const id = new URL(request.url).searchParams.get('id') || '';
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('BSM Desk server is running\n');
    if (!ID.test(id)) return new Response('bad number', { status: 400 });
    return env.DEVICE.get(env.DEVICE.idFromName(id)).fetch(request);
  },
};
