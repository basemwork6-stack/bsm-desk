'use strict';
// The pages on a phone (the Android app). Loaded last on every page; on a
// computer it does nothing.
if (desk.phone) (() => {
  const root = document.documentElement;
  root.classList.add('phone');
  if (document.body.classList.contains('main')) home();
  else if (document.body.classList.contains('view')) viewer();
  else {
    window.phoneBack = () => false; // the app goes to the back; what is open here stays
    if (document.getElementById('ctlrow')) visitor(); else request();
  }

  function home() {
    // Back: first what is open on top, then home, and then out of the app
    window.phoneBack = () => {
      if (!$('mainpop').hidden) { mainMenu(false); return true; }
      if (current !== null) { if (!wins.get(current).frame.contentWindow.phoneBack?.()) tab('home'); return true; }
      if (page !== 'home') { tab('home'); return true; }
      return false;
    };
    $('about').textContent = 'أعطِ هذا الرقم لمن تريد أن يرى شاشة هذا الجوال أو يرسل إليك ملفات. لن يدخل أحد قبل أن توافق.';

    // What this phone needs once, to be seen and touched from another device
    const card = part('section', 'panel phonecard');
    card.append(part('h2', '', 'السماح لجهاز آخر بالدخول'));
    const reach = part('label', 'check');
    const box = part('input');
    box.type = 'checkbox';
    box.id = 'reachable';
    box.addEventListener('change', () => desk.call('main:set', { reachable: box.checked }));
    reach.append(box, part('span', '', 'استقبال الطلبات والتطبيق مغلق أو في الخلفية'));
    const touch = allowRow('touch');
    const saver = part('div', 'allow');
    const more = part('button', '', 'السماح');
    more.addEventListener('click', () => desk.call('phone:open', 'saver'));
    saver.append(part('p', '', 'قد يوقف توفير البطارية استقبال الطلبات والشاشة مطفأة.'), more);
    card.append(reach, touch.row, saver);
    document.querySelector('.two').after(card);
    window.onState = (s) => { box.checked = s.reachable; touch.show(s.system.touch); saver.hidden = !s.system.saver || !s.reachable; };
    if (st) window.onState(st);
  }

  function part(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    if (tag === 'button') e.type = 'button';
    return e;
  }

  // Touching this phone from another device is turned on once, in Android's settings
  function allowRow(id) {
    const row = part('div', 'allow');
    const words = part('p');
    const go = part('button', '', 'تفعيل اللمس');
    go.id = `${id}go`;
    const how = part('div', 'allowhow');
    how.id = `${id}how`;
    how.hidden = true;
    const steps = part('ol');
    steps.append(...['في الصفحة التي ستُفتح اختر «BSM Desk»، وقد تجده داخل «التطبيقات المثبتة» أو «الخدمات التي تم تنزيلها».', 'شغّل المفتاح ثم وافق.', 'إن ظهرت رسالة «إعداد مقيّد» فاضغط «معلومات التطبيق» هنا، ثم النقاط الثلاث أعلى الصفحة، ثم «السماح بالإعدادات المقيّدة»، وأعد المحاولة.'].map((t) => part('li', '', t)));
    const [open, about] = [part('button', 'primary', 'فتح الإعدادات'), part('button', '', 'معلومات التطبيق')];
    open.addEventListener('click', () => desk.call('phone:open', 'touch'));
    about.addEventListener('click', () => desk.call('phone:open', 'app'));
    const both = part('div', 'row');
    both.append(open, about);
    how.append(steps, both);
    go.addEventListener('click', () => { how.hidden = !how.hidden; });
    row.append(words, go, how);
    return { row, show: (on) => { words.textContent = on ? '✓ اللمس مفعّل: يستطيع من توافق عليه أن يتحكم بهذا الجوال.' : 'اللمس غير مفعّل: يرى الجهاز الآخر الشاشة فقط ولا يتحكم بها.'; go.hidden = on; if (on) how.hidden = true; } };
  }

  function request() {
    desk.call('ask:info').then(async (i) => {
      document.querySelector('[data-perm=control]').nextElementSibling.textContent = 'التحكم بالجوال باللمس والكتابة';
      if (i.mode !== 'control') return;
      const { touch } = await desk.call('phone:state');
      const p = part('p', 'notice', `بعد الموافقة يسألك أندرويد عن عرض الشاشة. اختر «الشاشة بأكملها» ثم ابدأ.${touch ? '' : ' واللمس غير مفعّل بعد على هذا الجوال، فسيرى الجهاز الآخر شاشتك فقط إلى أن تفعّله.'}`);
      p.id = 'phonenote';
      document.querySelector('.askperms').before(p);
    });
  }

  function visitor() {
    $('swap').hidden = true;
    const box = part('div', 'phonerows');
    const share = part('div', 'allow');
    const words = part('p');
    const again = part('button', 'primary', 'عرض شاشتي');
    again.id = 'share';
    again.addEventListener('click', () => sharePhone());
    share.append(words, again);
    const touch = allowRow('touch');
    box.append(share, touch.row);
    $('ctlrow').after(box);
    phoneRows = () => {
      box.hidden = mode !== 'control';
      again.hidden = sharing === 'on' || sharing === 'asking';
      words.textContent = { on: '✓ شاشتك معروضة الآن على الجهاز الآخر. يمكنك فتح أي تطبيق، وتستمر الجلسة.', asking: 'اختر «الشاشة بأكملها» في سؤال أندرويد.' }[sharing] || 'شاشتك غير معروضة على الجهاز الآخر.';
      touch.show(!!device?.touch);
      showPerms();
    };
    phoneRows();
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

    // ---- the row below the picture: what to show, each only when wanted ----
    const draw1 = (d) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      svg.setAttribute('viewBox', '0 0 24 24');
      p.setAttribute('d', d);
      svg.append(p);
      return svg;
    };
    const choice = (name, d, label) => { const b = make('button', '', '', label); const t = make('span', '', name); b.append(draw1(d), t); return b; };
    const dock = make('div', 'dock only-control');
    dock.dir = 'rtl';
    const typing = choice('كتابة', 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4M13 20h7', 'لوحة مفاتيح الجوال');
    const board = choice('لوحة الكمبيوتر', 'M2.5 6h19v12h-19zM6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M7 14h10', 'لوحة مفاتيح الكمبيوتر');
    const buttons = choice('أزرار الماوس', 'M12 3a5 5 0 0 1 5 5v8a5 5 0 0 1-10 0V8a5 5 0 0 1 5-5zM12 3v7M7 10h10', 'أزرار الماوس');
    const touch = choice('لمس', 'M9 11V5a1.5 1.5 0 0 1 3 0v5l5 1.5a2 2 0 0 1 1.5 2.3L17.5 20H10l-4-5.500a1.5 1.5 0 0 1 2.3-1.800L9 13.500z', 'تبديل طريقة التحكم بين اللمس والماوس');
    const whole = choice('كاملة', 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', 'إلغاء التكبير وعرض الشاشة كاملة');
    const help = choice('شرح', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.500a2.5 2.5 0 1 1 3.5 2.300c-.7.3-1 .8-1 1.700M12 16.500h.01', 'طريقة الاستخدام');
    const hide = choice('إخفاء', 'm6 9 6 6 6-6', 'إخفاء هذا الشريط');
    dock.append(typing, board, buttons, touch, whole, help, hide);
    // Buttons of the other phone, in place of those that only a computer needs
    const nav = [['رجوع', 'back', 'M17 5 7 12l10 7z', 'رجوع في الجوال الآخر'], ['الرئيسية', 'home', 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'الشاشة الرئيسية للجوال الآخر'], ['التطبيقات', 'recents', 'M6 6h12v12H6z', 'التطبيقات المفتوحة في الجوال الآخر']].map(([name, where, d, label]) => {
      const b = choice(name, d, label);
      b.addEventListener('click', () => { if (can()) send({ k: 'nav', n: where }); });
      b.hidden = true;
      return b;
    });
    dock.prepend(...nav);
    const back = make('button', 'dockback', '', 'إظهار لوحة المفاتيح والأزرار');
    back.append(draw1('M2.5 6h19v12h-19zM6 10h.01M9 10h.01M12 10h.01M15 10h.01M18 10h.01M7 14h10'));
    back.hidden = true;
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
    const mice = make('div', 'mice');
    mice.hidden = true;
    mice.dir = 'ltr';
    const pc = make('div', 'pc');
    pc.hidden = true;
    pc.dir = 'ltr';
    $('screen').parentElement.after(tips, box, pc, mice, dock);
    $('screen').parentElement.append(back);

    // The newest message or file stays in sight when its panel opens or shrinks
    new ResizeObserver(() => { $('log').scrollTop = $('log').scrollHeight; }).observe($('log'));

    // ---- how a finger works ----
    let mouse = false; // the finger moves the pointer, like a touchpad
    try { mouse = localStorage.getItem('touch') === 'mouse'; } catch { /* no storage */ }
    const at = { x: 0.5, y: 0.5 }; // the pointer there
    const point = () => send({ k: 'm', x: +at.x.toFixed(5), y: +at.y.toFixed(5) });
    const button = (b, d) => send({ k: 'b', b, d });
    const click = (b) => { point(); button(b, 1); button(b, 0); };
    const buzz = () => navigator.vibrate?.(25);
    function setMouse(on, keep = true) {
      mouse = on;
      touch.lastChild.textContent = on ? 'مؤشر' : 'لمس';
      tips.replaceChildren(...(toPhone ? [
        'المس الشاشة كأن الجوال الآخر في يدك: لمسة، وضغط مطوّل، وسحب بإصبع واحد.',
        'قرّب أو أبعد إصبعين للتكبير هنا، وحرّكهما معًا لتحريك الصورة المكبّرة.',
        'أزرار الرجوع والرئيسية والتطبيقات في الشريط أسفل الشاشة.',
      ] : on ? [
        'حرّك إصبعك ليتحرك مؤشر الماوس، والمس لمسة للنقر.',
        'إصبعان: لمسة للنقر الأيمن، وتحريك للتمرير، وتقريب أو إبعاد للتكبير.',
        'للسحب: اضغط مطولًا ثم حرّك.',
      ] : [
        'المس المكان الذي تريد النقر عليه، ولمستان للنقر المزدوج.',
        'حرّك إصبعًا للتمرير، وقرّب أو أبعد إصبعين للتكبير. بعد التكبير يحرّك الإصبع الصورة، وإصبعان للتمرير.',
        'اضغط مطولًا للنقر الأيمن، أو اضغط مطولًا ثم حرّك للسحب.',
        'حرّك إصبعك في المنطقة السوداء حول الصورة ليتحرك مؤشر الماوس، والمسها لمسة للنقر في مكانه.',
      ]).map((t) => make('p', '', t)));
      if (keep) try { localStorage.setItem('touch', on ? 'mouse' : 'touch'); } catch { /* no storage */ }
    }
    touch.addEventListener('click', () => setMouse(!mouse));
    help.addEventListener('click', () => { tips.hidden = !tips.hidden; });
    tips.addEventListener('click', () => { tips.hidden = true; });
    whole.addEventListener('click', () => { z.s = 1; place(); });
    setMouse(mouse);

    // ---- mouse buttons: held as long as the finger is on them, so another finger can drag ----
    const pressed = new Set();
    const letGo = (b) => { if (pressed.delete(b) && peer) button(b, 0); };
    let wasMouse = null; // how fingers worked before the buttons were shown
    const still = (b) => b.addEventListener('mousedown', (e) => e.preventDefault()); // must not close the phone's own keyboard
    function repeat(b, run) { // at once, and again and again while held
      let timer;
      still(b);
      b.addEventListener('pointerdown', () => { if (!can()) return; run(); clearInterval(timer); timer = setTimeout(() => { timer = setInterval(() => { if (can()) run(); }, 70); }, 420); });
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(t, () => { clearTimeout(timer); clearInterval(timer); });
    }
    function mouseKey(name, label, b) {
      const k = make('button', '', name, label);
      still(k);
      k.addEventListener('pointerdown', () => { if (!can()) return; pressed.add(b); point(); button(b, 1); k.classList.add('down'); });
      for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) k.addEventListener(t, () => { letGo(b); k.classList.remove('down'); });
      return k;
    }
    const twice = make('button', '', 'نقرتان', 'نقر مزدوج');
    still(twice);
    twice.addEventListener('click', () => { if (can()) { click(0); click(0); } });
    const [wheelUp, wheelDown] = [make('button', 'wheel', '▲', 'تمرير لأعلى'), make('button', 'wheel', '▼', 'تمرير لأسفل')];
    repeat(wheelUp, () => { point(); send({ k: 'w', x: 0, y: -120 }); });
    repeat(wheelDown, () => { point(); send({ k: 'w', x: 0, y: 120 }); });
    mice.append(mouseKey('أيسر', 'الزر الأيسر', 0), twice, wheelUp, mouseKey('وسط', 'الزر الأوسط', 1), wheelDown, mouseKey('أيمن', 'الزر الأيمن', 2));
    function openMice(on) {
      if (on === !mice.hidden) return;
      mice.hidden = !on;
      buttons.setAttribute('aria-pressed', on);
      if (on) { wasMouse = mouse; setMouse(true, false); if (low()) { openKeys(false); openPc(false); } }
      else { for (const b of [...pressed]) letGo(b); if (wasMouse === false) setMouse(false, false); wasMouse = null; }
      place();
    }
    const low = () => window.innerHeight < 480; // on its side there is room for one panel only
    buttons.addEventListener('click', () => openMice(mice.hidden));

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
    const EDGE = 14; // a finger that just misses the picture, as at the taskbar, still means its edge
    function onPicture(t) {
      const p = spot(t);
      if (!p) return false;
      const r = video.getBoundingClientRect();
      const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
      return Math.abs(t.clientX - r.left - r.width / 2) <= video.videoWidth * k / 2 + EDGE
        && Math.abs(t.clientY - r.top - r.height / 2) <= video.videoHeight * k / 2 + EDGE;
    }
    function aim(t) {
      const p = spot(t);
      if (!p) return false;
      at.x = p.x; at.y = p.y;
      return onPicture(t);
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

    // Another finger may be holding a mouse button below the picture
    const on = (e) => [...e.touches].filter((t) => area.contains(t.target) && !back.contains(t.target));

    function land(f) {
      if (f.down || f.closing || !can() || !aim({ clientX: f.x0, clientY: f.y0 })) return;
      f.down = true;
      point();
      button(0, 1);
    }

    area.addEventListener('touchstart', (e) => {
      if (e.target.closest('.palette') || drawing) return;
      e.preventDefault();
      // A touch that closes something open must not also click there
      const closing = !tips.hidden || !!document.querySelector('[data-menu][aria-expanded="true"]');
      menu('');
      const fingers = on(e);
      tips.hidden = true;
      if (fingers.length === 1 && toPhone) { // the finger is there what it is here
        const t = fingers[0];
        const me = g = { direct: true, n: 1, t: Date.now(), x0: t.clientX, y0: t.clientY, closing };
        g.hold = setTimeout(() => { if (g === me) land(me); }, 180); // before that a second finger may come, to zoom
      } else if (fingers.length === 1) {
        const t = fingers[0];
        // The black room around the picture is always a touchpad
        g = { x0: t.clientX, y0: t.clientY, x: t.clientX, y: t.clientY, t: Date.now(), n: 1, pad: mouse || !onPicture(t), closing };
        const me = g;
        g.hold = setTimeout(() => { if (g === me && can() && !pressed.size && (me.pad || aim(t))) { me.held = true; if (!me.pad) point(); buzz(); } }, 450);
      } else if (g && fingers.length === 2) {
        clearTimeout(g.hold);
        if (g.drag || g.down) { button(0, 0); g.drag = g.down = false; }
        const m = mid(fingers);
        g = { n: 2, t: g.t, first: g, d0: apart(fingers), d: apart(fingers), x0: m.clientX, y0: m.clientY, x: m.clientX, y: m.clientY, late: g.moved || g.held, pad: g.pad, closing: g.closing };
      }
    }, { passive: false });

    area.addEventListener('touchmove', (e) => {
      if (!g || drawing) return;
      e.preventDefault();
      const fingers = on(e);
      if (!fingers.length) return;
      if (g.n === 2) {
        if (fingers.length < 2) return;
        const m = mid(fingers);
        const d = apart(fingers);
        if (!g.kind) {
          if (Math.abs(d - g.d0) > 22) g.kind = 'zoom';
          else if (Math.hypot(m.clientX - g.x0, m.clientY - g.y0) > 12) { g.kind = 'scroll'; if (can() && !g.pad && aim(m)) point(); }
        }
        const [dx, dy] = [m.clientX - g.x, m.clientY - g.y];
        if (g.kind === 'zoom') {
          const a = area.getBoundingClientRect();
          z.x += dx; z.y += dy;
          zoom(z.s * (d / g.d), m.clientX - a.left, m.clientY - a.top);
        } else if (g.kind === 'scroll' && toPhone && z.s > 1) { z.x += dx; z.y += dy; place(); }
        else if (g.kind === 'scroll' && can()) scroll(dx, dy);
        Object.assign(g, { x: m.clientX, y: m.clientY, d });
        return;
      }
      const t = fingers[0];
      if (g.direct) {
        if (!g.moved && Math.hypot(t.clientX - g.x0, t.clientY - g.y0) < 9) return;
        if (!g.moved) { g.moved = true; clearTimeout(g.hold); land(g); }
        if (g.down) { aim(t); move(); }
        return;
      }
      const [dx, dy] = [t.clientX - g.x, t.clientY - g.y];
      if (!g.moved) {
        if (Math.hypot(t.clientX - g.x0, t.clientY - g.y0) < 9) return;
        g.moved = true;
        clearTimeout(g.hold);
        if (can() && g.held) { point(); button(0, 1); g.drag = true; }
        else if (can() && !g.pad && z.s === 1 && aim({ clientX: g.x0, clientY: g.y0 })) point();
        wheelX = wheelY = 0;
      }
      g.x = t.clientX; g.y = t.clientY;
      if (g.pad) { if (can()) push(dx, dy); }
      else if (g.drag) { aim(t); move(); }
      else if (z.s > 1) { z.x += dx; z.y += dy; place(); }
      else if (can()) scroll(dx, dy);
    }, { passive: false });

    function up(e) {
      const fingers = on(e);
      if (!g || fingers.length > 0 && g.n === 1) return;
      if (fingers.length) return; // the second finger is still down
      const was = g;
      g = null;
      clearTimeout(was.hold);
      if (was.direct) {
        if (e.type !== 'touchcancel' && !was.moved) land(was);
        if (was.down) { point(); button(0, 0); }
        return;
      }
      if (was.drag) { point(); button(0, 0); return; }
      if (!can() || e.type === 'touchcancel' || pressed.size) return;
      if (was.n === 2) {
        if (!toPhone && !was.kind && !was.late && Date.now() - was.t < 400 && !was.closing && (was.pad || aim({ clientX: was.first.x0, clientY: was.first.y0 }))) click(2);
        return;
      }
      if (was.moved || was.closing) return;
      if (was.held) { click(2); return; }
      // Windows takes two clicks for a double click only at the same place
      const again = Date.now() - tapped.t < 400 && tapped.pad === was.pad && Math.hypot(was.x0 - tapped.x, was.y0 - tapped.y) < 28;
      if (!was.pad) { if (again) Object.assign(at, tapped.at); else if (!aim({ clientX: was.x0, clientY: was.y0 })) return; }
      tapped = { t: Date.now(), pad: was.pad, x: was.x0, y: was.y0, at: { ...at } };
      click(0);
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
      showHeld();
    }
    const showHeld = () => { for (const b of document.querySelectorAll('[data-mod]')) b.setAttribute('aria-pressed', held.has(b.dataset.mod)); };
    const KEYS = [['نسخ', 'ControlLeft', 'KeyC'], ['لصق', 'ControlLeft', 'KeyV'], ['قص', 'ControlLeft', 'KeyX'], ['تراجع', 'ControlLeft', 'KeyZ'], ['تحديد الكل', 'ControlLeft', 'KeyA'],
      ['⌫', 'Backspace'], ['↵', 'Enter'], ['Esc', 'Escape'], ['Tab', 'Tab'], ['Ctrl', null, 'ControlLeft'], ['Alt', null, 'AltLeft'], ['Shift', null, 'ShiftLeft'], ['Win', 'MetaLeft'],
      ['←', 'ArrowLeft'], ['↑', 'ArrowUp'], ['↓', 'ArrowDown'], ['→', 'ArrowRight'], ['Del', 'Delete'], ['Home', 'Home'], ['End', 'End'], ['PgUp', 'PageUp'], ['PgDn', 'PageDown'],
      ...Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, `F${i + 1}`])];
    const latch = (b, code) => { b.dataset.mod = code; b.addEventListener('click', () => { if (!held.delete(code)) held.add(code); showHeld(); }); };
    const REPEAT = new Set(['Backspace', 'Delete', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'ArrowRight']);
    for (const [name, ...codes] of KEYS) {
      const b = make('button', '', name);
      if (codes[0] === null) { still(b); latch(b, codes[1]); }
      else if (REPEAT.has(codes[0])) repeat(b, () => key(...codes));
      else { still(b); b.addEventListener('click', () => key(...codes)); }
      row.append(b);
    }

    // ---- the keyboard of a computer ----
    // The letters are places on the keyboard: the language chosen there decides what they write
    const AR = 'ضصثقفغعهخحجدشسيبلاتنمكطئءؤرلاىةوزظذ';
    const L = (codes, from) => { let i = from; return codes.map(([name, code]) => { const two = code === 'KeyB'; const a = AR.slice(i, i + (two ? 2 : 1)); i += two ? 2 : 1; return [name, code, a]; }); };
    const letterKeys = (t) => [...t].map((c) => [c, `Key${c}`]);
    const ESCAPE = ['Esc', 'Escape'];
    const PAGES = [[
      [...'1234567890'].map((d) => [d, `Digit${d}`]).concat([['-', 'Minus'], ['=', 'Equal']]),
      L([...letterKeys('QWERTYUIOP'), ['[', 'BracketLeft'], [']', 'BracketRight']], 0),
      [...L([...letterKeys('ASDFGHJKL'), [';', 'Semicolon'], ["'", 'Quote']], 12), ['⌫', 'Backspace']],
      [['⇧', 'ShiftLeft', '', 1.3], ...L([...letterKeys('ZXCVBNM'), [',', 'Comma'], ['.', 'Period'], ['/', 'Slash'], ['`', 'Backquote']], 23)],
      [['F1…', 'page', '', 1.3], ['Ctrl', 'ControlLeft', '', 1.3], ['Win', 'MetaLeft', '', 1.2], ['Alt', 'AltLeft', '', 1.2], ['مسافة', 'Space', '', 3], ['ع/En', 'language', '', 1.4], ['↵', 'Enter', '', 1.6]],
    ], [
      [ESCAPE, ...[1, 2, 3, 4, 5, 6].map((n) => [`F${n}`, `F${n}`])],
      [['Tab', 'Tab'], ...[7, 8, 9, 10, 11, 12].map((n) => [`F${n}`, `F${n}`])],
      [['Caps', 'CapsLock'], ['Ins', 'Insert'], ['Home', 'Home'], ['PgUp', 'PageUp'], ['PrtSc', 'PrintScreen'], ['Menu', 'ContextMenu'], ['⌫', 'Backspace']],
      [['⇧', 'ShiftLeft'], ['Del', 'Delete'], ['End', 'End'], ['PgDn', 'PageDown'], ['\\', 'Backslash'], ['↑', 'ArrowUp'], ['↵', 'Enter']],
      [['ABC', 'page'], ['Ctrl', 'ControlLeft'], ['Win', 'MetaLeft'], ['Alt', 'AltLeft'], ['←', 'ArrowLeft'], ['↓', 'ArrowDown'], ['→', 'ArrowRight']],
    ]];
    const NAMES = { page: 'تبديل بين الأحرف ومفاتيح الوظائف', language: 'تبديل اللغة على الكمبيوتر', Backspace: 'مسح', Enter: 'إدخال', ArrowUp: 'أعلى', ArrowDown: 'أسفل', ArrowLeft: 'يسار', ArrowRight: 'يمين', ShiftLeft: 'Shift' };
    for (const rows of PAGES) {
      const sheet = make('div', 'sheet');
      sheet.hidden = pc.children.length > 0;
      for (const keys of rows) {
        const r = make('div', 'pcrow');
        for (const [name, code, arabic, wide] of keys) {
          const b = make('button', '', name, NAMES[code]);
          b.dataset.key = code;
          if (arabic) b.append(make('small', '', arabic));
          if (wide) b.style.flexGrow = wide;
          if (code === 'page') { still(b); b.addEventListener('click', () => { for (const x of pc.children) x.hidden = !x.hidden; }); }
          else if (code === 'language') { still(b); b.addEventListener('click', () => { if (can()) tap('AltLeft', 'ShiftLeft'); }); }
          else if (code === 'MetaLeft') { // alone it opens Start; held with another key it is a shortcut
            still(b);
            b.dataset.mod = code;
            b.addEventListener('pointerdown', () => { held.add(code); showHeld(); });
            for (const t of ['pointerup', 'pointercancel']) b.addEventListener(t, () => { if (held.delete(code) && t === 'pointerup' && can()) key(code); showHeld(); });
          } else if (/^(Control|Alt|Shift)Left$/.test(code)) { still(b); latch(b, code); }
          else repeat(b, () => key(code));
          r.append(b);
        }
        sheet.append(r);
      }
      pc.append(sheet);
    }
    function openPc(on) {
      if (on === !pc.hidden) return;
      if (on) { openKeys(false); if (low()) openMice(false); }
      pc.hidden = !on;
      board.setAttribute('aria-pressed', on);
      root.classList.toggle('panel-open', on);
      held.clear();
      showHeld();
      place();
    }
    board.addEventListener('click', () => openPc(pc.hidden));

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
      if (on) { openPc(false); if (low()) openMice(false); }
      box.hidden = !on;
      typing.setAttribute('aria-pressed', on);
      if (on) { text.focus(); desk.call('phone:keyboard'); } else { text.blur(); held.clear(); showHeld(); }
      place();
    }
    // Away with everything, and back with one small button on the picture
    const closePanels = () => { openKeys(false); openPc(false); openMice(false); };
    function showDock(on) { if (!on) closePanels(); dock.hidden = !on; back.hidden = on; place(); }
    hide.addEventListener('click', () => { tips.hidden = true; showDock(false); });
    back.addEventListener('click', () => showDock(true));
    text.addEventListener('click', () => desk.call('phone:keyboard')); // closed with the phone's own button
    typing.addEventListener('click', () => openKeys(box.hidden));

    // ---- the session ----
    window.addEventListener('peer', () => {
      peer.addEventListener('ctl', ({ detail: m }) => {
        if (m.k !== 'info') return;
        setLive(m.text === true);
        for (const b of [typing, board, buttons, touch, ...nav]) b.disabled = !perms.control;
        for (const b of nav) b.hidden = !toPhone;
        for (const b of [board, buttons, touch]) b.hidden = toPhone;
        if (toPhone) setMouse(false, false);
        if (!perms.control) closePanels();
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
    new MutationObserver(() => { if (!$('over').hidden) { dock.hidden = back.hidden = true; closePanels(); tips.hidden = true; if (full) setFull(false); } }).observe($('over'), { attributes: true, attributeFilter: ['hidden'] });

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
      else if (!$('files2').hidden) browse(false);
      else if (!pc.hidden) openPc(false);
      else if (!mice.hidden) openMice(false);
      else if (drawing) draw(false);
      else if (!$('side').hidden && !document.body.classList.contains('talk')) togglePanel(false);
      else return false;
      return true;
    };
  }
})();
