'use strict';
// Two copies of the program on two virtual screens, with their pages in a real
// Chromium started with the same switches as on Windows. Needs Xvfb, openbox, xdotool, xev, xclip.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const assert = require('node:assert');
const { chromium } = require('playwright-core');

// PART=1 is the control session, PART=2 the rest; both can run at once with different DISPLAY_BASE
const PART = process.env.PART;
const SERVER = process.env.SERVER || '';
const D = Number(process.env.DISPLAY_BASE || 81);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bsm2-'));
const shots = process.env.SHOTS || root;
fs.mkdirSync(shots, { recursive: true });
const procs = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 15000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(100); }
};
const step = (t) => console.log(`ok  ${t}`);

async function machine(name, display, owner, phone, net) {
  procs.push(spawn('Xvfb', [display, '-screen', '0', '1280x800x24'], { stdio: 'ignore' }));
  await sleep(600);
  const shape = path.join(root, `${name}-cursor`);
  fs.writeFileSync(shape, 'default');
  // xclip that hangs while a file named "stuck" exists, like a program that never hands over what it copied
  const bin = path.join(root, `${name}-bin`);
  const stuck = path.join(root, `${name}-stuck`);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'xclip'), `#!/bin/sh\n[ -e ${stuck} ] && exec sleep 100\nexec /usr/bin/xclip "$@"\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, BSM_CURSOR: shape, DISPLAY: display, LC_ALL: 'C.UTF-8', BSM_DOWNLOADS: path.join(root, name), BSM_PHONE: phone ? '1' : '' };
  procs.push(spawn('openbox', [], { env, stdio: 'ignore' }));
  const dir = path.join(root, `${name}-data`);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ name, server: SERVER, perms: { control: true, clipboard: true, files: true, lock: !!process.env.LOCK } }));
  if (owner) { fs.mkdirSync(path.join(root, name), { recursive: true }); fs.copyFileSync(process.env.OWNER_KEY, path.join(root, name, 'BSM-Desk-license.key')); }
  // net is a network namespace: a network of its own
  let exe = process.env.CHROME;
  if (net) { exe = path.join(bin, 'chrome'); fs.writeFileSync(exe, `#!/bin/sh\nexec ip netns exec ${net} ${process.env.CHROME} "$@"\n`, { mode: 0o755 }); }
  const browser = await chromium.launch({
    headless: false, env, executablePath: exe,
    args: ['--no-sandbox', '--auto-select-desktop-capture-source=creen', '--lang=en-US', ...(process.env.REAL_SCREEN ? [] : ['--use-fake-device-for-media-stream']), '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion'],
  });
  const ctx = await browser.newContext({ ...(phone ? { viewport: { width: 360, height: 720 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile Safari/537.36 BSMDeskPhone' } : { viewport: null }), permissions: ['microphone', 'camera'] });
  let child;
  const pages = new Map();
  const tell = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const run = (...more) => {
    child = spawn(net ? 'ip' : process.env.APP, [...(net ? ['netns', 'exec', net, process.env.APP] : []), '-data', dir, ...more], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    procs.push(child);
    readline.createInterface({ input: child.stdout }).on('line', heard);
  };
  // Another copy takes over, as when the program starts again as administrator
  const replace = async (...more) => {
    child.stdin.removeAllListeners('error');
    child.stdin.on('error', () => {});
    child.kill('SIGKILL');
    for (const p of [...pages.values()]) await (await p).close();
    pages.clear();
    run(...more);
  };
  const heard = (line) => {
    const m = JSON.parse(line);
    if (m.op === 'open') {
      pages.set(m.id, (async () => {
        const p = await ctx.newPage();
        // As if the networks allowed nothing direct, for a server that can't be reached from a network made here
        if (process.env.NO_DIRECT) await p.addInitScript(() => { const add = RTCPeerConnection.prototype.addIceCandidate; RTCPeerConnection.prototype.addIceCandidate = function (c) { return c?.candidate?.includes('typ relay') ? add.call(this, c) : Promise.resolve(); }; });
        p.file = m.file;
        if (!process.env.REAL_SCREEN && !phone) await p.setViewportSize({ width: m.w, height: m.h });
        p.on('close', () => { pages.delete(m.id); tell({ op: 'closed', id: m.id }); });
        p.on('pageerror', (e) => console.log(`[${name} ${m.file}]`, e.message));
        if (process.env.DEBUG) p.on('console', (c) => console.log(`[${name} ${m.file}]`, c.text()));
        p.cdp = await ctx.newCDPSession(p);
        await p.goto(m.url);
        p.up = true;
        return p;
      })());
    } else {
      pages.get(m.id)?.then(async (p) => {
        if (m.op === 'eval') await p.cdp.send('Runtime.evaluate', { expression: m.js, userGesture: !!m.gesture });
        if (m.op === 'close') await p.close();
        if (m.op === 'size' && !process.env.REAL_SCREEN && !phone) await p.setViewportSize({ width: m.w, height: m.h });
      }).catch(() => {});
    }
  };
  run();
  // Sessions are tabs: frames inside the main page. This gives a frame what a page has.
  const mainPage = async () => { for (const x of pages.values()) { const p = await x; if (p.file === 'main.html') return p; } };
  const views = async () => (await mainPage())?.frames().filter((f) => f.url().endsWith('/view.html')) || [];
  const wrap = (f) => new Proxy(f, { get(t, k) {
    if (['screenshot', 'mouse', 'keyboard', 'bringToFront'].includes(k)) { const v = f.page()[k]; return typeof v === 'function' ? v.bind(f.page()) : v; }
    if (k === 'isClosed') return () => f.isDetached();
    const v = t[k];
    return typeof v === 'function' ? v.bind(t) : v;
  } });
  const page = (file) => until(`${name} ${file}`, async () => {
    if (file === 'view.html') { const f = (await views())[0]; return f && wrap(f); }
    for (const x of pages.values()) { const p = await x; if (p.file === file && !p.isClosed()) return p; }
  });
  const all = async (file) => (await Promise.all(pages.values())).filter((p) => p.file === file && !p.isClosed());
  const main = await page('main.html');
  await main.waitForFunction(() => /\d/.test(document.getElementById('myid').textContent));
  if (SERVER) await main.waitForFunction(() => document.getElementById('status').textContent === 'متصل بالإنترنت');
  return { tell, all, views: async () => (await views()).map(wrap), browser, replace, get child() { return child; }, name, shape, stuck, display, env, dir, main, page, id: (await main.textContent('#myid')).replace(/\s/g, ''), inbox: path.join(root, name, 'BSM Desk'), count: async () => pages.size + (await views()).length };
}
const prefs = async (m) => { await m.main.click('#mainmenu'); await m.main.click('[data-tab=prefs]'); };
const choose = async (v, menu, item) => { await v.click(menu); await v.click(item); };
const sh = (m, cmd, ...a) => execFileSync(cmd, a, { env: m.env, input: m.input }).toString();

// Two networks with no path between them, only to the server (test/far.sh makes them)
async function far() {
  const [A, B] = await Promise.all([machine('A', `:${D}`, false, false, 'bsm-a'), machine('B', `:${D + 1}`, false, false, 'bsm-b')]);
  // The server answers, the other network doesn't
  const reach = (url) => { try { execFileSync('ip', ['netns', 'exec', 'bsm-a', 'curl', '-s', '-m', '3', '--noproxy', '*', url], { stdio: 'ignore' }); return 0; } catch (e) { return e.status; } };
  const listener = spawn('ip', ['netns', 'exec', 'bsm-b', 'python3', '-m', 'http.server', '8123'], { stdio: 'ignore' });
  procs.push(listener);
  await sleep(1000);
  execFileSync('ip', ['netns', 'exec', 'bsm-b', 'curl', '-s', '-m', '3', '--noproxy', '*', 'http://10.78.2.2:8123/'], { stdio: 'ignore' });
  assert.equal(reach(SERVER.replace('ws', 'http')), 0);
  assert.notEqual(reach('http://10.78.2.2:8123/'), 0);
  const open = async (id) => {
    if (await A.main.isVisible('#hometab')) await A.main.click('#hometab');
    await A.main.fill('#peer', id);
    await A.main.click('#go');
    return A.page('view.html');
  };
  const kind = (v) => v.evaluate(async () => { const all = await peer.pc.getStats(); const t = [...all.values()].find((r) => r.type === 'transport'); return all.get(all.get(t.selectedCandidatePairId).remoteCandidateId).candidateType; });
  let v = await open(B.id);
  const start = Date.now();
  await (await B.page('ask.html')).click('#yes:enabled');
  await v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0);
  console.log(`connected in ${((Date.now() - start) / 1000).toFixed(1)} s, by ${await kind(v)}`);
  assert.equal(await kind(v), 'relay');
  step('a session without a direct path');
  await v.evaluate(() => peer.send({ k: 'm', x: 0.25, y: 0.5 }));
  await until('mouse', () => /x:3(19|20) y:(399|400)/.test(sh(B, 'xdotool', 'getmouselocation')), 5000);
  const data = require('crypto').randomBytes(12e6);
  const t0 = Date.now();
  await v.setInputFiles('#files', { name: 'far.bin', mimeType: 'text/plain', buffer: data });
  await until('file', () => { try { return fs.readFileSync(path.join(B.inbox, 'far.bin')).equals(data); } catch { return false; } }, 90000);
  console.log(`12 MB in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  await v.evaluate(() => peer.send({ k: 'screen', n: 2 }));
  await v.waitForFunction(() => screens.n === 2 && scr?.connectionState === 'connected', null, { timeout: 20000 });
  step('mouse, a file and a further screen through the server');

  // The way to the server breaks for a moment
  execFileSync('ip', ['netns', 'exec', 'bsm-b', 'ip', 'link', 'set', 'eth0', 'down']);
  await sleep(4000);
  execFileSync('ip', ['netns', 'exec', 'bsm-b', 'ip', 'link', 'set', 'eth0', 'up']);
  execFileSync('ip', ['netns', 'exec', 'bsm-b', 'ip', 'route', 'replace', 'default', 'via', '10.78.2.1']);
  await sleep(1000);
  await v.evaluate(() => peer.send({ k: 'm', x: 0.75, y: 0.5 }));
  await until('mouse again', () => { const x = sh(B, 'xdotool', 'getmouselocation').match(/x:(\d+)/)[1]; return x !== '320'; }, 60000);
  step('goes on after a short break');
  await v.click('#end');
  await until('ended', async () => await A.count() === 1 && await B.count() === 1);

  v = await open('999999999');
  await v.waitForFunction(() => document.getElementById('title').textContent.includes('غير متصل الآن'), null, { timeout: 15000 });
  await A.main.screenshot({ path: `${shots}/far-absent.png` });
  await v.click('#cancel');
  execFileSync('ip', ['netns', 'exec', 'bsm-a', 'ip', 'link', 'set', 'eth0', 'down']);
  await A.main.waitForSelector('#noserver:visible', { timeout: 90000 });
  await A.main.click('#hometab');
  await A.main.screenshot({ path: `${shots}/far-why.png` });
  execFileSync('ip', ['netns', 'exec', 'bsm-a', 'ip', 'link', 'set', 'eth0', 'up']);
  execFileSync('ip', ['netns', 'exec', 'bsm-a', 'ip', 'route', 'replace', 'default', 'via', '10.78.1.1']);
  await A.main.click('#retry');
  await A.main.waitForFunction(() => document.getElementById('status').textContent === 'متصل بالإنترنت', null, { timeout: 20000 });
  assert.equal(await A.main.isVisible('#noserver'), false);
  step('the reason is shown, and it comes back');
  console.log('ALL PASSED');
}

// Two devices in one at the same time, and one device in two, without a licence
async function several() {
  const [A, B, C] = await Promise.all([machine('A', `:${D}`), machine('B', `:${D + 1}`), machine('C', `:${D + 2}`)]);
  const open = async (from, to) => {
    if (await from.main.isVisible('#hometab')) await from.main.click('#hometab');
    await from.main.fill('#peer', to.id);
    await from.main.click('#go');
    return until('its window', async () => { for (const p of await from.views()) if (await p.evaluate((id) => info?.peerId === id, to.id).catch(() => false)) return p; });
  };
  const live = (v) => v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0 && peer.pc.connectionState === 'connected');
  const at = async (x, y) => until(`mouse at ${x}`, () => { const m = sh(A, 'xdotool', 'getmouselocation').match(/x:(\d+) y:(\d+)/); return Math.abs(m[1] - x) < 4 && Math.abs(m[2] - y) < 4; }, 5000);
  const hostOf = (m) => until(`${m.name} connected`, async () => { for (const p of await A.all('host.html')) if (await p.evaluate((id) => info?.peerId === id, m.id).catch(() => false)) return p; });

  const [vb, vc] = [await open(B, A), await open(C, A)];
  const asks = await until('both requests', async () => { const l = await A.all('ask.html'); return l.length === 2 && l; });
  for (const q of asks) await q.click('#yes:enabled');
  await live(vb);
  await live(vc);
  const [hb, hc] = [await hostOf(B), await hostOf(C)];
  step('two devices are let into one');

  await vb.evaluate(() => peer.send({ k: 'm', x: 0.25, y: 0.5 }));
  await at(320, 400);
  await vc.evaluate(() => peer.send({ k: 'm', x: 0.75, y: 0.25 }));
  await at(960, 200);
  await vb.evaluate(() => peer.send({ k: 'screen', n: 2 }));
  await vb.waitForFunction(() => screens.n === 2);
  await vb.evaluate(() => peer.send({ k: 'm', x: 0, y: 0.5 }));
  await at(640, 400);
  await vc.evaluate(() => peer.send({ k: 'm', x: 0.1, y: 0.5 }));
  await at(128, 400);
  await vb.evaluate(() => peer.send({ k: 'm', x: 0.5, y: 0.5 }));
  await at(960, 400);
  step('each points at the screen it is looking at');

  await vb.click('#panel');
  await vb.fill('#text', 'من الجهاز B'); await vb.press('#text', 'Enter');
  await hb.waitForFunction(() => document.getElementById('log').textContent.includes('من الجهاز B'));
  assert.equal(await hc.evaluate(() => document.getElementById('log').textContent.includes('من الجهاز B')), false);
  await Promise.all([[vb, 'b'], [vc, 'c']].map(([v, n]) => v.setInputFiles('#files', { name: `${n}.bin`, mimeType: 'text/plain', buffer: Buffer.alloc(2e6, n) })));
  await until('files of both', () => ['b', 'c'].every((n) => { try { return fs.readFileSync(path.join(A.inbox, `${n}.bin`)).equals(Buffer.alloc(2e6, n)); } catch { return false; } }));
  const lock = `${A.shape}.lock`;
  await vb.evaluate(() => peer.send({ k: 'lock', on: true }));
  await until('locked', () => fs.existsSync(lock));
  await vc.evaluate(() => peer.send({ k: 'lock', on: true }));
  await sleep(500);
  assert.equal(await hc.evaluate(() => locked), false);
  assert.equal(await hb.evaluate(() => locked), true);
  sh({ env: A.env, input: 'نص للجميع' }, 'sh', '-c', 'xclip -selection clipboard >/dev/null 2>&1');
  for (const m of [B, C]) await until(`copied to ${m.name}`, () => { try { return sh(m, 'xclip', '-selection', 'clipboard', '-o') === 'نص للجميع'; } catch { return false; } });
  step('messages, files and the lock stay apart, copied text reaches both');

  await vb.click('#end');
  await until('lock opened', () => !fs.existsSync(lock));
  await until('one left', async () => (await A.all('host.html')).length === 1);
  await vc.evaluate(() => peer.send({ k: 'm', x: 0.25, y: 0.25 }));
  await at(320, 200);
  await live(vc);
  step('one leaves and the other goes on');
  await vc.click('#end');
  await until('nobody left', async () => await A.count() === 1);

  const out = [];
  for (const m of [B, C]) {
    const v = await open(A, m);
    await (await m.page('ask.html')).click('#yes:enabled');
    await live(v);
    out.push(v);
  }
  for (const v of out) await live(v);
  await A.main.screenshot({ path: `${shots}/many.png` });
  // and in at the same time as out
  const back = await open(C, A);
  await (await A.page('ask.html')).click('#yes:enabled');
  await live(back);
  for (const v of out) await live(v);
  await prefs(A);
  assert.equal(await A.main.isVisible('#licform'), false);
  assert.equal(await A.main.isVisible('#issuecard'), false);
  step('one device opens two without a licence, and is opened meanwhile');
  console.log('ALL PASSED');
}

// Getting in by password or by the other side's yes, whichever comes first; and its files
async function entry() {
  const [A, B] = await Promise.all([machine('A', `:${D}`), machine('B', `:${D + 1}`)]);
  await prefs(B);
  await B.main.fill('#pw', 'long-password');
  await B.main.click('#pwform button.primary');
  await B.main.waitForFunction(() => document.getElementById('pwstate').textContent.includes('مفعّلة'));
  const open = async (mode = 'control') => {
    if (await A.main.isVisible('#hometab')) await A.main.click('#hometab');
    await A.main.fill('#peer', B.id);
    await A.main.click(`[data-mode=${mode}]`);
    await A.main.click('#go');
    return A.page('view.html');
  };
  const live = (v) => v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0 && peer.pc.connectionState === 'connected');
  const free = () => until('both free', async () => await A.count() === 1 && await B.count() === 1);
  const title = (v, x) => v.waitForFunction((x) => document.getElementById('title').textContent.includes(x), x);

  let v = await open();
  await title(v, 'بانتظار الموافقة'); // nothing was clicked or typed here
  await A.main.screenshot({ path: `${shots}/e-wait.png` });
  let q = await B.page('ask.html');
  await q.screenshot({ path: `${shots}/e-ask.png` });
  await q.click('#yes:enabled');
  await live(v);
  await v.click('#end');
  await free();
  step('the request shows at once, and a yes is enough');

  v = await open();
  await title(v, 'بانتظار الموافقة');
  q = await B.page('ask.html');
  await v.fill('#pw', 'wrong-one');
  await v.click('#go');
  await title(v, 'غير صحيحة');
  assert.equal(q.isClosed(), false); // the question still stands
  await v.fill('#pw', 'long-password');
  await v.click('#go');
  await live(v);
  await until('question gone', () => q.isClosed());
  assert.equal(await B.count(), 2);
  await v.click('#end');
  await free();
  step('the password opens without a yes');

  v = await open();
  await title(v, 'بانتظار الموافقة');
  await v.fill('#pw', 'wrong-one');
  await v.click('#go');
  await title(v, 'غير صحيحة');
  await (await B.page('ask.html')).click('#yes:enabled');
  await live(v);
  await v.click('#end');
  await free();
  step('a yes after a wrong password');

  v = await open();
  await title(v, 'بانتظار الموافقة');
  await v.evaluate(() => { takesPw = false; }); // as with a program from before 2.10
  await v.fill('#pw', 'long-password');
  await v.click('#go');
  await live(v);
  assert.equal(await B.count(), 2);
  await v.click('#end');
  await free();

  v = await open();
  await title(v, 'بانتظار الموافقة');
  await (await B.page('ask.html')).click('#no');
  await title(v, 'لم تأتِ الموافقة');
  await v.fill('#pw', 'long-password');
  await v.click('#go');
  await live(v);
  step('password for an older program, and after a no');

  // files over there
  const there = path.join(root, 'there');
  const crypto = require('crypto');
  fs.mkdirSync(path.join(there, 'مجلد العمل'), { recursive: true });
  const big = crypto.randomBytes(7_300_001);
  fs.writeFileSync(path.join(there, 'مجلد العمل', 'تقرير 2026.bin'), big);
  fs.writeFileSync(path.join(there, 'مجلد العمل', 'empty.txt'), '');
  for (let i = 0; i < 450; i++) fs.writeFileSync(path.join(there, `file ${String(i).padStart(3, '0')}.txt`), 'x'.repeat(i));
  await v.click('#send');
  await v.click('#browse');
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length > 0);
  assert.equal(await v.isDisabled('#fsput'), true);
  await v.evaluate((p) => go(p), there);
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length === 451);
  await v.click('#fslist li:first-child button');
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length === 2);
  for (const c of await v.locator('#fslist input').all()) await c.check();
  await A.main.screenshot({ path: `${shots}/e-files.png` });
  await v.click('#fsget');
  await until('both came', () => fs.existsSync(path.join(A.inbox, 'تقرير 2026.bin')) && fs.statSync(path.join(A.inbox, 'تقرير 2026.bin')).size === big.length && fs.existsSync(path.join(A.inbox, 'empty.txt')));
  assert.ok(fs.readFileSync(path.join(A.inbox, 'تقرير 2026.bin')).equals(big));
  await A.main.screenshot({ path: `${shots}/e-got.png` });
  step('looking through folders and taking files');

  // the printer panel as Windows shows it
  await v.click('#send');
  await v.click('#deskprinter');
  await A.main.waitForSelector('#home:visible');
  const seen = (system, busy, problem) => A.main.evaluate(([system, busy, problem]) => {
    const real = render; render = (s) => real({ ...s, system });
    render(st); adding = busy; document.getElementById('printerr').textContent = problem; renderPrinter();
    const b = document.getElementById('addprinter');
    render = real;
    return [b.offsetParent !== null, b.disabled, b.textContent];
  }, [system, busy, problem]);
  assert.deepEqual(await seen({ windows: true, installed: true, printer: false }, false, 'تعذّر تثبيت الطابعة: مثال'), [true, false, 'تثبيت الطابعة']);
  await A.main.screenshot({ path: `${shots}/e-printer.png` });
  assert.deepEqual(await seen({ windows: true, installed: true, printer: false }, true, ''), [true, true, 'جارٍ التثبيت…']);
  assert.deepEqual(await seen({ windows: true, installed: true, printer: true }, false, ''), [true, false, 'إعادة التثبيت']);
  await A.main.click('.win:not(#pagewin) [role=tab]');
  step('the printer can always be found');


  const mine = path.join(root, 'ملف للإرسال.bin');
  const data = crypto.randomBytes(3_000_000);
  fs.writeFileSync(mine, data);
  await v.setInputFiles('#fspick', [mine]);
  await v.waitForFunction(() => [...document.querySelectorAll('#fslist .fsname')].some((x) => x.textContent === 'ملف للإرسال.bin'));
  assert.ok(fs.readFileSync(path.join(there, 'مجلد العمل', 'ملف للإرسال.bin')).equals(data));
  await v.click('#fsup');
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length === 451);
  await v.evaluate(() => go('/no/such/folder'));
  await v.waitForFunction(() => document.getElementById('fsnote').textContent.includes('تعذّر فتح'));
  await v.click('#fsclose');
  assert.equal(await v.isVisible('#screen'), true);
  await v.click('#end');
  await free();
  step('sending into the open folder');

  // not allowed: the page's own button is not what protects
  await B.main.click('#hometab');
  await B.main.click('[data-low=guests]');
  await B.main.click('#unlock');
  await B.main.click('[data-perm=browse]');
  await until('saved', () => JSON.parse(fs.readFileSync(path.join(B.dir, 'settings.json'))).perms.browse === false);
  v = await open();
  await title(v, 'بانتظار الموافقة');
  await v.fill('#pw', 'long-password');
  await v.click('#go');
  await live(v);
  await v.waitForFunction(() => perms.files === true);
  assert.equal(await v.isDisabled('#browse'), true);
  const h = await B.page('host.html');
  assert.deepEqual(await h.evaluate(async (p) => { const no = (x) => x.then(() => 'ok', () => 'no'); return [await no(desk.call('host:list', p)), await no(desk.call('host:give', `${p}/file 001.txt`)), await no(desk.call('file:begin', 'x', 'a.txt', 1, p)), (await fetch('give?id=1')).status]; }, there), ['no', 'no', 'no', 403]);
  await v.click('#end');
  await free();
  step('nothing of it without the permission');

  v = await open('files');
  await (await B.page('ask.html')).click('#yes:enabled');
  await v.waitForFunction(() => peer?.pc.connectionState === 'connected');
  assert.equal(await v.isVisible('#files2'), false);
  await v.click('#end');
  await free();
  await B.main.click('[data-perm=browse]');
  await sleep(300);
  v = await open('files');
  await (await B.page('ask.html')).click('#yes:enabled');
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length > 0);
  await A.main.screenshot({ path: `${shots}/e-filemode.png` });
  step('the files kind of session opens on them');
  console.log('ALL PASSED');
}

// The actions menu: screenshot, Ctrl+Alt+Del choices, tunnels, administrator rights; and typed text
async function actions() {
  const [A, B] = await Promise.all([machine('A', `:${D}`), machine('B', `:${D + 1}`)]);
  await B.main.click('[data-low=guests]');
  await B.main.click('#unlock');
  await B.main.click('[data-perm=tunnel]');
  await B.main.click('[data-perm=restart]');
  await until('saved', () => { const p = JSON.parse(fs.readFileSync(path.join(B.dir, 'settings.json'))).perms; return p.tunnel && p.restart; });
  await B.main.screenshot({ path: `${shots}/guests9.png` });
  await A.main.fill('#peer', B.id);
  await A.main.click('#go');
  const v = await A.page('view.html');
  await v.click('#go');
  const q = await B.page('ask.html');
  await q.waitForSelector('#yes:enabled');
  await q.screenshot({ path: `${shots}/ask9.png` });
  await q.click('#yes');
  const live = () => v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0 && peer.pc.connectionState === 'connected', null, { timeout: 20000 });
  await live();
  const said = (t) => v.waitForFunction((t) => document.getElementById('log').textContent.includes(t), t);

  await v.click('#more');
  await A.main.screenshot({ path: `${shots}/actions9.png` });
  await v.click('#shot');
  await said('حُفظت الصورة');
  const png = fs.readFileSync(path.join(A.inbox, fs.readdirSync(A.inbox).find((f) => f.startsWith('لقطة') && f.endsWith('.png'))));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), await v.evaluate(() => video.videoWidth));
  step('screenshot kept on this computer');

  await choose(v, '#more', '#sas');
  await A.main.screenshot({ path: `${shots}/cad.png` });
  await v.click('#lockscreen');
  await until('locked', () => fs.existsSync(`${B.shape}.lockscreen`));
  await choose(v, '#more', '#sas');
  await v.click('#signout');
  await until('signed out', () => fs.existsSync(`${B.shape}.signout`));
  step('Ctrl+Alt+Del choices');

  const log = path.join(root, 'text.log');
  procs.push(spawn('sh', ['-c', `exec stdbuf -oL xev -geometry 600x500+100+100 > ${log}`], { env: B.env }));
  await sleep(900);
  await v.evaluate(() => { peer.send({ k: 'm', x: 0.3, y: 0.4 }); peer.send({ k: 'b', b: 0, d: 1 }); peer.send({ k: 'b', b: 0, d: 0 }); });
  await sleep(300);
  await v.evaluate(() => peer.send({ k: 't', t: 'سلام' }));
  await until('typed', () => fs.readFileSync(log, 'utf8').includes('U0645'), 5000);
  step('typed text');

  // a service that B can reach: gives back what it gets, changed, after the end of it
  const net = require('net');
  const back = net.createServer({ allowHalfOpen: true }, (c) => { c.on('data', (d) => { for (let i = 0; i < d.length; i++) d[i] ^= 0x55; if (!c.write(d)) { c.pause(); c.once('drain', () => c.resume()); } }); c.on('end', () => c.end()); c.on('error', () => {}); });
  await new Promise((r) => { back.listen(0, '127.0.0.1', r); });
  await choose(v, '#more', '#tunnel');
  await v.fill('#toport', String(back.address().port));
  await v.fill('#fromport', String(back.address().port));
  await v.click('#tunnelform .primary');
  await v.waitForFunction(() => document.getElementById('tunnelerr').textContent.includes('مستخدم'));
  await v.fill('#fromport', '');
  await v.click('#tunnelform .primary');
  await v.waitForSelector('#tunnellist li');
  await A.main.screenshot({ path: `${shots}/tunnel.png` });
  const local = Number((await v.textContent('#tunnellist li span')).match(/127\.0\.0\.1:(\d+) →/)[1]);
  const trip = (size) => new Promise((resolve, reject) => {
    const sent = require('crypto').randomBytes(size);
    const got = [];
    const c = net.connect({ port: local, host: '127.0.0.1', allowHalfOpen: true }, () => c.end(sent));
    c.on('data', (d) => got.push(d)); c.on('error', reject);
    c.on('end', () => { const all = Buffer.concat(got); for (let i = 0; i < all.length; i++) all[i] ^= 0x55; resolve(all.equals(sent)); });
  });
  const began = Date.now();
  assert.deepEqual(await Promise.all([trip(12e6), trip(5), trip(100000), trip(3e6)]), [true, true, true, true]);
  console.log(`    15 MB each way in ${Date.now() - began} ms`);
  const refused = () => new Promise((r) => { const c = net.connect(local, '127.0.0.1', () => { }); c.on('error', () => r(true)); c.on('close', () => r(true)); setTimeout(() => r(false), 3000); });
  await new Promise((r) => { back.close(r); });
  assert.equal(await refused(), true); // nothing answers over there any more
  await v.click('#tunnellist button');
  await v.waitForFunction(() => !document.querySelector('#tunnellist li'));
  assert.equal(await refused(), true);
  await v.click('#tunnels [data-close]');
  step('tunnel: data, several at once, ends, closes');

  fs.writeFileSync(`${B.shape}.refuse`, '');
  await choose(v, '#more', '#elevate');
  await said('لم تُقبل');
  fs.rmSync(`${B.shape}.refuse`);
  await choose(v, '#more', '#elevate');
  const pass = await until('asked', () => { try { return fs.readFileSync(`${B.shape}.resume`, 'utf8'); } catch { return ''; } });
  await said('ظهرت نافذة ويندوز');
  await v.evaluate(() => { window.before = peer; });
  await B.replace('-resume', pass);
  await v.waitForFunction(() => peer !== before, null, { timeout: 60000 });
  await live();
  assert.deepEqual(await v.evaluate(() => [perms.control, perms.tunnel, perms.record]), [true, true, false]);
  await B.page('host.html');
  step('goes on by itself after starting again as administrator');
  await v.click('#end');
  await until('both free', async () => await A.count() === 1 && await B.count() === 1);

  // Without the permission nothing gets through, whatever the page asks
  B.main = await B.page('main.html');
  await B.main.click('[data-low=guests]');
  await B.main.click('#unlock');
  await B.main.click('[data-perm=tunnel]');
  await sleep(500);
  await A.main.fill('#peer', B.id);
  await A.main.click('#go');
  const v2 = await A.page('view.html');
  await v2.click('#go');
  await (await B.page('ask.html')).click('#yes:enabled');
  await v2.waitForFunction(() => document.getElementById('over').hidden && peer.pc.connectionState === 'connected');
  assert.equal(await v2.isDisabled('#tunnel'), true);
  let hit = false;
  const trap = net.createServer(() => { hit = true; });
  await new Promise((r) => { trap.listen(0, '127.0.0.1', r); });
  await v2.evaluate((p) => { peer.pc.createDataChannel('tcp', { protocol: `127.0.0.1:${p}` }); }, trap.address().port);
  const h2 = await B.page('host.html');
  assert.equal(await h2.evaluate((p) => new Promise((r) => { const w = new WebSocket(new URL(`tunnel?to=127.0.0.1:${p}`, location.href.replace(/^http/, 'ws'))); w.onopen = () => r('open'); w.onclose = () => r('closed'); }), trap.address().port), 'closed');
  await sleep(500);
  assert.equal(hit, false);
  trap.close();
  step('no tunnel without the permission');
  console.log('ALL PASSED');
}

// C is limited to one device, gets a licence made on A, and then controls A and B at once
// The session bar: screens, drawing, keys, rights, star; and the history and address book
async function toolbar() {
  const [A, B] = await Promise.all([machine('A', `:${D}`), machine('B', `:${D + 1}`)]);
  await prefs(A);
  await A.main.waitForSelector('#prefs:visible');
  assert.equal(await A.main.getAttribute('#pagetab', 'aria-selected'), 'true');
  await A.main.click('#newtab');
  await A.main.fill('#peer', B.id);
  await A.main.click('#go');
  const v = await A.page('view.html');
  await v.click('#go');
  const q = await B.page('ask.html');
  await q.waitForSelector('#yes:enabled');
  await q.click('#yes');
  const h = await B.page('host.html');
  await v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0);
  await v.waitForFunction(() => document.querySelectorAll('#screens button').length === 2);
  await A.main.screenshot({ path: `${shots}/bar.png` });
  const mouse = () => sh(B, 'xdotool', 'getmouselocation').match(/x:(\d+)/)[1] | 0;
  const picture = () => v.evaluate(async () => { const a = video.getVideoPlaybackQuality().totalVideoFrames; await new Promise((r) => { setTimeout(r, 700); }); return video.getVideoPlaybackQuality().totalVideoFrames > a; });
  await v.click('#screens button:nth-child(2)');
  await v.waitForFunction(() => screens.n === 2 && scr?.connectionState === 'connected' && video.srcObject !== mainPicture && video.videoWidth > 0);
  await v.evaluate(() => peer.send({ k: 'm', x: 0.5, y: 0.5 }));
  await until('mouse on the second screen', () => Math.abs(mouse() - 960) < 4, 5000);
  assert.equal(await picture(), true);
  await until('first screen paused', async () => (await h.evaluate(() => sender.getParameters().encodings[0].active)) === false, 3000);
  assert.equal(await B.count(), 3);
  await v.click('#screens button:nth-child(1)');
  await v.waitForFunction(() => screens.n === 1 && !scr && video.srcObject === mainPicture);
  await until('its window closed', async () => await B.count() === 2);
  await sleep(500);
  assert.equal(await picture(), true);
  step('second screen shown and controlled, and back');

  await v.click('#draw');
  const box = await A.main.locator('iframe.on').boundingBox();
  const frame = await v.evaluate(() => { const r = video.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  const [cx, cy] = [box.x + frame[0], box.y + frame[1]];
  const before = mouse();
  await v.click('[data-ink="#22c55e"]');
  await v.mouse.move(cx, cy); await v.mouse.down(); await v.mouse.move(cx + 60, cy + 30, { steps: 5 }); await v.mouse.up();
  const lines = await until('drawing', () => { try { const t = fs.readFileSync(`${B.shape}.drawn`, 'utf8').split('\n'); return t.length >= 6 && t; } catch { return null; } });
  assert.match(lines[0], /^1 true 0\.5\d? 0\.5\d? 22c55e$/);
  assert.match(lines[5], /^1 false /);
  assert.equal(mouse(), before);
  await A.main.screenshot({ path: `${shots}/draw.png` });
  await v.click('#wipe');
  await until('wiped', () => !fs.existsSync(`${B.shape}.drawn`));
  await v.click('#undraw');
  step('drawing instead of clicking, wiped on request');

  const log = path.join(root, 'keys.log');
  procs.push(spawn('sh', ['-c', `exec xev -geometry 600x500+100+100 > ${log}`], { env: B.env }));
  await sleep(900);
  await v.evaluate(() => { peer.send({ k: 'm', x: 0.3, y: 0.4 }); peer.send({ k: 'b', b: 0, d: 1 }); peer.send({ k: 'b', b: 0, d: 0 }); });
  await sleep(300);
  await v.click('#keyboard');
  await A.main.screenshot({ path: `${shots}/keyboard.png` });
  await v.click('[data-keys="AltLeft ShiftLeft"]');
  await until('keys', () => { const t = fs.readFileSync(log, 'utf8'); return t.includes('Alt_L') && /Shift_L/.test(t); }, 5000);
  await v.click('#rights');
  assert.equal(await v.locator('#rightslist .yes').count(), 5);
  await A.main.screenshot({ path: `${shots}/rights.png` });
  await v.click('#rights');
  await v.click('#display');
  await A.main.screenshot({ path: `${shots}/display.png` });
  await v.click('#actual');
  assert.deepEqual(await v.evaluate(() => { const r = video.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }), await v.evaluate(() => [video.videoWidth, video.videoHeight]));
  await v.evaluate(() => { const r = video.getBoundingClientRect(); document.getElementById('screen').dispatchEvent(new PointerEvent('pointermove', { clientX: r.x + r.width / 4, clientY: r.y + 20, bubbles: true })); });
  await until('mouse at the real size', () => Math.abs(mouse() - 320) < 5, 4000);
  step('keys, rights, real size');

  await v.click('#star');
  await until('in the book', () => JSON.parse(fs.readFileSync(path.join(A.dir, 'settings.json'))).book?.[0]?.id === B.id);
  await v.click('#end');
  await until('both free', async () => await A.count() === 1 && await B.count() === 1);
  await A.main.click('[data-tab=book]');
  await A.main.click('#contacts [title="تعديل"]');
  await A.main.fill('#bookname', 'جهاز المكتب');
  await A.main.fill('#booknote', 'الدور الثاني');
  await A.main.click('#bookform .primary');
  await A.main.waitForFunction(() => document.getElementById('contacts').textContent.includes('جهاز المكتب'));
  await A.main.fill('#bookid', '12');
  await A.main.click('#bookform .primary');
  await A.main.waitForFunction(() => document.getElementById('bookerr').textContent);
  await A.main.screenshot({ path: `${shots}/book.png` });
  await A.main.click('[data-tab=history]');
  assert.equal(await A.main.locator('#visits li').count(), 1);
  await A.main.screenshot({ path: `${shots}/history.png` });
  await B.main.click('[data-tab=history]');
  await B.main.waitForFunction(() => document.getElementById('visits').textContent.includes('اتصل بك'));
  await A.main.click('[data-tab=book]');
  await A.main.click('#contacts [title="اتصال وتحكم"]');
  await A.page('view.html');
  assert.deepEqual(await A.main.locator('.win:not(.page) [role=tab]').allTextContents(), ['جهاز المكتب']);
  step('address book and history');
  console.log('ALL PASSED');
}

// What visitors may do: presets, the lock against changes, the one-time password, and each new permission at work
async function visitors() {
  const [A, B] = await Promise.all([machine('A', `:${D}`), machine('B', `:${D + 1}`)]);
  const saved = () => JSON.parse(fs.readFileSync(path.join(B.dir, 'settings.json'))).perms;
  const enter = async (pw) => {
    if (await A.main.isVisible('#hometab')) await A.main.click('#hometab');
    await A.main.fill('#peer', B.id);
    await A.main.click('#go');
    const v = await A.page('view.html');
    await v.waitForSelector('#go:visible');
    await v.fill('#pw', pw);
    await v.click('#go');
    return v;
  };
  const live = (v) => v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0);
  const free = async () => { await until('both free', async () => await A.count() === 1 && await B.count() === 1); };

  await B.main.click('[data-low=guests]');
  assert.equal(await B.main.isDisabled('[data-preset=full]'), true);
  await B.main.screenshot({ path: `${shots}/guests-locked.png` });
  await B.main.click('#unlock');
  await B.main.click('[data-preset=view]');
  await until('view only', () => Object.values(saved()).every((x) => !x));
  const first = await B.main.textContent('#once');
  assert.match(first, /^[a-z2-9]{6}$/);
  let v = await enter(` ${first.toUpperCase()} `);
  await live(v);
  assert.deepEqual(await v.evaluate(() => ['win', 'rec', 'lock', 'restart', 'sound'].map((id) => document.getElementById(id).disabled)), [true, true, true, true, true]);
  // the page's own switches are not what protects: ask the other side directly
  const pos = sh(B, 'xdotool', 'getmouselocation');
  await v.evaluate(() => { for (const m of [{ k: 'm', x: 0.9, y: 0.9 }, { k: 'lock', on: true }, { k: 'restart' }]) peer.send(m); });
  await sleep(500);
  assert.equal(sh(B, 'xdotool', 'getmouselocation'), pos);
  assert.ok(!fs.existsSync(`${B.shape}.lock`) && !fs.existsSync(`${B.shape}.restart`));
  await v.click('#end');
  await free();
  step('one-time password lets in, view only allows nothing else');

  assert.notEqual(await B.main.textContent('#once'), first);
  v = await enter(first);
  await v.waitForFunction(() => document.getElementById('title').textContent.includes('غير صحيحة'));
  await v.click('#cancel');
  await free();
  step('it works once only');

  await B.main.click('[data-preset=full]');
  await until('all on', () => Object.values(saved()).every((x) => x));
  await B.main.screenshot({ path: `${shots}/guests.png` });
  // the test screen has no sound of its own, so a tone stands in for it
  await B.browser.contexts()[0].addInitScript(() => {
    const real = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (o) => {
      window.askedSound = !!o.audio;
      const s = await real({ ...o, audio: false });
      if (o.audio) { const c = new AudioContext(); const w = c.createOscillator(); const d = c.createMediaStreamDestination(); w.connect(d); w.start(); s.addTrack(d.stream.getAudioTracks()[0]); }
      return s;
    };
  });
  v = await enter(await B.main.textContent('#once'));
  await live(v);
  const h = await B.page('host.html');
  assert.equal(await h.evaluate(() => askedSound), true);
  await v.waitForFunction(async () => [...(await peer.pc.getStats()).values()].some((r) => r.type === 'inbound-rtp' && r.kind === 'audio' && r.mid === peer.pc.getTransceivers()[3].mid && r.totalAudioEnergy > 0));
  await choose(v, '#display', '#sound');
  assert.equal(await v.evaluate(() => document.getElementById('noise').muted), true);
  await choose(v, '#display', '#sound');
  step('sound of the other device');

  await v.click('#rec');
  await h.waitForFunction(() => document.getElementById('state').textContent.includes('يسجّل'));
  await sleep(2600);
  await v.click('#rec');
  const film = () => fs.readdirSync(A.inbox).find((f) => f.startsWith('تسجيل') && f.endsWith('.webm'));
  await v.waitForFunction(() => document.getElementById('log').textContent.includes('حُفظ التسجيل'));
  await sleep(500);
  assert.ok(fs.statSync(path.join(A.inbox, film())).size > 5000);
  const streams = await A.main.evaluate(async (b64) => {
    const e = document.createElement('video');
    e.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'video/webm' }));
    e.muted = true;
    await e.play();
    await new Promise((r) => { setTimeout(r, 900); });
    return [e.videoWidth > 0, e.currentTime > 0.3];
  }, fs.readFileSync(path.join(A.inbox, film())).toString('base64'));
  assert.deepEqual(streams, [true, true]);
  step('recording, shown on the other side, plays back');

  await v.click('#more');
  await A.main.screenshot({ path: `${shots}/actions.png` });
  await v.click('#lock');
  await until('locked', () => fs.existsSync(`${B.shape}.lock`));
  await h.waitForFunction(() => document.getElementById('state').textContent.includes('Esc'));
  await h.screenshot({ path: `${shots}/host-locked.png` });
  await v.click('#more');
  await v.click('#lock');
  await until('unlocked', () => !fs.existsSync(`${B.shape}.lock`));
  await v.waitForFunction(() => document.getElementById('lock').getAttribute('aria-pressed') === 'false');
  await v.click('#more');
  await v.click('#lock');
  await until('locked again', () => fs.existsSync(`${B.shape}.lock`));
  await v.click('#more');
  await v.click('#restart');
  await sleep(300);
  assert.ok(!fs.existsSync(`${B.shape}.restart`));
  await v.click('#yes');
  await until('restart', () => fs.existsSync(`${B.shape}.restart`));
  await v.click('#end');
  await free();
  assert.ok(!fs.existsSync(`${B.shape}.lock`));
  step('input lock and restart; the lock opens when the session ends');

  await B.main.click('[data-perm=camera]');
  await until('no camera', () => saved().camera === false && saved().control === true);
  assert.equal(await B.main.getAttribute('[data-preset=manual]', 'aria-checked'), 'true');
  v = await enter(await B.main.textContent('#once'));
  await live(v);
  const h2 = await B.page('host.html');
  await v.click('#panel');
  await v.click('#callvideo');
  await h2.click('#callyes');
  await v.waitForFunction(() => peer.pc.getSenders()[1].track);
  await sleep(1200);
  assert.deepEqual(await h2.evaluate(() => [!!peer.pc.getSenders()[1].track, !!peer.pc.getSenders()[2].track, document.getElementById('cam').hidden]), [true, false, true]);
  await v.click('#end');
  await free();
  step('camera stays closed when not allowed');
  console.log('ALL PASSED');
}

async function licences() {
  const [A, B, C] = await Promise.all([machine('A', `:${D}`, true), machine('B', `:${D + 1}`), machine('C', `:${D + 2}`)]);
  const open = async (to) => {
    if (await C.main.isVisible('#hometab')) await C.main.click('#hometab');
    await C.main.fill('#peer', to.id);
    await C.main.click('#go');
  };
  const join = async (to) => {
    await open(to);
    const v = await until('its window', async () => {
      for (const p of await C.views()) if (await p.evaluate((id) => info?.peerId === id, to.id).catch(() => false)) return p;
    });
    await v.waitForSelector('#go:visible');
    await v.click('#go');
    const q = await to.page('ask.html');
    await q.waitForSelector('#yes:enabled');
    await q.click('#yes');
    await v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0);
    return v;
  };
  const one = await join(B);
  await open(A);
  await C.main.waitForFunction(() => document.getElementById('dialerr').textContent.includes('جلسة واحدة'));
  await C.main.screenshot({ path: `${shots}/limit.png` });
  step('without a licence, one device at a time');

  await prefs(A);
  await A.main.fill('#custname', 'عميل تجريبي');
  await A.main.fill('#custid', C.id);
  await A.main.fill('#custcount', '2');
  await A.main.click('#issueform .primary');
  await A.main.waitForFunction(() => document.getElementById('issuedone').textContent);
  const code = JSON.parse(fs.readFileSync(path.join(A.dir, 'settings.json'))).issued[0].code;
  await A.main.locator('#issuecard').scrollIntoViewIfNeeded();
  await A.main.screenshot({ path: `${shots}/issue.png` });
  assert.equal(await B.main.evaluate(() => document.getElementById('issuecard').hidden), true);
  await B.main.evaluate((c) => { document.getElementById('liccode').value = c; document.getElementById('licform').requestSubmit(); }, code);
  await B.main.waitForFunction(() => document.getElementById('licerr').textContent.includes('لجهاز آخر'));
  await prefs(C);
  await C.main.fill('#liccode', code);
  await C.main.click('#licform button');
  await C.main.waitForFunction(() => document.getElementById('licstate').textContent.includes('جلستان'));
  await C.main.locator('#licform').scrollIntoViewIfNeeded();
  await C.main.screenshot({ path: `${shots}/licence.png` });
  await C.main.click('#hometab');
  step('a licence is made by the owner only, and works on its own device only');

  const two = await join(A);
  for (const [v, m, x] of [[one, B, 0.25], [two, A, 0.75], [one, B, 0.5]]) {
    await v.evaluate((f) => peer.send({ k: 'm', x: f, y: 0.5 }), x);
    await until('mouse', () => Math.abs(Number(sh(m, 'xdotool', 'getmouselocation').match(/x:(\d+)/)[1]) - 1280 * x) < 4, 5000);
  }
  // tabs: each shows its own device, news in the other one is marked, and typing goes to the one shown
  const tabs = C.main.locator('.win:not(.page) [role=tab]');
  assert.deepEqual(await tabs.allTextContents(), ['B', 'A']);
  assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true');
  const hostB = await B.page('host.html');
  await hostB.fill('#text', 'مرحبا');
  await hostB.press('#text', 'Enter');
  await C.main.waitForSelector('.win .news');
  await C.main.screenshot({ path: `${shots}/tabs.png` });
  await tabs.nth(0).click();
  assert.equal(await C.main.locator('.news').count(), 0);
  assert.equal(await one.evaluate(() => document.hasFocus()), true);
  assert.equal(await two.evaluate(() => document.hasFocus()), false);
  await choose(one, '#display', '#full');
  await C.main.waitForFunction(() => document.fullscreenElement?.tagName === 'IFRAME');
  await C.main.screenshot({ path: `${shots}/tab-full.png` });
  await C.main.evaluate(() => document.exitFullscreen());
  await one.waitForFunction(() => !document.fullscreenElement);
  step('a tab for each device');
  await one.setInputFiles('#files', { name: 'b.txt', mimeType: 'text/plain', buffer: Buffer.from('b') });
  await two.setInputFiles('#files', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') });
  await until('files', () => fs.existsSync(path.join(B.inbox, 'b.txt')) && fs.existsSync(path.join(A.inbox, 'a.txt')) && !fs.existsSync(path.join(A.inbox, 'b.txt')));
  step('two devices controlled at once, each with its own mouse and files');
  await open({ id: '999999999' });
  await C.main.waitForFunction(() => document.getElementById('dialerr').textContent.includes('ترخيصك'));
  step('a third is refused');
  await tabs.nth(0).click();
  await C.main.locator('.win:not(.page) .ico').nth(0).click();
  await until('one tab left', async () => (await C.views()).length === 1);
  await until('B is free', async () => await B.count() === 1);
  assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true');
  C.tell({ op: 'hide', id: 1 });
  await until('all ended', async () => (await C.views()).length === 0 && await A.count() === 1);
  await C.main.waitForSelector('#peer:visible');
  step('closing a tab ends that session, closing the window ends all');
  console.log('ALL PASSED');
}

// The Android app's pages: a phone (A) controls a computer (B) with fingers
// A phone's screen is seen and touched from another phone and from a computer
async function phoneHost() {
  const [A, B, C] = await Promise.all([machine('A', `:${D}`, false, true), machine('B', `:${D + 1}`, false, true), machine('C', `:${D + 2}`)]);
  const flag = (what) => `${B.shape}.${what}`;
  const there = (what) => fs.existsSync(flag(what));
  fs.writeFileSync(flag('notouch'), '');
  fs.writeFileSync(flag('noshare'), '');
  const open = async (from) => {
    if (await from.main.isVisible('#hometab')) await from.main.click('#hometab');
    await from.main.fill('#peer', B.id);
    await from.main.click('#go');
    return from.page('view.html');
  };
  const picture = (v) => v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0 && document.getElementById('phonewait').hidden);
  const fits = async (w, what) => assert.ok(await w.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${what} is wider than the phone`);
  await B.main.evaluate(() => document.querySelector('.phonecard').scrollIntoView());
  await B.main.screenshot({ path: `${shots}/h-home.png`, fullPage: true });
  assert.equal(await B.main.isChecked('#reachable'), true);

  const v = await open(A);
  await v.waitForFunction(() => document.getElementById('title').textContent.includes('بانتظار الموافقة'));
  assert.equal(await v.isVisible('#pw'), false); // a phone has no password
  const q = await B.page('ask.html');
  await q.waitForSelector('#phonenote');
  await sleep(1000);
  await fits(q, 'request');
  await q.screenshot({ path: `${shots}/h-ask.png` });
  assert.equal(await q.isVisible('[data-perm=lock]'), false);
  await q.click('#yes:enabled');
  const h = await B.page('host.html');
  await v.waitForSelector('#askshare:visible');
  step('the request shows on the other phone, and no screen without its owner');

  await v.click('#askshare');
  await h.waitForFunction(() => document.getElementById('log').textContent.includes('عرض شاشتي'));
  fs.unlinkSync(flag('noshare'));
  await h.click('#share');
  await picture(v);
  assert.equal(await v.evaluate(() => perms.control), false);
  assert.equal(await v.isVisible('#viewonly'), true);
  await sleep(500);
  await fits(h, 'visitor page');
  await h.screenshot({ path: `${shots}/h-host.png`, fullPage: true });
  await h.click('#touchgo');
  await h.screenshot({ path: `${shots}/h-steps.png`, fullPage: true });
  await h.click('#touchhow button.primary');
  await v.waitForFunction(() => perms.control === true);
  step('seen when the owner shows it, touched when that is turned on');

  await v.evaluate(() => { document.querySelector('.tips').hidden = true; });
  const log = path.join(root, 'h-xev.log');
  procs.push(spawn('sh', ['-c', `exec xev -geometry 700x600+100+100 > ${log}`], { env: B.env }));
  await sleep(1200);
  const events = () => fs.readFileSync(log, 'utf8');
  const count = (re) => (events().match(re) || []).length;
  const mouse = (m) => { const x = sh(m, 'xdotool', 'getmouselocation').match(/x:(\d+) y:(\d+)/); return [+x[1], +x[2]]; };
  const at = (x, y) => until(`pointer at ${x},${y}`, () => { const p = mouse(B); return Math.abs(p[0] - x) < 9 && Math.abs(p[1] - y) < 9; }, 5000).catch((e) => { throw new Error(`${e.message}, it is at ${mouse(B)}`); });
  const where = async (fx, fy) => {
    const f = await A.main.locator('iframe.on').boundingBox();
    const [x, y] = await v.evaluate(([px, py]) => { const r = video.getBoundingClientRect(); const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight); const [w, hh] = [video.videoWidth * k, video.videoHeight * k]; return [r.x + (r.width - w) / 2 + w * px, r.y + (r.height - hh) / 2 + hh * py]; }, [fx, fy]);
    return [f.x + x, f.y + y];
  };
  const touch = (type, ...pts) => A.main.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const downs = () => count(/ButtonPress event/g);
  const ups = () => count(/ButtonRelease event/g);
  await touch('touchStart', await where(0.4, 0.4)); await sleep(40); await touch('touchEnd');
  await until('tap', () => downs() === 1 && ups() === 1, 5000);
  await at(512, 320);
  await touch('touchStart', await where(0.3, 0.5)); await sleep(700);
  await until('finger stays down', () => downs() === 2, 3000);
  assert.equal(ups(), 1);
  await touch('touchEnd');
  await until('long press ends', () => ups() === 2, 3000);
  const [a, b] = [await where(0.3, 0.6), await where(0.5, 0.3)];
  await touch('touchStart', a);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', [a[0] + ((b[0] - a[0]) * i) / 8, a[1] + ((b[1] - a[1]) * i) / 8]); await sleep(30); }
  await touch('touchEnd');
  await until('swipe', () => downs() === 3 && ups() === 3, 5000);
  await at(640, 240);
  const m = await where(0.5, 0.5);
  await touch('touchStart', [m[0] - 30, m[1]]); await touch('touchStart', [m[0] - 30, m[1]], [m[0] + 30, m[1]]);
  for (let i = 1; i <= 6; i++) { await touch('touchMove', [m[0] - 30 - i * 10, m[1]], [m[0] + 30 + i * 10, m[1]]); await sleep(20); }
  await touch('touchEnd');
  await sleep(400);
  assert.equal(downs(), 3, 'zooming touches nothing there');
  assert.notEqual(await v.evaluate(() => video.style.transform), '');
  await v.click('.dock [title="إلغاء التكبير وعرض الشاشة كاملة"]');
  await A.main.screenshot({ path: `${shots}/h-view.png` });
  await v.click('.dock [title="رجوع في الجوال الآخر"]');
  await until('back', () => there('nav-back'));
  await v.click('.dock [title="الشاشة الرئيسية للجوال الآخر"]');
  await until('home', () => there('nav-home'));
  step('tap, long press, swipe, zoom, back and home');

  const c = await open(C);
  await (await B.page('ask.html')).click('#yes:enabled');
  await picture(c);
  await c.waitForFunction(() => perms.control === true);
  await sleep(500);
  await C.main.screenshot({ path: `${shots}/h-pc.png` });
  assert.equal(await c.isVisible('#keyboard'), false);
  fs.unlinkSync(flag('nav-back'));
  await c.click('[data-nav=back]');
  await until('back from a computer', () => there('nav-back'));
  const sent = await c.evaluate(() => { const l = []; const was = peer.send; peer.send = (m) => { l.push(m); return true; }; for (const [key, code] of [['ش', 'KeyA'], ['Enter', 'Enter']]) for (const t of ['keydown', 'keyup']) area.dispatchEvent(new KeyboardEvent(t, { key, code })); peer.send = was; return l; });
  assert.deepEqual(sent, [{ k: 't', t: 'ش' }, { k: 'k', c: 'Enter', d: 1 }, { k: 'k', c: 'Enter', d: 0 }]);
  step('a computer sees it at the same time, and types letters');

  // A still screen reaches one who comes later, and the picture goes on
  const before = await c.evaluate(() => video.getVideoPlaybackQuality().totalVideoFrames);
  await until('pictures go on', async () => await c.evaluate(() => video.getVideoPlaybackQuality().totalVideoFrames) > before + 2);
  await c.click('#end');
  await until('one left', async () => (await B.all('host.html')).length === 1);
  await v.click('#end');
  await until('all left', async () => await B.count() === 1);

  await A.main.click('#hometab');
  await A.main.fill('#peer', B.id);
  await A.main.click('[data-mode=commands]');
  await A.main.click('#go');
  const w = await A.page('view.html');
  await w.waitForFunction(() => document.getElementById('title').textContent.includes('الأوامر لا تعمل'));
  assert.equal(await B.count(), 1);
  step('no commands on a phone');
  console.log('ALL PASSED');
}

// Several computers open on one phone
async function phoneTabs() {
  const [A, B, C] = await Promise.all([machine('A', `:${D}`, false, true), machine('DESKTOP-2GPUP27', `:${D + 1}`, false, !!process.env.PHONES), machine('LAPTOP-OFFICE-1', `:${D + 2}`, false, !!process.env.PHONES)]);
  const open = async (to) => {
    await A.main.click('#hometab');
    await A.main.fill('#peer', to.id);
    await A.main.click('#go');
    const v = await until('its page', async () => { for (const p of await A.views()) if (await p.evaluate((id) => info?.peerId === id, to.id).catch(() => false)) return p; });
    await (await to.page('ask.html')).click('#yes:enabled');
    await v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0 && peer.pc.connectionState === 'connected');
    return v;
  };
  const mouse = (m) => { const x = sh(m, 'xdotool', 'getmouselocation').match(/x:(\d+) y:(\d+)/); return [+x[1], +x[2]]; };
  const at = (m, x, y) => until(`${m.name} pointer at ${x},${y}`, () => { const p = mouse(m); return Math.abs(p[0] - x) < 9 && Math.abs(p[1] - y) < 9; }, 5000);
  const tap = async (v, fx, fy) => {
    const f = await A.main.locator('iframe.on').boundingBox();
    const [x, y] = await v.evaluate(([px, py]) => { const r = video.getBoundingClientRect(); const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight); const [w, h] = [video.videoWidth * k, video.videoHeight * k]; return [r.x + (r.width - w) / 2 + w * px, r.y + (r.height - h) / 2 + h * py]; }, [fx, fy]);
    const p = [{ x: f.x + x, y: f.y + y, id: 0 }];
    await A.main.cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: p });
    await sleep(40);
    await A.main.cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const vb = await open(B);
  const vc = await open(C);
  assert.equal(await A.main.locator('.wins .win:not(.page)').count(), 2);
  for (const v of [vb, vc]) await v.evaluate(() => { document.querySelector('.tips').hidden = true; });
  await sleep(300);
  await A.main.screenshot({ path: `${shots}/p-two.png` });
  const seen = await A.main.evaluate(() => { const w = document.getElementById('wins').getBoundingClientRect(); return [...document.querySelectorAll('#hometab,.win:not(.page),#newtab')].every((x) => { const r = x.getBoundingClientRect(); return r.left >= w.left - 1 && r.right <= w.right + 1; }); });
  assert.ok(seen, 'both devices, home and a new connection are in reach');
  step(`two ${process.env.PHONES ? 'phones' : 'computers'} open on the phone`);

  await tap(vc, 0.7, 0.3);
  await at(C, 896, 240);
  const still = mouse(B);
  await A.main.click('.win:not(.page) >> nth=0 >> [role=tab]');
  await tap(vb, 0.25, 0.6);
  await at(B, 320, 480);
  assert.notDeepEqual(mouse(B), still);
  await at(C, 896, 240);
  if (!process.env.PHONES) await vb.click('.dock [title="أزرار الماوس"]');
  await A.main.click('.win:not(.page) >> nth=1 >> [role=tab]');
  assert.equal(await vc.isVisible('.mice'), false);
  await tap(vc, 0.5, 0.5);
  await at(C, 640, 400);
  await at(B, 320, 480);
  step('each tab controls its own computer');

  await A.main.evaluate(() => phoneBack());
  await sleep(300);
  await A.main.screenshot({ path: `${shots}/p-two-home.png` });
  assert.ok(await A.main.evaluate(() => { const p = document.getElementById('peer'); const was = p.value; p.value = '888 888 888'; const fits = p.scrollWidth <= p.clientWidth; p.value = was; return fits; }), 'the whole number is seen');
  assert.equal(await A.main.isVisible('#peer'), true);
  assert.equal(await A.main.isVisible('#mainmenu'), true);
  await A.main.click('.win:not(.page) >> nth=1 >> [role=tab]');
  await vc.click('#end');
  await until('one left', async () => (await A.views()).length === 1);
  await A.main.waitForFunction(() => current !== null);
  if (!process.env.PHONES) await vb.click('.dock [title="أزرار الماوس"]'); // back to touching the place itself
  await tap(vb, 0.5, 0.5);
  await at(B, 640, 400);
  assert.equal(await vb.evaluate(() => peer.pc.connectionState), 'connected');
  await A.main.setViewportSize({ width: 720, height: 360 });
  await sleep(400);
  await A.main.screenshot({ path: `${shots}/p-two-wide.png` });
  await vb.click('#end');
  await until('all ended', async () => (await A.views()).length === 0);
  step('ending one leaves the other');
  console.log('ALL PASSED');
}

async function phone() {
  const [A, B] = await Promise.all([machine('A', `:${D}`, false, true), machine('B', `:${D + 1}`)]);
  await A.main.screenshot({ path: `${shots}/p-main.png` });
  for (const x of ['#installbox', '#keepawake', '#gopw', '[data-low=guests]', '#pwform']) assert.equal(await A.main.isVisible(x), false, x);
  const fits = async (w, what) => assert.ok(await w.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${what} is wider than the phone`);
  await fits(A.main, 'home');
  await prefs(A);
  await A.main.screenshot({ path: `${shots}/p-prefs.png` });
  await fits(A.main, 'settings');
  assert.equal(await A.main.evaluate(() => phoneBack()), true);
  assert.equal(await A.main.evaluate(() => phoneBack()), false);
  step('pages fit a phone, back works');

  const join = async (mode) => {
    await A.main.click('#hometab');
    await A.main.fill('#peer', B.id);
    await A.main.click(`[data-mode=${mode}]`);
    await A.main.click('#go');
    const w = await A.page('view.html');
    await w.waitForSelector('#go:visible');
    await w.click('#go');
    const q = await B.page('ask.html');
    await q.waitForSelector('#yes:enabled');
    await q.click('#yes');
    return [w, await B.page('host.html')];
  };
  let [v, h] = await join('control');
  await v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0);
  await sleep(500);
  await A.main.screenshot({ path: `${shots}/p-tips.png` });
  assert.equal(await v.isVisible('.tips'), true);
  await v.click('.tips');
  await sleep(300);
  await A.main.screenshot({ path: `${shots}/p-control.png` });

  const log = path.join(root, 'p-xev.log');
  procs.push(spawn('sh', ['-c', `exec xev -geometry 700x600+100+100 > ${log}`], { env: B.env }));
  await sleep(1200);
  const events = () => fs.readFileSync(log, 'utf8');
  const count = (re) => (events().match(re) || []).length;
  const presses = (b) => count(new RegExp(`ButtonPress event[^]*?button ${b},`, 'g'));
  const mouse = () => { const m = sh(B, 'xdotool', 'getmouselocation').match(/x:(\d+) y:(\d+)/); return [+m[1], +m[2]]; };
  const near = (x, y, d = 8) => until(`pointer near ${x},${y}`, () => { const m = mouse(); return Math.abs(m[0] - x) <= d && Math.abs(m[1] - y) <= d; }, 5000).catch((e) => { throw new Error(`${e.message}, it is at ${mouse()}`); });
  // Where a place of B's screen is on the phone now
  const where = async (fx, fy) => {
    const f = await A.main.locator('iframe.on').boundingBox();
    const [x, y] = await v.evaluate(([px, py]) => { const r = video.getBoundingClientRect(); const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight); const [w, hh] = [video.videoWidth * k, video.videoHeight * k]; return [r.x + (r.width - w) / 2 + w * px, r.y + (r.height - hh) / 2 + hh * py]; }, [fx, fy]);
    return [f.x + x, f.y + y];
  };
  const touch = (type, ...pts) => A.main.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const tap = async (p, hold = 40) => { await touch('touchStart', p); await sleep(hold); await touch('touchEnd'); };
  const drag = async (a, b, hold = 0) => { await touch('touchStart', a); await sleep(hold || 30); for (let i = 1; i <= 8; i++) { await touch('touchMove', [a[0] + ((b[0] - a[0]) * i) / 8, a[1] + ((b[1] - a[1]) * i) / 8]); await sleep(25); } await touch('touchEnd'); };
  const pinch = async (c, from, to) => { await touch('touchStart', [c[0] - from, c[1]]); await touch('touchStart', [c[0] - from, c[1]], [c[0] + from, c[1]]); for (let i = 1; i <= 8; i++) { const d = from + ((to - from) * i) / 8; await touch('touchMove', [c[0] - d, c[1]], [c[0] + d, c[1]]); await sleep(20); } await touch('touchEnd'); };

  await tap(await where(0.3, 0.4));
  await near(384, 320);
  await until('left click', () => presses(1) === 1, 4000);
  await sleep(600);
  const spot2 = await where(0.35, 0.45);
  await tap(spot2); await sleep(90); await tap([spot2[0] + 6, spot2[1] + 4]);
  await until('double click', () => presses(1) === 3, 4000);
  const places = [...events().matchAll(/ButtonPress event[^]*?\((\d+),(\d+)\), root/g)].slice(-2).map((m) => `${m[1]},${m[2]}`);
  assert.equal(places[0], places[1], 'both clicks at the same place');
  await sleep(500);
  await tap(await where(0.4, 0.5), 650);
  await until('right click by holding', () => presses(3) === 1, 4000);
  assert.equal(presses(1), 3);
  step('tap, double tap, long press');

  const a = await where(0.3, 0.5);
  await drag(a, [a[0], a[1] - 90]);
  await until('scrolled down', () => presses(5) >= 1, 4000);
  assert.equal(presses(1), 3, 'scrolling must not click');
  const releases = count(/ButtonRelease event/g);
  await drag(await where(0.2, 0.3), await where(0.5, 0.6), 600);
  await until('dragged', () => presses(1) === 4 && count(/ButtonRelease event/g) > releases, 4000);
  await near(640, 480);
  step('scroll and drag');

  await pinch(await where(0.5, 0.5), 40, 120);
  const scale = await v.evaluate(() => video.getBoundingClientRect().width / document.getElementById('screen').clientWidth);
  assert.ok(scale > 2, `zoomed ${scale}`);
  await A.main.screenshot({ path: `${shots}/p-zoom.png` });
  const c = await where(0.5, 0.5);
  await tap(c);
  await near(640, 400, 6);
  await drag(c, [c[0] + 60, c[1]]);
  assert.ok((await where(0.5, 0.5))[0] > c[0] + 30, 'the picture follows the finger');
  await v.click('.dock [title="إلغاء التكبير وعرض الشاشة كاملة"]');
  assert.equal(await v.evaluate(() => video.style.transform), '');
  step('zoom, pan, click while zoomed');

  await v.click('.dock [title^="تبديل طريقة"]');
  const from = mouse();
  const mid = await where(0.5, 0.5);
  await drag(mid, [mid[0] - 50, mid[1] + 20]);
  await until('pointer pushed', () => mouse()[0] < from[0] - 60 && mouse()[1] > from[1] + 15, 4000);
  const there = mouse();
  const lefts = presses(1);
  await sleep(500);
  await tap(await where(0.1, 0.1));
  await until('click where the pointer is', () => presses(1) === lefts + 1, 4000);
  assert.ok(Math.abs(mouse()[0] - there[0]) < 4);
  const rights = presses(3);
  await touch('touchStart', mid); await touch('touchStart', mid, [mid[0] + 50, mid[1]]); await sleep(60); await touch('touchEnd');
  await until('two fingers', () => presses(3) === rights + 1, 4000);
  await v.click('.dock [title^="تبديل طريقة"]');
  step('touchpad way');

  // The black room around the picture moves the pointer, also when touching the picture means clicking there
  const edges = await v.evaluate(() => {
    const r = video.getBoundingClientRect();
    const h = video.videoHeight * Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
    return { bottom: r.top + (r.height + h) / 2, end: r.bottom };
  });
  assert.ok(edges.end - edges.bottom > 100, 'there is black room');
  await tap(await where(0.5, 0.5));
  await near(640, 400, 6);
  await sleep(500);
  const foot = await where(0.5, 1);
  const black = [foot[0], foot[1] + 60];
  const [l0, r0, w0] = [presses(1), presses(3), presses(4) + presses(5)];
  await drag(black, [black[0] - 50, black[1] + 20]);
  await until('pointer pushed from the black room', () => mouse()[0] < 580 && mouse()[1] > 415, 4000);
  assert.deepEqual([presses(1), presses(3), presses(4) + presses(5)], [l0, r0, w0], 'only moves');
  const rest = mouse();
  await sleep(500);
  await tap(black);
  await until('click from the black room', () => presses(1) === l0 + 1, 4000);
  assert.ok(Math.abs(mouse()[0] - rest[0]) < 4 && Math.abs(mouse()[1] - rest[1]) < 4, 'where the pointer is');
  await sleep(500);
  await v.click('.dock [title="طريقة الاستخدام"]');
  await tap(black);
  await sleep(400);
  assert.equal(presses(1), l0 + 1, 'closing the help does not click');
  step('pointer moved from the black room');

  const show = (label) => v.click(`.dock [title="${label}"]`);
  await tap(await where(0.3, 0.4));
  await near(384, 320);
  await show('أزرار الماوس');
  await A.main.screenshot({ path: `${shots}/p-mice.png` });
  await fits(v, 'mouse buttons');
  const middle = async (sel) => { const f = await A.main.locator('iframe.on').boundingBox(); const [x, y] = await v.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; }, sel); return [f.x + x, f.y + y]; };
  const n = [1, 2, 3, 4, 5].reduce((o, b) => ({ ...o, [b]: presses(b) }), {});
  await tap(await middle('[title="الزر الأيمن"]'));
  await until('right', () => presses(3) === n[3] + 1, 4000);
  await tap(await middle('[title="الزر الأوسط"]'));
  await until('middle', () => presses(2) === n[2] + 1, 4000);
  await tap(await middle('[title="نقر مزدوج"]'));
  await until('double', () => presses(1) === n[1] + 2, 4000);
  await tap(await middle('[title="تمرير لأسفل"]'), 800);
  await until('wheel repeats', () => presses(5) >= n[5] + 3, 4000);
  // One finger holds the left button, another moves the pointer
  const hold = await middle('[title="الزر الأيسر"]');
  const pad = await where(0.6, 0.6);
  const start = mouse();
  await sleep(700); // the last wheel steps
  const ups = count(/ButtonRelease event/g);
  await touch('touchStart', hold);
  await until('held', () => presses(1) === n[1] + 3, 4000);
  await touch('touchStart', hold, pad);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', hold, [pad[0] - i * 3, pad[1] + i * 2]); await sleep(25); }
  await until('dragging', () => mouse()[0] < start[0] - 40, 4000);
  assert.equal(count(/ButtonRelease event/g), ups, 'still held');
  await touch('touchEnd', hold);
  await sleep(150);
  assert.equal(presses(1), n[1] + 3, 'lifting the second finger is no click');
  await touch('touchEnd');
  await until('released', () => count(/ButtonRelease event/g) === ups + 1, 4000);
  await show('أزرار الماوس');
  assert.equal(await v.evaluate(() => document.querySelector('.dock [title^="تبديل طريقة"]').textContent), 'لمس');
  step('mouse buttons, and dragging with two fingers');

  await tap(await where(0.3, 0.4));
  await show('لوحة مفاتيح الكمبيوتر');
  await sleep(200);
  await A.main.screenshot({ path: `${shots}/p-pc.png` });
  await fits(v, 'computer keyboard');
  const press = async (code, ms) => tap(await middle(`.sheet:not([hidden]) [data-key=${code}]`), ms);
  const typed = (re, what) => until(what, () => re.test(events()), 4000);
  await press('KeyQ'); await typed(/keysym 0x71, q\)/, 'q');
  await press('ShiftLeft'); await press('KeyW'); await typed(/keysym 0x57, W\)/, 'W');
  await press('KeyE'); await typed(/keysym 0x65, e\)/, 'Shift only for one key');
  await press('ControlLeft'); await press('KeyG'); await typed(/state 0x4, keycode \d+ \(keysym 0x67, g\)/, 'Ctrl+G');
  await press('Space'); await typed(/, space\)/, 'space');
  const wins = count(/Super_L/g);
  await press('MetaLeft'); await until('Win alone', () => count(/Super_L/g) >= wins + 2, 4000);
  await press('page');
  await A.main.screenshot({ path: `${shots}/p-fn.png` });
  await fits(v, 'function keys');
  await press('F5'); await typed(/, F5\)/, 'F5');
  await press('ArrowLeft', 800); await until('arrow repeats', () => count(/, Left\)/g) >= 6, 4000);
  await press('ControlLeft'); await press('AltLeft'); await press('Delete'); await typed(/state 0xc, keycode \d+ \(keysym 0xffff, Delete\)/, 'Ctrl+Alt+Del keys');
  await press('page');
  await A.main.setViewportSize({ width: 720, height: 360 });
  await sleep(300);
  await A.main.screenshot({ path: `${shots}/p-pc-wide.png` });
  assert.ok(await v.evaluate(() => document.getElementById('screen').clientHeight) > 90, 'the picture stays in sight');
  await A.main.setViewportSize({ width: 360, height: 720 });
  await show('إخفاء هذا الشريط');
  await sleep(200);
  await A.main.screenshot({ path: `${shots}/p-hidden.png` });
  for (const x of ['.dock', '.pc', '.keys', '.mice']) assert.equal(await v.isVisible(x), false, x);
  await v.click('.dockback');
  assert.equal(await v.isVisible('.dock'), true);
  step('computer keyboard, function keys, all hidden and back');


  await tap(await where(0.3, 0.4));
  await show('لوحة مفاتيح الجوال');
  await sleep(300);
  await A.main.screenshot({ path: `${shots}/p-keys.png` });
  await fits(v, 'session');
  // This computer takes typed text; then as with an older one, by way of its clipboard
  await v.type('.typeline input', 'xyz');
  await until('letters', () => /keysym 0x78, x\)[^]*keysym 0x79, y\)[^]*keysym 0x7a, z\)/.test(events()), 4000);
  await v.click('.keyrow button:text-is("⌫")');
  await until('Backspace', () => events().includes(', BackSpace)'), 4000);
  const info = (text) => v.evaluate((on) => { document.querySelector('.typeline').reset(); peer.dispatchEvent(new CustomEvent('ctl', { detail: { k: 'info', perms, sound: false, text: on } })); }, text);
  await v.click('.typeline button');
  await info(false);
  await v.fill('.typeline input', 'مرحبا hello');
  await v.click('.typeline button');
  await until('text on the clipboard there', () => { try { return sh(B, 'xclip', '-o', '-selection', 'clipboard', '-t', 'UTF8_STRING') === 'مرحبا hello'; } catch { return false; } }, 5000);
  await until('Ctrl+V', () => /Control_L[^]*keysym 0x76, v/.test(events()), 5000);
  assert.equal(await v.inputValue('.typeline input'), '');
  await v.click('.keyrow button:text-is("Tab")');
  await until('Tab', () => events().includes(', Tab)'), 4000);
  await v.click('.keyrow button:text-is("Ctrl")');
  await v.type('.typeline input', 'a');
  await until('Ctrl+A', () => /state 0x4, keycode \d+ \(keysym 0x61, a\)/.test(events()), 4000);
  assert.equal(await v.inputValue('.typeline input'), '');
  assert.equal(await v.evaluate(() => document.activeElement.tagName), 'INPUT', 'keys keep the keyboard open');
  // As with a computer that takes text directly
  const said = await v.evaluate(async () => {
    const all = [];
    const real = peer.send;
    peer.send = (m) => { all.push(m.k === 't' ? m.t : m.k === 'k' && m.d ? m.c : ''); return true; };
    peer.dispatchEvent(new CustomEvent('ctl', { detail: { k: 'info', perms, text: true } }));
    const i = document.querySelector('.typeline input');
    for (const t of ['س', 'سل', 'سلا', 'سلام', 'سلم']) { i.value = t; i.dispatchEvent(new Event('input')); }
    document.querySelector('.typeline').requestSubmit();
    peer.send = real;
    return all.filter(Boolean);
  });
  assert.deepEqual(said, ['س', 'ل', 'ا', 'م', 'Backspace', 'Backspace', 'م', 'Enter']);
  step('typing Arabic, keys, Ctrl and a letter');

  await A.main.evaluate(() => phoneBack());
  assert.equal(await v.isVisible('.keys'), false);
  await v.click('#more');
  await A.main.screenshot({ path: `${shots}/p-menu.png` });
  assert.equal(await v.isVisible('#swap'), false);
  await A.main.evaluate(() => phoneBack());
  assert.equal(await v.isVisible('#more-menu'), false);
  await v.click('#panel');
  await sleep(200);
  await A.main.screenshot({ path: `${shots}/p-chat.png` });
  await A.main.evaluate(() => phoneBack());
  await A.main.setViewportSize({ width: 720, height: 360 });
  await sleep(300);
  await A.main.screenshot({ path: `${shots}/p-wide.png` });
  await tap(await where(0.7, 0.7));
  await near(896, 560);
  await A.main.setViewportSize({ width: 360, height: 720 });
  step('menus, chat, turned sideways');

  const doc = path.join(root, 'صورة.bin');
  fs.writeFileSync(doc, crypto.randomBytes(3e6));
  await v.setInputFiles('#files', doc);
  await until('file at B', () => fs.existsSync(path.join(B.inbox, 'صورة.bin')) && fs.readFileSync(path.join(B.inbox, 'صورة.bin')).equals(fs.readFileSync(doc)));
  await h.setInputFiles('#files', doc);
  await until('file at the phone', () => fs.existsSync(path.join(A.inbox, 'صورة.bin')) && fs.readFileSync(path.join(A.inbox, 'صورة.bin')).equals(fs.readFileSync(doc)));
  await A.main.evaluate(() => phoneBack());
  await v.click('#send');
  await v.click('#browse');
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length > 0);
  await v.evaluate((p) => go(p), B.inbox);
  await v.waitForFunction(() => document.querySelectorAll('#fslist li').length === 1);
  await v.locator('#fslist input').check();
  await fits(A.main, 'files');
  await A.main.screenshot({ path: `${shots}/p-files.png` });
  await v.click('#fsget');
  await until('taken by the phone', () => fs.existsSync(path.join(A.inbox, 'صورة (1).bin')) && fs.readFileSync(path.join(A.inbox, 'صورة (1).bin')).equals(fs.readFileSync(doc)));
  await sleep(300);
  assert.ok(await v.evaluate(() => { const [l, r] = [document.getElementById('log'), document.getElementById('log').lastElementChild].map((x) => x.getBoundingClientRect()); return l.height > 60 && r.bottom <= l.bottom + 2 && r.top >= l.top - 2; }), 'the file that came is in sight');
  await A.main.screenshot({ path: `${shots}/p-files2.png` });
  await A.main.evaluate(() => phoneBack());
  await A.main.evaluate(() => phoneBack());
  assert.equal(await v.isVisible('#files2'), false);
  step('files both ways');
  await v.click('#end');
  await until('both free', async () => await A.count() === 1 && await B.count() === 1);

  await B.main.fill('#peer', A.id);
  await B.main.click('#go');
  let w = await B.page('view.html');
  await (await A.page('ask.html')).click('#no');
  await w.waitForFunction(() => document.getElementById('title').textContent.includes('الموافقة'));
  await w.click('#cancel');
  await until('closed', async () => await B.count() === 1);
  await B.main.fill('#peer', A.id);
  await B.main.click('[data-mode=files]');
  await B.main.click('#go');
  w = await B.page('view.html');
  const q = await A.page('ask.html');
  await q.waitForSelector('#yes:enabled');
  await q.screenshot({ path: `${shots}/p-ask.png` });
  await q.click('#yes');
  const g = await A.page('host.html');
  await w.waitForFunction(() => peer?.file.readyState === 'open');
  await sleep(400);
  await g.screenshot({ path: `${shots}/p-host.png` });
  await w.setInputFiles('#files', doc);
  await until('second file at the phone', () => fs.readdirSync(A.inbox).filter((x) => !x.endsWith('.part')).length === 2);
  step('the phone says no to a computer, and lets it send files');
  console.log('ALL PASSED');
}

(async () => {
  if (PART === '11') { await phoneHost(); return; }
  if (PART === '10') { await phoneTabs(); return; }
  if (PART === '12') { await far(); return; }
  if (PART === '9') { await several(); return; }
  if (PART === '8') { await entry(); return; }
  if (PART === '6') { await actions(); return; }
  if (PART === '7') { await phone(); return; }
  if (PART === '5') { await toolbar(); return; }
  if (PART === '4') { await visitors(); return; }
  if (PART === '3') { await licences(); return; }
  const [A, B] = await Promise.all([machine('A', `:${D}`), machine('B', `:${D + 1}`)]);
  step(SERVER ? 'both online through the server' : 'both ready, no server at all');
  await A.main.screenshot({ path: `${shots}/main.png` });
  await prefs(A);
  await A.main.screenshot({ path: `${shots}/prefs.png` });
  await A.main.click('#hometab');

  const call = async (from, to, { pw, mode = 'control' } = {}) => {
    if (await from.main.isVisible('#hometab')) await from.main.click('#hometab');
    await from.main.fill('#peer', to.id);
    if (mode === 'voice') { await from.main.click('[data-mode=video]'); await from.main.check('#voiceonly'); } else await from.main.click(`[data-mode=${mode}]`);
    await from.main.click('#go');
    const v = await from.page('view.html');
    if (pw) { await v.waitForSelector('#go:visible'); await v.fill('#pw', pw); await v.click('#go'); }
    return v;
  };
  const live = (v) => v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0);
  const title = (v, t) => v.waitForFunction((x) => document.getElementById('title').textContent.includes(x), t);
  const accept = async (m, shot) => { const q = await m.page('ask.html'); await q.waitForSelector('#yes:enabled'); if (shot) await q.screenshot({ path: `${shots}/${shot}.png` }); await q.click('#yes'); return m.page('host.html'); };
  const gone = (m) => until('windows closed', async () => await m.count() === 1);

  let v;
  let h;
  const empty = path.join(root, 'empty.txt');
  fs.writeFileSync(empty, '');
  const flowing = (w) => w.waitForFunction(async () => {
    let [a, f] = [0, 0];
    for (const r of (await peer.pc.getStats()).values()) {
      if (r.type === 'inbound-rtp' && r.kind === 'audio') a = r.totalAudioEnergy;
      if (r.type === 'inbound-rtp' && r.mid === peer.pc.getTransceivers()[2].mid) f = r.framesDecoded;
    }
    return a > 0 && f > 5;
  });
  const silent = async (w) => assert.equal(await w.evaluate(() => peer.pc.getSenders().slice(1).some((x) => x.track)), false);
  if (PART !== '2') {
  v = await call(A, B);
  const q = await B.page('ask.html');
  await q.waitForSelector('#yes:enabled');
  await q.click('#no');
  await title(v, 'لم تأتِ');
  await v.click('#cancel');
  await gone(A);
  step('refused request shows nothing');

  v = await call(A, B);
  h = await accept(B, 'ask');
  await live(v);
  step(`screen arrives: ${await v.evaluate(() => `${video.videoWidth}x${video.videoHeight}`)}`);

  if (process.env.REAL_SCREEN) { await sleep(2500); await v.screenshot({ path: `${shots}/real.png` }); return; }
  const log = path.join(root, 'xev.log');
  procs.push(spawn('sh', ['-c', `exec xev -geometry 600x500+100+100 > ${log}`], { env: B.env }));
  await sleep(900);
  const at = (fx, fy) => v.evaluate(([x, y]) => {
    const r = document.getElementById('screen').getBoundingClientRect();
    const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
    const o = frameElement.getBoundingClientRect();
    return [o.left + r.left + r.width / 2 + (x - 0.5) * video.videoWidth * k, o.top + r.top + r.height / 2 + (y - 0.5) * video.videoHeight * k];
  }, [fx, fy]);
  await v.bringToFront();
  await v.mouse.move(...await at(0.25, 0.4));
  await sleep(400);
  const [, mx, my] = sh(B, 'xdotool', 'getmouselocation').match(/x:(\d+) y:(\d+)/).map(Number);
  assert.ok(Math.abs(mx - 320) <= 3 && Math.abs(my - 320) <= 3, `mouse at ${mx},${my}`);
  await v.mouse.down(); await v.mouse.up();
  await v.mouse.wheel(0, 200);
  await v.keyboard.press('KeyG');
  await v.keyboard.press('Shift+ArrowLeft');
  await v.keyboard.down('KeyH');
  await sleep(300);
  await v.evaluate(() => document.getElementById('screen').blur());
  await sleep(700);
  const seen = fs.readFileSync(log, 'utf8');
  for (const need of ['ButtonPress', 'ButtonRelease', 'button 5', 'button 1', 'keysym 0x67, g', 'Shift_L', 'Left']) assert.ok(seen.includes(need), `missing ${need}`);
  assert.ok(/KeyRelease[^\n]*\n[^\n]*\n[^\n]*keysym 0x68, h/.test(seen), 'stuck key');
  await v.keyboard.up('KeyH');
  await sleep(4200);
  assert.equal(await v.evaluate(() => document.getElementById('log').textContent), '');
  step('mouse, wheel, keyboard, no stuck keys');
  for (const c of ['text', 'pointer', 'default']) {
    fs.writeFileSync(B.shape, c);
    await v.waitForFunction((x) => getComputedStyle(document.getElementById('video')).cursor === x, c);
  }
  assert.equal(await v.evaluate(() => document.getElementById('log').textContent), '');
  step('pointer takes the other screen\'s shape');

  await v.click('#panel');
  await v.fill('#text', 'مرحبا'); await v.press('#text', 'Enter');
  await h.waitForFunction(() => document.getElementById('log').textContent.includes('مرحبا'));
  const copy = spawn('xclip', ['-selection', 'clipboard'], { env: B.env }); copy.stdin.end('نص منسوخ'); procs.push(copy);
  await until('clipboard', () => { try { return sh(A, 'xclip', '-o', '-selection', 'clipboard') === 'نص منسوخ'; } catch { return false; } });
  step('chat and clipboard');

  const big = path.join(root, 'ملف كبير.bin');
  fs.writeFileSync(big, crypto.randomBytes(45 * 1048576 + 123));
  const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const t0 = Date.now();
  await v.setInputFiles('#files', [big, empty]);
  const inB = path.join(B.inbox, 'ملف كبير.bin');
  await until('files to B', () => fs.existsSync(path.join(B.inbox, 'empty.txt')) && !fs.existsSync(`${inB}.part`), 40000);
  const secs = (Date.now() - t0) / 1000;
  assert.equal(sha(inB), sha(big));
  await h.setInputFiles('#files', [big]);
  const inA = path.join(A.inbox, 'ملف كبير.bin');
  await until('file to A', () => fs.existsSync(inA) && fs.statSync(inA).size === fs.statSync(big).size, 40000);
  assert.equal(sha(inA), sha(big));
  step(`files both ways, identical (45 MB in ${secs.toFixed(1)}s)`);

  await v.click('#callvideo');
  await h.waitForSelector('#callyes:visible');
  await silent(h);
  await h.click('#callyes');
  await Promise.all([flowing(v), flowing(h)]);
  await v.screenshot({ path: `${shots}/view.png` });
  await h.screenshot({ path: `${shots}/host.png` });
  await h.click('#hang');
  await v.waitForSelector('#callvoice:visible');
  await sleep(200);
  await silent(v); await silent(h);
  step('call during a session');

  await h.click('#control');
  await sleep(400);
  await v.click('#askcontrol');
  await h.waitForFunction(() => document.getElementById('log').textContent.includes('يطلب الجهاز الآخر التحكم'));
  await v.screenshot({ path: `${shots}/viewonly.png` });
  const before = sh(B, 'xdotool', 'getmouselocation');
  await v.evaluate(() => peer.send({ k: 'm', x: 0.9, y: 0.1 }));
  await sleep(400);
  assert.equal(sh(B, 'xdotool', 'getmouselocation'), before);
  step('host can take control away');

  await h.click('#swap');
  await v.waitForSelector('#yes:visible');
  await v.click('#yes');
  await gone(A).catch(() => {});
  v = await B.page('view.html');
  await live(v);
  h = await A.page('host.html');
  assert.equal(await h.isChecked('#control'), true);
  step('roles switched');
  await h.click('#end');
  await title(v, 'انتهى');
  await v.click('#cancel');
  await gone(B);

  }
  if (PART === '1') { console.log('ALL PASSED'); return; }

  await prefs(B);
  await B.main.fill('#pw', 'long-password');
  await B.main.click('#pwform button.primary');
  await B.main.waitForFunction(() => document.getElementById('pwstate').textContent.includes('مفعّلة'));
  v = await call(A, B, { pw: 'wrong-password' });
  await title(v, 'غير صحيحة');
  await v.fill('#pw', 'long-password');
  await v.click('#go');
  await live(v);
  await v.click('#end');
  await gone(A); await gone(B);
  step('password entry, wrong one refused');

  // straight from the first screen: a video call without showing any screen
  v = await call(A, B, { mode: 'video' });
  h = await accept(B, 'ask-call');
  await Promise.all([flowing(v), flowing(h)]);
  assert.equal(await h.evaluate(() => !!peer.pc.getSenders()[0].track), false);
  const pos = sh(B, 'xdotool', 'getmouselocation');
  await v.evaluate(() => peer.send({ k: 'm', x: 0.9, y: 0.1 }));
  await sleep(300);
  assert.equal(sh(B, 'xdotool', 'getmouselocation'), pos);
  await v.screenshot({ path: `${shots}/talk.png` });
  await v.click('#end');
  await gone(A); await gone(B);
  step('video call from the first screen, no screen or control');

  v = await call(A, B, { mode: 'files' });
  h = await accept(B);
  await v.waitForSelector('#pick:visible');
  await v.setInputFiles('#files', [empty]);
  await until('file', () => fs.existsSync(path.join(B.inbox, PART ? 'empty.txt' : 'empty (1).txt')));
  await v.click('#end');
  await gone(A); await gone(B);
  step('files from the first screen');

  // asking for another kind of session replaces the open one
  v = await call(A, B, { mode: 'files' });
  h = await accept(B);
  await v.waitForSelector('#pick:visible');
  assert.equal(await A.main.getAttribute('[data-mode=control]', 'aria-checked'), 'true');
  await A.main.click('#hometab');
  await A.main.click('#go');
  await until('old window closed', () => v.isClosed());
  v = await A.page('view.html');
  await v.waitForSelector('#go:visible');
  await v.click('#go');
  h = await accept(B);
  await live(v);
  await v.click('#end');
  await gone(A); await gone(B);
  step('back to control after another kind of session');

  // printing: the paper window opens on the other side, both ways
  v = await call(A, B, { mode: 'files' });
  h = await accept(B);
  await v.waitForSelector('#print:visible');
  const pdf = path.join(root, 'فاتورة.pdf');
  execFileSync('node', ['-e', `require(${JSON.stringify(require.resolve('playwright-core'))}).chromium.launch({executablePath:process.env.CHROME,args:['--no-sandbox']}).then(async b=>{const p=await b.newPage();await p.setContent('<h1>فاتورة 1</h1>');await p.pdf({path:process.argv[1]});await b.close()})`, pdf], { cwd: path.join(__dirname, '..'), env: process.env });
  await v.setInputFiles('#papers', [pdf]);
  let paper = await B.page('print.html');
  await paper.waitForSelector('#go:enabled');
  await sleep(1500);
  await paper.screenshot({ path: `${shots}/print.png` }).catch(() => {});
  assert.equal(await paper.evaluate(async () => (await (await fetch('doc')).blob()).size), fs.statSync(pdf).size);
  await paper.close();
  fs.mkdirSync(path.join(B.dir, 'print'), { recursive: true });
  fs.copyFileSync(pdf, path.join(B.dir, 'print', 'job.pdf')); // as the "BSM Desk" printer does
  paper = await A.page('print.html');
  await paper.waitForSelector('#go:enabled');
  await paper.close();
  await v.setInputFiles('#papers', { name: 'x.html', mimeType: 'text/html', buffer: Buffer.from('<script>1</script>') });
  await h.waitForFunction(() => document.getElementById('log').textContent.includes('لا يمكن طباعة'));
  await v.click('#end');
  await gone(A); await gone(B);
  step('printing both ways, only safe file types');

  // with a password nobody is there to agree, so the microphone stays off
  v = await call(A, B, { mode: 'voice', pw: 'long-password' });
  h = await B.page('host.html');
  await h.waitForSelector('#callyes:visible');
  await silent(h);
  await v.click('#end');
  await gone(A); await gone(B);
  step('password never opens the microphone');

  // commands: refused without a click, even with the right password
  v = await call(A, B, { mode: 'commands', pw: 'long-password' });
  h = await accept(B, 'ask-commands');
  const says = (t) => v.waitForFunction((x) => document.getElementById('output').textContent.includes(x), t);
  const run = async (t) => { await v.fill('#cmd', t); await v.press('#cmd', 'Enter'); };
  await v.waitForSelector('#cmd:visible');
  await run('cd /tmp');
  await run('echo "مرحبا $((40+2))"');
  await says('مرحبا 42');
  await run('pwd; whoami');
  await says('\n/tmp\n');
  await h.waitForFunction(() => document.getElementById('log').textContent.includes('whoami'));
  await v.screenshot({ path: `${shots}/commands.png` });
  await h.screenshot({ path: `${shots}/host-commands.png` });
  await run('seq 1 300000; echo finished');
  await says('finished');
  await run('sleep 4321');
  await until('running', () => execFileSync('sh', ['-c', 'pgrep -f "^sleep 4321" || true']).toString());
  await v.click('#cmdstop');
  await until('stopped', () => !execFileSync('sh', ['-c', 'pgrep -f "^sleep 4321" || true']).toString());
  await run('echo again; sleep 4321');
  await says('\nagain\n');
  await v.click('#end');
  await gone(A); await gone(B);
  await until('nothing left running', () => !execFileSync('sh', ['-c', 'pgrep -f "^sleep 4321" || true']).toString());
  // a clipboard that hangs in another program doesn't stop control or files
  fs.writeFileSync(B.stuck, '');
  await sleep(900);
  v = await call(A, B, { pw: 'long-password' });
  await live(v);
  await sleep(1500);
  await v.evaluate(() => peer.send({ k: 'm', x: 0.3, y: 0.6 }));
  await until('mouse with a stuck clipboard', () => { const [, x, y] = sh(B, 'xdotool', 'getmouselocation').match(/x:(\d+) y:(\d+)/).map(Number); return Math.abs(x - 384) < 4 && Math.abs(y - 479) < 4; }, 5000);
  await v.setInputFiles('#files', { name: 'stuck.txt', mimeType: 'text/plain', buffer: Buffer.from('ok') });
  await until('file with a stuck clipboard', () => fs.existsSync(path.join(B.inbox, 'stuck.txt')), 5000);
  await v.click('#end');
  await gone(A); await gone(B);
  fs.rmSync(B.stuck);
  step('control and files work while the clipboard hangs');

  // a control session can't run commands
  v = await call(A, B, { pw: 'long-password' });
  await live(v);
  await v.evaluate(() => { window.got = []; peer.addEventListener('ctl', (e) => got.push(e.detail)); peer.send({ k: 'command', t: 'echo hello' }); });
  await v.waitForFunction(() => got.some((m) => m.k === 'command-no'));
  assert.equal(await v.evaluate(() => got.some((m) => m.k === 'output')), false);
  await v.click('#end');
  await gone(A); await gone(B);
  step('commands only after approval, stopped with the session');

  // B goes away; A offers to wake it, and connects once it is back
  await A.main.check('#keepawake');
  await until('saved', () => JSON.parse(fs.readFileSync(path.join(A.dir, 'settings.json'))).keepAwake === true);
  B.child.kill('SIGSTOP');
  v = await call(A, B);
  await v.waitForFunction(() => document.getElementById('go').textContent.includes('إيقاظ') && !document.getElementById('go').hidden, null, { timeout: 25000 });
  await v.screenshot({ path: `${shots}/wake.png` });
  await v.click('#go');
  await sleep(1500);
  B.child.kill('SIGCONT');
  await accept(B);
  await live(v);
  await v.click('#end');
  await gone(A); await gone(B);
  step('a sleeping device is woken and connected');

  v = await call(A, { id: '999999999' });
  await title(v, 'تعذّر الوصول');
  step('unknown number is reported');
  await A.main.click('#hometab');
  for (const view of ['grid', 'list', 'strip']) {
    await A.main.click(`[data-view=${view}]`);
    await A.main.waitForSelector(`#recentbox.${view} #recents li`);
    await A.main.screenshot({ path: `${shots}/main-${view}.png` });
  }
  await A.main.click('#recents [title="تعديل الاسم"]');
  await A.main.fill('#recents input', 'جهاز المحل');
  await A.main.press('#recents input', 'Enter');
  await A.main.waitForFunction(() => document.getElementById('recents').textContent.includes('جهاز المحل'));
  await A.main.evaluate(() => { for (const id of ['installbox', 'printbox', 'syscard']) document.getElementById(id).hidden = false; });
  await A.main.screenshot({ path: `${shots}/main-named.png` });
  console.log('ALL PASSED');
})().catch((e) => { console.error('FAILED', e); process.exitCode = 1; }).finally(() => {
  for (const p of procs) p.kill();
  setTimeout(() => process.exit(), 800);
});
