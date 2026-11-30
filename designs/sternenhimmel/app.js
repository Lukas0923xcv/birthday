'use strict';

// Sternenhimmel: tap every wish star (one per candle), then the letter rises.
(() => {
  const NS = 'http://www.w3.org/2000/svg';

  // Page texts in the page's language (texts.js, built from texts.json and the
  // admin's changes). The German defaults below are only a fallback.
  const TX = window.BDAY_TEXTS && typeof window.BDAY_TEXTS === 'object' ? window.BDAY_TEXTS : {};
  const T = (id, fallback, vars) => String(typeof TX[id] === 'string' && TX[id] ? TX[id] : fallback)
    .replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

  const STAR_PATH = 'M12 1.5l2.6 7.2 7.6.3-6 4.7 2.1 7.3L12 16.8 5.7 21l2.1-7.3-6-4.7 7.6-.3z';
  const count = Math.min(15, Math.max(1, Number.parseInt(document.body.dataset.candles, 10) || 5));
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  const sky = document.getElementById('sky');
  const field = document.getElementById('stars');
  const status = document.getElementById('status');
  const letter = document.getElementById('letter');
  const card = document.getElementById('card');
  const again = document.getElementById('again');
  const greeting = document.getElementById('greeting');

  // Greeting by time of day.
  const h = new Date().getHours();
  const night = T('greeting_night', 'Gute Nacht');
  const hello = h < 5 ? night : h < 11 ? T('greeting_morning', 'Guten Morgen') : h < 18 ? T('greeting_day', 'Schönen Tag') : h < 22 ? T('greeting_evening', 'Schönen Abend') : night;
  greeting.textContent = `${hello} ${T('greeting_suffix', '· für dich')}`;

  // The build writes alt="Foto" on the letter's photo: use the page's language.
  const photo = card.querySelector('.photo img');
  if (photo) photo.alt = T('photo_alt', 'Foto');

  // Seeded random, so the sky looks the same on every visit.
  let seed = 20250 + count;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Background stars.
  for (let i = 0; i < 110; i++) {
    const d = document.createElement('span');
    d.className = 'dot';
    d.style.setProperty('--x', `${(rnd() * 100).toFixed(2)}%`);
    d.style.setProperty('--y', `${(rnd() * 100).toFixed(2)}%`);
    d.style.setProperty('--s', `${(rnd() * 2 + 0.8).toFixed(1)}px`);
    d.style.setProperty('--o', (rnd() * 0.6 + 0.3).toFixed(2));
    d.style.setProperty('--d', `${(rnd() * 3 + 2).toFixed(1)}s`);
    d.style.setProperty('--delay', `${(-rnd() * 5).toFixed(1)}s`);
    sky.appendChild(d);
  }

  // Constellation layout: a gentle wave from left to right, two rows when many.
  function positions(n) {
    const pts = [];
    const rows = n > 7 ? 2 : 1;
    let i = 0;
    for (let r = 0; r < rows; r++) {
      const inRow = rows === 1 ? n : (r === 0 ? Math.ceil(n / 2) : Math.floor(n / 2));
      for (let k = 0; k < inRow; k++, i++) {
        const t = inRow === 1 ? 0.5 : k / (inRow - 1);
        const x = 12 + t * 76 + (rows === 2 && r === 1 ? 76 / (inRow * 2) * (inRow > 1 ? 1 : 0) : 0);
        const base = rows === 1 ? 50 : (r === 0 ? 30 : 70);
        const y = base + Math.sin(t * Math.PI * 2 + r) * 12 + (rnd() - 0.5) * 8;
        pts.push({ x: Math.min(90, x + (rnd() - 0.5) * 4), y });
      }
    }
    return pts;
  }

  let stars = [];
  let left = 0;

  function build() {
    field.textContent = '';
    seed = 777 + count;
    const pts = positions(count);

    const lines = document.createElementNS(NS, 'svg');
    lines.setAttribute('class', 'lines');
    lines.setAttribute('viewBox', '0 0 100 100');
    lines.setAttribute('preserveAspectRatio', 'none');
    lines.setAttribute('aria-hidden', 'true');
    for (let i = 1; i < pts.length; i++) {
      const l = document.createElementNS(NS, 'line');
      l.setAttribute('x1', pts[i - 1].x);
      l.setAttribute('y1', pts[i - 1].y);
      l.setAttribute('x2', pts[i].x);
      l.setAttribute('y2', pts[i].y);
      lines.appendChild(l);
    }
    field.appendChild(lines);

    stars = pts.map((p, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'wish-star';
      b.setAttribute('aria-label', T('star_aria', 'Stern {nr} von {n}', { nr: i + 1, n: count }));
      b.style.setProperty('--x', `${p.x}%`);
      b.style.setProperty('--y', `${p.y}%`);
      b.style.setProperty('--size', `${28 + Math.round(rnd() * 14)}px`);
      b.style.setProperty('--delay', `${(-rnd() * 2.6).toFixed(2)}s`);
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('focusable', 'false');
      const path = document.createElementNS(NS, 'path');
      path.setAttribute('d', STAR_PATH);
      svg.appendChild(path);
      b.appendChild(svg);
      b.addEventListener('click', () => wish(b));
      field.appendChild(b);
      return b;
    });
    left = count;
    updateStatus();
  }

  function updateStatus() {
    if (left === count) status.textContent = count === 1 ? T('status_start_one', 'Tippe auf den Stern') : T('status_start', 'Tippe auf jeden Stern');
    else if (left > 1) status.textContent = T('status_left_many', 'Noch {n} Sterne', { n: left });
    else if (left === 1) status.textContent = T('status_left_one', 'Noch ein Stern', { n: left });
    else status.textContent = T('status_done', 'Alle Wünsche sind unterwegs ✨');
  }

  function meteor() {
    if (reduced.matches) return;
    const m = document.createElement('span');
    m.className = 'shooting';
    m.style.setProperty('--x', `${40 + Math.random() * 55}%`);
    m.style.setProperty('--y', `${Math.random() * 35}%`);
    m.style.setProperty('--delay', '0s');
    sky.appendChild(m);
    m.addEventListener('animationend', () => m.remove());
  }

  function wish(b) {
    if (b.classList.contains('gone')) return;
    b.classList.add('gone');
    b.setAttribute('aria-disabled', 'true');
    b.setAttribute('aria-label', T('star_gone_aria', 'Wunsch ist unterwegs'));
    if (navigator.vibrate) navigator.vibrate(12);
    meteor();
    left -= 1;
    updateStatus();
    const next = stars.find((s) => !s.classList.contains('gone'));
    if (next && document.activeElement === b) next.focus({ preventScroll: true });
    if (left === 0) finish();
  }

  function finish() {
    document.body.classList.add('done');
    if (!reduced.matches) for (let i = 0; i < 4; i++) setTimeout(meteor, i * 350);
    setTimeout(() => {
      document.body.classList.add('reading');
      letter.hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => letter.classList.add('open')));
      card.focus({ preventScroll: true });
    }, reduced.matches ? 300 : 1300);
  }

  // P.S. note.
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
      document.body.classList.remove('reading', 'done');
      build();
      stars[0].focus({ preventScroll: true });
    }, reduced.matches ? 0 : 500);
  });

  build();
})();
