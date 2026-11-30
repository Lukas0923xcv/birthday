'use strict';

// Luftballons: one balloon per candle; pop them all, then confetti and the letter.
(() => {
  const NS = 'http://www.w3.org/2000/svg';

  // Page texts in the page's language (texts.js, built from texts.json and the
  // admin's changes). The German defaults below are only a fallback.
  const TX = window.BDAY_TEXTS && typeof window.BDAY_TEXTS === 'object' ? window.BDAY_TEXTS : {};
  const T = (id, fallback, vars) => String(typeof TX[id] === 'string' && TX[id] ? TX[id] : fallback)
    .replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

  const COLORS = ['#f28b82', '#f7b267', '#7fc8a9', '#8ab6f9', '#b69cf0', '#f49ac1', '#f6d365'];
  const count = Math.min(15, Math.max(1, Number.parseInt(document.body.dataset.candles, 10) || 5));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  const bunch = document.getElementById('balloons');
  const status = document.getElementById('status');
  const confetti = document.getElementById('confetti');
  const letter = document.getElementById('letter');
  const card = document.getElementById('card');
  const again = document.getElementById('again');
  const greeting = document.getElementById('greeting');

  const h = new Date().getHours();
  const night = T('greeting_night', 'Gute Nacht');
  const hello = h < 5 ? night : h < 11 ? T('greeting_morning', 'Guten Morgen') : h < 18 ? T('greeting_day', 'Schönen Tag') : h < 22 ? T('greeting_evening', 'Schönen Abend') : night;
  greeting.textContent = `${hello} ${T('greeting_suffix', '· für dich')}`;

  // The build writes alt="Foto" on the letter's photo: use the page's language.
  const photo = card.querySelector('.photo img');
  if (photo) photo.alt = T('photo_alt', 'Foto');

  function el(name, attrs) {
    const e = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  }

  function balloonSvg() {
    const svg = el('svg', { viewBox: '0 0 60 105', 'aria-hidden': 'true', focusable: 'false' });
    svg.appendChild(el('path', { class: 'string', d: 'M30 66 C 24 76, 36 84, 29 94 S 31 102, 30 105' }));
    const body = el('g', { class: 'body' });
    body.appendChild(el('path', { class: 'skin', d: 'M30 2 C 47 2, 58 16, 58 31 C 58 48, 43 60, 31 63 L 29 63 C 17 60, 2 48, 2 31 C 2 16, 13 2, 30 2 Z' }));
    body.appendChild(el('path', { class: 'knot', d: 'M26 67 L 30 61 L 34 67 Z' }));
    body.appendChild(el('ellipse', { class: 'shine', cx: '19', cy: '20', rx: '5', ry: '9', transform: 'rotate(-25 19 20)' }));
    svg.appendChild(body);
    return svg;
  }

  let balloons = [];
  let left = 0;

  function build() {
    bunch.textContent = '';
    const w = count <= 5 ? 82 : count <= 9 ? 70 : 58;
    balloons = Array.from({ length: count }, (_, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'balloon';
      b.setAttribute('aria-label', T('balloon_aria', 'Ballon {nr} von {n}', { nr: i + 1, n: count }));
      const c = COLORS[i % COLORS.length];
      b.style.setProperty('--c', c);
      b.style.setProperty('--w', `${w}px`);
      b.style.setProperty('--lift', `${(i % 3) * 14 - 10}px`);
      b.style.setProperty('--d', `${(3 + (i % 4) * 0.4).toFixed(1)}s`);
      b.style.setProperty('--delay', `${(-(i * 0.7) % 3).toFixed(1)}s`);
      b.appendChild(balloonSvg());
      b.addEventListener('click', () => pop(b, c));
      bunch.appendChild(b);
      return b;
    });
    left = count;
    updateStatus();
  }

  function updateStatus() {
    if (left === count) status.textContent = count === 1 ? T('status_start_one', 'Tippe auf den Ballon') : T('status_start', 'Tippe auf jeden Ballon');
    else if (left > 1) status.textContent = T('status_left_many', 'Noch {n} Ballons', { n: left });
    else if (left === 1) status.textContent = T('status_left_one', 'Noch einer!', { n: left });
    else status.textContent = T('status_done', 'Geschafft! 🎉');
  }

  function burst(b, c) {
    if (reduced.matches) return;
    for (let i = 0; i < 9; i++) {
      const bit = document.createElement('span');
      bit.className = 'bit';
      const a = (i / 9) * Math.PI * 2;
      const r = 34 + Math.random() * 26;
      bit.style.setProperty('--c', c);
      bit.style.setProperty('--dx', `${Math.cos(a) * r}px`);
      bit.style.setProperty('--dy', `${Math.sin(a) * r}px`);
      b.appendChild(bit);
      bit.addEventListener('animationend', () => bit.remove());
    }
  }

  function pop(b, c) {
    if (b.classList.contains('popped')) return;
    b.classList.add('popped');
    b.setAttribute('aria-disabled', 'true');
    b.setAttribute('aria-label', T('balloon_popped_aria', 'Geplatzt'));
    if (navigator.vibrate) navigator.vibrate(18);
    burst(b, c);
    left -= 1;
    updateStatus();
    const next = balloons.find((x) => !x.classList.contains('popped'));
    if (next && document.activeElement === b) next.focus({ preventScroll: true });
    if (left === 0) finish();
  }

  function rain() {
    if (reduced.matches) return;
    confetti.textContent = '';
    for (let i = 0; i < 90; i++) {
      const f = document.createElement('span');
      f.className = 'flake';
      f.style.setProperty('--x', `${Math.random() * 100}%`);
      f.style.setProperty('--s', `${6 + Math.random() * 8}px`);
      f.style.setProperty('--c', COLORS[i % COLORS.length]);
      f.style.setProperty('--d', `${2.2 + Math.random() * 1.8}s`);
      f.style.setProperty('--delay', `${Math.random() * 0.8}s`);
      f.style.setProperty('--drift', `${(Math.random() - 0.5) * 160}px`);
      f.style.setProperty('--r', `${(Math.random() - 0.5) * 900}deg`);
      confetti.appendChild(f);
    }
    setTimeout(() => { confetti.textContent = ''; }, 5000);
  }

  function finish() {
    rain();
    setTimeout(() => {
      document.body.classList.add('reading');
      letter.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => letter.classList.add('open')));
      card.focus({ preventScroll: true });
    }, reduced.matches ? 300 : 900);
  }

  const psTab = document.getElementById('ps-tab');
  const psNote = document.getElementById('ps-note');
  psTab.addEventListener('click', () => {
    const open = psNote.hidden;
    psNote.hidden = !open;
    psTab.setAttribute('aria-expanded', String(open));
  });

  again.addEventListener('click', () => {
    letter.classList.remove('open');
    psNote.hidden = true;
    psTab.setAttribute('aria-expanded', 'false');
    setTimeout(() => {
      letter.hidden = true;
      document.body.classList.remove('reading');
      build();
      balloons[0].focus({ preventScroll: true });
    }, reduced.matches ? 0 : 450);
  });

  build();
})();
