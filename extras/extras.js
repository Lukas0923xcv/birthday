'use strict';

// Page extras, added to every design by the build when one is switched on in
// the admin console (settings in extras-config.js, window.BDAY_EXTRAS):
//   - countdown: the page stays covered until REVEAL_AT, then reloads
//   - music: a speaker button; starts with the first tap on the page
//   - slideshow: two or more photos become a swipeable row with dots
//   - visit notice: tells the admin console that the page / letter / wish
//     was opened (time and event only; no cookies, nothing stored here)
(() => {
  const X = window.BDAY_EXTRAS || {};
  const de = X.lang !== 'en';
  const T = de
    ? { kicker: 'Für', wait: 'Gleich ist es so weit …', days: 'Tage', day: 'Tag', hours: 'Std', minutes: 'Min', seconds: 'Sek',
        at: 'Am', musicOn: 'Musik abspielen', musicOff: 'Musik anhalten', prev: 'Vorheriges Foto', next: 'Nächstes Foto', photo: 'Foto' }
    : { kicker: 'For', wait: 'Almost time …', days: 'days', day: 'day', hours: 'hrs', minutes: 'min', seconds: 'sec',
        at: 'On', musicOn: 'Play music', musicOff: 'Pause music', prev: 'Previous photo', next: 'Next photo', photo: 'Photo' };
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function svg(paths, viewBox) {
    const s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', viewBox || '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('focusable', 'false');
    for (const [d, cls] of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      if (cls) p.setAttribute('class', cls);
      s.append(p);
    }
    return s;
  }

  function store(key, value) {
    try {
      if (value === undefined) return window.localStorage.getItem(key);
      window.localStorage.setItem(key, value);
    } catch (e) { /* private mode: no memory, no problem */ }
    return null;
  }

  // ---------------------------------------------------------------- visits

  function seen(event) {
    if (!X.notify || X.preview) return;
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    img.src = '__seen.gif?e=' + event + '&r=' + Date.now().toString(36);
  }

  function watchOpened(id, event) {
    const node = document.getElementById(id);
    if (!node || !X.notify) return;
    const obs = new MutationObserver(() => {
      if (!node.hidden) {
        obs.disconnect();
        seen(event);
      }
    });
    obs.observe(node, { attributes: true, attributeFilter: ['hidden'] });
  }

  // ------------------------------------------------------------- countdown

  function countdown() {
    const root = document.documentElement;
    const at = X.reveal ? Date.parse(X.reveal) : NaN;
    if (!(at > Date.now())) {
      root.classList.remove('bday-locked');
      return false;
    }
    root.classList.add('bday-locked');

    const box = el('div', 'bday-lock');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'bday-lock-title');
    const card = el('div', 'bday-lock-card');
    const gift = el('div', 'bday-lock-gift', '🎁');
    gift.setAttribute('aria-hidden', 'true');
    card.append(gift);
    if (X.name) card.append(el('p', 'bday-lock-kicker', `${T.kicker} ${X.name}`));
    const title = el('h1', 'bday-lock-title', (X.revealText || T.wait).replace(/\{name\}/g, X.name || ''));
    title.id = 'bday-lock-title';
    card.append(title);

    const grid = el('div', 'bday-lock-grid');
    grid.setAttribute('role', 'timer');
    grid.setAttribute('aria-live', 'off');
    const units = ['days', 'hours', 'minutes', 'seconds'].map((key) => {
      const unit = el('div', 'bday-lock-unit');
      const num = el('span', 'bday-lock-num', '0');
      const label = el('span', 'bday-lock-lbl', T[key]);
      unit.append(num, label);
      grid.append(unit);
      return { num, label, key };
    });
    card.append(grid);
    let when = '';
    try {
      when = new Date(at).toLocaleString(de ? 'de' : 'en', { dateStyle: 'full', timeStyle: 'short' });
    } catch (e) {
      when = new Date(at).toLocaleString();
    }
    card.append(el('p', 'bday-lock-when', `${T.at} ${when}`));
    box.append(card);
    document.body.append(box);

    let reloading = false;
    const tick = () => {
      const left = at - Date.now();
      if (left <= 0) {
        if (!reloading) {
          reloading = true;
          box.classList.add('done');
          setTimeout(() => window.location.reload(), reduceMotion ? 0 : 700);
        }
        return;
      }
      const s = Math.floor(left / 1000);
      const parts = [Math.floor(s / 86400), Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60];
      units.forEach((u, i) => {
        u.num.textContent = i === 0 ? String(parts[i]) : String(parts[i]).padStart(2, '0');
        if (u.key === 'days') u.label.textContent = parts[0] === 1 ? T.day : T.days;
      });
      setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    tick();
    return true;
  }

  // ----------------------------------------------------------------- music

  function music() {
    if (!X.music) return;
    const audio = new Audio(X.music);
    audio.loop = true;
    audio.preload = 'none';
    audio.volume = 0.6;

    const btn = el('button', 'bday-music');
    btn.type = 'button';
    btn.append(svg([
      ['M9 18.5a2.5 2.5 0 1 1-2.5-2.5c.36 0 .7.08 1 .21V6.5l11-2.5v11.5a2.5 2.5 0 1 1-2.5-2.5c.36 0 .7.08 1 .21V7.4l-8 1.8z'],
    ]));
    const show = (playing) => {
      btn.classList.toggle('on', playing);
      btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
      btn.setAttribute('aria-label', playing ? T.musicOff : T.musicOn);
      btn.title = playing ? T.musicOff : T.musicOn;
    };
    const play = () => {
      const p = audio.play();
      if (p && p.then) p.then(() => show(true), () => show(false));
      else show(!audio.paused);
    };
    show(false);

    // Browsers only allow sound after a tap or key press: start with the
    // first one anywhere on the page (unless it was switched off before).
    const first = (e) => {
      if (btn.contains(e.target)) return;
      stopWaiting();
      play();
    };
    const stopWaiting = () => {
      document.removeEventListener('click', first, true);
      document.removeEventListener('keydown', first, true);
    };

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      // The button decides from now on; a later tap elsewhere must not
      // switch the music back on.
      stopWaiting();
      if (audio.paused) {
        store('bday-music', 'on');
        play();
      } else {
        store('bday-music', 'off');
        audio.pause();
        show(false);
      }
    });

    if (store('bday-music') !== 'off') {
      document.addEventListener('click', first, true);
      document.addEventListener('keydown', first, true);
    }

    let resume = false;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && !audio.paused) {
        resume = true;
        audio.pause();
      } else if (!document.hidden && resume) {
        resume = false;
        play();
      }
    });
    document.body.append(btn);
  }

  // ------------------------------------------------------------- slideshow

  function slideshow(box) {
    const track = box.querySelector('.bday-track');
    const slides = track ? Array.from(track.children) : [];
    if (slides.length < 2) return;

    const nav = el('div', 'bday-nav');
    const arrow = (cls, label, d) => {
      const b = el('button', `bday-arrow ${cls}`);
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.append(svg([[d]]));
      return b;
    };
    const prev = arrow('prev', T.prev, 'M15 5l-7 7 7 7');
    const next = arrow('next', T.next, 'M9 5l7 7-7 7');
    const dots = el('div', 'bday-dots');
    const dotButtons = slides.map((_, i) => {
      const d = el('button', 'bday-dot');
      d.type = 'button';
      d.setAttribute('aria-label', `${T.photo} ${i + 1}`);
      d.addEventListener('click', () => go(i));
      dots.append(d);
      return d;
    });
    nav.append(prev, dots, next);
    box.append(nav);

    let current = 0;
    const width = () => Math.max(1, track.clientWidth);
    function go(i) {
      const n = slides.length;
      const target = ((i % n) + n) % n;
      track.scrollTo({ left: target * width(), behavior: reduceMotion ? 'auto' : 'smooth' });
    }
    function update() {
      if (!track.clientWidth) return;
      current = Math.min(slides.length - 1, Math.max(0, Math.round(track.scrollLeft / width())));
      dotButtons.forEach((d, j) => d.setAttribute('aria-current', j === current ? 'true' : 'false'));
    }
    let frame = 0;
    track.addEventListener('scroll', () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    }, { passive: true });
    window.addEventListener('resize', () => go(current));
    prev.addEventListener('click', () => go(current - 1));
    next.addEventListener('click', () => go(current + 1));
    track.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { go(current + 1); e.preventDefault(); }
      if (e.key === 'ArrowLeft') { go(current - 1); e.preventDefault(); }
    });
    dotButtons[0].setAttribute('aria-current', 'true');

    if (X.autoplay && !reduceMotion) {
      let pausedUntil = 0;
      const pause = () => { pausedUntil = Date.now() + 10000; };
      ['pointerdown', 'wheel', 'focusin', 'keydown'].forEach((t) => box.addEventListener(t, pause, { passive: true }));
      setInterval(() => {
        if (Date.now() < pausedUntil || document.hidden || !track.clientWidth) return;
        const r = track.getBoundingClientRect();
        if (r.bottom < 0 || r.top > window.innerHeight) return;
        go(current + 1);
      }, 5000);
    }
  }

  // ------------------------------------------------------------------ start

  const locked = countdown();
  seen(locked ? 'wait' : 'open');
  if (!locked) {
    music();
    document.querySelectorAll('.bday-photos').forEach(slideshow);
    watchOpened('letter', 'letter');
    watchOpened('wish', 'wish');
  }
})();
