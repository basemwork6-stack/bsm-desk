'use strict';
// The pages on a phone (the Android app). Loaded last on every page; on a
// computer it does nothing.
if (desk.phone) (() => {
  const root = document.documentElement;
  root.classList.add('phone');
  if (document.body.classList.contains('main')) home();
  else if (document.body.classList.contains('view')) viewer();
  else window.phoneBack = () => true; // a request or a visitor: decided with its own buttons

  function home() {
    // Back: first what is open on top, then home, and then out of the app
    window.phoneBack = () => {
      if (!$('mainpop').hidden) { mainMenu(false); return true; }
      if (current !== null) { if (!wins.get(current).frame.contentWindow.phoneBack?.()) tab('home'); return true; }
      if (page !== 'home') { tab('home'); return true; }
      return false;
    };
    $('about').textContent = 'أعطِ هذا الرقم لمن يريد إرسال ملفات إليك أو مكالمتك. يجب أن يكون التطبيق مفتوحًا، ولن يدخل أحد قبل أن توافق.';
  }

  function viewer() {
    const make = (tag, cls, text, label) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text) e.textContent = text;
      if (label) { e.title = label; e.setAttribute('aria-label', label); }
      if (tag === 'button') e.type = 'button';
      return e;
    };

    // ---- zoom: the picture is moved and scaled inside its place ----
    const z = { s: 1, x: 0, y: 0 };
    function place() {
      const [W, H] = [area.clientWidth, area.clientHeight];
      const k = Math.min(W / (video.videoWidth || W), H / (video.videoHeight || H));
      const [w, h] = [(video.videoWidth || W) * k, (video.videoHeight || H) * k];
      const keep = (v, room, size) => {
        const edge = (room - size) / 2; // from the box to the picture inside it
        if (size * z.s <= room) return (room - size * z.s) / 2 - edge * z.s;
        return Math.min(-edge * z.s, Math.max(room - (edge + size) * z.s, v));
      };
      z.x = keep(z.x, W, w);
      z.y = keep(z.y, H, h);
      video.style.transform = z.s === 1 ? '' : `translate(${z.x}px,${z.y}px) scale(${z.s})`;
      whole.disabled = z.s === 1;
    }
    function zoom(s, cx, cy) {
      s = Math.min(8, Math.max(1, s));
      z.x = cx - (cx - z.x) * (s / z.s);
      z.y = cy - (cy - z.y) * (s / z.s);
      z.s = s;
      place();
    }

    // ---- the row below the picture ----
    const dock = make('div', 'dock only-control');
    dock.dir = 'rtl';
    const typing = make('button', '', 'الكتابة', 'فتح لوحة المفاتيح');
    const touch = make('button', '', 'لمس', 'تبديل طريقة التحكم');
    const right = make('button', '', 'نقر أيمن', 'اللمسة التالية نقرة يمنى');
    const whole = make('button', '', 'الشاشة كاملة', 'إلغاء التكبير');
    const help = make('button', '', '؟', 'طريقة الاستخدام');
    dock.append(typing, touch, right, whole, help);
    const tips = make('div', 'tips');
    tips.dir = 'rtl';
    tips.hidden = true;
    const box = make('div', 'keys');
    box.hidden = true;
    const line = make('form', 'typeline');
    line.dir = 'rtl';
    const text = make('input', '', '', 'النص المراد كتابته');
    text.dir = 'auto';
    text.autocomplete = 'off';
    text.autocapitalize = 'off';
    text.enterKeyHint = 'send';
    const go = make('button', 'primary');
    go.type = 'submit';
    line.append(text, go);
    const row = make('div', 'keyrow');
    row.dir = 'ltr';
    box.append(line, row);
    $('screen').parentElement.after(tips, box, dock);

    // ---- how a finger works ----
    let mouse = false; // the finger moves the pointer, like a touchpad
    let nextRight = false;
    try { mouse = localStorage.getItem('touch') === 'mouse'; } catch { /* no storage */ }
    const at = { x: 0.5, y: 0.5 }; // the pointer there
    const point = () => send({ k: 'm', x: +at.x.toFixed(5), y: +at.y.toFixed(5) });
    const button = (b, d) => send({ k: 'b', b, d });
    const click = (b) => { point(); button(b, 1); button(b, 0); };
    const buzz = () => navigator.vibrate?.(25);
    function setMouse(on) {
      mouse = on;
      touch.textContent = on ? 'ماوس' : 'لمس';
      tips.replaceChildren(...(on ? [
        'حرّك إصبعك ليتحرك مؤشر الماوس، والمس لمسة للنقر.',
        'إصبعان: لمسة للنقر الأيمن، وتحريك للتمرير، وتقريب أو إبعاد للتكبير.',
        'للسحب: اضغط مطولًا ثم حرّك.',
      ] : [
        'المس المكان الذي تريد النقر عليه، ولمستان للنقر المزدوج.',
        'حرّك إصبعًا للتمرير، وقرّب أو أبعد إصبعين للتكبير. بعد التكبير يحرّك الإصبع الصورة، وإصبعان للتمرير.',
        'اضغط مطولًا للنقر الأيمن، أو اضغط مطولًا ثم حرّك للسحب.',
      ]).map((t) => make('p', '', t)));
      try { localStorage.setItem('touch', on ? 'mouse' : 'touch'); } catch { /* no storage */ }
    }
    const setRight = (on) => { nextRight = on; right.setAttribute('aria-pressed', on); };
    touch.addEventListener('click', () => { setMouse(!mouse); setRight(false); });
    right.addEventListener('click', () => setRight(!nextRight));
    help.addEventListener('click', () => { tips.hidden = !tips.hidden; });
    tips.addEventListener('click', () => { tips.hidden = true; });
    whole.addEventListener('click', () => { z.s = 1; place(); });
    setMouse(mouse);
    setRight(false);

    // The page's own mouse handling stays out of touches, except when drawing
    for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
      area.addEventListener(t, (e) => { if (e.pointerType !== 'mouse' && !drawing) e.stopImmediatePropagation(); }, true);
    }

    let g = null; // the gesture going on
    let tapped = { t: 0 };
    let wheelX = 0;
    let wheelY = 0;
    const NOTCH = 28; // finger travel for one step of the wheel
    function scroll(dx, dy) {
      wheelX -= dx; wheelY -= dy;
      const [nx, ny] = [Math.trunc(wheelX / NOTCH), Math.trunc(wheelY / NOTCH)];
      wheelX -= nx * NOTCH; wheelY -= ny * NOTCH;
      if (nx || ny) send({ k: 'w', x: nx * 120, y: ny * 120 });
    }
    // Several moves in one frame become one
    let moving = false;
    const move = () => { if (!moving) { moving = true; requestAnimationFrame(() => { moving = false; if (can()) point(); }); } };
    function aim(t) {
      const p = spot(t);
      if (!p) return false;
      at.x = p.x; at.y = p.y;
      return p.inside;
    }
    function push(dx, dy) { // the pointer moves with the finger, faster when the finger is fast
      const r = video.getBoundingClientRect();
      const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
      const speed = Math.min(2.6, 1.1 + Math.hypot(dx, dy) / 14);
      at.x = Math.min(1, Math.max(0, at.x + (dx * speed) / (video.videoWidth * k)));
      at.y = Math.min(1, Math.max(0, at.y + (dy * speed) / (video.videoHeight * k)));
      move();
      if (z.s > 1) { // keep it in sight
        const a = area.getBoundingClientRect();
        const px = r.left + r.width / 2 + (at.x - 0.5) * video.videoWidth * k - a.left;
        const py = r.top + r.height / 2 + (at.y - 0.5) * video.videoHeight * k - a.top;
        const m = 40;
        z.x += px < m ? m - px : px > a.width - m ? a.width - m - px : 0;
        z.y += py < m ? m - py : py > a.height - m ? a.height - m - py : 0;
        place();
      }
    }
    const mid = (l) => ({ clientX: (l[0].clientX + l[1].clientX) / 2, clientY: (l[0].clientY + l[1].clientY) / 2 });
    const apart = (l) => Math.hypot(l[0].clientX - l[1].clientX, l[0].clientY - l[1].clientY);

    area.addEventListener('touchstart', (e) => {
      if (e.target.closest('.palette') || drawing) return;
      e.preventDefault();
      menu('');
      tips.hidden = true;
      if (e.touches.length === 1) {
        const t = e.touches[0];
        g = { x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY, t: Date.now(), n: 1 };
        const me = g;
        g.hold = setTimeout(() => { if (g === me && can() && (mouse || aim(t))) { me.held = true; if (!mouse) point(); buzz(); } }, 450);
      } else if (g && e.touches.length === 2) {
        clearTimeout(g.hold);
        if (g.drag) { button(0, 0); g.drag = false; }
        const m = mid(e.touches);
        g = { n: 2, t: g.t, first: g, d0: apart(e.touches), d: apart(e.touches), x0: m.clientX, y0: m.clientY, x: m.clientX, y: m.clientY, late: g.moved || g.held };
      }
    }, { passive: false });

    area.addEventListener('touchmove', (e) => {
      if (!g || drawing) return;
      e.preventDefault();
      if (g.n === 2) {
        if (e.touches.length < 2) return;
        const m = mid(e.touches);
        const d = apart(e.touches);
        if (!g.kind) {
          if (Math.abs(d - g.d0) > 22) g.kind = 'zoom';
          else if (Math.hypot(m.clientX - g.x0, m.clientY - g.y0) > 12) { g.kind = 'scroll'; if (can() && !mouse && aim(m)) point(); }
        }
        const [dx, dy] = [m.clientX - g.x, m.clientY - g.y];
        if (g.kind === 'zoom') {
          const a = area.getBoundingClientRect();
          z.x += dx; z.y += dy;
          zoom(z.s * (d / g.d), m.clientX - a.left, m.clientY - a.top);
        } else if (g.kind === 'scroll' && can()) scroll(dx, dy);
        Object.assign(g, { x: m.clientX, y: m.clientY, d });
        return;
      }
      const t = e.touches[0];
      const [dx, dy] = [t.clientX - g.x, t.clientY - g.y];
      if (!g.moved) {
        if (Math.hypot(t.clientX - g.x0, t.clientY - g.y0) < 9) return;
        g.moved = true;
        clearTimeout(g.hold);
        if (can() && g.held) { point(); button(0, 1); g.drag = true; }
        else if (can() && !mouse && z.s === 1 && aim({ clientX: g.x0, clientY: g.y0 })) point();
        wheelX = wheelY = 0;
      }
      g.x = t.clientX; g.y = t.clientY;
      if (mouse) { if (can()) push(dx, dy); }
      else if (g.drag) { aim(t); move(); }
      else if (z.s > 1) { z.x += dx; z.y += dy; place(); }
      else if (can()) scroll(dx, dy);
    }, { passive: false });

    function up(e) {
      if (!g || e.touches.length > 0 && g.n === 1) return;
      if (e.touches.length) return; // the second finger is still down
      const was = g;
      g = null;
      clearTimeout(was.hold);
      if (was.drag) { point(); button(0, 0); return; }
      if (!can() || e.type === 'touchcancel') return;
      if (was.n === 2) {
        if (!was.kind && !was.late && Date.now() - was.t < 400 && (mouse || aim({ clientX: was.first.x0, clientY: was.first.y0 }))) click(2);
        return;
      }
      if (was.moved) return;
      if (was.held) { click(2); setRight(false); return; }
      // Windows takes two clicks for a double click only at the same place
      const again = Date.now() - tapped.t < 400 && Math.hypot(was.x0 - tapped.x, was.y0 - tapped.y) < 28;
      if (!mouse) { if (again) Object.assign(at, tapped.at); else if (!aim({ clientX: was.x0, clientY: was.y0 })) return; }
      tapped = { t: Date.now(), x: was.x0, y: was.y0, at: { ...at } };
      click(nextRight ? 2 : 0);
      setRight(false);
    }
    area.addEventListener('touchend', up);
    area.addEventListener('touchcancel', up);

    // ---- keys and text ----
    const held = new Set(); // Ctrl and the like, for the next key
    const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
    const tap = (...codes) => { for (const c of codes) send({ k: 'k', c, d: 1 }); for (const c of codes.reverse()) send({ k: 'k', c, d: 0 }); };
    function key(...codes) {
      if (!can()) return;
      tap(...held, ...codes);
      held.clear();
      for (const b of row.children) b.removeAttribute('aria-pressed');
    }
    const KEYS = [['نسخ', 'ControlLeft', 'KeyC'], ['لصق', 'ControlLeft', 'KeyV'], ['قص', 'ControlLeft', 'KeyX'], ['تراجع', 'ControlLeft', 'KeyZ'], ['تحديد الكل', 'ControlLeft', 'KeyA'],
      ['⌫', 'Backspace'], ['↵', 'Enter'], ['Esc', 'Escape'], ['Tab', 'Tab'], ['Ctrl', null, 'ControlLeft'], ['Alt', null, 'AltLeft'], ['Shift', null, 'ShiftLeft'], ['Win', 'MetaLeft'],
      ['←', 'ArrowLeft'], ['↑', 'ArrowUp'], ['↓', 'ArrowDown'], ['→', 'ArrowRight'], ['Del', 'Delete'], ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp'], ['PgDn', 'PageDown'],
      ...Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, `F${i + 1}`])];
    const REPEAT = new Set(['Backspace', 'Delete', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight']);
    for (const [name, ...codes] of KEYS) {
      const b = make('button', '', name);
      // Pressing a key must not close the phone's own keyboard
      b.addEventListener('mousedown', (e) => e.preventDefault());
      if (codes[0] === null) b.addEventListener('click', () => { const on = !held.delete(codes[1]); if (on) held.add(codes[1]); b.setAttribute('aria-pressed', on); });
      else b.addEventListener('click', () => key(...codes));
      if (REPEAT.has(codes[0])) {
        let timer;
        b.addEventListener('pointerdown', () => { clearInterval(timer); timer = setTimeout(() => { timer = setInterval(() => key(...codes), 70); }, 450); });
        for (const t of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(t, () => { clearTimeout(timer); clearInterval(timer); });
      }
      row.append(b);
    }

    // A program there that takes text gets each letter as it is typed. An older
    // one gets the whole line, by way of its clipboard.
    let live = false;
    let sent = '';
    function setLive(on) { live = on; go.textContent = on ? '↵' : 'إرسال'; go.setAttribute('aria-label', on ? 'إدخال' : 'إرسال النص'); text.placeholder = on ? 'اكتب هنا، ويظهر على الجهاز الآخر' : 'اكتب هنا ثم اضغط إرسال'; }
    setLive(false);
    const letters = (s) => Array.from(s);
    function type(s) { const l = letters(s); for (let i = 0; i < l.length; i += 100) send({ k: 't', t: l.slice(i, i + 100).join('') }); }
    text.addEventListener('input', () => {
      if (!can()) return;
      const [was, now] = [letters(sent), letters(text.value)];
      if (held.size && now.length > was.length) { // Ctrl and a letter
        const c = now.at(-1);
        text.value = sent;
        if (/^[a-z]$/i.test(c)) key(`Key${c.toUpperCase()}`);
        else if (/^\d$/.test(c)) key(`Digit${c}`);
        return;
      }
      if (live) {
        let same = 0;
        while (same < was.length && same < now.length && was[same] === now[same]) same++;
        for (let i = same; i < was.length; i++) tap('Backspace');
        type(now.slice(same).join(''));
      }
      sent = text.value;
    });
    let pasting = Promise.resolve();
    line.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!can()) return;
      const t = text.value;
      if (live || !t) key('Enter');
      else if (!perms.clipboard) { togglePanel(true); peer.say('الكتابة من الجوال تحتاج إلى إذن «النسخ واللصق» على الجهاز الآخر، أو إلى نسخة أحدث من البرنامج عليه.', 'sys'); return; }
      else pasting = pasting.then(async () => { send({ k: 'clip', t }); await wait(350); if (can()) tap('ControlLeft', 'KeyV'); await wait(150); });
      text.value = sent = '';
    });
    function openKeys(on) {
      box.hidden = !on;
      typing.setAttribute('aria-pressed', on);
      if (on) text.focus(); else { text.blur(); held.clear(); for (const b of row.children) b.removeAttribute('aria-pressed'); }
      place();
    }
    typing.addEventListener('click', () => openKeys(box.hidden));

    // ---- the session ----
    window.addEventListener('peer', () => {
      peer.addEventListener('ctl', ({ detail: m }) => {
        if (m.k !== 'info') return;
        setLive(m.text === true);
        for (const b of [typing, touch, right]) b.disabled = !perms.control;
        if (!perms.control) openKeys(false);
      });
      peer.addEventListener('open', () => {
        dock.hidden = info.mode !== 'control';
        let seen = false;
        try { seen = !!localStorage.getItem('tips'); localStorage.setItem('tips', '1'); } catch { /* no storage */ }
        tips.hidden = seen || info.mode !== 'control';
        place();
      });
    });
    dock.hidden = true;
    for (const t of ['resize', 'loadedmetadata']) video.addEventListener(t, place);
    new ResizeObserver(place).observe(area);
    // When the end cover shows, nothing of this belongs on the screen
    new MutationObserver(() => { if (!$('over').hidden) { dock.hidden = true; openKeys(false); tips.hidden = true; if (full) setFull(false); } }).observe($('over'), { attributes: true, attributeFilter: ['hidden'] });

    // Full screen here means without the phone's own bars and without ours
    let full = false;
    function setFull(on) { full = on; root.classList.toggle('full', on); desk.call('session:fullscreen', on); $('full').textContent = on ? 'خروج من ملء الشاشة' : 'ملء الشاشة'; }
    $('full').addEventListener('click', (e) => { e.stopImmediatePropagation(); menu(''); setFull(!full); }, true);

    window.phoneBack = () => {
      if (document.querySelector('dialog[open]')) document.querySelector('dialog[open]').close();
      else if (!$('drop').hidden) $('drop').hidden = true;
      else if (document.querySelector('.pop:not([hidden])')) menu('');
      else if (!tips.hidden) tips.hidden = true;
      else if (full) setFull(false);
      else if (!box.hidden) openKeys(false);
      else if (drawing) draw(false);
      else if (!$('side').hidden && !document.body.classList.contains('talk')) togglePanel(false);
      else return false;
      return true;
    };
  }
})();
