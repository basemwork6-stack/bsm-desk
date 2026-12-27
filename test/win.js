'use strict';
// Two copies of the real exe on one Windows machine, driven through their own web views.
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert');
const { chromium } = require('playwright-core');

const EXE = path.resolve(process.env.APP);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bsm-'));
const shots = process.env.SHOTS || root;
fs.mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 30000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timeout: ${what}`); await sleep(150); }
};
const step = (t) => console.log(`ok  ${t}`);
const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-Command', cmd]).toString().trim();
const cursor = () => ps('Add-Type -A System.Windows.Forms; $p=[Windows.Forms.Cursor]::Position; $s=[Windows.Forms.Screen]::PrimaryScreen.Bounds; "$($p.X) $($p.Y) $($s.Width) $($s.Height)"').split(' ').map(Number);
const desktop = (name) => ps(`Add-Type -A System.Windows.Forms,System.Drawing; $s=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $b=New-Object Drawing.Bitmap $s.Width,$s.Height; [Drawing.Graphics]::FromImage($b).CopyFromScreen(0,0,0,0,$b.Size); $b.Save('${path.join(shots, name)}.png')`);
const all = [];

async function machine(name, port) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ name, perms: { control: true, clipboard: false, files: true } }));
  const extra = `--remote-debugging-port=${port}${process.env.FAKE_MEDIA ? ' --use-fake-device-for-media-stream' : ''}`;
  const child = spawn(EXE, ['-data', dir], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: extra } });
  const m = { name, dir, child };
  all.push(m);
  child.on('exit', (code) => { m.exit = code; console.log(`${name} exited with ${code}`); });
  const b = await until(`${name} web view`, () => { if (m.exit !== undefined) throw new Error(`${name} exited`); return chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null); });
  m.pages = () => b.contexts().flatMap((c) => c.pages()).filter((p) => p.url().startsWith('http://127.0.0.1'));
  m.page = (file) => until(`${name} ${file}`, () => m.pages().find((p) => p.url().endsWith(file)));
  m.alive = () => assert.equal(m.exit, undefined, `${name} closed by itself`);
  m.main = await m.page('main.html');
  await m.main.waitForFunction(() => /\d/.test(document.getElementById('myid').textContent));
  await m.main.waitForFunction(() => document.getElementById('status').textContent === 'متصل بالإنترنت').catch(() => console.log(`${name}: no server, local only`));
  m.id = (await m.main.textContent('#myid')).replace(/\s/g, '');
  return m;
}

(async () => {
  const A = await machine('A', 9301);
  const B = await machine('B', 9302);
  step('both copies run');
  // The runner is an administrator, so Windows asks nothing
  await A.main.click('#addprinter');
  await A.main.waitForFunction(() => /مثبتة/.test(document.getElementById('printerstate').textContent) || document.getElementById('printerr').textContent, null, { timeout: 180000 });
  assert.equal(await A.main.textContent('#printerr'), '');
  ps("'اختبار' | Out-Printer -Name 'BSM Desk'");
  await until('printed document kept', () => fs.existsSync(path.join(os.homedir(), 'Downloads', 'BSM Desk')) && fs.readdirSync(path.join(os.homedir(), 'Downloads', 'BSM Desk')).some((f) => f.endsWith('.pdf')), 60000);
  step('the printer is installed and prints');
  const call = async (mode) => {
    await A.main.fill('#peer', B.id);
    await A.main.click(`#dial [data-mode=${mode}]`);
    await A.main.click('#go');
    const v = await A.page('view.html');
    const q = await B.page('ask.html');
    await q.waitForSelector('#yes:enabled');
    await q.click('#yes');
    return [v, await B.page('host.html')];
  };
  const close = async (v) => {
    await v.click('#end').catch(() => {});
    await until('windows closed', () => A.pages().length === 1 && B.pages().length === 1);
    A.alive(); B.alive();
  };

  const rounds = Number(process.env.ROUNDS || 6);
  for (let i = 1; i <= rounds; i++) {
    const [v, h] = await call('control');
    await v.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0, null, { timeout: 30000 })
      .catch(async (e) => { desktop('no-screen'); console.log('view:', await v.textContent('body'), '\nhost:', await h.textContent('body')); throw e; });
    if (i === 1) {
      step(`screen arrives: ${await v.evaluate(() => `${video.videoWidth}x${video.videoHeight}`)}`);
      await sleep(1500);
      desktop('session');
      await v.screenshot({ path: path.join(shots, 'view.png') });
      for (const [x, y] of [[0.02, 0.6], [0.5, 0.02]]) {
        await v.evaluate(([a, b]) => peer.send({ k: 'm', x: a, y: b }), [x, y]);
        await sleep(500);
        const [cx, cy, w, hh] = cursor();
        assert.ok(Math.abs(cx - x * (w - 1)) < 4 && Math.abs(cy - y * (hh - 1)) < 4, `cursor ${cx},${cy} of ${w}x${hh}`);
      }
      const caps = () => ps('[Console]::CapsLock');
      const was = caps();
      await v.evaluate(() => { peer.send({ k: 'k', c: 'CapsLock', d: 1 }); peer.send({ k: 'k', c: 'CapsLock', d: 0 }); });
      await sleep(500);
      assert.notEqual(caps(), was, 'key had no effect');
      await v.evaluate(() => { peer.send({ k: 'k', c: 'CapsLock', d: 1 }); peer.send({ k: 'k', c: 'CapsLock', d: 0 }); });
      step('mouse and keyboard act on Windows');
      const big = path.join(root, 'big.bin');
      fs.writeFileSync(big, crypto.randomBytes(30 * 1048576));
      await v.setInputFiles('#files', big);
      await h.waitForFunction(() => document.getElementById('log').textContent.includes('حُفظ'), null, { timeout: 40000 });
      step('file arrives');
      await h.click('#swap');
      await v.waitForSelector('#yes:visible');
      await v.click('#yes');
      const back = await B.page('view.html');
      await back.waitForFunction(() => document.getElementById('over').hidden && document.getElementById('video').videoWidth > 0, null, { timeout: 30000 });
      step('roles switched');
      await back.click('#end');
      await until('windows closed', () => A.pages().length === 1 && B.pages().length === 1);
      continue;
    }
    await v.evaluate(async () => { for (let i = 0; i < 400; i++) { peer.send({ k: 'm', x: 0.3 + Math.random() / 50, y: 0.01 }); await new Promise((r) => setTimeout(r, 5)); } });
    await close(v);
  }
  step(`${rounds} sessions one after another, nobody closed`);
  const [v, h] = await call('video');
  await until('connected', () => h.evaluate(() => peer.pc.connectionState === 'connected'));
  await sleep(3000);
  if (process.env.FAKE_MEDIA) await v.waitForFunction(async () => [...(await peer.pc.getStats()).values()].some((r) => r.type === 'inbound-rtp' && r.kind === 'video' && r.framesDecoded > 5));
  await close(v);
  step('video call');
  await sleep(Number(process.env.IDLE || 20) * 1000);
  A.alive(); B.alive();
  console.log('ALL PASSED');
})().catch((e) => { console.error('FAILED', e); try { desktop('failed'); } catch { /* no desktop */ } process.exitCode = 1; }).finally(() => {
  for (const m of all) { console.log(`--- log ${m.name}`); for (const f of ['log.txt']) try { console.log(fs.readFileSync(path.join(m.dir, f), 'utf8').slice(-6000)); } catch { /* none */ } m.child.kill(); }
  setTimeout(() => process.exit(), 1000);
});
