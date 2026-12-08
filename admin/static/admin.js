'use strict';

// Admin console helpers (no framework, CSP-safe: no inline code):
//   - copy the live link, QR code dialog with a PNG download
//   - confirm dialogs for buttons with data-confirm
//   - drafts: forms with data-draft keep their text in this browser, so
//     nothing typed is lost when the session expires or the tab closes
//   - keep-alive while typing, and a notice when the session has expired
//   - word counter for the letter
(() => {
  // ------------------------------------------------------------ copy link

  document.querySelectorAll('.js-copy').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.dataset.copy || '';
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (e) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.className = 'offscreen';
        document.body.append(ta);
        ta.select();
        try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
        ta.remove();
      }
      const old = btn.textContent;
      btn.textContent = ok ? 'Kopiert ✓' : 'Nicht kopiert';
      setTimeout(() => { btn.textContent = old; }, 1800);
    });
  });

  // -------------------------------------------------------------- QR code

  const dialog = document.getElementById('qr-dialog');
  const box = document.getElementById('qr-box');
  const png = document.getElementById('qr-png');
  let pngUrl = '';

  function qrPng(text, cb) {
    const m = window.BdayQR.matrix(text, { ecc: 'M' });
    const scale = 16;
    const border = 4;
    const size = (m.size + border * 2) * scale;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < m.size; r += 1) {
      for (let c = 0; c < m.size; c += 1) {
        if (m.modules[r][c]) ctx.fillRect((c + border) * scale, (r + border) * scale, scale, scale);
      }
    }
    canvas.toBlob(cb, 'image/png');
  }

  document.querySelectorAll('.js-qr').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!dialog || !window.BdayQR) return;
      const text = btn.dataset.qr || '';
      box.replaceChildren(window.BdayQR.svg(text, { ecc: 'M', border: 4 }));
      if (pngUrl) URL.revokeObjectURL(pngUrl);
      pngUrl = '';
      png.removeAttribute('href');
      qrPng(text, (blob) => {
        if (!blob) return;
        pngUrl = URL.createObjectURL(blob);
        png.href = pngUrl;
      });
      if (dialog.showModal) dialog.showModal();
      else dialog.setAttribute('open', '');
    });
  });
  if (dialog) {
    dialog.querySelectorAll('.js-close').forEach((b) => b.addEventListener('click', () => dialog.close()));
    dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  }

  // ------------------------------------------------------------- confirms

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-confirm]');
    if (btn && !window.confirm(btn.dataset.confirm)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  // --------------------------------------------------------------- drafts

  const store = {
    get(k) { try { return JSON.parse(window.localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { window.localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
    del(k) { try { window.localStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };

  function draftFields(form) {
    return Array.from(form.elements).filter((el) => el.name && el.name !== 'csrf' &&
      (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && ['text', 'number', ''].includes(el.type)) || el.tagName === 'SELECT'));
  }

  function values(form) {
    const out = {};
    draftFields(form).forEach((el) => { out[el.name] = el.value; });
    return out;
  }

  function same(a, b) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const norm = (v) => String(v || '').replace(/\r\n?/g, '\n').trim();
    for (const k of keys) if (norm(a[k]) !== norm(b[k])) return false;
    return true;
  }

  // Logging out on purpose: drafts are not kept for the next person at this
  // computer (localStorage is shared with the live page's origin).
  document.querySelectorAll('form[action="/admin/logout"]').forEach((f) => {
    f.addEventListener('submit', () => {
      try {
        Object.keys(window.localStorage).filter((k) => k.startsWith('bday-draft:')).forEach((k) => store.del(k));
      } catch (e) { /* ignore */ }
    });
  });

  document.querySelectorAll('form[data-draft]').forEach((form) => {
    const key = `bday-draft:${form.dataset.draft}`;
    const saved = store.get(key);
    const server = values(form);
    const note = form.querySelector('.draft-note');

    if (saved && saved.values && !same(saved.values, server)) {
      const bar = document.createElement('div');
      bar.className = 'flash warn draft-bar';
      const p = document.createElement('p');
      const when = new Date(saved.time || Date.now()).toLocaleString('de', { dateStyle: 'short', timeStyle: 'short' });
      p.textContent = `Ungespeicherter Entwurf vom ${when} gefunden.`;
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'primary';
      restore.textContent = 'Wiederherstellen';
      const drop = document.createElement('button');
      drop.type = 'button';
      drop.textContent = 'Verwerfen';
      bar.append(p, restore, drop);
      form.prepend(bar);
      restore.addEventListener('click', () => {
        draftFields(form).forEach((el) => {
          if (Object.prototype.hasOwnProperty.call(saved.values, el.name)) el.value = saved.values[el.name];
        });
        bar.remove();
        form.dispatchEvent(new Event('input'));
      });
      drop.addEventListener('click', () => { store.del(key); bar.remove(); });
    } else if (saved) {
      store.del(key);   // already saved on the server
    }

    let timer = 0;
    form.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = values(form);
        if (same(now, server)) {
          store.del(key);
          if (note) note.hidden = true;
        } else if (store.set(key, { time: Date.now(), values: now }) && note) {
          note.hidden = false;
        }
      }, 400);
    });
  });

  // ------------------------------------------------- session keep-alive

  let lastActivity = 0;
  ['input', 'keydown', 'pointerdown'].forEach((t) =>
    document.addEventListener(t, () => { lastActivity = Date.now(); }, { passive: true, capture: true }));
  const sessionNote = document.querySelector('.session-note');

  async function ping() {
    if (!sessionNote || Date.now() - lastActivity > 6 * 60 * 1000) return;
    try {
      const r = await fetch('/admin/_ping', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) sessionNote.hidden = false;
    } catch (e) { /* offline: try again later */ }
  }
  setInterval(ping, 4 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && sessionNote) {
      fetch('/admin/_ping', { credentials: 'same-origin', cache: 'no-store' })
        .then((r) => { if (r.status === 401) sessionNote.hidden = false; })
        .catch(() => {});
    }
  });

  // -------------------------------------------------------------- counter

  document.querySelectorAll('[data-count-for]').forEach((out) => {
    const field = out.closest('form').elements[out.dataset.countFor];
    if (!field) return;
    const show = () => {
      const words = field.value.trim() ? field.value.trim().split(/\s+/).length : 0;
      out.textContent = `${words} Wörter · ${field.value.length} / ${field.maxLength > 0 ? field.maxLength : '∞'} Zeichen`;
    };
    field.addEventListener('input', show);
    show();
  });
})();
