// BSM Desk numbers server on Cloudflare. It relays short encrypted messages
// between device numbers. Where two networks allow no direct path, it also
// carries the session itself, which the devices encrypt between themselves.
import { DurableObject } from 'cloudflare:workers';

const ID = /^[1-9]\d{8}$/;
const TOKEN = /^[0-9a-f]{48}$/;

// One object per device number; it holds that device's connections.
export class Device extends DurableObject {
  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    // A device that slept or changed networks leaves dead connections behind: the oldest make room
    const open = this.ctx.getWebSockets().map((ws) => [ws.deserializeAttachment()?.since || 0, ws]).sort((a, b) => a[0] - b[0]);
    for (const [, ws] of open.slice(0, Math.max(0, open.length - 5))) { try { ws.close(1000, 'replaced'); } catch { /* closing */ } }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ left: 100, at: Date.now(), since: Date.now() });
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
    const heard = await this.env.DEVICE.get(this.env.DEVICE.idFromName(m.to)).deliver(JSON.stringify({ op: 'msg', msg: m.msg }));
    if (!heard) { try { ws.send(JSON.stringify({ op: 'absent', to: m.to })); } catch { /* closing */ } }
  }

  deliver(text) {
    let heard = 0;
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(text); heard++; } catch { /* closing */ } }
    return heard;
  }

  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* closed */ } }
  webSocketError() {}
}

// One object per session that needs it, holding both sides. The object named
// "usage" counts for all of them, so that the free share of a day always leaves
// enough for the numbers themselves.
const DAY = 1_200_000; // messages; the free plan has 2,000,000
const STEP = 500;

export class Relay extends DurableObject {
  count = 0;

  async fetch(request) {
    if (await this.spent(0)) return new Response('used up', { status: 503 });
    const id = new URL(request.url).searchParams.get('id');
    for (const ws of this.ctx.getWebSockets(id)) { try { ws.close(1000, 'replaced'); } catch { /* closing */ } }
    if (this.ctx.getWebSockets().filter((ws) => ws.readyState === 1).length >= 2) return new Response('busy', { status: 409 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [id]);
    return new Response(null, { status: 101, webSocket: client });
  }

  spent(n) { return this.env.RELAY.get(this.env.RELAY.idFromName('usage')).use(n); }

  async use(n) {
    const day = new Date().toISOString().slice(0, 10);
    let u = await this.ctx.storage.get('u');
    if (u?.day !== day) u = { day, n: 0 };
    u.n += n;
    if (n) await this.ctx.storage.put('u', u);
    return u.n >= DAY;
  }

  async webSocketMessage(ws, data) {
    if (typeof data === 'string' || data.byteLength > 131072) return ws.close(1009, 'too big');
    for (const other of this.ctx.getWebSockets()) if (other !== ws) { try { other.send(data); } catch { /* closing */ } }
    if (++this.count % STEP) return;
    if (await this.spent(STEP)) for (const x of this.ctx.getWebSockets()) x.close(4001, 'used up');
  }

  webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* closed */ } }
  webSocketError() {}
}

export default {
  async fetch(request, env) {
    const q = new URL(request.url).searchParams;
    const id = q.get('id') || '';
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('BSM Desk server is running\n');
    if (!ID.test(id)) return new Response('bad number', { status: 400 });
    if (!q.has('relay')) return env.DEVICE.get(env.DEVICE.idFromName(id)).fetch(request);
    if (!TOKEN.test(q.get('relay'))) return new Response('bad relay', { status: 400 });
    return env.RELAY.get(env.RELAY.idFromName(q.get('relay'))).fetch(request);
  },
};
