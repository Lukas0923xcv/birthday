'use strict';

// Cake editor: paint the cake and the page with a bucket (whole parts or single
// shapes), pick colours, add stickers, text and brush strokes, undo/redo, save
// several named cakes and put one live. Draws with the same cake.js as the page.
(() => {
  const C = window.BdayCake;
  const root = document.getElementById('editor');
  if (!C || !root) return;
  root.hidden = false;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const O = C.options;
  const $ = (id) => document.getElementById(id);
  const CSRF = root.dataset.csrf;
  const CANDLES = Math.min(15, Math.max(1, Number.parseInt(root.dataset.candles, 10) || 5));
  const STICKERS = Object.fromEntries((O.stickers || []).map((s) => [s.id, s]));
  const PARTS = O.parts || {};
  const PAGE_PARTS = O.pageParts || {};
  const MAX_ITEMS = 150;
  const MAX_STROKE = 2400;      // numbers per stroke (1200 points)
  const MAX_STROKES = 16000;    // numbers over all strokes
  const r1 = (v) => Math.round(v * 10) / 10;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  const pm = $('pm');
  const cakeBox = $('ed-cake');
  const msg = $('ed-msg');
  const hintEl = $('ed-hint');

  // ------------------------------------------------------------- state

  const blank = () => ({
    name: '', style: root.dataset.style, palette: root.dataset.palette, scope: root.dataset.scope || 'page',
    hide: [], fills: {}, page: {}, items: []
  });
  let S = blank();
  let id = root.dataset.cake || '';
  let tool = 'bucket';
  let mode = 'parts';
  let color = '#e05a7a';
  let sticker = 'heart';
  let sel = -1;
  let svg = null;
  let saved = JSON.stringify(S);
  let gesture = false;          // a slider drag is one undo step
  const past = [];
  const future = [];

  const snap = () => JSON.stringify(S);
  const dirty = () => snap() !== saved;

  function edit(fn) {
    past.push(snap());
    if (past.length > 120) past.shift();
    future.length = 0;
    fn();
    render();
  }

  function undo() {
    if (!past.length) return;
    future.push(snap());
    S = JSON.parse(past.pop());
    if (sel >= S.items.length) sel = -1;
    render();
  }

  function redo() {
    if (!future.length) return;
    past.push(snap());
    S = JSON.parse(future.pop());
    if (sel >= S.items.length) sel = -1;
    render();
  }

  // ------------------------------------------------------------- messages

  function show(kind, text, detail) {
    msg.className = `flash ${kind}`;
    msg.replaceChildren();
    const p = document.createElement('p');
    p.textContent = text;
    msg.appendChild(p);
    if (detail) {
      const d = document.createElement('details');
      const sm = document.createElement('summary');
      sm.textContent = 'Details';
      const pre = document.createElement('pre');
      pre.textContent = detail;
      d.append(sm, pre);
      msg.appendChild(d);
    }
    msg.hidden = false;
  }

  const HINTS = {
    bucket: () => (mode === 'parts'
      ? 'Klicke auf einen Teil der Torte oder der Seite (Hintergrund, Schrift, Umschlag, Siegel, Brief), um ihn einzufärben.'
      : 'Einzeln: Klicke auf eine einzelne Form: ein Blütenblatt, eine Kerze, einen Streusel, eine Perle.'),
    picker: () => 'Klicke auf eine Stelle, um ihre Farbe zu übernehmen.',
    move: () => 'Sticker, Text oder Pinselstrich anklicken und ziehen. Entf löscht, Pfeiltasten schieben.',
    brush: () => 'Mit gedrückter Maus oder dem Finger malen.',
    sticker: () => 'Sticker rechts antippen, oder hier auf die Torte klicken, um den gewählten Sticker zu setzen.',
    text: () => 'Text rechts eingeben und auf die Torte klicken, um ihn dort zu setzen.'
  };
  const hint = (text) => { hintEl.textContent = text || HINTS[tool](); };

  // ------------------------------------------------------------- colours

  const RECENT_KEY = 'bday-editor-recent';
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]').filter((c) => /^#[0-9a-f]{6}$/.test(c)).slice(0, 10); } catch (_) { recent = []; }

  function swatch(c, title) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sw';
    b.title = title || c;
    b.setAttribute('aria-label', `Farbe ${title || c}`);
    b.style.setProperty('--c', c);
    b.addEventListener('click', () => setColor(c));
    return b;
  }

  function setColor(c, keepRecent) {
    color = c.toLowerCase();
    $('ed-color').value = color;
    $('ed-color-bar').value = color;
    if (!keepRecent) remember(color);
  }

  function remember(c) {
    recent = [c, ...recent.filter((x) => x !== c)].slice(0, 10);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch (_) { /* private mode */ }
    $('ed-recent').replaceChildren(...recent.map((x) => swatch(x)));
  }

  function paletteSwatches() {
    const p = C.palette(S.palette);
    const base = [p.page.bg2, p.page.ink, p.page.accentDeep, p.page.envelope, p.page.paper, p.top, p.bottom, p.drip,
      p.candles[0], p.flowerA[1], p.leaf, ...p.sprinkles, p.band[1],
      '#ffffff', '#2a2826', '#e05a7a', '#f28b82', '#f6d365', '#7fc8a9', '#8ab6f9', '#b69cf0', '#d4af5f'];
    const list = [...new Set(base.map((c) => c.toLowerCase()))];
    $('ed-swatches').replaceChildren(...list.map((c) => swatch(c)));
  }

  // ------------------------------------------------------------- rendering

  function pageColors() {
    const th = C.customTheme(S) || { palette: O.defaults.palette, own: {} };
    return C.palette(th.palette, th.own).page;
  }

  function pageColorOf(key) {
    const p = pageColors();
    return { bg: p.bg2, ink: p.ink, accent: p.accentDeep, envelope: p.envelope, paper: p.paper }[key];
  }

  function paintPage() {
    const p = pageColors();
    const set = (k, v) => pm.style.setProperty(k, v);
    set('--pm-bg1', p.bg1);
    set('--pm-bg2', p.bg2);
    set('--pm-bg3', p.bg3);
    set('--pm-ink', p.ink);
    set('--pm-ink-soft', p.inkSoft);
    set('--pm-accent', p.accent);
    set('--pm-accent-deep', p.accentDeep);
    set('--pm-env', p.envelope);
    set('--pm-env-light', C.light(p.envelope, 0.35));
    set('--pm-paper', p.paper);
    set('--pm-paper-line', p.paperLine);
  }

  // Same transforms as cake.js uses for items.
  function itemTransform(it, dx = 0, dy = 0) {
    if (it.t === 'sticker') return `translate(${r1(it.x + dx)} ${r1(it.y + dy)}) rotate(${it.r || 0}) scale(${it.s || 1})`;
    if (it.t === 'text') return `translate(${r1(it.x + dx)} ${r1(it.y + dy)}) rotate(${it.r || 0})`;
    return `translate(${r1(dx)} ${r1(dy)})`;
  }

  function markSelection() {
    if (sel < 0 || !svg) return;
    const g = svg.querySelector(`[data-item="${sel}"]`);
    if (!g) return;
    let bb;
    try { bb = g.getBBox(); } catch (_) { return; }
    const pad = S.items[sel] && S.items[sel].t === 'sticker' ? 2 / (S.items[sel].s || 1) : 2;
    const box = document.createElementNS(SVG_NS, 'rect');
    const attrs = {
      class: 'sel-box', x: bb.x - pad, y: bb.y - pad, width: bb.width + pad * 2, height: bb.height + pad * 2,
      fill: 'none', 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none'
    };
    for (const [k, v] of Object.entries(attrs)) box.setAttribute(k, String(v));
    g.appendChild(box);
  }

  function render() {
    const out = C.draw({ candles: CANDLES, custom: S, editor: true });
    svg = out.svg;
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'Torte im Editor');
    cakeBox.replaceChildren(svg);
    markSelection();
    paintPage();
    syncUI();
  }

  // ------------------------------------------------------------- UI sync

  function setTool(t) {
    tool = t;
    syncUI();
    hint();
  }

  function syncUI() {
    document.querySelectorAll('.tool').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    document.querySelectorAll('.mode').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== tool; });
    pm.className = `pm tool-${tool}${tool === 'brush' || tool === 'move' ? ' no-scroll' : ''}`;
    $('ed-undo').disabled = !past.length;
    $('ed-redo').disabled = !future.length;

    // selection panel
    const it = sel >= 0 ? S.items[sel] : null;
    $('ed-sel').hidden = !it;
    if (it) {
      $('ed-sel-name').textContent = it.t === 'sticker' ? (STICKERS[it.k] || {}).name || 'Sticker' : it.t === 'text' ? 'Text' : 'Pinselstrich';
      const size = $('ed-sel-size');
      if (it.t === 'sticker') { size.min = '0.3'; size.max = '5'; size.step = '0.05'; size.value = String(it.s || 1); }
      if (it.t === 'text') { size.min = '6'; size.max = '80'; size.step = '1'; size.value = String(it.s || 18); }
      if (it.t === 'stroke') { size.min = '0.5'; size.max = '16'; size.step = '0.5'; size.value = String(it.w || 3); }
      $('ed-sel-rot-l').hidden = it.t === 'stroke';
      $('ed-sel-rot').value = String(it.r || 0);
      $('ed-sel-text-l').hidden = it.t !== 'text';
      $('ed-sel-font-l').hidden = it.t !== 'text';
      if (it.t === 'text') {
        if (document.activeElement !== $('ed-sel-text')) $('ed-sel-text').value = it.text;
        $('ed-sel-font').value = it.f;
      }
    }

    // base & decoration
    $('ed-style').value = S.style;
    $('ed-palette').value = S.palette;
    document.querySelectorAll('input[name="ed-scope"]').forEach((r) => { r.checked = r.value === S.scope; });
    document.querySelectorAll('#ed-decor input').forEach((b) => { b.checked = !S.hide.includes(b.value); });
    if (document.activeElement !== $('ed-name')) $('ed-name').value = S.name;

    const live = id && id === root.dataset.live;
    $('ed-state').textContent = dirty() ? 'Ungespeicherte Änderungen.'
      : id ? (live ? 'Gespeichert und live.' : 'Gespeichert.') : 'Noch nicht gespeichert.';
    $('ed-live').disabled = !!(live && !dirty());
  }

  // ------------------------------------------------------------- canvas input

  function svgPoint(e) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }

  const partLabel = (part) => PARTS[part] || part;

  function fillPart(node) {
    const part = node.dataset.part;
    const idx = node.dataset.idx;
    const key = mode === 'single' && idx !== undefined ? `${part}#${idx}` : part;
    edit(() => {
      if (key === part) for (const k of Object.keys(S.fills)) if (k.startsWith(`${part}#`)) delete S.fills[k];
      S.fills[key] = color;
    });
    remember(color);
    hint(`${partLabel(part)}${key === part ? '' : ' (einzeln)'} eingefärbt.`);
  }

  function fillPage(key) {
    edit(() => { S.page[key] = color; });
    remember(color);
    hint(`${PAGE_PARTS[key] || key} eingefärbt.`);
  }

  function fillItem(i) {
    edit(() => { S.items[i].c = color; });
    remember(color);
  }

  function pickFrom(itemNode, partNode, pageNode) {
    let c = null;
    if (itemNode) c = (S.items[+itemNode.dataset.item] || {}).c;
    else if (partNode) c = partNode.dataset.color;
    else if (pageNode) c = pageColorOf(pageNode.dataset.page);
    if (c) {
      setColor(c);
      tool = 'bucket';
      syncUI();
      hint('Farbe übernommen. Jetzt mit dem Eimer einfärben.');
    }
  }

  function select(i) {
    sel = i;
    render();
  }

  function startDrag(e, i) {
    select(i);
    const it = S.items[i];
    const orig = JSON.parse(JSON.stringify(it));
    const before = snap();
    const start = svgPoint(e);
    const g = svg.querySelector(`[data-item="${i}"]`);
    let dx = 0;
    let dy = 0;
    pm.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const p = svgPoint(ev);
      dx = p.x - start.x;
      dy = p.y - start.y;
      if (g) g.setAttribute('transform', itemTransform(orig, dx, dy));
    };
    const up = () => {
      pm.removeEventListener('pointermove', move);
      pm.removeEventListener('pointerup', up);
      pm.removeEventListener('pointercancel', up);
      if (Math.abs(dx) + Math.abs(dy) < 0.3) return render();
      past.push(before);
      future.length = 0;
      if (it.t === 'stroke') it.p = orig.p.map((v, k) => r1(clamp(v + (k % 2 ? dy : dx), -50, 380)));
      else { it.x = r1(clamp(orig.x + dx, -50, 370)); it.y = r1(clamp(orig.y + dy, 0, 380)); }
      render();
    };
    pm.addEventListener('pointermove', move);
    pm.addEventListener('pointerup', up);
    pm.addEventListener('pointercancel', up);
  }

  function strokeNumbers() {
    return S.items.reduce((n, it) => n + (it.t === 'stroke' ? it.p.length : 0), 0);
  }

  function roomForItem() {
    if (S.items.length < MAX_ITEMS) return true;
    show('warn', `Maximal ${MAX_ITEMS} Elemente pro Torte. Lösche zuerst etwas.`);
    return false;
  }

  function startStroke(e) {
    if (!roomForItem()) return;
    const p0 = svgPoint(e);
    const pts = [r1(p0.x), r1(p0.y)];
    const w = Number($('ed-brush').value) || 3;
    const path = document.createElementNS(SVG_NS, 'path');
    for (const [k, v] of Object.entries({ fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) {
      path.setAttribute(k, String(v));
    }
    svg.appendChild(path);
    pm.setPointerCapture(e.pointerId);
    const budget = Math.min(MAX_STROKE, MAX_STROKES - strokeNumbers());
    const move = (ev) => {
      const p = svgPoint(ev);
      const lx = pts[pts.length - 2];
      const ly = pts[pts.length - 1];
      if (Math.hypot(p.x - lx, p.y - ly) < 1.2 || pts.length + 2 > budget) return;
      pts.push(r1(clamp(p.x, -50, 380)), r1(clamp(p.y, -50, 380)));
      let d = `M${pts[0]},${pts[1]}`;
      for (let k = 2; k < pts.length; k += 2) d += ` L${pts[k]},${pts[k + 1]}`;
      path.setAttribute('d', d);
    };
    const up = () => {
      pm.removeEventListener('pointermove', move);
      pm.removeEventListener('pointerup', up);
      pm.removeEventListener('pointercancel', up);
      if (budget < 4) {
        show('warn', 'Die Torte hat schon sehr viele Pinselstriche. Lösche zuerst welche.');
        return render();
      }
      if (pts.length < 4) pts.push(r1(pts[0] + 0.2), r1(pts[1] + 0.2));   // a tap = a dot
      edit(() => S.items.push({ t: 'stroke', p: pts, w, c: color }));
      remember(color);
    };
    pm.addEventListener('pointermove', move);
    pm.addEventListener('pointerup', up);
    pm.addEventListener('pointercancel', up);
  }

  function addSticker(kind, at) {
    if (!roomForItem()) return;
    const def = STICKERS[kind] || { color: '#e05a7a' };
    const x = at ? at.x : 160 + (Math.random() - 0.5) * 40;
    const y = at ? at.y : 215 + (Math.random() - 0.5) * 30;
    edit(() => S.items.push({ t: 'sticker', k: kind, x: r1(x), y: r1(y), s: 1.4, r: 0, c: def.color }));
    sel = S.items.length - 1;
    tool = 'move';
    render();
    hint('Sticker gesetzt. Ziehen zum Verschieben, Grösse und Drehung rechts.');
  }

  function luminance(c) {
    const [r, g, b] = [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16) / 255);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function addText(at) {
    const text = $('ed-text').value.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, ' ').trim().slice(0, 40);
    if (!text) { $('ed-text').focus(); hint('Gib zuerst einen Text ein.'); return; }
    if (!roomForItem()) return;
    const item = { t: 'text', text, f: $('ed-font').value, x: r1(at ? at.x : 160), y: r1(at ? at.y : 255), s: 22, r: 0, c: color };
    if ($('ed-outline').checked) item.o = luminance(color) > 0.6 ? C.dark(color, 0.55) : '#ffffff';
    edit(() => S.items.push(item));
    remember(color);
    sel = S.items.length - 1;
    tool = 'move';
    render();
    hint('Text gesetzt. Ziehen zum Verschieben; Text, Schrift, Grösse und Drehung rechts.');
  }

  pm.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button > 0) return;
    const inCake = !!svg && svg.contains(e.target);
    const itemNode = inCake ? e.target.closest('[data-item]') : null;
    const partNode = inCake && !itemNode ? e.target.closest('[data-part]') : null;
    const pageNode = !itemNode && !partNode ? e.target.closest('[data-page]') : null;

    if (tool === 'bucket') {
      e.preventDefault();
      if (itemNode) fillItem(+itemNode.dataset.item);
      else if (partNode) fillPart(partNode);
      else if (pageNode) fillPage(pageNode.dataset.page);
      return;
    }
    if (tool === 'picker') { e.preventDefault(); pickFrom(itemNode, partNode, pageNode); return; }
    if (!inCake) { if (tool === 'move' && sel >= 0) select(-1); return; }
    e.preventDefault();
    if (tool === 'move') { if (itemNode) startDrag(e, +itemNode.dataset.item); else if (sel >= 0) select(-1); return; }
    if (tool === 'brush') { startStroke(e); return; }
    if (tool === 'sticker') { addSticker(sticker, svgPoint(e)); return; }
    if (tool === 'text') addText(svgPoint(e));
  });

  // ------------------------------------------------------------- panels

  document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  document.querySelectorAll('.mode').forEach((b) => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    if (tool !== 'bucket') tool = 'bucket';
    syncUI();
    hint();
  }));
  $('ed-undo').addEventListener('click', undo);
  $('ed-redo').addEventListener('click', redo);
  for (const picker of ['ed-color', 'ed-color-bar']) {
    $(picker).addEventListener('input', (e) => { color = e.target.value.toLowerCase(); });
    $(picker).addEventListener('change', (e) => setColor(e.target.value));
  }

  // stickers
  $('ed-stickers').replaceChildren(...(O.stickers || []).map((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'stk';
    b.title = s.name;
    b.setAttribute('aria-label', `${s.name} hinzufügen`);
    b.appendChild(C.stickerIcon(s.id, s.color));
    const l = document.createElement('span');
    l.textContent = s.name;
    b.appendChild(l);
    b.addEventListener('click', () => { sticker = s.id; addSticker(s.id); });
    return b;
  }));

  $('ed-text-add').addEventListener('click', () => addText(null));

  // decoration switches
  $('ed-decor').replaceChildren(...(O.decor || []).map((d) => {
    const l = document.createElement('label');
    l.className = 'check';
    const b = document.createElement('input');
    b.type = 'checkbox';
    b.value = d.id;
    b.addEventListener('change', () => edit(() => {
      S.hide = (O.decor || []).map((x) => x.id).filter((x) => (x === d.id ? !b.checked : S.hide.includes(x)));
    }));
    l.append(b, ` ${d.name}`);
    return l;
  }));

  $('ed-style').addEventListener('change', (e) => edit(() => { S.style = e.target.value; }));
  $('ed-palette').addEventListener('change', (e) => { edit(() => { S.palette = e.target.value; }); paletteSwatches(); });
  document.querySelectorAll('input[name="ed-scope"]').forEach((r) => r.addEventListener('change', () => edit(() => { S.scope = r.value; })));
  $('ed-reset').addEventListener('click', () => {
    // eslint-disable-next-line no-alert
    if (!window.confirm('Alle eigenen Farben, Sticker, Texte und Pinselstriche entfernen?')) return;
    sel = -1;
    edit(() => { S.fills = {}; S.page = {}; S.items = []; S.hide = []; });
  });
  $('ed-name').addEventListener('input', (e) => { S.name = e.target.value.slice(0, 60); syncUI(); });

  // selection panel: a slider/text drag is a single undo step
  const live = (fn) => (e) => {
    const it = S.items[sel];
    if (!it) return;
    if (!gesture) { past.push(snap()); future.length = 0; gesture = true; }
    fn(it, e.target.value);
    render();
  };
  const endGesture = () => { gesture = false; };
  for (const elId of ['ed-sel-size', 'ed-sel-rot', 'ed-sel-text']) {
    $(elId).addEventListener('change', endGesture);
    $(elId).addEventListener('blur', endGesture);
  }
  $('ed-sel-size').addEventListener('input', live((it, v) => {
    if (it.t === 'sticker') it.s = clamp(Number(v), 0.3, 5);
    else if (it.t === 'text') it.s = clamp(Number(v), 6, 80);
    else it.w = clamp(Number(v), 0.5, 16);
  }));
  $('ed-sel-rot').addEventListener('input', live((it, v) => { it.r = clamp(Number(v), -180, 180); }));
  $('ed-sel-text').addEventListener('input', live((it, v) => {
    const t = v.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, ' ').slice(0, 40);
    if (t.trim()) it.text = t;
  }));
  $('ed-sel-font').addEventListener('change', (e) => { if (sel >= 0) edit(() => { S.items[sel].f = e.target.value; }); });
  $('ed-sel-color').addEventListener('click', () => { if (sel >= 0) fillItem(sel); });
  $('ed-sel-del').addEventListener('click', () => deleteSel());
  $('ed-sel-up').addEventListener('click', () => reorder(1));
  $('ed-sel-down').addEventListener('click', () => reorder(-1));

  function deleteSel() {
    if (sel < 0) return;
    const i = sel;
    sel = -1;
    edit(() => S.items.splice(i, 1));
  }

  function reorder(dir) {
    const j = sel + dir;
    if (sel < 0 || j < 0 || j >= S.items.length) return;
    const i = sel;
    edit(() => { [S.items[i], S.items[j]] = [S.items[j], S.items[i]]; });
    sel = j;
    render();
  }

  // ------------------------------------------------------------- keyboard

  document.addEventListener('keydown', (e) => {
    const typing = e.target.closest && e.target.closest('input, textarea, select');
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod || e.altKey) return;
    const tools = { b: 'bucket', i: 'picker', v: 'move', p: 'brush', s: 'sticker', t: 'text' };
    if (tools[k]) { setTool(tools[k]); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0) { e.preventDefault(); deleteSel(); return; }
    if (e.key === 'Escape' && sel >= 0) { select(-1); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && sel >= 0) {
      e.preventDefault();
      const [dx, dy] = arrows[e.key].map((v) => v * (e.shiftKey ? 5 : 1));
      edit(() => {
        const it = S.items[sel];
        if (it.t === 'stroke') it.p = it.p.map((v, n) => r1(clamp(v + (n % 2 ? dy : dx), -50, 380)));
        else { it.x = r1(clamp(it.x + dx, -50, 370)); it.y = r1(clamp(it.y + dy, 0, 380)); }
      });
    }
  });

  // ------------------------------------------------------------- server

  async function api(url, body, method = 'POST') {
    try {
      const r = await fetch(url, {
        method,
        credentials: 'same-origin',
        headers: method === 'POST' ? { 'Content-Type': 'application/json', 'X-CSRF-Token': CSRF } : {},
        body: method === 'POST' ? JSON.stringify(body || {}) : undefined
      });
      return await r.json().catch(() => ({ ok: false, error: `Fehler ${r.status}` }));
    } catch (_) {
      return { ok: false, error: 'Keine Verbindung zum Server.' };
    }
  }

  async function save(copy) {
    const name = $('ed-name').value.trim();
    if (!name) {
      show('error', 'Bitte gib der Torte zuerst einen Namen.');
      $('ed-name').focus();
      return false;
    }
    S.name = name.slice(0, 60);
    const res = await api('/admin/api/cakes/save', { id: copy ? '' : id, copy: !!copy, cake: S });
    if (!res.ok) { show('error', res.error || 'Nicht gespeichert.', res.log); return false; }
    id = res.id;
    history.replaceState(null, '', `/admin/editor/?cake=${encodeURIComponent(id)}`);
    saved = snap();
    show('ok', res.message);
    syncUI();
    return true;
  }

  $('ed-save').addEventListener('click', () => save(false));
  $('ed-copy').addEventListener('click', () => save(true));
  $('ed-live').addEventListener('click', async () => {
    if ((dirty() || !id) && !(await save(false))) return;
    const res = await api(`/admin/api/cakes/${encodeURIComponent(id)}/live`);
    if (res.ok) root.dataset.live = id;
    show(res.ok ? 'ok' : 'error', res.message || res.error || 'Fehler', res.log);
    syncUI();
  });
  $('ed-preview').addEventListener('click', () => {
    $('ed-preview-cake').value = JSON.stringify({ ...S, name: S.name.trim() || 'Vorschau' });
    $('ed-preview-form').submit();
  });

  window.addEventListener('beforeunload', (e) => {
    if (!dirty()) return;
    e.preventDefault();
    e.returnValue = '';
  });

  // ------------------------------------------------------------- start

  function normalize(c) {
    const out = blank();
    if (!c || typeof c !== 'object') return out;
    for (const k of ['name', 'style', 'palette', 'scope']) if (typeof c[k] === 'string') out[k] = c[k];
    if (Array.isArray(c.hide)) out.hide = c.hide.filter((x) => typeof x === 'string');
    if (c.fills && typeof c.fills === 'object') out.fills = { ...c.fills };
    if (c.page && typeof c.page === 'object') out.page = { ...c.page };
    if (Array.isArray(c.items)) out.items = c.items.filter((x) => x && typeof x === 'object');
    return out;
  }

  async function start() {
    if (id) {
      const res = await api(`/admin/api/cakes/${encodeURIComponent(id)}`, null, 'GET');
      if (res.ok) S = normalize(res.cake);
      else { show('error', res.error || 'Torte konnte nicht geladen werden.'); id = ''; }
    }
    saved = snap();
    paletteSwatches();
    $('ed-recent').replaceChildren(...recent.map((x) => swatch(x)));
    setColor(recent[0] || '#e05a7a', true);
    render();
    hint();
  }

  start();
})();
