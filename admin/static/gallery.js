'use strict';

// Admin gallery for cake styles x colour palettes. Draws real cakes with the
// same cake.js the page uses. Groups are collapsed and only rendered on open.
(() => {
  const C = window.BdayCake;
  const stage = document.getElementById('cake-stage');
  const gallery = document.getElementById('gallery');
  if (!C || !stage || !gallery) return;

  const O = C.options;
  const selStyle = document.getElementById('sel-style');
  const selPal = document.getElementById('sel-palette');
  const desc = document.getElementById('style-desc');
  const form = document.getElementById('cake-form');
  const candles = Math.min(15, Math.max(1, Number.parseInt(stage.dataset.candles, 10) || 5));
  const thumbCandles = Math.min(candles, 7);

  const scope = () => (form.querySelector('input[name="PALETTE_SCOPE"]:checked') || {}).value || 'page';
  const bgFor = (pal) => C.palette(scope() === 'page' ? pal : O.defaults.palette).page;

  function paint(node, pal) {
    const p = bgFor(pal);
    node.style.setProperty('--bg', p.bg1);
    node.style.setProperty('--bg2', p.bg2);
  }

  function cake(style, pal, n) {
    const { svg } = C.draw({ style, palette: pal, candles: n });
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  }

  function card(style, pal, label, sub) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'g-card';
    b.dataset.style = style;
    b.dataset.palette = pal;
    paint(b, pal);
    b.appendChild(cake(style, pal, thumbCandles));
    const t = document.createElement('span');
    t.className = 'g-name';
    t.textContent = label;
    b.appendChild(t);
    if (sub) {
      const s = document.createElement('span');
      s.className = 'g-sub-label';
      s.textContent = sub;
      b.appendChild(s);
    }
    b.setAttribute('aria-label', `${label}${sub ? `, ${sub}` : ''} auswählen`);
    b.addEventListener('click', () => select(style, pal));
    return b;
  }

  function swatches(pal) {
    const p = C.palette(pal);
    const wrap = document.createElement('span');
    wrap.className = 'g-swatches';
    for (const c of [p.page.bg2, p.top, p.bottom, p.page.accentDeep, p.band[1]]) {
      const s = document.createElement('i');
      s.style.setProperty('--c', c);
      wrap.appendChild(s);
    }
    return wrap;
  }

  // --------------------------------------------------------------- groups

  const renderers = {
    styles(grid) {
      grid.replaceChildren(...O.styles.map((s) => card(s.id, selPal.value, s.name)));
    },
    palettes(grid) {
      grid.replaceChildren(...O.palettes.map((p) => {
        const c = card(selStyle.value, p.id, p.name);
        c.appendChild(swatches(p.id));
        return c;
      }));
    },
    all(sub) {
      if (sub.childElementCount) return;
      for (const s of O.styles) {
        const d = document.createElement('details');
        d.className = 'g-group g-inner';
        const sum = document.createElement('summary');
        sum.textContent = `${s.name} `;
        const m = document.createElement('span');
        m.className = 'muted';
        m.textContent = `(${O.palettes.length} Paletten)`;
        sum.appendChild(m);
        const grid = document.createElement('div');
        grid.className = 'g-grid';
        d.append(sum, grid);
        d.render = () => {
          if (d.open) grid.replaceChildren(...O.palettes.map((p) => card(s.id, p.id, p.name)));
          else grid.replaceChildren();
          mark();
        };
        d.addEventListener('toggle', d.render);
        sub.appendChild(d);
      }
    }
  };

  function renderGroup(det) {
    const kind = det.dataset.kind;
    const target = det.querySelector(kind === 'all' ? '.g-sub' : '.g-grid');
    if (det.open) renderers[kind](target);
    else if (kind !== 'all') target.replaceChildren();
    mark();
  }

  const groups = [...gallery.querySelectorAll(':scope > details.g-group')];
  groups.forEach((det) => det.addEventListener('toggle', () => renderGroup(det)));

  // --------------------------------------------------------------- selection

  const bar = document.createElement('div');
  bar.className = 'g-bar';
  bar.setAttribute('aria-live', 'polite');
  const barText = document.createElement('span');
  const barLink = document.createElement('a');
  barLink.href = '#torte';
  barLink.textContent = 'Nach oben zum Speichern';
  bar.append(barText, barLink);
  gallery.appendChild(bar);

  const nameOf = (list, id) => (list.find((x) => x.id === id) || {}).name || id;

  function mark() {
    gallery.querySelectorAll('.g-card').forEach((c) => {
      const on = c.dataset.style === selStyle.value && c.dataset.palette === selPal.value;
      c.classList.toggle('on', on);
      c.setAttribute('aria-pressed', String(on));
    });
  }

  function update(rerender) {
    stage.replaceChildren(cake(selStyle.value, selPal.value, candles));
    paint(stage, selPal.value);
    desc.textContent = C.style(selStyle.value).description || '';
    barText.textContent = `Ausgewählt: ${nameOf(O.styles, selStyle.value)} · ${nameOf(O.palettes, selPal.value)}`;
    if (rerender) {
      groups.forEach((det) => {
        if (!det.open) return;
        if (det.dataset.kind === 'all') {
          det.querySelectorAll('details.g-inner[open]').forEach((d) => d.render());
        } else {
          renderGroup(det);
        }
      });
    }
    mark();
  }

  function select(style, pal) {
    const styleChanged = selStyle.value !== style;
    const palChanged = selPal.value !== pal;
    selStyle.value = style;
    selPal.value = pal;
    update(false);
    // Redraw the other group (not the one just clicked, so it does not jump).
    groups.forEach((det) => {
      if (!det.open) return;
      if ((det.dataset.kind === 'styles' && palChanged) || (det.dataset.kind === 'palettes' && styleChanged)) renderGroup(det);
    });
    bar.classList.add('show');
  }

  selStyle.addEventListener('change', () => update(true));
  selPal.addEventListener('change', () => update(true));
  form.querySelectorAll('input[name="PALETTE_SCOPE"]').forEach((r) => r.addEventListener('change', () => update(true)));

  gallery.hidden = false;
  update(false);
})();
