/* Birthday cake: tap each flame to blow it out. No dependencies, CSP-safe
   (no inline styles: only classes, SVG attributes and CSS custom properties
   set through the CSSOM). */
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

  // Palette: sage background, cream + rose cake, gold accents.
  const C = {
    bottom: '#f8f1e6',
    top: '#e6b3bd',
    drip: '#fff7ee',
    plate: '#fdfaf5',
    plateRim: '#e8e0d8',
    leaf: '#8fa588',
    shadow: '#33443a',
    sprinkles: ['#d98fa0', '#d4af5f', '#ffffff', '#c47a8c'],
    candles: ['#fbf4ea', '#e9b7c2']
  };
  const CONFETTI_COLORS = ['#e6b3bd', '#d98fa0', '#d4af5f', '#f0d590', '#fbf4ea', '#ffffff', '#a9bca1'];
  const CONFETTI_MS = 3000;
  const CONFETTI_AFTER_LAST_MS = 350; // pause after the last flame, then confetti starts
  const ENVELOPE_AFTER_CONFETTI_MS = 600; // envelope arrives this long after the confetti starts

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reducedMotion = () => motionQuery.matches;

  const cakeEl = document.getElementById('cake');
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

  // Geometry (SVG user units).
  const CX = 160;
  const VIEWBOX = '10 46 300 280';
  const PLATE = { y: 296, rx: 136 };
  const BOTTOM = { y: 214, rx: 112, h: 82 };
  const TOP = { y: 138, rx: 80, h: 76 };
  const RY = (rx) => rx * 0.13;

  let candles = [];
  let litCount = 0;
  let timers = [];
  let confettiFrame = 0;
  let svgRoot = null;
  let reach = 26;

  // ---------------------------------------------------------------- helpers

  function el(name, attrs, parent) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }

  const f1 = (n) => Number(n.toFixed(1));

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  // Small seeded PRNG so the decoration looks the same on every visit.
  function prng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hex(c) {
    const s = c.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
  }

  function mix(c, target, amt) {
    const a = hex(c);
    const b = hex(target);
    return '#' + a.map((x, i) => Math.round(x + (b[i] - x) * amt).toString(16).padStart(2, '0')).join('');
  }

  const light = (c, a) => mix(c, '#ffffff', a);
  const dark = (c, a) => mix(c, '#3a2a35', a);

  function spread(n, a, b) {
    if (n === 1) return [(a + b) / 2];
    return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
  }

  // y of the front edge of an ellipse (cx, y, rx, ry) at x.
  function frontY(cx, y, rx, ry, x) {
    const d = Math.max(0, 1 - ((x - cx) / rx) ** 2);
    return y + ry * Math.sqrt(d);
  }

  // ---------------------------------------------------------------- drawing

  function defs(svg) {
    const d = el('defs', {}, svg);
    const stops = (g, list) => list.forEach(([o, c, op]) => {
      const s = el('stop', { offset: o, 'stop-color': c }, g);
      if (op !== undefined) s.setAttribute('stop-opacity', op);
    });

    stops(el('radialGradient', { id: 'glowGrad' }, d), [['0', '#f7d58e', 0.75], ['1', '#f7d58e', 0]]);
    stops(el('linearGradient', { id: 'goldband', x1: 0, x2: 1 }, d),
      [['0', '#f0d590'], ['.5', '#d1aa58'], ['1', '#a98140']]);
    stops(el('radialGradient', { id: 'peonyA', cx: '.5', cy: '.55', r: '.6' }, d),
      [['0', '#d98c9e'], ['.55', '#efbcc8'], ['1', '#fae0e6']]);
    stops(el('radialGradient', { id: 'peonyB', cx: '.5', cy: '.55', r: '.6' }, d),
      [['0', '#e9d3c0'], ['.55', '#f8ece0'], ['1', '#ffffff']]);

    for (const [id, c] of [['sideBottom', C.bottom], ['sideTop', C.top]]) {
      stops(el('linearGradient', { id, x1: 0, x2: 1 }, d), [
        ['0', light(c, 0.35)], ['.18', light(c, 0.18)], ['.6', c], ['1', dark(c, 0.16)]
      ]);
    }

    const blur = el('filter', { id: 'soft', x: '-20%', y: '-60%', width: '140%', height: '220%' }, d);
    el('feGaussianBlur', { stdDeviation: 4 }, blur);
  }

  function plate(g) {
    const { y, rx } = PLATE;
    const ry = rx * 0.1;
    el('ellipse', { cx: CX + 4, cy: f1(y + ry + 4), rx: f1(rx * 1.02), ry: f1(ry * 1.3), fill: C.shadow, opacity: 0.2, filter: 'url(#soft)' }, g);
    el('path', { d: `M${CX - rx},${y} A${rx},${f1(ry)} 0 0 0 ${CX + rx},${y} V${y + 5} A${rx},${f1(ry)} 0 0 1 ${CX - rx},${y + 5} Z`, fill: C.plateRim }, g);
    el('ellipse', { cx: CX, cy: y, rx, ry: f1(ry), fill: C.plate }, g);
  }

  function tier(g, t, color, gradId) {
    const ry = RY(t.rx);
    el('path', {
      d: `M${CX - t.rx},${t.y} V${t.y + t.h} A${t.rx},${f1(ry)} 0 0 0 ${CX + t.rx},${t.y + t.h} V${t.y} Z`,
      fill: `url(#${gradId})`
    }, g);
    el('ellipse', { cx: CX, cy: t.y, rx: t.rx, ry: f1(ry), fill: light(color, 0.28) }, g);
    el('ellipse', { cx: f1(CX - t.rx * 0.15), cy: f1(t.y - ry * 0.1), rx: f1(t.rx * 0.6), ry: f1(ry * 0.45), fill: '#ffffff', opacity: 0.22 }, g);
  }

  function baseShadow(g, t) {
    const ry = RY(t.rx);
    el('ellipse', { cx: f1(CX + t.rx * 0.06), cy: f1(t.y + t.h + ry * 0.25), rx: t.rx, ry: f1(ry), fill: '#4a2f40', opacity: 0.16, filter: 'url(#soft)' }, g);
  }

  function band(g, t, offset, w) {
    const ry = f1(RY(t.rx));
    const y = t.y + t.h - offset;
    el('path', {
      d: `M${CX - t.rx},${y} A${t.rx},${ry} 0 0 0 ${CX + t.rx},${y} V${y + w} A${t.rx},${ry} 0 0 1 ${CX - t.rx},${y + w} Z`,
      fill: 'url(#goldband)'
    }, g);
  }

  function sprinkles(g, t, n, seed, bottomGap) {
    const r = prng(seed);
    const ry = RY(t.rx);
    for (let i = 0; i < n; i++) {
      const x = CX - t.rx * 0.9 + r() * t.rx * 1.8;
      const top = frontY(CX, t.y, t.rx, ry, x) + 12;
      const y = top + r() * Math.max(0, t.y + t.h - bottomGap - top);
      const color = C.sprinkles[Math.floor(r() * C.sprinkles.length)];
      el('rect', {
        x: f1(x), y: f1(y), width: 5.5, height: 2, rx: 1, fill: color,
        transform: `rotate(${Math.round(r() * 180)} ${f1(x)} ${f1(y)})`
      }, g);
    }
  }

  function drip(g, t, color, seed) {
    const r = prng(seed);
    const ry = RY(t.rx);
    const lengths = [8, 14, 20, 11, 24, 9];
    const pts = spread(Math.floor(t.rx / 6), CX - t.rx, CX + t.rx);
    let d = `M${CX - t.rx},${t.y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i];
      const x1 = pts[i + 1];
      const L = lengths[Math.floor(r() * lengths.length)];
      const y0 = frontY(CX, t.y, t.rx, ry, x0);
      const y1 = frontY(CX, t.y, t.rx, ry, x1);
      const w = x1 - x0;
      d += ` L${f1(x0)},${f1(y0 + 3)} C${f1(x0 + w * 0.15)},${f1(y0 + 3)} ${f1(x0 + w * 0.1)},${f1(y0 + L)} ${f1(x0 + w * 0.5)},${f1(y0 + L)}` +
           ` C${f1(x0 + w * 0.9)},${f1(y0 + L)} ${f1(x0 + w * 0.85)},${f1(y1 + 3)} ${f1(x1)},${f1(y1 + 3)}`;
    }
    d += ` L${CX + t.rx},${t.y} A${t.rx},${f1(ry)} 0 0 0 ${CX - t.rx},${t.y} Z`;
    el('path', { d, fill: color }, g);
    el('ellipse', { cx: CX, cy: t.y, rx: t.rx, ry: f1(ry), fill: light(color, 0.25) }, g);
    const xa = CX - t.rx * 0.8;
    const xb = CX - t.rx * 0.2;
    el('path', {
      d: `M${f1(xa)},${f1(frontY(CX, t.y, t.rx, ry, xa) + 3)} A${t.rx},${f1(ry)} 0 0 0 ${f1(xb)},${f1(frontY(CX, t.y, t.rx, ry, xb) + 3)}`,
      fill: 'none', stroke: '#ffffff', 'stroke-width': 1.6, opacity: 0.55, 'stroke-linecap': 'round'
    }, g);
  }

  function peony(g, x, y, r, grad, rot) {
    el('ellipse', { cx: x + 1.5, cy: f1(y + r * 0.55), rx: r, ry: f1(r * 0.45), fill: '#4a2f40', opacity: 0.14, filter: 'url(#soft)' }, g);
    const p = el('g', { transform: `rotate(${rot} ${x} ${y})` }, g);
    for (let k = 0; k < 8; k++) {
      el('ellipse', { cx: x, cy: f1(y - r * 0.55), rx: f1(r * 0.5), ry: f1(r * 0.55), fill: `url(#${grad})`, transform: `rotate(${45 * k} ${x} ${y})` }, p);
    }
    for (let k = 0; k < 5; k++) {
      el('ellipse', { cx: x, cy: f1(y - r * 0.3), rx: f1(r * 0.36), ry: f1(r * 0.38), fill: `url(#${grad})`, opacity: 0.95, transform: `rotate(${72 * k + 20} ${x} ${y})` }, p);
    }
    el('circle', { cx: x, cy: y, r: f1(r * 0.22), fill: grad === 'peonyA' ? '#c97488' : '#d9c2ab', opacity: 0.85 }, p);
  }

  function leaf(g, x, y, L, ang) {
    const tr = `rotate(${ang} ${x} ${y})`;
    el('path', { d: `M${x},${y} Q${f1(x + L * 0.5)},${f1(y - L * 0.3)} ${x + L},${y} Q${f1(x + L * 0.5)},${f1(y + L * 0.3)} ${x},${y} Z`, fill: C.leaf, transform: tr }, g);
    el('path', { d: `M${x},${y} L${f1(x + L * 0.8)},${y}`, stroke: dark(C.leaf, 0.25), 'stroke-width': 0.7, opacity: 0.7, transform: tr }, g);
  }

  // Candle positions on the top tier: one row for few candles, two staggered rows otherwise.
  function candleLayout(n) {
    const ry = RY(TOP.rx);
    if (n <= 5) {
      const w = n === 1 ? 0 : TOP.rx * Math.min(0.62, 0.16 * (n - 1));
      return spread(n, CX - w, CX + w).map((x) => ({ x, base: TOP.y + ry * 0.05, h: 38, back: false }));
    }
    return spread(n, CX - TOP.rx * 0.74, CX + TOP.rx * 0.74).map((x, i) => {
      const back = i % 2 === 1;
      return { x, base: back ? TOP.y - ry * 0.4 : TOP.y + ry * 0.3, h: back ? 40 : 35, back };
    });
  }

  function drawCandle(g, c, color) {
    const { x, base, h } = c;
    const top = base - h;
    const node = el('g', { class: 'candle' }, g);
    el('circle', { class: 'glow', cx: f1(x), cy: f1(top - 3.5 - 7), r: 13, fill: 'url(#glowGrad)' }, node);
    el('ellipse', { cx: f1(x), cy: f1(base + 0.5), rx: 4, ry: 1.3, fill: '#4a2f40', opacity: 0.15 }, node);
    el('rect', { x: f1(x - 2.5), y: f1(top), width: 5, height: h, rx: 1.4, fill: color }, node);
    el('rect', { x: f1(x + 0.6), y: f1(top), width: 1.9, height: h, rx: 0.9, fill: dark(color, 0.12) }, node);
    el('rect', { x: f1(x - 1.8), y: f1(top + 2), width: 1, height: h - 4, rx: 0.5, fill: '#ffffff', opacity: 0.7 }, node);
    el('line', { class: 'wick', x1: f1(x), y1: f1(top), x2: f1(x), y2: f1(top - 4.5) }, node);

    const fb = top - 3.5; // flame base
    const s = 0.8;
    const p = f1;
    const flame = el('g', { class: 'flame' }, node);
    const inner = el('g', { class: 'flame-inner' }, flame);
    el('path', {
      class: 'flame-outer',
      d: `M${p(x)},${p(fb - 21 * s)} C${p(x + 6.5 * s)},${p(fb - 12 * s)} ${p(x + 7 * s)},${p(fb - 4 * s)} ${p(x)},${p(fb)} ` +
         `C${p(x - 7 * s)},${p(fb - 4 * s)} ${p(x - 6.5 * s)},${p(fb - 12 * s)} ${p(x)},${p(fb - 21 * s)} Z`
    }, inner);
    el('path', {
      class: 'flame-core',
      d: `M${p(x)},${p(fb - 11 * s)} C${p(x + 3 * s)},${p(fb - 6 * s)} ${p(x + 3.5 * s)},${p(fb - 2 * s)} ${p(x)},${p(fb)} ` +
         `C${p(x - 3.5 * s)},${p(fb - 2 * s)} ${p(x - 3 * s)},${p(fb - 6 * s)} ${p(x)},${p(fb - 11 * s)} Z`
    }, inner);
    return { g: node, x, wickTop: top - 4.5 };
  }

  function buildCake() {
    const svg = el('svg', {
      viewBox: VIEWBOX,
      role: 'group',
      'aria-label': `Geburtstagstorte mit ${CANDLES} Kerze${CANDLES === 1 ? '' : 'n'}`,
      focusable: 'false'
    });
    defs(svg);
    const cake = el('g', {}, svg);

    plate(cake);
    tier(cake, BOTTOM, C.bottom, 'sideBottom');
    sprinkles(cake, BOTTOM, 40, 2, 18);
    band(cake, BOTTOM, 14, 2.4);
    baseShadow(cake, TOP);
    tier(cake, TOP, C.top, 'sideTop');
    drip(cake, TOP, C.drip, 4);

    peony(cake, CX - 84, 214, 13, 'peonyA', 0);
    peony(cake, CX - 64, 220, 9, 'peonyB', 20);
    leaf(cake, CX - 100, 218, 16, 160);
    leaf(cake, CX - 56, 222, 14, 20);

    // Candles: back row first so the front row overlaps it.
    const layout = candleLayout(CANDLES).map((c, i) => ({ ...c, i }));
    const gCandles = el('g', {}, svg);
    const drawn = new Array(CANDLES);
    [...layout]
      .sort((a, b) => (a.back === b.back ? a.x - b.x : a.back ? -1 : 1))
      .forEach((c) => { drawn[c.i] = drawCandle(gCandles, c, C.candles[c.i % C.candles.length]); });

    // Invisible tap targets: one column per candle (x positions are unique).
    const spacing = CANDLES > 1 ? layout[1].x - layout[0].x : 60;
    const hitW = Math.min(spacing, 44);
    const edge = CANDLES > 1 ? 14 : 0;
    reach = Math.max(spacing * 1.6, 24);
    const gHits = el('g', {}, svg);
    const hitTop = 46;
    const hitBottom = TOP.y + 4;

    candles = drawn.map((d, i) => {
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
        x: f1(d.x - hitW / 2 + 0.5 - left),
        y: hitTop,
        width: f1(hitW - 1 + left + right),
        height: hitBottom - hitTop,
        rx: 6
      }, hit);

      const candle = { ...d, hit, lit: true };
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
      statusEl.textContent = 'Alle Kerzen sind aus';
    } else if (litCount === candles.length) {
      statusEl.textContent = 'Tippe auf jede Flamme';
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
      const puff = el('circle', { class: 'smoke-puff', cx: f1(c.x), cy: f1(c.wickTop - 2), r: 2.5 + i }, g);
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
    const g = h >= 5 && h < 11 ? 'Guten Morgen'
      : h < 17 && h >= 11 ? 'Schönen Tag'
        : h < 22 && h >= 17 ? 'Schönen Abend'
          : 'Gute Nacht';
    greetingEl.textContent = `${g} · für dich`;
  }

  // ---------------------------------------------------------------- P.S.

  function togglePs(open) {
    const show = open === undefined ? psNote.hidden : open;
    psNote.hidden = !show;
    psTab.setAttribute('aria-expanded', String(show));
  }

  // ---------------------------------------------------------------- wish candle

  function openWish() {
    wishEl.classList.remove('blown');
    wishCandle.classList.remove('out');
    wishCandle.disabled = false;
    wishInput.value = '';
    wishInput.disabled = false;
    wishEcho.textContent = '';
    wishEcho.classList.remove('rise');
    wishDone.hidden = true;
    wishEl.hidden = false;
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
    later(() => {
      wishDone.hidden = false;
      if (keyboardMode) wishBack.focus({ preventScroll: true });
    }, reducedMotion() ? 0 : 1300);
  }

  function closeWish() {
    if (wishEl.hidden) return;
    wishEl.hidden = true;
    wishInput.value = '';
    wishEcho.textContent = '';
    if (keyboardMode) wishOpenBtn.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------- envelope → letter

  function showEnvelope() {
    envScreen.classList.remove('open', 'leaving', 'show');
    envScreen.hidden = false;
    envButton.removeAttribute('aria-hidden');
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
    envButton.setAttribute('aria-hidden', 'true');
    const quick = reducedMotion();
    later(() => {
      showLetter();
      envScreen.classList.add('leaving');
      later(() => { envScreen.hidden = true; }, quick ? 0 : 500);
    }, quick ? 0 : 1250);
  }

  function showLetter() {
    letterEl.hidden = false;
    letterEl.scrollTop = 0;
    letterEl.classList.remove('open', 'tall');
    // Shrink the letter to fit the screen; unfolding only looks right when it does.
    letterEl.classList.toggle('tall', !fitLetter());
    void letterEl.offsetWidth; // restart the unfold animation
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
    if (!letterEl.hidden) letterEl.classList.toggle('tall', !fitLetter());
  });

  function hideOverlays() {
    wishEl.hidden = true;
    togglePs(false);
    envScreen.hidden = true;
    envScreen.classList.remove('show', 'open', 'leaving');
    letterEl.hidden = true;
    letterEl.classList.remove('open');
  }

  // ---------------------------------------------------------------- confetti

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
      c.hit.setAttribute('aria-label', `Kerze ${i + 1} von ${CANDLES} auspusten`);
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
