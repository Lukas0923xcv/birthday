/* Birthday cake: tap or swipe across the flames to blow them out. No dependencies, CSP-safe
   (no inline styles: only classes, SVG attributes and CSS custom properties
   set through the CSSOM). */
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  // Page texts in the page's language (texts.js, built from texts.json and the
  // admin's changes). The German defaults below are only a fallback.
  const TX = window.BDAY_TEXTS && typeof window.BDAY_TEXTS === 'object' ? window.BDAY_TEXTS : {};
  const T = (id, fallback, vars) => String(typeof TX[id] === 'string' && TX[id] ? TX[id] : fallback)
    .replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));

  const MIN_CANDLES = 1;
  const MAX_CANDLES = 15;

  // Candle count comes from <body data-candles="…"> (filled in by the install script).
  const CANDLES = Math.min(
    MAX_CANDLES,
    Math.max(MIN_CANDLES, Number.parseInt(document.body.dataset.candles, 10) || 5)
  );

  // Cake style and colours come from <html data-cake/data-palette> (see cake.js).
  const CAKE = window.BdayCake;
  const ROOT = document.documentElement;
  const CAKE_STYLE = ROOT.dataset.cake;
  const PALETTE = ROOT.dataset.palette;
  const OWN_COLORS = ROOT.dataset.colors || '';
  // A cake painted in the admin's editor (custom.js), if one is live.
  const CUSTOM = window.BDAY_CUSTOM && typeof window.BDAY_CUSTOM === 'object' ? window.BDAY_CUSTOM : null;
  const HIDE = CUSTOM ? new Set(Array.isArray(CUSTOM.hide) ? CUSTOM.hide : []) : CAKE.parseHide(ROOT.dataset.hide);
  const CONFETTI_COLORS = CUSTOM ? CAKE.palette(CUSTOM.palette, CUSTOM.page).confetti : CAKE.palette(PALETTE, OWN_COLORS).confetti;
  const CONFETTI_MS = 3000;
  const CONFETTI_AFTER_LAST_MS = 350; // pause after the last flame, then confetti starts
  const ENVELOPE_AFTER_CONFETTI_MS = 600; // envelope arrives this long after the confetti starts

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => motionQuery.matches;

  const cakeEl = document.getElementById('cake');
  const stageEl = document.querySelector('.stage');
  const statusEl = document.getElementById('status');
  const againBtn = document.getElementById('again');
  const canvas = document.getElementById('confetti');
  const envScreen = document.getElementById('envelope-screen');
  const envButton = document.getElementById('envelope');
  const letterEl = document.getElementById('letter');
  const letterPaper = document.getElementById('letter-paper');
  const greetingEl = document.getElementById('greeting');
  const psTab = document.getElementById('ps-tab');
  const psNote = document.getElementById('ps-note');
  const wishOpenBtn = document.getElementById('wish-open');
  const wishEl = document.getElementById('wish');
  const wishInput = document.getElementById('wish-input');
  const wishCandle = document.getElementById('wish-candle');
  const wishEcho = document.getElementById('wish-echo');
  const wishDone = document.getElementById('wish-done');
  const wishBack = document.getElementById('wish-back');

  let candles = [];
  let litCount = 0;
  let timers = [];
  let confettiFrame = 0;
  let svgRoot = null;
  let reach = 26;
  let tapRadius = 30;
  let swipeRadius = 20;
  let hitTop = 46;
  let hitBottom = 200;
  let swipe = null;
  let lastBuzz = 0;

  // ---------------------------------------------------------------- helpers

  function el(name, attrs, parent) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }

  const f1 = (n) => Number(n.toFixed(1));

  // Screen-reader name of the lit candle with index i.
  const candleLabel = (i) => T('candle_aria', 'Kerze {nr} von {n} auspusten', { nr: i + 1, n: CANDLES });

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  // ---------------------------------------------------------------- drawing

  function buildCake() {
    const { svg, candles: drawn, top: TOP } = CAKE.draw({ style: CAKE_STYLE, palette: PALETTE, candles: CANDLES, colors: OWN_COLORS, hide: HIDE, custom: CUSTOM });
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', CANDLES === 1
      ? T('cake_aria_one', 'Geburtstagstorte mit 1 Kerze', { n: CANDLES })
      : T('cake_aria_many', 'Geburtstagstorte mit {n} Kerzen', { n: CANDLES }));
    const layout = drawn;

    // Invisible tap targets, one column per candle (x positions are unique).
    // They carry focus, keyboard and screen-reader access. Touch and mouse
    // input is handled on the whole cake instead (see blowAt), so one tap can
    // reach two candles and a swipe can blow out a whole row.
    const spacing = CANDLES > 1 ? layout[1].x - layout[0].x : 60;
    const hitW = Math.min(spacing, 44);
    const edge = CANDLES > 1 ? 14 : 0;
    reach = Math.max(spacing * 1.6, 24);
    // A tap right on a candle takes only that one (its neighbours are one
    // spacing away); a tap between two takes both.
    tapRadius = CANDLES > 1 ? spacing * 0.8 : 30;
    swipeRadius = CANDLES > 1 ? spacing * 0.55 : 30;
    const gHits = el('g', {}, svg);
    hitTop = 46;
    hitBottom = TOP.y + 24;

    candles = drawn.map((d, i) => {
      const hit = el('g', {
        class: 'hit',
        role: 'button',
        tabindex: '0',
        'aria-label': candleLabel(i)
      }, gHits);
      const left = i === 0 ? edge : 0;
      const right = i === CANDLES - 1 ? edge : 0;
      el('rect', {
        class: 'hit-area',
        x: f1(d.x - hitW / 2 + 0.5 - left),
        y: hitTop,
        width: f1(hitW - 1 + left + right),
        height: f1(hitBottom - hitTop),
        rx: 6
      }, hit);

      const candle = { ...d, hit, lit: true };
      // Pointer input is handled by the cake. A click without a pointer
      // (detail 0) comes from a screen reader or similar: one candle each.
      hit.addEventListener('click', (ev) => {
        if (ev.detail !== 0) return;
        const target = nearestLit(candle);
        if (target) blowOut(target);
      });
      hit.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
          ev.preventDefault();
          // Focus moves on to the next candle; a held key must not blow that one out too.
          if (ev.repeat) return;
          blowOut(candle, true);
        }
      });
      return candle;
    });

    svg.addEventListener('pointerdown', onPointerDown);
    svg.addEventListener('pointermove', onPointerMove);
    svg.addEventListener('pointerup', onPointerUp);
    svg.addEventListener('pointercancel', cancelSwipe);

    cakeEl.replaceChildren(svg);
    svgRoot = svg;
  }

  // A tap on a candle that is already out blows out the closest lit one
  // nearby, so narrow candles stay easy to hit with a finger.
  function nearestLit(c) {
    if (c.lit) return c;
    let best = null;
    for (const k of candles) {
      if (!k.lit) continue;
      const d = Math.abs(k.x - c.x);
      if (d <= reach && (!best || d < Math.abs(best.x - c.x))) best = k;
    }
    return best;
  }

  // Pointer position in the cake's SVG coordinates.
  function toSvg(ev) {
    const m = svgRoot && svgRoot.getScreenCTM();
    if (!m) return null;
    const pt = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse());
    return { x: pt.x, y: pt.y };
  }

  const inBand = (p) => p.y >= hitTop - 10 && p.y <= hitBottom;

  // Blow out every lit candle within radius r of x (sorted from the tap
  // outwards, so the smoke starts where the finger is).
  function blowRange(from, to, r) {
    const lo = Math.min(from, to) - r;
    const hi = Math.max(from, to) + r;
    const hits = candles.filter((k) => k.lit && k.x >= lo && k.x <= hi)
      .sort((a, b) => Math.abs(a.x - to) - Math.abs(b.x - to));
    hits.forEach((k, i) => blowOut(k, false, i * 70));
    return hits.length;
  }

  // A gesture is a tap until the pointer travels a few units; from then on it
  // is a swipe. The tap acts when the finger lifts, so a scroll that starts
  // on the cake (the browser cancels the pointer) blows nothing out.
  function onPointerDown(ev) {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    const p = toSvg(ev);
    if (!p || !inBand(p) || litCount === 0) return;
    swipe = { id: ev.pointerId, x0: p.x, y0: p.y, x: p.x, moving: false, blown: 0 };
    try { svgRoot.setPointerCapture(ev.pointerId); } catch (_) { /* ignore */ }
  }

  // Dragging across the cake blows out every candle the pointer passes,
  // including the ones between two pointer events on a fast swipe.
  function onPointerMove(ev) {
    if (!swipe || ev.pointerId !== swipe.id) return;
    const p = toSvg(ev);
    if (!p) return;
    if (!swipe.moving) {
      if (Math.hypot(p.x - swipe.x0, p.y - swipe.y0) < 6) return;
      swipe.moving = true;
    }
    if (inBand(p)) swipe.blown += blowRange(swipe.x, p.x, swipeRadius);
    swipe.x = p.x;
  }

  function onPointerUp(ev) {
    if (!swipe || ev.pointerId !== swipe.id) return;
    const s = swipe;
    swipe = null;
    if (s.blown > 0 || litCount === 0) return;
    const x = s.moving ? s.x : s.x0;
    if (blowRange(x, x, tapRadius) === 0) {
      // Nothing in reach: take the closest lit candle nearby, so a tap on a
      // candle that is already out still does something.
      const target = nearestLit({ x, lit: false });
      if (target) blowOut(target);
    }
  }

  function cancelSwipe(ev) {
    if (swipe && ev.pointerId === swipe.id) swipe = null;
  }

  // ---------------------------------------------------------------- behaviour

  // True when the last activation came from the keyboard (only then do we
  // move focus programmatically, so taps never leave focus rings behind).
  let keyboardMode = false;
  // Typing a wish on the phone's on-screen keyboard is not keyboard navigation.
  document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    keyboardMode = true;
  }, true);
  document.addEventListener('pointerdown', () => { keyboardMode = false; }, true);

  function randomizeFlicker(c) {
    c.g.style.setProperty('--delay', `${rand(-1.5, 0).toFixed(2)}s`);
    c.g.style.setProperty('--dur', `${rand(0.9, 1.6).toFixed(2)}s`);
  }

  function updateStatus() {
    if (litCount === 0) {
      statusEl.textContent = T('status_done', 'Alle Kerzen sind aus');
    } else if (litCount === candles.length) {
      statusEl.textContent = T('status_start', 'Tippe auf jede Flamme');
    } else {
      statusEl.textContent = litCount === 1
        ? T('status_left_one', 'Noch 1 Kerze', { n: litCount })
        : T('status_left_many', 'Noch {n} Kerzen', { n: litCount });
    }
  }

  function vibrate() {
    // Several candles at once: one buzz, not a rattle.
    const now = Date.now();
    if (now - lastBuzz < 150) return;
    lastBuzz = now;
    try {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(25);
    } catch (_) { /* ignore */ }
  }

  function smoke(c, delay) {
    if (reducedMotion() || !svgRoot) return;
    const g = el('g', { class: 'smoke' }, svgRoot);
    if (delay) g.style.setProperty('--smoke-delay', `${delay}ms`);
    for (let i = 0; i < 3; i++) {
      const puff = el('circle', { class: 'smoke-puff', cx: f1(c.x), cy: f1(c.wickTop - 2), r: 2.5 + i }, g);
      puff.style.setProperty('--delay', `${i * 0.12}s`);
      puff.style.setProperty('--dx', `${rand(-8, 8).toFixed(1)}px`);
    }
    later(() => g.remove(), 1600 + (delay || 0));
  }

  function later(fn, ms) {
    const id = window.setTimeout(fn, ms);
    timers.push(id);
    return id;
  }

  function clearTimers() {
    timers.forEach((id) => window.clearTimeout(id));
    timers = [];
    if (confettiFrame) window.cancelAnimationFrame(confettiFrame);
    confettiFrame = 0;
  }

  function blowOut(c, fromKeyboard, delay) {
    if (!c.lit) return;
    c.lit = false;
    litCount--;
    c.g.style.setProperty('--out-delay', `${delay || 0}ms`);
    c.g.classList.add('out');
    c.hit.setAttribute('aria-disabled', 'true');
    c.hit.setAttribute('tabindex', '-1');
    c.hit.setAttribute('aria-label', T('candle_out_aria', 'Kerze {nr} ist aus', { nr: candles.indexOf(c) + 1, n: CANDLES }));
    smoke(c, delay);
    vibrate();
    updateStatus();

    if (litCount > 0) {
      if (fromKeyboard || document.activeElement === c.hit) {
        const idx = candles.indexOf(c);
        const next = candles.slice(idx + 1).find((k) => k.lit) || candles.find((k) => k.lit);
        if (next) next.hit.focus();
      }
      return;
    }
    if (document.activeElement === c.hit) c.hit.blur();
    later(celebrate, CONFETTI_AFTER_LAST_MS);
  }

  function celebrate() {
    if (reducedMotion()) {
      showEnvelope();
      return;
    }
    runConfetti(() => {});
    later(showEnvelope, ENVELOPE_AFTER_CONFETTI_MS);
  }

  // ---------------------------------------------------------------- greeting

  function greeting() {
    const h = new Date().getHours();
    const g = h >= 5 && h < 11 ? T('greeting_morning', 'Guten Morgen')
      : h >= 11 && h < 17 ? T('greeting_day', 'Schönen Tag')
        : T('greeting_evening', 'Schönen Abend');
    greetingEl.textContent = `${g} ${T('greeting_suffix', '· für dich')}`;
  }

  // ---------------------------------------------------------------- P.S.

  function togglePs(open) {
    const show = open === undefined ? psNote.hidden : open;
    psNote.hidden = !show;
    psTab.setAttribute('aria-expanded', String(show));
  }

  // ---------------------------------------------------------------- wish candle

  let wishTimer = 0;

  function openWish() {
    window.clearTimeout(wishTimer);
    wishEl.classList.remove('blown');
    wishCandle.classList.remove('out');
    wishCandle.disabled = false;
    wishInput.value = '';
    wishInput.disabled = false;
    wishEcho.textContent = '';
    wishEcho.classList.remove('rise');
    wishDone.hidden = true;
    wishEl.hidden = false;
    // The letter stays underneath: keep Tab and screen readers out of it.
    letterEl.inert = true;
    if (keyboardMode) wishInput.focus({ preventScroll: true });
  }

  function blowWish() {
    if (wishCandle.classList.contains('out')) return;
    wishCandle.classList.add('out');
    wishCandle.disabled = true;
    vibrate();
    const text = wishInput.value.trim();
    wishInput.blur();
    wishInput.disabled = true;
    wishEl.classList.add('blown');
    if (text && !reducedMotion()) {
      wishEcho.textContent = text;
      const r = wishInput.getBoundingClientRect();
      const box = wishEl.querySelector('.wish-inner').getBoundingClientRect();
      wishEcho.style.setProperty('top', `${r.top - box.top}px`);
      void wishEcho.offsetWidth;
      wishEcho.classList.add('rise');
    }
    wishTimer = later(() => {
      wishDone.hidden = false;
      if (keyboardMode) wishBack.focus({ preventScroll: true });
    }, reducedMotion() ? 0 : 1300);
  }

  function closeWish() {
    if (wishEl.hidden) return;
    window.clearTimeout(wishTimer);
    wishEl.hidden = true;
    letterEl.inert = false;
    wishInput.value = '';
    wishEcho.textContent = '';
    if (keyboardMode) wishOpenBtn.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- envelope → letter

  function showEnvelope() {
    envScreen.classList.remove('open', 'leaving', 'show');
    envScreen.hidden = false;
    envButton.inert = false;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        envScreen.classList.add('show');
        if (keyboardMode) envButton.focus({ preventScroll: true });
      });
    });
  }

  function openEnvelope() {
    if (envScreen.classList.contains('open')) return;
    envScreen.classList.add('open');
    envButton.inert = true;
    const quick = reducedMotion();
    later(() => {
      showLetter();
      envScreen.classList.add('leaving');
      later(() => { envScreen.hidden = true; }, quick ? 0 : 500);
    }, quick ? 0 : 1250);
  }

  function showLetter() {
    stageEl.inert = true;
    letterEl.hidden = false;
    letterEl.scrollTop = 0;
    letterEl.classList.remove('open');
    fitLetter();
    void letterEl.offsetWidth; // restart the opening animation
    letterEl.classList.add('open');
    letterPaper.focus({ preventScroll: true });
  }

  // Scales the letter (CSS zoom via --fit) so all of it is on screen, but never
  // below MIN_FIT so it stays readable. Returns false if it still has to scroll.
  const MIN_FIT = 0.7;
  function fitLetter() {
    const room = () => {
      const cs = getComputedStyle(letterEl);
      return letterEl.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    };
    const fits = (z) => {
      letterPaper.style.setProperty('--fit', String(z));
      return letterPaper.getBoundingClientRect().height <= room();
    };
    letterPaper.style.removeProperty('--fit');
    letterEl.classList.remove('fit');
    if (letterPaper.getBoundingClientRect().height <= room()) return true;
    letterEl.classList.add('fit');
    if (fits(1)) return true;
    if (!fits(MIN_FIT)) return false;
    let lo = MIN_FIT, hi = 1;
    for (let i = 0; i < 7; i++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid; else hi = mid;
    }
    fits(Math.floor(lo * 1000) / 1000);
    return true;
  }

  // Refit when the phone is turned (width changes), not when the address bar moves.
  let fitWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === fitWidth) return;
    fitWidth = window.innerWidth;
    if (!letterEl.hidden) fitLetter();
  });

  function hideOverlays() {
    wishEl.hidden = true;
    letterEl.inert = false;
    stageEl.inert = false;
    togglePs(false);
    envScreen.hidden = true;
    envScreen.classList.remove('show', 'open', 'leaving');
    letterEl.hidden = true;
    letterEl.classList.remove('open');
  }

  // ---------------------------------------------------------------- confetti

  function runConfetti(done) {
    if (HIDE.has('confetti')) { done(); return; }
    const ctx = canvas.getContext('2d');
    if (!ctx) { done(); return; }
    canvas.hidden = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = window.innerWidth;
    const h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = Math.round(Math.min(180, Math.max(90, w / 3)));
    const pieces = Array.from({ length: count }, () => ({
      x: rand(0, w),
      y: rand(-h * 0.6, -10),
      vx: rand(-0.6, 0.6),
      vy: rand(1.5, 3.5),
      size: rand(5, 9),
      ratio: rand(0.4, 0.8),
      rot: rand(0, Math.PI * 2),
      vr: rand(-0.12, 0.12),
      sway: rand(0.01, 0.03),
      phase: rand(0, Math.PI * 2),
      color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
      round: Math.random() < 0.25
    }));

    const start = performance.now();
    let last = start;

    const frame = (now) => {
      const elapsed = now - start;
      const dt = Math.min(3, (now - last) / 16.67);
      last = now;
      const fade = elapsed > CONFETTI_MS - 700 ? Math.max(0, (CONFETTI_MS - elapsed) / 700) : 1;

      ctx.clearRect(0, 0, w, h);
      ctx.globalAlpha = fade;
      for (const p of pieces) {
        p.phase += p.sway * dt * 4;
        p.x += (p.vx + Math.sin(p.phase) * 0.8) * dt;
        p.y += p.vy * dt;
        p.vy = Math.min(p.vy + 0.03 * dt, 4.5);
        p.rot += p.vr * dt;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.round) {
          ctx.beginPath();
          ctx.arc(0, 0, p.size * 0.4, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillRect(-p.size / 2, (-p.size * p.ratio) / 2, p.size, p.size * p.ratio * Math.abs(Math.cos(p.phase)) + 1);
        }
        ctx.restore();
      }

      if (elapsed < CONFETTI_MS) {
        confettiFrame = window.requestAnimationFrame(frame);
      } else {
        confettiFrame = 0;
        ctx.clearRect(0, 0, w, h);
        canvas.hidden = true;
        done();
      }
    };
    confettiFrame = window.requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- reset / init

  function reset() {
    clearTimers();
    hideOverlays();
    canvas.hidden = true;
    if (svgRoot) svgRoot.querySelectorAll('.smoke').forEach((n) => n.remove());
    candles.forEach((c, i) => {
      c.lit = true;
      c.g.classList.remove('out');
      c.hit.removeAttribute('aria-disabled');
      c.hit.setAttribute('tabindex', '0');
      c.hit.setAttribute('aria-label', candleLabel(i));
      randomizeFlicker(c);
    });
    litCount = candles.length;
    updateStatus();
    if (keyboardMode && candles[0]) candles[0].hit.focus({ preventScroll: true });
    else if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  }

  function init() {
    buildCake();
    candles.forEach(randomizeFlicker);
    litCount = candles.length;
    updateStatus();

    greeting();
    againBtn.addEventListener('click', reset);
    envButton.addEventListener('click', openEnvelope);
    psTab.addEventListener('click', () => togglePs());
    wishOpenBtn.addEventListener('click', openWish);
    wishCandle.addEventListener('click', blowWish);
    // Enter only closes the on-screen keyboard; the candle is blown out by tapping it.
    wishInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); wishInput.blur(); }
    });
    wishBack.addEventListener('click', closeWish);
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') closeWish();
    });
  }

  init();
})();
