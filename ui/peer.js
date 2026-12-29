'use strict';
// Everything both sides of a session share: the connection, chat, files, clipboard.
const $ = (id) => document.getElementById(id);
const CHUNK = 64 * 1024;
const WINDOW = 8 * 1024 * 1024;
const sizeText = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);

class Peer extends EventTarget {
  constructor(info) {
    super();
    this.pc = new RTCPeerConnection({ iceServers: info.ice, bundlePolicy: 'max-bundle' });
    relayWhenNeeded(this.pc, 0);
    this.ctl = this.pc.createDataChannel('ctl', { negotiated: true, id: 1 });
    this.file = this.pc.createDataChannel('file', { negotiated: true, id: 2 });
    this.file.binaryType = 'arraybuffer';
    this.early = [];
    this.queue = [];
    this.incoming = null;
    this.work = Promise.resolve();
    this.pc.onicecandidate = ({ candidate }) => { if (candidate) desk.call('session:signal', { type: 'ice', c: candidate.toJSON() }); };
    this.ctl.onopen = () => { desk.call('session:clip-start'); this.emit('open'); };
    this.ctl.onmessage = ({ data }) => { try { this.onCtl(JSON.parse(data)); } catch (e) { console.error(e); } };
    // Handled strictly one after another: chunks must be written in order
    this.file.onmessage = ({ data }) => { this.work = this.work.then(() => this.onFile(data)).catch((e) => console.error(e)); };
    desk.on('clip', (t) => this.send({ k: 'clip', t }));
    $('compose').addEventListener('submit', (e) => {
      e.preventDefault();
      const t = $('text').value.trim().slice(0, 4000);
      if (t && this.send({ k: 'chat', t })) { this.say(t, 'mine'); $('text').value = ''; }
    });
    $('print').addEventListener('click', () => $('papers').click());
    $('papers').addEventListener('change', () => { this.sendFiles([...$('papers').files], true); $('papers').value = ''; });
    // Printed here on the "BSM Desk" printer: goes to the other computer
    desk.on('print', async () => {
      const r = await fetch('doc');
      if (r.ok) this.sendFiles([new File([await r.blob()], `طباعة ${new Date().toLocaleTimeString('en-GB').replaceAll(':', '-')}.pdf`)], true);
    });
    $('pick').addEventListener('click', () => $('files').click());
    $('files').addEventListener('change', () => { this.sendFiles([...$('files').files]); $('files').value = ''; });
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  send(m) {
    if (this.ctl.readyState !== 'open') return false;
    this.ctl.send(JSON.stringify(m));
    return true;
  }

  async signal(m) {
    if (m.type === 'sdp') {
      await this.pc.setRemoteDescription(m.d);
      // Order fixed by the host: screen, voice, camera, sound. Voice and camera carry both ways.
      if (m.d.type === 'offer') for (const t of this.pc.getTransceivers().slice(1, 3)) t.direction = 'sendrecv';
      for (const c of this.early.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
      if (m.d.type === 'offer') {
        await this.pc.setLocalDescription();
        desk.call('session:signal', { type: 'sdp', d: this.pc.localDescription.toJSON() });
      }
    } else if (m.type === 'ice') {
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(m.c).catch(() => {});
      else this.early.push(m.c);
    }
  }

  onCtl(m) {
    if (m.k === 'chat' && typeof m.t === 'string') { this.say(m.t.slice(0, 4000)); this.emit('activity'); }
    else if (m.k === 'clip') desk.call('session:clip-set', m.t);
    else this.emit('ctl', m);
  }

  say(text, cls = '') {
    const d = document.createElement('div');
    d.className = `msg ${cls}`;
    d.dir = 'auto';
    d.textContent = text;
    this.log(d);
  }

  log(el) { $('log').append(el); el.scrollIntoView({ block: 'end' }); }

  row(name, size, out) {
    const d = document.createElement('div');
    d.className = 'file';
    const n = document.createElement('div');
    n.className = 'name';
    n.dir = 'auto';
    n.textContent = n.title = name;
    const p = document.createElement('progress');
    p.max = size || 1;
    p.value = 0;
    const foot = document.createElement('div');
    foot.className = 'row';
    const s = document.createElement('span');
    s.className = 'mute grow';
    const x = document.createElement('button');
    x.className = 'link';
    x.textContent = 'إلغاء';
    foot.append(s, x);
    d.append(n, p, foot);
    this.log(d);
    const verb = out ? 'إرسال' : 'استلام';
    s.textContent = `${verb} · ${sizeText(size)}`;
    return {
      cancel: x,
      progress: (v) => { p.value = v; s.textContent = `${verb} ${size ? Math.floor((v / size) * 100) : 100}% من ${sizeText(size)}`; },
      finish: (text, open) => {
        p.hidden = true;
        s.textContent = text;
        x.hidden = !open;
        if (open) { const b = x.cloneNode(); b.hidden = false; b.textContent = 'فتح المجلد'; b.addEventListener('click', () => desk.call('file:folder')); x.replaceWith(b); }
      },
    };
  }

  // ---- sending ----
  // "to" is a folder on the other computer, if not the usual one
  sendFiles(files, print = false, to = '') {
    if (this.file.readyState !== 'open') return;
    this.emit('activity');
    for (const f of files) {
      const job = { f, print, to, id: crypto.randomUUID(), ui: this.row(f.name, f.size, true), acked: 0 };
      job.ui.cancel.addEventListener('click', () => { job.stop = 'أُلغي الإرسال'; job.wake?.(); if (this.queue.indexOf(job) > 0) { this.queue.splice(this.queue.indexOf(job), 1); job.ui.finish(job.stop); } });
      this.queue.push(job);
    }
    if (!this.pumping) this.pump();
  }

  async pump() {
    this.pumping = true;
    while (this.queue.length) {
      const job = this.queue[0];
      try { await this.sendOne(job); } catch (e) { console.error(e); job.stop ||= 'تعذّر إرسال الملف. إن كان مجلدًا فاضغطه أولًا في ملف ZIP'; this.fileMsg({ f: 'abort', id: job.id }); }
      job.ui.finish(job.stop || (job.print ? 'وصل المستند، وفُتحت نافذة الطباعة على الجهاز الآخر' : 'وصل الملف إلى الجهاز الآخر'));
      if (!job.stop) this.emit('sent', job.to);
      this.queue.shift();
    }
    this.pumping = false;
  }

  fileMsg(m) { if (this.file.readyState === 'open') this.file.send(JSON.stringify(m)); }

  async sendOne(job) {
    const { f, id } = job;
    const until = (ok) => new Promise((resolve) => {
      job.wake = () => { if (job.stop || ok()) { job.wake = null; resolve(); } };
      job.wake();
    });
    await f.slice(0, 1).arrayBuffer(); // fails early for folders and unreadable files
    this.fileMsg({ f: 'offer', id, name: f.name, size: f.size, print: job.print, to: job.to || undefined });
    const late = setTimeout(() => { job.stop ||= 'لم يرد الجهاز الآخر على الملف. أعد الاتصال ثم أرسله من جديد'; job.wake?.(); }, 20000);
    await until(() => job.ready);
    clearTimeout(late);
    let sent = 0;
    while (sent < f.size && !job.stop) {
      const block = await f.slice(sent, sent + CHUNK * 16).arrayBuffer();
      if (!block.byteLength) throw new Error('shorter than it was');
      for (let o = 0; o < block.byteLength && !job.stop; o += CHUNK) {
        if (this.file.readyState !== 'open') throw new Error('closed');
        this.file.send(block.slice(o, o + CHUNK));
        sent += Math.min(CHUNK, block.byteLength - o);
        await until(() => sent - job.acked < WINDOW);
      }
    }
    if (job.stop) { this.fileMsg({ f: 'abort', id }); return; }
    this.fileMsg({ f: 'end', id });
    await until(() => job.done);
  }

  // ---- receiving ----
  async onFile(data) {
    if (typeof data !== 'string') {
      const r = this.incoming;
      if (!r) return;
      // Written in larger blocks, which is several times faster
      r.held.push(data);
      r.heldBytes += data.byteLength;
      if (r.heldBytes < CHUNK * 16 && r.got + r.heldBytes < r.size) return;
      const block = new Blob(r.held);
      r.held = [];
      r.heldBytes = 0;
      try {
        r.got = await desk.write(r.id, block);
        this.fileMsg({ f: 'ack', id: r.id, n: r.got });
        r.ui.progress(r.got);
      } catch { this.refuse(r, 'تعذّر حفظ الملف'); }
      return;
    }
    const m = JSON.parse(data);
    const job = this.queue[0]?.id === m.id ? this.queue[0] : null;
    const r = this.incoming?.id === m.id ? this.incoming : null;
    if (m.f === 'offer') {
      try {
        const name = await desk.call('file:begin', m.id, m.name, m.size, typeof m.to === 'string' ? m.to : '');
        this.incoming = { print: m.print === true, id: m.id, size: m.size, to: m.to, got: 0, held: [], heldBytes: 0, ui: this.row(name, m.size, false) };
        const me = this.incoming;
        me.ui.cancel.addEventListener('click', () => this.refuse(me, 'أُلغي الاستلام'));
        this.fileMsg({ f: 'ready', id: m.id });
        this.emit('activity');
      } catch (e) { this.fileMsg({ f: 'no', id: m.id, why: e.message }); }
    } else if (m.f === 'ready' && job) { job.ready = true; job.wake?.(); }
    else if (m.f === 'ack' && job) { job.acked = m.n; job.ui.progress(m.n); job.wake?.(); }
    else if (m.f === 'done' && job) { job.done = true; job.wake?.(); }
    else if (m.f === 'no' && job) { job.stop = !m.why || m.why === 'not allowed' ? 'استقبال الملفات غير مسموح على الجهاز الآخر' : `لم يستطع الجهاز الآخر حفظ الملف: ${m.why}`; job.wake?.(); }
    else if (m.f === 'end' && r) {
      this.incoming = null;
      try { 
        await desk.call('file:end', r.id);
        r.ui.finish(r.to ? `حُفظ في ${r.to}` : 'حُفظ في التنزيلات، مجلد BSM Desk', !r.to);
        this.fileMsg({ f: 'done', id: r.id });
        if (r.print) desk.call('file:print', r.id).catch(() => this.say('لا يمكن طباعة هذا النوع من الملفات مباشرة. افتحه واطبعه من برنامجه', 'sys'));
      }
      catch { r.ui.finish('لم يكتمل الملف'); this.fileMsg({ f: 'no', id: r.id }); }
    } else if (m.f === 'abort' && r) { this.incoming = null; await desk.call('file:abort', r.id); r.ui.finish('ألغى الجهاز الآخر الإرسال'); }
  }

  refuse(r, text) {
    if (this.incoming === r) this.incoming = null;
    desk.call('file:abort', r.id);
    this.fileMsg({ f: 'no', id: r.id });
    r.ui.finish(text);
  }
}
