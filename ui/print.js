'use strict';
// Shows this window's one document and opens the print dialog for it.
(async () => {
  const type = (await fetch('doc', { method: 'HEAD' })).headers.get('Content-Type') || '';
  const image = type.startsWith('image/');
  const show = document.createElement(image ? 'img' : 'iframe');
  const print = () => { if (image) window.print(); else { show.contentWindow.focus(); show.contentWindow.print(); } };
  const button = document.getElementById('go');
  button.addEventListener('click', print);
  show.addEventListener('load', () => { button.disabled = false; setTimeout(print, 700); });
  show.src = 'doc';
  document.getElementById('paper').append(show);
})();
