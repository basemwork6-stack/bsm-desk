'use strict';
// window.desk: how the pages talk to the program around them. Everything goes
// over a socket and not through the window, see bus.go.
(() => {
  const waiting = new Map();
  const listeners = new Map();
  const early = [];
  const unsent = [];
  let last = 0;
  let socket;
  const post = (s) => { if (socket.readyState === WebSocket.OPEN) socket.send(s); else unsent.push(s); };
  function open() {
    socket = new WebSocket(new URL('bus', location.href.replace(/^http/, 'ws')));
    socket.onopen = () => { for (const s of unsent.splice(0)) socket.send(s); };
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(data);
      if (m.e) { const f = listeners.get(m.e); if (f) f(m.d); else early.push([m.e, m.d]); return; }
      const w = waiting.get(m.r);
      waiting.delete(m.r);
      if (m.ok) w?.resolve(m.v ?? null); else w?.reject(new Error(m.v));
    };
    socket.onclose = () => setTimeout(open, 300);
  }
  open();
  // The program compares this with the screen's scale and corrects the zoom
  window.__ratio = () => window.parent === window && window.chrome?.webview?.postMessage(`ratio ${window.devicePixelRatio}`);
  window.desk = {
    phone: /BSMDeskPhone/.test(navigator.userAgent),
    call: (name, ...args) => new Promise((resolve, reject) => {
      const id = ++last;
      waiting.set(id, { resolve, reject });
      post(JSON.stringify({ id, name, args }));
    }),
    input: (event) => post(JSON.stringify({ id: 0, name: 'host:input', args: [event] })),
    on: (name, f) => {
      listeners.set(name, f);
      for (let i = 0; i < early.length;) { if (early[i][0] === name) f(early.splice(i, 1)[0][1]); else i++; }
    },
    write: async (id, data) => {
      const r = await fetch(`file/${id}`, { method: 'POST', body: data });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
  };
  window.addEventListener('DOMContentLoaded', window.__ratio);
})();
