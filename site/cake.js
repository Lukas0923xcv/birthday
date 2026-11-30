/* Cake drawing and colour themes for the "Klassisch" design.
   Shared by the page itself (app.js), the gallery and the cake editor in the
   admin console. Needs options.js (window.BDAY_OPTIONS, from options.json) and
   optionally custom.js (window.BDAY_CUSTOM: a cake painted in the editor).
   Loaded in <head> without defer: it applies the colour palette to the page
   before the first paint, so there is no flash of the default colours.
   CSP-safe: only SVG attributes and CSS custom properties via the CSSOM.

   Painting model (editor): every drawn shape belongs to a *part* ("tier2",
   "flowers", "candles" …) and has an index inside it. A painted cake stores
   colours in `fills`: "part" colours the whole part, "part#i" one shape,
   "flowers#i.k" a single petal. Shading (gradients, highlights) is always
   derived from the base colour, so a fill keeps the 3D look. */
(() => {
  'use strict';

  const OPTIONS = window.BDAY_OPTIONS || { defaults: {}, styles: [], palettes: [] };
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const CX = 160;
  const VIEWBOX = '10 46 300 280';
  const RY = (rx) => rx * 0.13;
  const HEX_RE = /^#[0-9a-f]{6}$/i;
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

  const byId = (list, id) => (list || []).find((x) => x.id === id);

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

  // ------------------------------------------------------------- paint state

  // Set per draw(): switched-off decoration, painted colours, editor mode.
  let HIDE = new Set();
  let FILLS = {};
  let EDITOR = false;
  let COUNT = {};

  const next = (part) => (COUNT[part] = (COUNT[part] === undefined ? 0 : COUNT[part] + 1));
  const valid = (c) => (typeof c === 'string' && HEX_RE.test(c) ? c.toLowerCase() : null);
  // Painted colour of one shape: "part#i" beats "part".
  const painted = (part, idx) => valid(FILLS[`${part}#${idx}`]) || valid(FILLS[part]);

  // Group a shape so the editor can find its part/index and colour.
  function shape(parent, part, idx, color) {
    if (!EDITOR) return parent;
    const g = el('g', { 'data-part': part }, parent);
    if (idx !== undefined && idx !== null) g.setAttribute('data-idx', String(idx));
    if (color) g.setAttribute('data-color', color);
    return g;
  }
  // Shadows and highlights must not catch editor clicks.
  const deco = (node) => { if (EDITOR) node.setAttribute('pointer-events', 'none'); return node; };

  // ------------------------------------------------------------- painter

  // One painter per drawing: gradient ids are unique, so many cakes can live
  // on one page (gallery, editor) without borrowing each other's colours.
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

    function cached(key, make) {
      if (!grads.has(key)) {
        const gid = `${id}-g${grads.size}`;
        make(gid);
        grads.set(key, `url(#${gid})`);
      }
      return grads.get(key);
    }
    // Side gradient for a tier colour (light from the left).
    const side = (color) => cached(`side:${color}`, (gid) => stops(el('linearGradient', { id: gid, x1: 0, x2: 1 }, d), [
      ['0', light(color, 0.35)], ['.18', light(color, 0.18)], ['.6', color], ['1', dark(color, 0.16)]
    ]));
    // Vertical ombré side: top colour fading into the bottom colour.
    const ombreSide = (topColor, bottomColor) => cached(`omb:${topColor}>${bottomColor}`, (gid) =>
      stops(el('linearGradient', { id: gid, x1: 0, x2: 0, y1: 0, y2: 1 }, d), [['0', topColor], ['1', bottomColor]]));
    // Petal gradient from one painted colour.
    const petal = (color) => cached(`petal:${color}`, (gid) =>
      stops(el('radialGradient', { id: gid, cx: '.5', cy: '.55', r: '.6' }, d),
        [['0', dark(color, 0.12)], ['.55', color], ['1', light(color, 0.6)]]));
    // Metallic band gradient from one painted colour.
    const metal = (color) => cached(`metal:${color}`, (gid) =>
      stops(el('linearGradient', { id: gid, x1: 0, x2: 1 }, d), [['0', light(color, 0.35)], ['.5', color], ['1', dark(color, 0.25)]]));

    return { ref, side, ombreSide, petal, metal };
  }

  // ------------------------------------------------------------- parts

  function plate(g, P, C, rx) {
    const y = 296;
    const ry = rx * 0.1;
    deco(el('ellipse', { cx: CX + 4, cy: f1(y + ry + 4), rx: f1(rx * 1.02), ry: f1(ry * 1.3), fill: C.shadow, opacity: 0.2, filter: P.ref('soft') }, g));
    const own = painted('plate');
    const top = own || C.plate;
    const s = shape(g, 'plate', null, top);
    el('path', { d: `M${CX - rx},${y} A${rx},${f1(ry)} 0 0 0 ${CX + rx},${y} V${y + 5} A${rx},${f1(ry)} 0 0 1 ${CX - rx},${y + 5} Z`, fill: own ? dark(own, 0.08) : C.plateRim }, s);
    el('ellipse', { cx: CX, cy: y, rx, ry: f1(ry), fill: top }, s);
  }

  // A tier; `part` is "tier1" (bottom) … "tier3" or "sponge"/"filling" with an index.
  // `sideFor(color)` overrides the side gradient (ombré).
  function tier(g, P, t, color, part, idx, sideFor) {
    const ry = RY(t.rx);
    const own = painted(part, idx);
    const c = own || color;
    const s = shape(g, part, idx, c);
    el('path', {
      d: `M${CX - t.rx},${t.y} V${t.y + t.h} A${t.rx},${f1(ry)} 0 0 0 ${CX + t.rx},${t.y + t.h} V${t.y} Z`,
      fill: sideFor ? sideFor(c) : P.side(c)
    }, s);
    el('ellipse', { cx: CX, cy: t.y, rx: t.rx, ry: f1(ry), fill: light(c, 0.28) }, s);
    deco(el('ellipse', { cx: f1(CX - t.rx * 0.15), cy: f1(t.y - ry * 0.1), rx: f1(t.rx * 0.6), ry: f1(ry * 0.45), fill: '#ffffff', opacity: 0.22 }, s));
  }

  function baseShadow(g, P, t) {
    const ry = RY(t.rx);
    deco(el('ellipse', { cx: f1(CX + t.rx * 0.06), cy: f1(t.y + t.h + ry * 0.25), rx: t.rx, ry: f1(ry), fill: '#4a2f40', opacity: 0.16, filter: P.ref('soft') }, g));
  }

  // A horizontal band around a tier, `offset` above its bottom edge.
  // Gold bands are part "band" (switch "gold"), ribbons part "ribbon".
  function band(g, P, t, offset, w, part, base) {
    if (part === 'band' && HIDE.has('gold')) return;
    const idx = next(part);
    const own = painted(part, idx);
    let fill;
    if (part === 'band') fill = own ? P.metal(own) : P.ref('band');
    else fill = own || base;
    const ry = f1(RY(t.rx));
    const y = t.y + t.h - offset;
    const s = shape(g, part, idx, own || base);
    el('path', {
      d: `M${CX - t.rx},${y} A${t.rx},${ry} 0 0 0 ${CX + t.rx},${y} V${y + w} A${t.rx},${ry} 0 0 1 ${CX - t.rx},${y + w} Z`,
      fill
    }, s);
  }

  // Colour of sprinkle `idx`: one painted sprinkle, else the painted part
  // colour in four shades, else the palette list. `pick` is always consumed,
  // so painting never moves the sprinkles.
  function sprinkleColor(C, idx, pick, list) {
    const one = valid(FILLS[`sprinkles#${idx}`]);
    if (one) return one;
    const all = valid(FILLS.sprinkles);
    const colors = all ? [all, light(all, 0.45), dark(all, 0.2), '#ffffff'] : (list || C.sprinkles);
    return colors[Math.floor(pick * colors.length)];
  }

  function sprinkles(g, C, t, n, seed, bottomGap) {
    if (HIDE.has('sprinkles')) return;
    const r = prng(seed);
    const ry = RY(t.rx);
    for (let i = 0; i < n; i++) {
      const x = CX - t.rx * 0.9 + r() * t.rx * 1.8;
      const top = frontY(CX, t.y, t.rx, ry, x) + 10;
      const y = top + r() * Math.max(0, t.y + t.h - bottomGap - top);
      const idx = next('sprinkles');
      const color = sprinkleColor(C, idx, r());
      el('rect', {
        x: f1(x), y: f1(y), width: 5.5, height: 2, rx: 1, fill: color,
        transform: `rotate(${Math.round(r() * 180)} ${f1(x)} ${f1(y)})`
      }, shape(g, 'sprinkles', idx, color));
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
      const idx = next('sprinkles');
      const color = sprinkleColor(C, idx, r());
      el('rect', {
        x: f1(x), y: f1(y), width: 4.5, height: 1.6, rx: 0.8, fill: color,
        transform: `rotate(${Math.round(r() * 180)} ${f1(x)} ${f1(y)})`
      }, shape(g, 'sprinkles', idx, color));
    }
  }

  function drip(g, t, color, seed, scale) {
    const r = prng(seed);
    const ry = RY(t.rx);
    const sc = scale || 1;
    const c = painted('drip') || color;
    const s = shape(g, 'drip', null, c);
    const lengths = [8, 14, 20, 11, 24, 9].map((v) => v * sc);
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
    el('path', { d: dd, fill: c }, s);
    el('ellipse', { cx: CX, cy: t.y, rx: t.rx, ry: f1(ry), fill: light(c, 0.25) }, s);
    const xa = CX - t.rx * 0.8;
    const xb = CX - t.rx * 0.2;
    deco(el('path', {
      d: `M${f1(xa)},${f1(frontY(CX, t.y, t.rx, ry, xa) + 3)} A${t.rx},${f1(ry)} 0 0 0 ${f1(xb)},${f1(frontY(CX, t.y, t.rx, ry, xb) + 3)}`,
      fill: 'none', stroke: '#ffffff', 'stroke-width': 1.6, opacity: 0.55, 'stroke-linecap': 'round'
    }, s));
  }

  // A peony: 8 outer + 5 inner petals and a centre. Petal k of flower i can be
  // painted alone ("flowers#i.k"), the whole flower ("flowers#i") or all ("flowers").
  function bloom(g, P, C, x, y, r, which, rot) {
    if (HIDE.has('flowers')) return;
    const i = next('flowers');
    deco(el('ellipse', { cx: x + 1.5, cy: f1(y + r * 0.55), rx: r, ry: f1(r * 0.45), fill: '#4a2f40', opacity: 0.14, filter: P.ref('soft') }, g));
    const p = el('g', { transform: `rotate(${rot || 0} ${x} ${y})` }, g);
    const whole = valid(FILLS[`flowers#${i}`]) || valid(FILLS.flowers);
    const base = which === 'B' ? C.flowerB[1] : C.flowerA[1];
    const petalFill = (k) => {
      const own = valid(FILLS[`flowers#${i}.${k}`]) || whole;
      return { fill: own ? P.petal(own) : P.ref(which === 'B' ? 'flowerB' : 'flowerA'), color: own || base };
    };
    for (let k = 0; k < 13; k++) {
      const outer = k < 8;
      const f = petalFill(k);
      const s = shape(p, 'flowers', `${i}.${k}`, f.color);
      el('ellipse', outer
        ? { cx: x, cy: f1(y - r * 0.55), rx: f1(r * 0.5), ry: f1(r * 0.55), fill: f.fill, transform: `rotate(${45 * k} ${x} ${y})` }
        : { cx: x, cy: f1(y - r * 0.3), rx: f1(r * 0.36), ry: f1(r * 0.38), fill: f.fill, opacity: 0.95, transform: `rotate(${72 * (k - 8) + 20} ${x} ${y})` }, s);
    }
    const centre = valid(FILLS[`flowers#${i}.c`]) || (whole ? dark(whole, 0.3)
      : (which === 'B' ? dark(C.flowerB[0], 0.15) : dark(C.flowerA[0], 0.1)));
    el('circle', { cx: x, cy: y, r: f1(r * 0.22), fill: centre, opacity: 0.85 }, shape(p, 'flowers', `${i}.c`, centre));
  }

  function leaf(g, C, x, y, L, ang) {
    if (HIDE.has('flowers')) return;
    leafShape(g, C, x, y, L, ang);
  }

  function leafShape(g, C, x, y, L, ang) {
    const idx = next('leaves');
    const c = painted('leaves', idx) || C.leaf;
    const s = shape(g, 'leaves', idx, c);
    const tr = `rotate(${ang} ${x} ${y})`;
    el('path', { d: `M${x},${y} Q${f1(x + L * 0.5)},${f1(y - L * 0.3)} ${x + L},${y} Q${f1(x + L * 0.5)},${f1(y + L * 0.3)} ${x},${y} Z`, fill: c, transform: tr }, s);
    el('path', { d: `M${x},${y} L${f1(x + L * 0.8)},${y}`, stroke: dark(c, 0.25), 'stroke-width': 0.7, opacity: 0.7, transform: tr }, s);
  }

  // Piped cream rosette (part "rosettes").
  function rosette(g, x, y, r, color) {
    const idx = next('rosettes');
    const c = painted('rosettes', idx) || color;
    deco(el('ellipse', { cx: x, cy: f1(y + r * 0.55), rx: f1(r * 1.05), ry: f1(r * 0.45), fill: '#4a2f40', opacity: 0.1 }, g));
    const s = shape(g, 'rosettes', idx, c);
    el('circle', { cx: x, cy: y, r, fill: dark(c, 0.06) }, s);
    el('path', {
      d: `M${f1(x - r * 0.7)},${f1(y + r * 0.1)} Q${f1(x - r * 0.6)},${f1(y - r * 0.8)} ${x},${f1(y - r * 0.6)} Q${f1(x + r * 0.7)},${f1(y - r * 0.4)} ${f1(x + r * 0.45)},${f1(y + r * 0.2)} Q${f1(x + r * 0.1)},${f1(y + r * 0.5)} ${f1(x - r * 0.2)},${f1(y + r * 0.05)}`,
      fill: 'none', stroke: light(c, 0.45), 'stroke-width': f1(r * 0.28), 'stroke-linecap': 'round'
    }, s);
    deco(el('circle', { cx: f1(x - r * 0.3), cy: f1(y - r * 0.35), r: f1(r * 0.18), fill: '#ffffff', opacity: 0.5 }, s));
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
      const idx = next('pearls');
      const c = painted('pearls', idx) || color;
      const y = frontY(CX, y0, t.rx, ry, x) - r * 0.6;
      const s = shape(g, 'pearls', idx, c);
      el('circle', { cx: f1(x), cy: f1(y), r, fill: c }, s);
      deco(el('circle', { cx: f1(x - r * 0.3), cy: f1(y - r * 0.35), r: f1(r * 0.35), fill: '#ffffff', opacity: 0.7 }, s));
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
        const idx = next('dots');
        const c = painted('dots', idx) || color;
        el('ellipse', { cx: f1(x), cy: f1(y), rx: f1(4.2 * Math.sqrt(1 - u * u)), ry: 4.2, fill: c }, shape(g, 'dots', idx, c));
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
      const idx = next('stripes');
      const c = painted('stripes', idx) || color;
      el('path', { d: `M${f1(x - w / 2)},${f1(yt + 2)} H${f1(x + w / 2)} V${f1(yb)} H${f1(x - w / 2)} Z`, fill: c, opacity: 0.85 }, shape(g, 'stripes', idx, c));
    }
  }

  function goldLeaf(g, C, x, y, seed) {
    if (HIDE.has('gold')) return;
    const r = prng(seed);
    const all = valid(FILLS.goldleaf);
    for (let i = 0; i < 9; i++) {
      const px = x + (r() - 0.5) * 34;
      const py = y + (r() - 0.5) * 30;
      const s = 3 + r() * 5;
      const idx = next('goldleaf');
      const c = valid(FILLS[`goldleaf#${idx}`]) || (all ? (i % 2 ? all : light(all, 0.3)) : (i % 2 ? C.band[1] : C.band[0]));
      el('path', {
        d: `M${f1(px)},${f1(py)} l${f1(s)},${f1(s * 0.3)} l${f1(-s * 0.2)},${f1(s)} l${f1(-s)},${f1(-s * 0.4)} Z`,
        fill: c, opacity: 0.95
      }, shape(g, 'goldleaf', idx, c));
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
      const idx = next('berries');
      const c = painted('berries', idx) || C.berry;
      const s = shape(g, 'berries', idx, c);
      el('circle', { cx: f1(p.x), cy: f1(p.y), r: f1(rr), fill: c }, s);
      deco(el('circle', { cx: f1(p.x - rr * 0.35), cy: f1(p.y - rr * 0.35), r: f1(rr * 0.3), fill: '#ffffff', opacity: 0.45 }, s));
    });
  }

  // Naked cake: sponge layers with cream filling, slightly see-through frosting.
  function nakedLayers(g, P, C, layers) {
    const n = { sponge: 0, fill: 0 };
    layers.forEach((L) => {
      const sponge = L.kind === 'sponge';
      const idx = n[L.kind]++;
      tier(g, P, L, sponge ? C.sponge : C.filling, sponge ? 'sponge' : 'filling', idx);
      if (sponge) {
        const ry = RY(L.rx);
        deco(el('path', {
          d: `M${CX - L.rx},${L.y + 2} V${L.y + L.h} A${L.rx},${f1(ry)} 0 0 0 ${CX + L.rx},${L.y + L.h} V${L.y + 2}`,
          fill: '#ffffff', opacity: 0.18
        }, g));
      }
    });
  }

  function ribbon(g, P, C, t) {
    const ry = RY(t.rx);
    // vertical ribbon on the front
    const idx = next('ribbon');
    const c = painted('ribbon', idx) || C.ribbon;
    el('path', { d: `M${CX - 6},${f1(t.y + ry)} V${f1(t.y + t.h + ry)} H${CX + 6} V${f1(t.y + ry)} Z`, fill: c, opacity: 0.92 },
      shape(g, 'ribbon', idx, c));
    band(g, P, t, t.h * 0.55, 9, 'ribbon', C.ribbon);
  }

  function bow(g0, C, x, y) {
    const idx = next('ribbon');
    const c = painted('ribbon', idx) || C.ribbon;
    const g = el('g', { transform: `translate(${x} ${y}) scale(1.45) translate(${-x} ${-y})` }, shape(g0, 'ribbon', idx, c));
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
      tier(g, P, B, C.bottom, 'tier1');
      sprinkles(g, C, B, 40, 2, 18);
      band(g, P, B, 14, 2.4, 'band');
      baseShadow(g, P, T);
      tier(g, P, T, C.top, 'tier2');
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
      tier(g, P, A, C.bottom, 'tier1');
      band(g, P, A, 10, 2.4, 'band');
      baseShadow(g, P, B);
      tier(g, P, B, mix(C.bottom, C.top, 0.5), 'tier2');
      band(g, P, B, 9, 2.2, 'band');
      baseShadow(g, P, T);
      tier(g, P, T, C.top, 'tier3');
      band(g, P, T, 8, 2, 'band');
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
      tier(g, P, T, C.top, 'tier1');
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
      nakedLayers(g, P, C, layers);
      const T = { y: 180, rx, h: 116 };
      const cream = painted('cream') || light(C.filling, 0.2);
      el('ellipse', { cx: CX, cy: T.y, rx: rx - 3, ry: f1(RY(rx) * 0.92), fill: cream }, shape(g, 'cream', null, cream));
      berries(g, C, T, 9, 7);
      return T;
    },
    sahne(g, P, C) {
      const T = { y: 202, rx: 124, h: 94 };
      plate(g, P, C, 140);
      tier(g, P, T, C.bottom, 'tier1');
      band(g, P, T, 28, 3, 'band');
      pearls(g, T, 4, light(C.top, 0.25));
      rimRosettes(g, T, 18, 8, light(C.top, 0.15), 'back');
      return { ...T, front: (fg) => rimRosettes(fg, T, 18, 8, light(C.top, 0.15), 'front') };
    },
    streusel(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, light(C.bottom, 0.3), 'tier1');
      sprinkles(g, C, B, 110, 11, 8);
      baseShadow(g, P, T);
      tier(g, P, T, light(C.top, 0.5), 'tier2');
      sprinkles(g, C, T, 80, 12, 8);
      topSprinkles(g, C, T, 30, 13);
      pearls(g, B, 3.6, C.top);
      return T;
    },
    modern(g, P, C) {
      const T = { y: 150, rx: 88, h: 146 };
      plate(g, P, C, 120);
      tier(g, P, T, C.top, 'tier1', null, (c) => P.ombreSide(light(c, 0.3), dark(c, 0.25)));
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
      tier(g, P, B, C.bottom, 'tier1');
      dots(g, B, C.top, 31);
      pearls(g, B, 3.4, light(C.top, 0.4));
      baseShadow(g, P, T);
      tier(g, P, T, C.top, 'tier2');
      stripes(g, T, light(C.bottom, 0.1));
      pearls(g, T, 3, light(C.bottom, 0.2));
      return T;
    },
    ombre(g, P, C) {
      const A = { y: 238, rx: 116, h: 58 };
      const B = { y: 186, rx: 90, h: 52 };
      const T = { y: 140, rx: 66, h: 46 };
      plate(g, P, C, 136);
      tier(g, P, A, dark(C.top, 0.18), 'tier1');
      baseShadow(g, P, B);
      tier(g, P, B, C.top, 'tier2');
      baseShadow(g, P, T);
      tier(g, P, T, light(C.top, 0.45), 'tier3');
      rimRosettes(g, T, 12, 6, light(C.top, 0.7), 'back');
      return { ...T, front: (fg) => rimRosettes(fg, T, 12, 6, light(C.top, 0.7), 'front') };
    },
    blumen(g, P, C) {
      const B = { y: 214, rx: 112, h: 82 };
      const T = { y: 138, rx: 80, h: 76 };
      plate(g, P, C, 136);
      tier(g, P, B, C.bottom, 'tier1');
      band(g, P, B, 10, 2.2, 'band');
      baseShadow(g, P, T);
      tier(g, P, T, C.top, 'tier2');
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
      tier(g, P, B, C.bottom, 'tier1');
      ribbon(g, P, C, B);
      baseShadow(g, P, T);
      tier(g, P, T, C.top, 'tier2');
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

  function candleColor(C, i) {
    const one = valid(FILLS[`candles#${i}`]);
    if (one) return one;
    const all = valid(FILLS.candles);
    const list = all ? [all, light(all, 0.55)] : C.candles;
    return list[i % list.length];
  }

  function drawCandle(g, P, c, color) {
    const { x, base, h } = c;
    const top = base - h;
    const node = el('g', { class: 'candle' }, g);
    if (EDITOR) { node.setAttribute('data-part', 'candles'); node.setAttribute('data-idx', String(c.i)); node.setAttribute('data-color', color); }
    deco(el('circle', { class: 'glow', cx: f1(x), cy: f1(top - 3.5 - 7), r: 13, fill: P.ref('glow') }, node));
    deco(el('ellipse', { cx: f1(x), cy: f1(base + 0.5), rx: 4, ry: 1.3, fill: '#4a2f40', opacity: 0.15 }, node));
    el('rect', { x: f1(x - 2.5), y: f1(top), width: 5, height: h, rx: 1.4, fill: color }, node);
    el('rect', { x: f1(x + 0.6), y: f1(top), width: 1.9, height: h, rx: 0.9, fill: dark(color, 0.12) }, node);
    deco(el('rect', { x: f1(x - 1.8), y: f1(top + 2), width: 1, height: h - 4, rx: 0.5, fill: '#ffffff', opacity: 0.7 }, node));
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

  // ------------------------------------------------------------- stickers

  // Every sticker is drawn around (0, 0), roughly 24 units wide, in colour c.
  const STICKERS = {
    heart(g, c) {
      el('path', { d: 'M0,7 C-9,0 -11,-7 -6,-9.5 C-2.5,-11 0,-8 0,-6 C0,-8 2.5,-11 6,-9.5 C11,-7 9,0 0,7 Z', fill: c }, g);
      el('ellipse', { cx: -4.5, cy: -6, rx: 2, ry: 1.3, fill: '#ffffff', opacity: 0.4, transform: 'rotate(-30 -4.5 -6)' }, g);
    },
    star(g, c) {
      const pts = [];
      for (let k = 0; k < 10; k++) {
        const a = -Math.PI / 2 + (k * Math.PI) / 5;
        const rr = k % 2 ? 4.6 : 11;
        pts.push(`${f1(Math.cos(a) * rr)},${f1(Math.sin(a) * rr)}`);
      }
      el('polygon', { points: pts.join(' '), fill: c, stroke: dark(c, 0.15), 'stroke-width': 0.6, 'stroke-linejoin': 'round' }, g);
    },
    sparkle(g, c) {
      el('path', { d: 'M0,-12 C1,-3 3,-1 12,0 C3,1 1,3 0,12 C-1,3 -3,1 -12,0 C-3,-1 -1,-3 0,-12 Z', fill: c }, g);
      el('circle', { cx: 0, cy: 0, r: 1.6, fill: '#ffffff', opacity: 0.7 }, g);
    },
    rose(g, c, P) {
      const fill = P.petal(c);
      for (let k = 0; k < 8; k++) el('ellipse', { cx: 0, cy: -5, rx: 4.5, ry: 5, fill, transform: `rotate(${45 * k})` }, g);
      for (let k = 0; k < 5; k++) el('ellipse', { cx: 0, cy: -2.7, rx: 3.2, ry: 3.4, fill, opacity: 0.95, transform: `rotate(${72 * k + 20})` }, g);
      el('circle', { cx: 0, cy: 0, r: 2, fill: dark(c, 0.3), opacity: 0.85 }, g);
    },
    strawberry(g, c) {
      el('path', { d: 'M0,11 C-8,5 -10,-3 -6.5,-6.5 C-3.5,-9 3.5,-9 6.5,-6.5 C10,-3 8,5 0,11 Z', fill: c }, g);
      for (const [x, y] of [[-3, -2], [2.5, -3], [-1, 2], [3.5, 2], [-4, 3.5], [0.5, 6]]) {
        el('ellipse', { cx: x, cy: y, rx: 0.6, ry: 0.9, fill: '#fbe3a1' }, g);
      }
      el('path', { d: 'M-7,-6.5 L-2.5,-8.5 L0,-12 L2.5,-8.5 L7,-6.5 L2.5,-5.6 L0,-4.5 L-2.5,-5.6 Z', fill: '#4f8a4a' }, g);
    },
    cherry(g, c) {
      el('path', { d: 'M-4,3 Q-2,-6 3,-11 M5,4 Q4,-4 3,-11', fill: 'none', stroke: '#5b7a3a', 'stroke-width': 1.1, 'stroke-linecap': 'round' }, g);
      el('path', { d: 'M3,-11 Q8,-13 10,-9 Q6,-8 3,-11 Z', fill: '#6f9f5f' }, g);
      for (const [x, y] of [[-4.5, 5], [5, 6]]) {
        el('circle', { cx: x, cy: y, r: 5, fill: c }, g);
        el('circle', { cx: x - 1.8, cy: y - 1.8, r: 1.3, fill: '#ffffff', opacity: 0.5 }, g);
      }
    },
    macaron(g, c) {
      el('ellipse', { cx: 0, cy: 3.5, rx: 11, ry: 5, fill: dark(c, 0.06) }, g);
      el('rect', { x: -10, y: -1.5, width: 20, height: 4, rx: 2, fill: light(c, 0.7) }, g);
      el('ellipse', { cx: 0, cy: -3.5, rx: 11, ry: 5.5, fill: c }, g);
      el('ellipse', { cx: -3, cy: -5, rx: 4, ry: 1.4, fill: '#ffffff', opacity: 0.35 }, g);
    },
    butterfly(g, c) {
      el('ellipse', { cx: -5.5, cy: -4, rx: 6, ry: 7, fill: c, transform: 'rotate(-25 -5.5 -4)' }, g);
      el('ellipse', { cx: 5.5, cy: -4, rx: 6, ry: 7, fill: c, transform: 'rotate(25 5.5 -4)' }, g);
      el('ellipse', { cx: -4, cy: 5, rx: 4, ry: 5, fill: light(c, 0.3), transform: 'rotate(20 -4 5)' }, g);
      el('ellipse', { cx: 4, cy: 5, rx: 4, ry: 5, fill: light(c, 0.3), transform: 'rotate(-20 4 5)' }, g);
      el('rect', { x: -1, y: -9, width: 2, height: 17, rx: 1, fill: dark(c, 0.55) }, g);
      el('path', { d: 'M-0.5,-9 Q-3,-13 -5,-13 M0.5,-9 Q3,-13 5,-13', fill: 'none', stroke: dark(c, 0.55), 'stroke-width': 0.7 }, g);
    },
    crown(g, c) {
      el('path', { d: 'M-11,6 L-11,-5 L-5.5,0.5 L0,-9 L5.5,0.5 L11,-5 L11,6 Z', fill: c, stroke: dark(c, 0.2), 'stroke-width': 0.6, 'stroke-linejoin': 'round' }, g);
      el('rect', { x: -11, y: 6, width: 22, height: 3.5, rx: 1, fill: dark(c, 0.15) }, g);
      for (const [x, y] of [[-11, -5], [0, -9], [11, -5]]) el('circle', { cx: x, cy: y, r: 1.6, fill: '#e05a7a' }, g);
    },
    balloon(g, c) {
      el('path', { d: 'M0,7 Q-2,11 1,14 T0,20', fill: 'none', stroke: '#8a8078', 'stroke-width': 0.7 }, g);
      el('ellipse', { cx: 0, cy: -3, rx: 7.5, ry: 9.5, fill: c }, g);
      el('path', { d: 'M-1.6,6.2 L0,6.5 L1.6,6.2 L0,8.5 Z', fill: dark(c, 0.1) }, g);
      el('ellipse', { cx: -3, cy: -7, rx: 1.8, ry: 3, fill: '#ffffff', opacity: 0.45, transform: 'rotate(-20 -3 -7)' }, g);
    },
    bunting(g, c) {
      el('path', { d: 'M-15,-6 Q0,2 15,-6', fill: 'none', stroke: '#8a7a6a', 'stroke-width': 0.8 }, g);
      const cols = [c, light(c, 0.45), dark(c, 0.15), light(c, 0.2)];
      [-11, -5.5, 0, 5.5, 11].forEach((x, k) => {
        const y = -6 + (1 - (x / 15) ** 2) * 4;
        el('path', { d: `M${x - 2.6},${f1(y)} L${x + 2.6},${f1(y)} L${x},${f1(y + 7)} Z`, fill: cols[k % cols.length] }, g);
      });
    },
    leaf(g, c) {
      el('path', { d: 'M-11,0 Q-3,-7 11,0 Q-3,7 -11,0 Z', fill: c }, g);
      el('path', { d: 'M-11,0 L8,0', stroke: dark(c, 0.25), 'stroke-width': 0.8, opacity: 0.7 }, g);
    }
  };

  // ------------------------------------------------------------- items

  const clamp = (v, a, b, d) => (Number.isFinite(+v) ? Math.min(b, Math.max(a, +v)) : d);

  // Smooth path through the points of a brush stroke.
  function strokePath(p) {
    if (p.length < 4) return '';
    let d = `M${p[0]},${p[1]}`;
    if (p.length === 4) return `${d} L${p[2]},${p[3]}`;
    for (let i = 2; i < p.length - 2; i += 2) {
      const mx = f1((p[i] + p[i + 2]) / 2);
      const my = f1((p[i + 1] + p[i + 3]) / 2);
      d += ` Q${p[i]},${p[i + 1]} ${mx},${my}`;
    }
    return `${d} L${p[p.length - 2]},${p[p.length - 1]}`;
  }

  function fontFor(id) {
    return byId(OPTIONS.fonts, id) || (OPTIONS.fonts || [])[0] || { family: 'serif' };
  }

  // Stickers, text and brush strokes on top of the cake (in list order).
  function drawItems(svg, P, items) {
    if (!Array.isArray(items) || !items.length) return null;
    const layer = el('g', { class: 'cake-items' }, svg);
    items.forEach((it, i) => {
      if (!it || typeof it !== 'object') return;
      const x = clamp(it.x, -50, 370, CX);
      const y = clamp(it.y, 0, 380, 200);
      const r = clamp(it.r, -360, 360, 0);
      const color = valid(it.c) || '#ffffff';
      const g = el('g', {}, layer);
      if (EDITOR) { g.setAttribute('data-item', String(i)); g.setAttribute('data-color', color); }
      if (it.t === 'sticker' && STICKERS[it.k]) {
        const s = clamp(it.s, 0.2, 8, 1);
        g.setAttribute('transform', `translate(${f1(x)} ${f1(y)}) rotate(${f1(r)}) scale(${s})`);
        STICKERS[it.k](g, color, P);
      } else if (it.t === 'text' && typeof it.text === 'string') {
        const f = fontFor(it.f);
        const size = clamp(it.s, 4, 120, 18);
        g.setAttribute('transform', `translate(${f1(x)} ${f1(y)}) rotate(${f1(r)})`);
        const t = el('text', {
          x: 0, y: 0, 'font-family': `${f.family}, ${f.fallback || 'serif'}`, 'font-size': size,
          'font-weight': f.weight || 400, 'font-style': f.style || 'normal', fill: color,
          'text-anchor': 'middle', 'dominant-baseline': 'central'
        }, g);
        const outline = valid(it.o);
        if (outline) {
          t.setAttribute('stroke', outline);
          t.setAttribute('stroke-width', String(f1(Math.max(0.6, size * 0.12))));
          t.setAttribute('stroke-linejoin', 'round');
          t.setAttribute('paint-order', 'stroke');
        }
        t.textContent = it.text.slice(0, 60);
      } else if (it.t === 'stroke' && Array.isArray(it.p)) {
        const pts = it.p.slice(0, 2400).map((v) => f1(clamp(v, -50, 380, 0)));
        const w = clamp(it.w, 0.5, 30, 3);
        const d = strokePath(pts);
        if (!d) return;
        if (EDITOR) el('path', { d, fill: 'none', stroke: 'transparent', 'stroke-width': w + 10, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);
        el('path', { d, fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, g);
      } else {
        g.remove();
      }
    });
    return layer;
  }

  // ------------------------------------------------------------- public

  /* Draw a complete cake into a new <svg>.
     opts: { style, palette, candles, colors ("top=#..;bg=#.." or object),
             hide ("flowers,gold" or Set), custom (a painted cake: { style,
             palette, hide, fills, page, items }), editor (tag parts) }
     -> { svg, candles: [{g, x, wickTop}], top, colors } */
  function draw(opts) {
    const custom = opts.custom && typeof opts.custom === 'object' ? opts.custom : null;
    const C = custom ? palette(custom.palette, custom.page) : palette(opts.palette, opts.colors);
    HIDE = custom ? new Set(Array.isArray(custom.hide) ? custom.hide : []) : (opts.hide instanceof Set ? opts.hide : parseHide(opts.hide));
    FILLS = custom && custom.fills && typeof custom.fills === 'object' ? custom.fills : {};
    EDITOR = !!opts.editor;
    COUNT = {};
    const S = style(custom ? custom.style : opts.style);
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
      .forEach((c) => { drawn[c.i] = drawCandle(gCandles, P, c, candleColor(C, c.i)); });
    if (T.front) T.front(el('g', {}, svg));
    if (custom) drawItems(svg, P, custom.items);
    const result = { svg, candles: drawn, top: T, colors: C };
    HIDE = new Set();
    FILLS = {};
    EDITOR = false;
    return result;
  }

  // Draw one sticker into a small <svg> (sticker buttons in the editor).
  function stickerIcon(kind, color) {
    const svg = el('svg', { viewBox: '-15 -15 30 30', focusable: 'false', 'aria-hidden': 'true' });
    const P = painter(svg, palette(OPTIONS.defaults.palette));
    if (STICKERS[kind]) STICKERS[kind](el('g', {}, svg), valid(color) || '#e05a7a', P);
    return svg;
  }

  // Page colours of a painted cake (null = leave the page alone).
  function customTheme(custom) {
    if (!custom || typeof custom !== 'object') return null;
    const page = custom.page && typeof custom.page === 'object' ? custom.page : {};
    if (custom.scope === 'cake') return Object.keys(page).length ? { palette: OPTIONS.defaults.palette, own: page } : null;
    return { palette: custom.palette, own: page };
  }

  window.BdayCake = {
    options: OPTIONS, palette, style, applyTheme, draw, parseColors, parseHide, colorFrom,
    stickerIcon, customTheme, stickers: Object.keys(STICKERS), viewBox: VIEWBOX, light, dark
  };

  // On the page: apply the palette (and own colours) before the first paint.
  const root = document.documentElement;
  const CUSTOM = window.BDAY_CUSTOM && typeof window.BDAY_CUSTOM === 'object' ? window.BDAY_CUSTOM : null;
  if (CUSTOM && root.dataset.palette !== undefined) {
    // A cake painted in the editor is live: it brings its own colours.
    const th = customTheme(CUSTOM);
    if (th) applyTheme(root, th.palette, th.own);
    for (const h of (Array.isArray(CUSTOM.hide) ? CUSTOM.hide : [])) root.classList.add(`no-${h}`);
    return;
  }
  // Own page colours (background, text …) apply even with "only the cake":
  // then on top of the default palette.
  const own = parseColors(root.dataset.colors);
  const ownPage = (OPTIONS.colors || []).some((c) => c.page && own[c.id]);
  if (root.dataset.palette && root.dataset.scope === 'page') applyTheme(root, root.dataset.palette, own);
  else if (root.dataset.palette && ownPage) applyTheme(root, OPTIONS.defaults.palette, own);
  for (const h of parseHide(root.dataset.hide)) root.classList.add(`no-${h}`);
})();
