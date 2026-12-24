'use strict';
// window.desk: how the pages talk to the program around them.
(() => {
  const waiting = new Map();
  const listeners = new Map();
  const early = [];
  let last = 0;
  const post = window.chrome?.webview ? (s) => window.chrome.webview.postMessage(s) : (s) => window.__post(s);
  window.__reply = (id, ok, value) => {
    const w = waiting.get(id);
    waiting.delete(id);
    if (ok) w?.resolve(value); else w?.reject(new Error(value));
  };
  window.__event = (name, data) => { const f = listeners.get(name); if (f) f(data); else early.push([name, data]); };
  // The program compares this with the screen's scale and corrects the zoom
  window.__ratio = () => { if (window.chrome?.webview) post(`ratio ${window.devicePixelRatio}`); };
  window.desk = {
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
