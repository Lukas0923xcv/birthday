/* Cake drawing and colour themes for the "Klassisch" design.
   Shared by the page itself (app.js) and the gallery in the admin console.
   Needs options.js (window.BDAY_OPTIONS, generated from options.json at build).
   Loaded in <head> without defer: it applies the colour palette to the page
   before the first paint, so there is no flash of the default colours.
   CSP-safe: only SVG attributes and CSS custom properties via the CSSOM. */
(() => {
  'use strict';

  const OPTIONS = window.BDAY_OPTIONS || { defaults: {}, styles: [], palettes: [] };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CX = 160;
  const VIEWBOX = '10 46 300 280';
  const RY = (rx) => rx * 0.13;
  let uid = 0;

  // ------------------------------------------------------------- colours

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
  const rgba = (c, a) => `rgba(${hex(c).join(', ')}, ${a})`;

  const byId = (list, id) => list.find((x) => x.id === id);

  // "top=#aabbcc;bg=#112233" -> { top: '#aabbcc', bg: '#112233' } (own colours).
  function parseColors(str) {
    const out = {};
    for (const part of String(str || '').split(';')) {
      const m = /^([a-z]+)=(#[0-9a-f]{6})$/i.exec(part.trim());
      if (m) out[m[1]] = m[2].toLowerCase();
    }
    return out;
  }
  const parseHide = (str) => new Set(String(str || '').split(/[,\s]+/).filter(Boolean));

  // The palette colour a colour picker starts from ("from" in options.json).
  function colorFrom(pal, path) {
    const p = byId(OPTIONS.palettes, pal) || OPTIONS.palettes[0];
    return path.split('.').reduce((o, k) => (o == null ? o : o[k]), p);
  }

  // Own colours on top of a palette; the shades around them are derived.
  function customize(c, page, x) {
    if (x.bg) { page.bg2 = x.bg; page.bg1 = light(x.bg, 0.45); page.bg3 = dark(x.bg, 0.1); }
    if (x.ink) { page.ink = x.ink; page.inkSoft = light(x.ink, 0.35); }
    if (x.accent) { page.accentDeep = x.accent; page.accent = light(x.accent, 0.45); }
    if (x.envelope) page.envelope = x.envelope;
    if (x.paper) { page.paper = x.paper; page.paperLine = dark(x.paper, 0.1); }
    for (const k of ['top', 'bottom', 'drip', 'leaf']) if (x[k]) c[k] = x[k];
    if (x.plate) { c.plate = x.plate; c.plateRim = dark(x.plate, 0.08); }
    if (x.candles) c.candles = [x.candles, light(x.candles, 0.55)];
    if (x.flowers) {
      c.flowerA = [dark(x.flowers, 0.12), x.flowers, light(x.flowers, 0.6)];
      c.flowerB = [light(x.flowers, 0.35), light(x.flowers, 0.65), '#ffffff'];
    }
    if (x.sprinkles) c.sprinkles = [x.sprinkles, light(x.sprinkles, 0.45), dark(x.sprinkles, 0.2), '#ffffff'];
    if (x.band) { c.band = [light(x.band, 0.35), x.band, dark(x.band, 0.25)]; c.ribbon = x.band; }
  }

  function palette(id, own) {
    const p = byId(OPTIONS.palettes, id) || byId(OPTIONS.palettes, OPTIONS.defaults.palette) || OPTIONS.palettes[0];
    const c = { ...p.cake };
    const page = { ...p.page };
    const x = typeof own === 'string' ? parseColors(own) : (own || {});
    if (x.accent) c.accentDeep = x.accent;
    customize(c, page, x);
    c.id = p.id;
    c.name = p.name;
    c.page = page;
    c.shadow = c.shadow || p.page.ink;
    c.sponge = c.sponge || '#f1d9a8';
    c.filling = c.filling || c.drip;
    c.berry = c.berry || page.accentDeep;
    c.ribbon = c.ribbon || page.accentDeep;
    c.accent = page.accent;
    c.accentDeep = page.accentDeep;
    c.confetti = (Object.keys(x).length ? null : c.confetti) || [c.top, page.accent, ...c.sprinkles, c.band[0], '#ffffff'];
    return c;
  }

  function style(id) {
    return byId(OPTIONS.styles, id) || byId(OPTIONS.styles, OPTIONS.defaults.cake) || OPTIONS.styles[0];
  }

  // Page colours as CSS custom properties (see :root in style.css).
  function applyTheme(root, paletteId, own) {
    const p = palette(paletteId, own).page;
    const set = (k, v) => root.style.setProperty(k, v);
    set('--sage-1', p.bg1);
    set('--sage-2', p.bg2);
    set('--sage-3', p.bg3);
    set('--ink', p.ink);
    set('--ink-soft', p.inkSoft);
    set('--rose', p.accent);
    set('--rose-deep', p.accentDeep);
    set('--gold', p.gold);
    set('--paper', p.paper);
    set('--paper-line', p.paperLine);
    set('--veil', rgba(p.bg1, 0.7));
    set('--veil-0', rgba(p.bg1, 0));
    set('--shade', rgba(p.ink, 0.22));
    set('--env-body', p.envelope);
    set('--env-pocket-1', light(p.envelope, 0.45));
    set('--env-pocket-2', light(p.envelope, 0.3));
    set('--env-flap-1', light(p.envelope, 0.2));
    set('--env-flap-2', dark(p.envelope, 0.04));
    set('--seal-1', light(p.accentDeep, 0.18));
    set('--seal-2', p.accentDeep);
    set('--seal-3', dark(p.accentDeep, 0.2));
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', p.bg2);
  }

  // ------------------------------------------------------------- svg helpers

  function el(name, attrs, parent) {
    const node = document.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    if (parent) parent.appendChild(node);
    return node;
  }
  const f1 = (n) => Number(n.toFixed(1));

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

  function spread(n, a, b) {
    if (n === 1) return [(a + b) / 2];
    return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
  }

  // y of the front edge of an ellipse (cx, y, rx, ry) at x.
  function frontY(cx, y, rx, ry, x) {
    const d = Math.max(0, 1 - ((x - cx) / rx) ** 2);
    return y + ry * Math.sqrt(d);
  }

  // ------------------------------------------------------------- painter

  // One painter per drawing: gradient ids are unique, so many cakes can live
  // on one page (the admin gallery) without borrowing each other's colours.
  function painter(svg, C) {
    const id = `c${++uid}`;
    const ref = (name) => `url(#${id}-${name})`;
    const d = el('defs', {}, svg);
    const grads = new Map();

    const stops = (g, list) => list.forEach(([o, c, op]) => {
      const s = el('stop', { offset: o, 'stop-color': c }, g);
      if (op !== undefined) s.setAttribute('stop-opacity', op);
    });

    stops(el('radialGradient', { id: `${id}-glow` }, d), [['0', '#f7d58e', 0.75], ['1', '#f7d58e', 0]]);
    stops(el('linearGradient', { id: `${id}-band`, x1: 0, x2: 1 }, d), [['0', C.band[0]], ['.5', C.band[1]], ['1', C.band[2]]]);
    stops(el('radialGradient', { id: `${id}-flowerA`, cx: '.5', cy: '.55', r: '.6' }, d),
      [['0', C.flowerA[0]], ['.55', C.flowerA[1]], ['1', C.flowerA[2]]]);
    stops(el('radialGradient', { id: `${id}-flowerB`, cx: '.5', cy: '.55', r: '.6' }, d),
      [['0', C.flowerB[0]], ['.55', C.flowerB[1]], ['1', C.flowerB[2]]]);
    const blur = el('filter', { id: `${id}-soft`, x: '-20%', y: '-60%', width: '140%', height: '220%' }, d);
    el('feGaussianBlur', { stdDeviation: 4 }, blur);

    // Side gradient for a tier colour (light from the left).
    function side(color) {
      if (!grads.has(color)) {
        const gid = `${id}-side${grads.size}`;
        stops(el('linearGradient', { id: gid, x1: 0, x2: 1 }, d), [
          ['0', light(color, 0.35)], ['.18', light(color, 0.18)], ['.6', color], ['1', dark(color, 0.16)]
        ]);
        grads.set(color, `url(#${gid})`);
      }
      return grads.get(color);
    }
    // Vertical ombré side: top colour fading into the bottom colour.
    function ombreSide(topColor, bottomColor) {
      const key = `${topColor}>${bottomColor}`;
      if (!grads.has(key)) {
        const gid = `${id}-omb${grads.size}`;
        const g = el('linearGradient', { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 }, d);
        stops(g, [['0', topColor], ['1', bottomColor]]);
        grads.set(key, `url(#${gid})`);
      }
      return grads.get(key);
    }

    return { ref, side, ombreSide };
  }

  // ------------------------------------------------------------- parts

  function plate(g, P, C, rx) {
    const y = 296;
    const ry = rx * 0.1;
    el('ellipse', { cx: CX + 4, cy: f1(y + ry + 4), rx: f1(rx * 1.02), ry: f1(ry * 1.3), fill: C.shadow, opacity: 0.2, filter: P.ref('soft') }, g);
    el('path', { d: `M${CX - rx},${y} A${rx},${f1(ry)} 0 0 0 ${CX + rx},${y} V${y + 5} A${rx},${f1(ry)} 0 0 1 ${CX - rx},${y + 5} Z`, fill: C.plateRim }, g);
    el('ellipse', { cx: CX, cy: y, rx, ry: f1(ry), fill: C.plate }, g);
  }

  function tier(g, P, t, color, sideFill) {
    const ry = RY(t.rx);
    el('path', {
      d: `M${CX - t.rx},${t.y} V${t.y + t.h} A${t.rx},${f1(ry)} 0 0 0 ${CX + t.rx},${t.y + t.h} V${t.y} Z`,
      fill: sideFill || P.side(color)
    }, g);
    el('ellipse', { cx: CX, cy: t.y, rx: t.rx, ry: f1(ry), fill: light(color, 0.28) }, g);
    el('ellipse', { cx: f1(CX - t.rx * 0.15), cy: f1(t.y - ry * 0.1), rx: f1(t.rx * 0.6), ry: f1(ry * 0.45), fill: '#ffffff', opacity: 0.22 }, g);
  }

  function baseShadow(g, P, t) {
    const ry = RY(t.rx);
    el('ellipse', { cx: f1(CX + t.rx * 0.06), cy: f1(t.y + t.h + ry * 0.25), rx: t.rx, ry: f1(ry), fill: '#4a2f40', opacity: 0.16, filter: P.ref('soft') }, g);
  }

  // Decoration switched off in the admin (flowers, sprinkles, gold); set per draw().
  let HIDE = new Set();

  // A horizontal band around a tier, `offset` above its bottom edge.
  function band(g, t, offset, w, fill) {
    if (HIDE.has('gold') && String(fill).endsWith('-band)')) return;
    const ry = f1(RY(t.rx));
    const y = t.y + t.h - offset;
    el('path', {
      d: `M${CX - t.rx},${y} A${t.rx},${ry} 0 0 0 ${CX + t.rx},${y} V${y + w} A${t.rx},${ry} 0 0 1 ${CX - t.rx},${y + w} Z`,
      fill
    }, g);
  }

  function sprinkles(g, C, t, n, seed, bottomGap, colors) {
    if (HIDE.has('sprinkles')) return;
    const r = prng(seed);
    const ry = RY(t.rx);
    const list = colors || C.sprinkles;
    for (let i = 0; i < n; i++) {
      const x = CX - t.rx * 0.9 + r() * t.rx * 1.8;
      const top = frontY(CX, t.y, t.rx, ry, x) + 10;
      const y = top + r() * Math.max(0, t.y + t.h - bottomGap - top);
      const color = list[Math.floor(r() * list.length)];
      el('rect', {
        x: f1(x), y: f1(y), width: 5.5, height: 2, rx: 1, fill: color,
        transform: `rotate(${Math.round(r() * 180)} ${f1(x)} ${f1(y)})`
      }, g);
    }
  }

  // Sprinkles on the top surface of a tier (inside the ellipse).
  function topSprinkles(g, C, t, n, seed) {
    if (HIDE.has('sprinkles')) return;
    const r = prng(seed);
    const ry = RY(t.rx);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const k = Math.sqrt(r()) * 0.85;
      const x = CX + Math.cos(a) * t.rx * k;
      const y = t.y + Math.sin(a) * ry * k;
      el('rect', {
        x: f1(x), y: f1(y), width: 4.5, height: 1.6, rx: 0.8, fill: C.sprinkles[Math.floor(r() * C.sprinkles.length)],
        transform: `rotate(${Math.round(r() * 180)} ${f1(x)} ${f1(y)})`
      }, g);
    }
  }

  function drip(g, t, color, seed, scale) {
    const r = prng(seed);
    const ry = RY(t.rx);
    const s = scale || 1;
    const lengths = [8, 14, 20, 11, 24, 9].map((v) => v * s);
    const pts = spread(Math.floor(t.rx / 6), CX - t.rx, CX + t.rx);
    let dd = `M${CX - t.rx},${t.y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const x0 = pts[i];
      const x1 = pts[i + 1];
      const L = lengths[Math.floor(r() * lengths.length)];
      const y0 = frontY(CX, t.y, t.rx, ry, x0);
      const y1 = frontY(CX, t.y, t.rx, ry, x1);
      const w = x1 - x0;
      dd += ` L${f1(x0)},${f1(y0 + 3)} C${f1(x0 + w * 0.15)},${f1(y0 + 3)} ${f1(x0 + w * 0.1)},${f1(y0 + L)} ${f1(x0 + w * 0.5)},${f1(y0 + L)}` +
            ` C${f1(x0 + w * 0.9)},${f1(y0 + L)} ${f1(x0 + w * 0.85)},${f1(y1 + 3)} ${f1(x1)},${f1(y1 + 3)}`;
    }
    dd += ` L${CX + t.rx},${t.y} A${t.rx},${f1(ry)} 0 0 0 ${CX - t.rx},${t.y} Z`;
    el('path', { d: dd, fill: color }, g);
    el('ellipse', { cx: CX, cy: t.y, rx: t.rx, ry: f1(ry), fill: light(color, 0.25) }, g);
    const xa = CX - t.rx * 0.8;
    const xb = CX - t.rx * 0.2;
    el('path', {
      d: `M${f1(xa)},${f1(frontY(CX, t.y, t.rx, ry, xa) + 3)} A${t.rx},${f1(ry)} 0 0 0 ${f1(xb)},${f1(frontY(CX, t.y, t.rx, ry, xb) + 3)}`,
      fill: 'none', stroke: '#ffffff', 'stroke-width': 1.6, opacity: 0.55, 'stroke-linecap': 'round'
    }, g);
  }

  function flower(g, P, x, y, r, which, rot) {
    el('ellipse', { cx: x + 1.5, cy: f1(y + r * 0.55), rx: r, ry: f1(r * 0.45), fill: '#4a2f40', opacity: 0.14, filter: P.ref('soft') }, g);
    const p = el('g', { transform: `rotate(${rot || 0} ${x} ${y})` }, g);
    const fill = P.ref(which === 'B' ? 'flowerB' : 'flowerA');
    for (let k = 0; k < 8; k++) {
      el('ellipse', { cx: x, cy: f1(y - r * 0.55), rx: f1(r * 0.5), ry: f1(r * 0.55), fill, transform: `rotate(${45 * k} ${x} ${y})` }, p);
    }
    for (let k = 0; k < 5; k++) {
      el('ellipse', { cx: x, cy: f1(y - r * 0.3), rx: f1(r * 0.36), ry: f1(r * 0.38), fill, opacity: 0.95, transform: `rotate(${72 * k + 20} ${x} ${y})` }, p);
    }
    return p;
  }

  function flowerCentre(g, C, x, y, r, which) {
    el('circle', { cx: x, cy: y, r: f1(r * 0.22), fill: which === 'B' ? dark(C.flowerB[0], 0.15) : dark(C.flowerA[0], 0.1), opacity: 0.85 }, g);
  }

  function bloom(g, P, C, x, y, r, which, rot) {
    if (HIDE.has('flowers')) return;
    const p = flower(g, P, x, y, r, which, rot);
    flowerCentre(p, C, x, y, r, which);
  }

  function leaf(g, C, x, y, L, ang) {
    if (HIDE.has('flowers')) return;
    leafShape(g, C, x, y, L, ang);
  }

  function leafShape(g, C, x, y, L, ang) {
    const tr = `rotate(${ang} ${x} ${y})`;
    el('path', { d: `M${x},${y} Q${f1(x + L * 0.5)},${f1(y - L * 0.3)} ${x + L},${y} Q${f1(x + L * 0.5)},${f1(y + L * 0.3)} ${x},${y} Z`, fill: C.leaf, transform: tr }, g);
    el('path', { d: `M${x},${y} L${f1(x + L * 0.8)},${y}`, stroke: dark(C.leaf, 0.25), 'stroke-width': 0.7, opacity: 0.7, transform: tr }, g);
  }

  // Piped cream rosette.
  function rosette(g, x, y, r, color) {
    el('ellipse', { cx: x, cy: f1(y + r * 0.55), rx: f1(r * 1.05), ry: f1(r * 0.45), fill: '#4a2f40', opacity: 0.1 }, g);
    el('circle', { cx: x, cy: y, r, fill: dark(color, 0.06) }, g);
    el('path', {
      d: `M${f1(x - r * 0.7)},${f1(y + r * 0.1)} Q${f1(x - r * 0.6)},${f1(y - r * 0.8)} ${x},${f1(y - r * 0.6)} Q${f1(x + r * 0.7)},${f1(y - r * 0.4)} ${f1(x + r * 0.45)},${f1(y + r * 0.2)} Q${f1(x + r * 0.1)},${f1(y + r * 0.5)} ${f1(x - r * 0.2)},${f1(y + r * 0.05)}`,
      fill: 'none', stroke: light(color, 0.45), 'stroke-width': f1(r * 0.28), 'stroke-linecap': 'round'
    }, g);
    el('circle', { cx: f1(x - r * 0.3), cy: f1(y - r * 0.35), r: f1(r * 0.18), fill: '#ffffff', opacity: 0.5 }, g);
  }

  // Rosettes along the rim: back half (before candles) or front half.
  function rimRosettes(g, t, n, r, color, half) {
    const ry = RY(t.rx);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const front = Math.sin(a) > 0;
      if ((half === 'front') !== front) continue;
      rosette(g, f1(CX + Math.cos(a) * t.rx * 0.86), f1(t.y + Math.sin(a) * ry * 0.86 - r * 0.3), r, color);
    }
  }

  // Row of pearls along the front bottom edge of a tier.
  function pearls(g, t, r, color) {
    const ry = RY(t.rx);
    const y0 = t.y + t.h;
    const n = Math.floor((t.rx * 2) / (r * 2.1));
    spread(n, CX - t.rx + r, CX + t.rx - r).forEach((x) => {
      const y = frontY(CX, y0, t.rx, ry, x) - r * 0.6;
      el('circle', { cx: f1(x), cy: f1(y), r, fill: color }, g);
      el('circle', { cx: f1(x - r * 0.3), cy: f1(y - r * 0.35), r: f1(r * 0.35), fill: '#ffffff', opacity: 0.7 }, g);
    });
  }

  function dots(g, t, color, seed) {
    const r = prng(seed);
    const ry = RY(t.rx);
    for (let row = 0; row < 3; row++) {
      const n = 7;
      for (let i = 0; i < n; i++) {
        const u = -0.86 + (i + (row % 2) * 0.5) * (1.72 / (n - 0.5));
        if (Math.abs(u) > 0.9) continue;
        const x = CX + u * t.rx;
        const yTop = frontY(CX, t.y, t.rx, ry, x);
        const y = yTop + 14 + row * ((t.h - 24) / 2.2) + (r() - 0.5) * 2;
        el('ellipse', { cx: f1(x), cy: f1(y), rx: f1(4.2 * Math.sqrt(1 - u * u)), ry: 4.2, fill: color }, g);
      }
    }
  }

  function stripes(g, t, color) {
    const ry = RY(t.rx);
    for (let i = 0; i < 11; i++) {
      const u = -0.9 + i * 0.18;
      const x = CX + u * t.rx;
      const w = 7 * Math.sqrt(1 - u * u);
      const yt = frontY(CX, t.y, t.rx, ry, x);
      const yb = frontY(CX, t.y + t.h, t.rx, ry, x);
      el('path', { d: `M${f1(x - w / 2)},${f1(yt + 2)} H${f1(x + w / 2)} V${f1(yb)} H${f1(x - w / 2)} Z`, fill: color, opacity: 0.85 }, g);
    }
  }

  function goldLeaf(g, C, x, y, seed) {
    if (HIDE.has('gold')) return;
    const r = prng(seed);
    for (let i = 0; i < 9; i++) {
      const px = x + (r() - 0.5) * 34;
      const py = y + (r() - 0.5) * 30;
      const s = 3 + r() * 5;
      el('path', {
        d: `M${f1(px)},${f1(py)} l${f1(s)},${f1(s * 0.3)} l${f1(-s * 0.2)},${f1(s)} l${f1(-s)},${f1(-s * 0.4)} Z`,
        fill: i % 2 ? C.band[1] : C.band[0], opacity: 0.95
      }, g);
    }
  }

  function berries(g, C, t, n, seed) {
    const r = prng(seed);
    const ry = RY(t.rx);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r() * 0.4;
      pts.push({ x: CX + Math.cos(a) * t.rx * (0.55 + r() * 0.25), y: t.y + Math.sin(a) * ry * 0.55 - 3 });
    }
    pts.sort((a, b) => a.y - b.y).forEach((p, i) => {
      const rr = 4 + r() * 1.6;
      if (i % 3 === 0) leafShape(g, C, f1(p.x - 2), f1(p.y + 1), 8, 200 + r() * 60);
      el('circle', { cx: f1(p.x), cy: f1(p.y), r: f1(rr), fill: C.berry }, g);
      el('circle', { cx: f1(p.x - rr * 0.35), cy: f1(p.y - rr * 0.35), r: f1(rr * 0.3), fill: '#ffffff', opacity: 0.45 }, g);
    });
  }

  // Naked cake: sponge layers with cream filling, slightly see-through frosting.
  function nakedLayers(g, P, C, x0, layers) {
    layers.forEach((L) => {
      tier(g, P, L, L.kind === 'sponge' ? C.sponge : C.filling);
      if (L.kind === 'sponge') {
        const ry = RY(L.rx);
        el('path', {
          d: `M${CX - L.rx},${L.y + 2} V${L.y + L.h} A${L.rx},${f1(ry)} 0 0 0 ${CX + L.rx},${L.y + L.h} V${L.y + 2}`,
          fill: '#ffffff', opacity: 0.18
        }, g);
      }
    });
  }

  function ribbon(g, P, C, t) {
    const ry = RY(t.rx);
    // vertical ribbon on the front
    el('path', { d: `M${CX - 6},${f1(t.y + ry)} V${f1(t.y + t.h + ry)} H${CX + 6} V${f1(t.y + ry)} Z`, fill: C.ribbon, opacity: 0.92 }, g);
    band(g, t, t.h * 0.55, 9, C.ribbon);
  }

  function bow(g0, C, x, y) {
    const c = C.ribbon;
    const g = el('g', { transform: `translate(${x} ${y}) scale(1.45) translate(${-x} ${-y})` }, g0);
    el('path', { d: `M${x},${y} C${x - 26},${y - 20} ${x - 30},${y + 10} ${x},${y + 2} Z`, fill: c }, g);
    el('path', { d: `M${x},${y} C${x + 26},${y - 20} ${x + 30},${y + 10} ${x},${y + 2} Z`, fill: dark(c, 0.1) }, g);
    el('path', { d: `M${x - 2},${y + 2} L${x - 12},${y + 24} L${x - 5},${y + 21} L${x - 2},${y + 27} Z`, fill: c }, g);
    el('path', { d: `M${x + 2},${y + 2} L${x + 12},${y + 24} L${x + 5},${y + 21} L${x + 2},${y + 27} Z`, fill: dark(c, 0.1) }, g);
    el('circle', { cx: x, cy: y + 1, r: 4.5, fill: light(c, 0.15) }, g);
  }

  // ------------------------------------------------------------- styles

  // Each style draws plate + cake into `g` and returns the top tier (where the candles stand).
  const STYLES = {
    klassisch(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, C.bottom);
      sprinkles(g, C, B, 40, 2, 18);
      band(g, B, 14, 2.4, P.ref('band'));
      baseShadow(g, P, T);
      tier(g, P, T, C.top);
      drip(g, T, C.drip, 4);
      bloom(g, P, C, CX - 84, 214, 13, 'A', 0);
      bloom(g, P, C, CX - 64, 220, 9, 'B', 20);
      leaf(g, C, CX - 100, 218, 16, 160);
      leaf(g, C, CX - 56, 222, 14, 20);
      return T;
    },
    dreistoeckig(g, P, C) {
      const A = { y: 238, rx: 118, h: 58 };
      const B = { y: 186, rx: 90, h: 52 };
      const T = { y: 140, rx: 64, h: 46 };
      plate(g, P, C, 138);
      tier(g, P, A, C.bottom);
      band(g, A, 10, 2.4, P.ref('band'));
      baseShadow(g, P, B);
      tier(g, P, B, mix(C.bottom, C.top, 0.5));
      band(g, B, 9, 2.2, P.ref('band'));
      baseShadow(g, P, T);
      tier(g, P, T, C.top);
      band(g, T, 8, 2, P.ref('band'));
      bloom(g, P, C, CX + 58, 186, 11, 'A', 10);
      bloom(g, P, C, CX + 76, 198, 8, 'B', 30);
      bloom(g, P, C, CX + 92, 238, 12, 'A', 0);
      bloom(g, P, C, CX + 110, 246, 8, 'B', 0);
      leaf(g, C, CX + 46, 190, 12, 200);
      leaf(g, C, CX + 82, 244, 14, 210);
      leaf(g, C, CX + 112, 236, 12, -30);
      return T;
    },
    drip(g, P, C) {
      const T = { y: 152, rx: 96, h: 144 };
      plate(g, P, C, 128);
      tier(g, P, T, C.top);
      drip(g, T, C.drip, 9, 1.9);
      rimRosettes(g, T, 14, 7, C.bottom, 'back');
      topSprinkles(g, C, T, 26, 5);
      pearls(g, T, 3.6, light(C.bottom, 0.2));
      return { ...T, front: (fg) => rimRosettes(fg, T, 14, 7, C.bottom, 'front') };
    },
    naked(g, P, C) {
      const rx = 104;
      const layers = [
        { y: 262, rx, h: 34, kind: 'sponge' }, { y: 255, rx, h: 7, kind: 'fill' },
        { y: 221, rx, h: 34, kind: 'sponge' }, { y: 214, rx, h: 7, kind: 'fill' },
        { y: 180, rx, h: 34, kind: 'sponge' }
      ];
      plate(g, P, C, 130);
      nakedLayers(g, P, C, CX, layers);
      const T = { y: 180, rx, h: 116 };
      el('ellipse', { cx: CX, cy: T.y, rx: rx - 3, ry: f1(RY(rx) * 0.92), fill: light(C.filling, 0.2) }, g);
      berries(g, C, T, 9, 7);
      return T;
    },
    sahne(g, P, C) {
      const T = { y: 202, rx: 124, h: 94 };
      plate(g, P, C, 140);
      tier(g, P, T, C.bottom);
      band(g, T, 28, 3, P.ref('band'));
      pearls(g, T, 4, light(C.top, 0.25));
      rimRosettes(g, T, 18, 8, light(C.top, 0.15), 'back');
      return { ...T, front: (fg) => rimRosettes(fg, T, 18, 8, light(C.top, 0.15), 'front') };
    },
    streusel(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, light(C.bottom, 0.3));
      sprinkles(g, C, B, 110, 11, 8);
      baseShadow(g, P, T);
      tier(g, P, T, light(C.top, 0.5));
      sprinkles(g, C, T, 80, 12, 8);
      topSprinkles(g, C, T, 30, 13);
      pearls(g, B, 3.6, C.top);
      return T;
    },
    modern(g, P, C) {
      const T = { y: 150, rx: 88, h: 146 };
      plate(g, P, C, 120);
      tier(g, P, T, C.top, P.ombreSide(light(C.top, 0.3), dark(C.top, 0.25)));
      goldLeaf(g, C, CX + 30, 200, 21);
      bloom(g, P, C, CX - 70, 248, 15, 'A', 0);
      bloom(g, P, C, CX - 50, 262, 10, 'B', 25);
      bloom(g, P, C, CX - 86, 268, 9, 'B', 0);
      leaf(g, C, CX - 98, 252, 16, 170);
      leaf(g, C, CX - 40, 252, 14, -20);
      return T;
    },
    tupfen(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, C.bottom);
      dots(g, B, C.top, 31);
      pearls(g, B, 3.4, light(C.top, 0.4));
      baseShadow(g, P, T);
      tier(g, P, T, C.top);
      stripes(g, T, light(C.bottom, 0.1));
      pearls(g, T, 3, light(C.bottom, 0.2));
      return T;
    },
    ombre(g, P, C) {
      const A = { y: 238, rx: 116, h: 58 };
      const B = { y: 186, rx: 90, h: 52 };
      const T = { y: 140, rx: 66, h: 46 };
      plate(g, P, C, 136);
      tier(g, P, A, dark(C.top, 0.18));
      baseShadow(g, P, B);
      tier(g, P, B, C.top);
      baseShadow(g, P, T);
      tier(g, P, T, light(C.top, 0.45));
      rimRosettes(g, T, 12, 6, light(C.top, 0.7), 'back');
      return { ...T, front: (fg) => rimRosettes(fg, T, 12, 6, light(C.top, 0.7), 'front') };
    },
    blumen(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, C.bottom);
      band(g, B, 10, 2.2, P.ref('band'));
      baseShadow(g, P, T);
      tier(g, P, T, C.top);
      // wreath at the foot of the top tier (front half)
      const ry = RY(T.rx);
      const n = 11;
      for (let i = 0; i < n; i++) {
        const u = -0.95 + (i / (n - 1)) * 1.9;
        const x = CX + u * T.rx;
        const y = frontY(CX, T.y + T.h, T.rx, ry, x) - 2;
        if (i % 2 === 0) leaf(g, C, f1(x), f1(y + 2), 11, u < 0 ? 160 : 20);
        bloom(g, P, C, f1(x), f1(y), i % 2 ? 7 : 9, i % 3 === 0 ? 'B' : 'A', i * 17);
      }
      bloom(g, P, C, CX + 92, 290, 9, 'A', 0);
      leaf(g, C, CX + 100, 292, 12, -10);
      return T;
    },
    schleife(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, C.bottom);
      ribbon(g, P, C, B);
      baseShadow(g, P, T);
      tier(g, P, T, C.top);
      ribbon(g, P, C, T);
      return { ...T, front: (fg) => bow(fg, C, CX, f1(T.y + T.h * 0.45 + RY(T.rx) - 4)) };
    }
  };

  // ------------------------------------------------------------- candles

  function candleLayout(n, T) {
    const ry = RY(T.rx);
    if (n <= 5) {
      const w = n === 1 ? 0 : T.rx * Math.min(0.62, 0.16 * (n - 1));
      return spread(n, CX - w, CX + w).map((x) => ({ x, base: T.y + ry * 0.05, h: 38, back: false }));
    }
    return spread(n, CX - T.rx * 0.74, CX + T.rx * 0.74).map((x, i) => {
      const back = i % 2 === 1;
      return { x, base: back ? T.y - ry * 0.4 : T.y + ry * 0.3, h: back ? 40 : 35, back };
    });
  }

  function drawCandle(g, P, c, color) {
    const { x, base, h } = c;
    const top = base - h;
    const node = el('g', { class: 'candle' }, g);
    el('circle', { class: 'glow', cx: f1(x), cy: f1(top - 3.5 - 7), r: 13, fill: P.ref('glow') }, node);
    el('ellipse', { cx: f1(x), cy: f1(base + 0.5), rx: 4, ry: 1.3, fill: '#4a2f40', opacity: 0.15 }, node);
    el('rect', { x: f1(x - 2.5), y: f1(top), width: 5, height: h, rx: 1.4, fill: color }, node);
    el('rect', { x: f1(x + 0.6), y: f1(top), width: 1.9, height: h, rx: 0.9, fill: dark(color, 0.12) }, node);
    el('rect', { x: f1(x - 1.8), y: f1(top + 2), width: 1, height: h - 4, rx: 0.5, fill: '#ffffff', opacity: 0.7 }, node);
    el('line', { class: 'wick', x1: f1(x), y1: f1(top), x2: f1(x), y2: f1(top - 4.5) }, node);

    const fb = top - 3.5;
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

  // ------------------------------------------------------------- public

  /* Draw a complete cake into a new <svg>.
     opts: { style, palette, candles, colors ("top=#..;bg=#.." or object), hide ("flowers,gold" or Set) }
     -> { svg, candles: [{g, x, wickTop}], top, colors } */
  function draw(opts) {
    const C = palette(opts.palette, opts.colors);
    HIDE = opts.hide instanceof Set ? opts.hide : parseHide(opts.hide);
    const S = style(opts.style);
    const n = Math.min(15, Math.max(1, opts.candles || 5));
    const svg = el('svg', { viewBox: VIEWBOX, focusable: 'false' });
    const P = painter(svg, C);
    const cake = el('g', {}, svg);
    const T = (STYLES[S.id] || STYLES.klassisch)(cake, P, C);

    const layout = candleLayout(n, T).map((c, i) => ({ ...c, i }));
    const gCandles = el('g', {}, svg);
    const drawn = new Array(n);
    [...layout]
      .sort((a, b) => (a.back === b.back ? a.x - b.x : a.back ? -1 : 1))
      .forEach((c) => { drawn[c.i] = drawCandle(gCandles, P, c, C.candles[c.i % C.candles.length]); });
    if (T.front) T.front(el('g', {}, svg));
    return { svg, candles: drawn, top: T, colors: C };
  }

  window.BdayCake = { options: OPTIONS, palette, style, applyTheme, draw, parseColors, parseHide, colorFrom };

  // On the page: apply the palette (and own colours) before the first paint.
  const root = document.documentElement;
  // Own page colours (background, text …) apply even with "only the cake":
  // then on top of the default palette.
  const own = parseColors(root.dataset.colors);
  const ownPage = (OPTIONS.colors || []).some((c) => c.page && own[c.id]);
  if (root.dataset.palette && root.dataset.scope === 'page') applyTheme(root, root.dataset.palette, own);
  else if (root.dataset.palette && ownPage) applyTheme(root, OPTIONS.defaults.palette, own);
  for (const h of parseHide(root.dataset.hide)) root.classList.add(`no-${h}`);
})();
