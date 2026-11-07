/* Birthday cake: tap each flame to blow it out. No dependencies, CSP-safe
   (no inline styles: only classes and CSS custom properties via CSSOM). */
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MIN_CANDLES = 1;
  const MAX_CANDLES = 15;

  // Candle count comes from <body data-candles="…"> (filled in by the install script).
  const CANDLES = Math.min(
    MAX_CANDLES,
    Math.max(MIN_CANDLES, Number.parseInt(document.body.dataset.candles, 10) || 5)
  );

  const COLORS = ['pink', 'lavender', 'mint', 'butter'];
  const CONFETTI_COLORS = ['#f7c6d6', '#e897b3', '#d8ccf2', '#b9a8e6', '#c3ead7', '#fbecaf', '#ffffff'];
  const CONFETTI_MS = 3000;

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => motionQuery.matches;

  const cakeEl = document.getElementById('cake');
  const statusEl = document.getElementById('status');
  const cardEl = document.getElementById('card');
  const cardInner = document.getElementById('card-inner');
  const againBtn = document.getElementById('again');
  const canvas = document.getElementById('confetti');

  // Geometry (SVG user units).
  const VIEW_W = 300;
  const VIEW_H = 300;
  const TOP = { x: 70, y: 132, w: 160, h: 66 };
  const BOTTOM = { x: 32, y: 198, w: 236, h: 80 };
  const CANDLE_H = 38;
  const SPREAD_MARGIN = 16;

  let candles = [];
  let litCount = 0;
  let timers = [];
  let confettiFrame = 0;
  let svgRoot = null;
  let reach = 26;

  function el(name, attrs, parent) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  // Scalloped frosting along the top of a tier.
  function frostingPath(x, y, w, depth, count) {
    const step = w / count;
    let d = `M${x},${y} H${x + w} V${y + depth}`;
    for (let i = count - 1; i >= 0; i--) {
      const x0 = x + i * step;
      const drip = i % 2 === 0 ? depth * 1.9 : depth * 1.25;
      d += ` Q${(x0 + step / 2).toFixed(2)},${(y + depth + drip).toFixed(2)} ${x0.toFixed(2)},${y + depth}`;
    }
    return d + ' Z';
  }

  function candleXs(n) {
    if (n === 1) return [TOP.x + TOP.w / 2];
    const start = TOP.x + SPREAD_MARGIN;
    const span = TOP.w - SPREAD_MARGIN * 2;
    return Array.from({ length: n }, (_, i) => start + (span * i) / (n - 1));
  }

  function buildCake() {
    const svg = el('svg', {
      viewBox: `0 0 ${VIEW_W} ${VIEW_H}`,
      role: 'group',
      'aria-label': `Geburtstagstorte mit ${CANDLES} Kerze${CANDLES === 1 ? '' : 'n'}`,
      focusable: 'false'
    });

    const defs = el('defs', {}, svg);
    const grad = el('radialGradient', { id: 'glowGrad' }, defs);
    el('stop', { offset: '0%', 'stop-color': '#ffe7a3', 'stop-opacity': '0.9' }, grad);
    el('stop', { offset: '100%', 'stop-color': '#ffe7a3', 'stop-opacity': '0' }, grad);

    const clipBottom = el('clipPath', { id: 'clipBottom' }, defs);
    el('rect', { x: BOTTOM.x, y: BOTTOM.y, width: BOTTOM.w, height: BOTTOM.h, rx: 14 }, clipBottom);
    const clipTop = el('clipPath', { id: 'clipTop' }, defs);
    el('rect', { x: TOP.x, y: TOP.y, width: TOP.w, height: TOP.h, rx: 12 }, clipTop);

    // Plate
    el('ellipse', { class: 'plate', cx: 150, cy: BOTTOM.y + BOTTOM.h + 2, rx: 140, ry: 10 }, svg);

    // Bottom tier
    const gBottom = el('g', { 'clip-path': 'url(#clipBottom)' }, svg);
    el('rect', { class: 'tier-bottom', x: BOTTOM.x, y: BOTTOM.y, width: BOTTOM.w, height: BOTTOM.h }, gBottom);
    el('rect', { class: 'tier-shade', x: BOTTOM.x, y: BOTTOM.y, width: 26, height: BOTTOM.h }, gBottom);
    el('path', { class: 'frosting', d: frostingPath(BOTTOM.x, BOTTOM.y, BOTTOM.w, 8, 12) }, gBottom);
    const dotClasses = ['dot-mint', 'dot-butter', 'dot-pink'];
    for (let i = 0; i < 11; i++) {
      el('circle', {
        class: dotClasses[i % dotClasses.length],
        cx: BOTTOM.x + 20 + i * ((BOTTOM.w - 40) / 10),
        cy: BOTTOM.y + 54,
        r: 4
      }, gBottom);
    }

    // Top tier
    const gTop = el('g', { 'clip-path': 'url(#clipTop)' }, svg);
    el('rect', { class: 'tier-top', x: TOP.x, y: TOP.y, width: TOP.w, height: TOP.h }, gTop);
    el('rect', { class: 'tier-shade', x: TOP.x, y: TOP.y, width: 18, height: TOP.h }, gTop);
    el('path', { class: 'frosting', d: frostingPath(TOP.x, TOP.y, TOP.w, 7, 8) }, gTop);
    const topDots = ['dot-lavender', 'dot-butter', 'dot-mint'];
    for (let i = 0; i < 7; i++) {
      el('circle', {
        class: topDots[i % topDots.length],
        cx: TOP.x + 18 + i * ((TOP.w - 36) / 6),
        cy: TOP.y + 44,
        r: 3.5
      }, gTop);
    }

    // Candles
    const xs = candleXs(CANDLES);
    const spacing = CANDLES > 1 ? xs[1] - xs[0] : 60;
    const hitW = Math.min(spacing, 48);
    // Slimmer candles and flames when many candles share the tier.
    const fs = Math.min(1, spacing / 14);
    const CANDLE_W = Math.max(4.5, 7 * fs);
    const edge = CANDLES > 1 ? 14 : 0; // outermost targets reach a bit further out
    reach = Math.max(spacing * 1.5, 26); // forgiving taps, see nearestLit()
    const gCandles = el('g', {}, svg);
    const gHits = el('g', {}, svg);

    candles = xs.map((x, i) => {
      const top = TOP.y - CANDLE_H;
      const wickTop = top - 5;
      const flameBase = wickTop + 1;
      const g = el('g', { class: 'candle' }, gCandles);

      el('circle', { class: 'glow', cx: x, cy: flameBase - 9, r: 15 * Math.max(fs, 0.7), fill: 'url(#glowGrad)' }, g);
      el('rect', {
        class: `candle-body c-${COLORS[i % COLORS.length]}`,
        x: x - CANDLE_W / 2, y: top, width: CANDLE_W, height: CANDLE_H + 4, rx: 2
      }, g);
      el('rect', { class: 'candle-shine', x: x - CANDLE_W / 2 + 1.1, y: top + 3, width: 1.4, height: CANDLE_H - 6, rx: 0.8 }, g);
      el('line', { class: 'wick', x1: x, y1: top, x2: x, y2: wickTop }, g);

      const flame = el('g', { class: 'flame' }, g);
      const inner = el('g', { class: 'flame-inner' }, flame);
      const fb = flameBase;
      el('path', {
        class: 'flame-outer',
        d: `M${x},${fb - 20} C${x + 6 * fs},${fb - 11} ${x + 7 * fs},${fb - 4} ${x},${fb} C${x - 7 * fs},${fb - 4} ${x - 6 * fs},${fb - 11} ${x},${fb - 20} Z`
      }, inner);
      el('path', {
        class: 'flame-core',
        d: `M${x},${fb - 11} C${x + 3 * fs},${fb - 6} ${x + 3.5 * fs},${fb - 2} ${x},${fb} C${x - 3.5 * fs},${fb - 2} ${x - 3 * fs},${fb - 6} ${x},${fb - 11} Z`
      }, inner);

      // Large invisible tap target: from well above the flame down to the tier top.
      const hit = el('g', {
        class: 'hit',
        role: 'button',
        tabindex: '0',
        'aria-label': `Kerze ${i + 1} von ${CANDLES} auspusten`
      }, gHits);
      const left = i === 0 ? edge : 0;
      const right = i === CANDLES - 1 ? edge : 0;
      el('rect', {
        class: 'hit-area',
        x: x - hitW / 2 + 0.5 - left,
        y: 10,
        width: hitW - 1 + left + right,
        height: TOP.y,
        rx: 6
      }, hit);

      const candle = { g, hit, flame, inner, x, wickTop, lit: true };
      hit.addEventListener('click', () => {
        const target = nearestLit(candle);
        if (target) blowOut(target);
      });
      hit.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ' || ev.key === 'Spacebar') {
          ev.preventDefault();
          blowOut(candle, true);
        }
      });
      return candle;
    });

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

  function randomizeFlicker(c) {
    c.g.style.setProperty('--delay', `${rand(-1.5, 0).toFixed(2)}s`);
    c.g.style.setProperty('--dur', `${rand(0.9, 1.6).toFixed(2)}s`);
  }

  function updateStatus() {
    if (litCount === 0) {
      statusEl.textContent = 'Alle Kerzen sind aus. Alles Gute!';
    } else {
      statusEl.textContent = litCount === 1 ? 'Noch 1 Kerze' : `Noch ${litCount} Kerzen`;
    }
  }

  function vibrate() {
    try {
      if (typeof navigator.vibrate === 'function') navigator.vibrate(25);
    } catch (_) { /* ignore */ }
  }

  function smoke(c) {
    if (reducedMotion() || !svgRoot) return;
    const g = el('g', { class: 'smoke' }, svgRoot);
    for (let i = 0; i < 3; i++) {
      const puff = el('circle', { class: 'smoke-puff', cx: c.x, cy: c.wickTop - 2, r: 3 + i }, g);
      puff.style.setProperty('--delay', `${i * 0.12}s`);
      puff.style.setProperty('--dx', `${rand(-8, 8).toFixed(1)}px`);
    }
    later(() => g.remove(), 1600);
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

  function blowOut(c, fromKeyboard) {
    if (!c.lit) return;
    c.lit = false;
    litCount--;
    c.g.classList.add('out');
    c.hit.setAttribute('aria-disabled', 'true');
    c.hit.setAttribute('tabindex', '-1');
    c.hit.setAttribute('aria-label', `Kerze ${candles.indexOf(c) + 1} ist aus`);
    smoke(c);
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
    later(celebrate, reducedMotion() ? 300 : 600);
  }

  function celebrate() {
    if (reducedMotion()) {
      showCard();
      return;
    }
    runConfetti(() => showCard());
  }

  function showCard() {
    cardEl.hidden = false;
    // Next frame so the opacity transition runs.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        cardEl.classList.add('show');
        cardInner.focus({ preventScroll: true });
      });
    });
  }

  function hideCard() {
    cardEl.classList.remove('show');
    cardEl.hidden = true;
  }

  function runConfetti(done) {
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

  function reset() {
    clearTimers();
    hideCard();
    canvas.hidden = true;
    if (svgRoot) svgRoot.querySelectorAll('.smoke').forEach((n) => n.remove());
    candles.forEach((c, i) => {
      c.lit = true;
      c.g.classList.remove('out');
      c.hit.removeAttribute('aria-disabled');
      c.hit.setAttribute('tabindex', '0');
      c.hit.setAttribute('aria-label', `Kerze ${i + 1} von ${CANDLES} auspusten`);
      randomizeFlicker(c);
    });
    litCount = candles.length;
    updateStatus();
    if (candles[0]) candles[0].hit.focus({ preventScroll: true });
  }

  function init() {
    buildCake();
    candles.forEach(randomizeFlicker);
    litCount = candles.length;
    updateStatus();
    againBtn.addEventListener('click', reset);
  }

  init();
})();
