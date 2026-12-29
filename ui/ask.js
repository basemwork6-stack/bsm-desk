'use strict';
const $ = (id) => document.getElementById(id);
const boxes = [...document.querySelectorAll('[data-perm]')];
desk.call('ask:info').then((i) => {
  $('title').textContent = {
    control: 'جهاز آخر يريد رؤية شاشتك والتحكم بها', voice: 'مكالمة صوتية واردة', video: 'مكالمة فيديو واردة', files: 'جهاز آخر يريد نقل الملفات مع جهازك', commands: 'جهاز آخر يريد تنفيذ أوامر على جهازك',
  }[i.mode];
  $('yes').textContent = i.mode === 'voice' || i.mode === 'video' ? 'رد' : 'موافقة';
  if (i.mode !== 'control') for (const e of document.querySelectorAll('.only-control')) e.hidden = true;
  if (i.elevated) $('rights').textContent = 'بصلاحيات المدير الكاملة';
  $('cmdnote').hidden = i.mode !== 'commands';
  if (i.mode === 'files') for (const b of boxes) if (b.dataset.perm === 'files') i.perms.files = true;
  if (i.mode === 'voice' || i.mode === 'commands') document.querySelector('[data-perm=camera]').parentElement.hidden = true;
  $('id').textContent = i.peerId.replace(/(\d{3})(?=\d)/g, '$1 ');
  $('name').textContent = i.name ? `الاسم الذي أرسله: ${i.name}` : '';
  if (desk.phone || i.mode !== 'control' && i.mode !== 'files') document.querySelector('[data-perm=browse]').parentElement.hidden = true;
  if (desk.phone) for (const p of ['sound', 'restart', 'lock', 'tunnel']) document.querySelector(`[data-perm=${p}]`).parentElement.hidden = true;
  for (const b of boxes) b.checked = i.perms[b.dataset.perm];
  let left = i.seconds;
  const tick = () => { $('left').textContent = `(${left--})`; };
  tick();
  setInterval(tick, 1000);
  // A short pause, so a click or key meant for another window can't accept
  setTimeout(() => { $('yes').disabled = false; }, 900);
});
$('yes').addEventListener('click', () => desk.call('ask:answer', Object.fromEntries(boxes.map((b) => [b.dataset.perm, b.checked]))));
$('no').addEventListener('click', () => desk.call('ask:answer', null));
