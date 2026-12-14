// Headless smoke test for the deployed page (served by nginx with the real headers).
// Usage: node tests/smoke.cjs [URL] [OUT_DIR]
//   default URL http://127.0.0.1/ , screenshots go to OUT_DIR (default tests/out)
// Needs Playwright with Chromium installed (require('playwright')).
'use strict';

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const TARGET = process.argv[2] || 'http://127.0.0.1/';
const OUT = process.argv[3] || path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const failures = [];
const check = (cond, msg) => {
  if (cond) console.log(`  ok   ${msg}`);
  else { console.log(`  FAIL ${msg}`); failures.push(msg); }
};

// Page texts: the expectations follow the page's language. They come from
// window.BDAY_TEXTS (texts.js, built from site/texts.json); without texts.js the
// page uses its German defaults, and so do the checks. {name} stands for the birthday person's name.
const GERMAN_TEXTS = {
  greeting_morning: 'Guten Morgen',
  greeting_day: 'Schönen Tag',
  greeting_evening: 'Schönen Abend',
  greeting_suffix: '· für dich',
  status_start: 'Tippe auf jede Flamme',
  status_left_one: 'Noch 1 Kerze',
  status_left_many: 'Noch {n} Kerzen',
  status_done: 'Alle Kerzen sind aus',
  candle_aria: 'Kerze {nr} von {n} auspusten',
  candle_out_aria: 'Kerze {nr} ist aus',
  envelope_to: 'Für {name}',
  letter_title: 'Alles Gute,',
  letter_title_end: '!',
  wish_done: 'Möge er in Erfüllung gehen.',
  wish_back: 'Zurück zum Brief',
  again: 'Nochmal anzünden'
};
let TX = GERMAN_TEXTS;
const fmt = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Exact match; a {name} left in the text (German fallback) matches any name.
const textRe = (s) => new RegExp(`^${s.split('{name}').map(reEsc).join('.+')}$`);

let textsLoaded = false;
async function loadTexts(page) {
  if (textsLoaded) return;
  textsLoaded = true;
  const found = await page.evaluate(() => {
    const t = window.BDAY_TEXTS;
    return t && typeof t === 'object' ? t : null;
  });
  TX = { ...GERMAN_TEXTS, ...(found || {}) };
  const lang = await page.evaluate(() => document.documentElement.lang);
  console.log(`       texts: ${found ? `texts.js (${Object.keys(found).length} texts)` : 'none (German defaults)'}, <html lang="${lang}">`);
  check(/^[a-z]{2}$/.test(lang), `html lang is a language code ("${lang}")`);
}

async function openPage(browser, opts = {}) {
  const context = await browser.newContext({
    viewport: opts.desktop ? { width: 1280, height: 800 } : { width: 390, height: 844 },
    deviceScaleFactor: opts.scale || 1,
    isMobile: !opts.desktop,
    hasTouch: !opts.desktop,
    reducedMotion: opts.reducedMotion || 'no-preference'
  });
  const page = await context.newPage();
  const problems = [];
  const origin = new URL(TARGET).origin;

  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console.${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure() && r.failure().errorText}`));
  page.on('request', (r) => {
    if (!r.url().startsWith(origin) && !r.url().startsWith('data:')) problems.push(`external request: ${r.url()}`);
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile || ''}:${e.lineNumber || ''}`);
    });
  });

  const resp = await page.goto(TARGET, { waitUntil: 'load' });
  check(resp && resp.status() === 200, `GET ${TARGET} -> 200`);
  check(!!(resp && resp.headers()['content-security-policy']), 'CSP header present');
  await page.waitForSelector('#cake svg .hit');
  await loadTexts(page);
  check(await page.locator('#envelope-screen').isHidden(), 'starts with the cake (no envelope yet)');
  const u = new URL(TARGET);
  if (u.pathname !== '/' && !opts.skipRootCheck) {
    const root = await page.request.get(u.origin + '/');
    check(root.status() === 404, `bare domain ${u.origin}/ -> ${root.status()} (secret path ${u.pathname})`);
  }
  return { context, page, problems };
}

// Screen centres of the candles' tap columns, left to right.
async function candleCentres(page) {
  // x from the candle itself (the outer tap columns are wider at the edge),
  // y from the middle of the tap column.
  return page.locator('.hit').evaluateAll((hs) => {
    // Candles are drawn back row first, so sort them left to right.
    const xs = [...document.querySelectorAll('#cake .candle')]
      .map((k) => { const c = k.querySelector('rect').getBoundingClientRect(); return c.left + c.width / 2; })
      .sort((a, b) => a - b);
    return hs.map((h, i) => {
      const r = h.getBoundingClientRect();
      return { x: xs[i], y: r.top + r.height / 2 };
    });
  });
}

// A finger drag from (x0, y) to (x1, y), as real touch events.
async function touchSwipe(page, x0, x1, y, steps = 12) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

async function blowAllByTap(page) {
  const n = await page.locator('.hit').count();
  const lit = page.locator('.hit:not([aria-disabled="true"])');
  while ((await lit.count()) > 0) {
    await lit.first().tap();
    await page.waitForTimeout(120);
  }
  return n;
}

// After the last candle: envelope arrives, tap it, the letter unfolds.
async function envelopeToLetter(page, label, { keyboard = false, maxSecs = 2.5 } = {}) {
  const t0 = Date.now();
  await page.waitForSelector('#envelope-screen.show', { timeout: 4000 });
  const secs = (Date.now() - t0) / 1000;
  check(secs < maxSecs, `${label}: envelope arrived ${secs.toFixed(1)}s after the last flame`);
  const to = (await page.textContent('.env-to')).trim();
  check(textRe(TX.envelope_to).test(to), `${label}: envelope says "${to}"`);
  if (keyboard) {
    await page.waitForTimeout(100);
    check(await page.evaluate(() => document.activeElement.id === 'envelope'), `${label}: envelope focused`);
    await page.keyboard.press('Enter');
  } else {
    await page.waitForTimeout(900);
    await page.locator('#envelope').tap({ force: true }); // it floats, so never "stable"
  }
  await page.waitForSelector('#letter.open', { timeout: 4000 });
  await page.waitForSelector('#envelope-screen', { state: 'hidden', timeout: 3000 });
  const title = (await page.textContent('#letter-title')).trim();
  const titleRe = new RegExp(`^${reEsc(TX.letter_title)} .+${reEsc(TX.letter_title_end)}$`);
  check(titleRe.test(title), `${label}: letter unfolds, title "${title}"`);
}

async function finalChecks(page, problems, label) {
  const csp = await page.evaluate(() => window.__cspViolations);
  check(csp.length === 0, `${label}: no CSP violations ${csp.length ? JSON.stringify(csp) : ''}`);
  check(problems.length === 0, `${label}: no console errors / failed or external requests ${problems.length ? JSON.stringify(problems) : ''}`);
}

(async () => {
  const browser = await chromium.launch();

  // ---- Normal motion, touch ------------------------------------------------
  console.log('Touch, normal motion (390x844):');
  {
    const { context, page, problems } = await openPage(browser, { scale: 2 });
    const expected = Number(await page.getAttribute('body', 'data-candles'));
    check((await page.locator('.candle').count()) === expected, `${expected} candles rendered`);
    check((await page.locator('.flame-inner').first().evaluate((e) => getComputedStyle(e).animationName)) === 'flicker', 'flames flicker');
    const fonts = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(['italic 500 40px "Cormorant Garamond"', '600 40px "Cormorant Garamond"', '500 40px "Cormorant Garamond"',
        '600 12px "Nunito"', '500 30px "Dancing Script"'].map((f) => document.fonts.load(f)));
      return [...document.fonts].filter((f) => f.status === 'loaded').length;
    });
    check(fonts === 5, `all 5 self-hosted fonts load (${fonts})`);
    const greet = (await page.textContent('#greeting')).trim();
    const hellos = [TX.greeting_morning, TX.greeting_day, TX.greeting_evening].map(reEsc).join('|');
    check(new RegExp(`^(${hellos}) ${reEsc(TX.greeting_suffix)}$`).test(greet), `greeting "${greet}"`);
    const kickers = await page.getAttribute('html', 'data-kickers');
    check((await page.isVisible('#greeting')) === (kickers !== 'off'), `greeting line ${kickers === 'off' ? 'hidden' : 'shown'} (KICKERS=${kickers})`);
    const status0 = (await page.textContent('#status')).trim();
    check(status0 === TX.status_start, `status "${status0}"`);

    const hitBox = await page.locator('.hit').first().boundingBox();
    console.log(`       tap target ~${Math.round(hitBox.width)}x${Math.round(hitBox.height)} css px`);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'cake.png') });

    for (let round = 1; round <= 2; round++) {
      const n = await blowAllByTap(page);
      check((await page.locator('.candle.out').count()) === n, `round ${round}: all ${n} candles out`);
      const status = (await page.textContent('#status')).trim();
      check(status === TX.status_done, `round ${round}: status "${status}"`);
      await envelopeToLetter(page, `round ${round}`);
      if (round === 1) {
        await page.waitForTimeout(1200);
        await page.screenshot({ path: path.join(OUT, 'letter.png') });
        console.log(`       letter.txt paragraphs: ${await page.locator('.letter-body p').count()}`);
        if (await page.evaluate(() => document.documentElement.classList.contains('no-letterflower'))) {
          check(await page.locator('.letter-flower').isHidden(), 'pressed flower switched off');
        } else {
          check(await page.locator('.letter-flower').evaluate((i) => i.complete && i.naturalWidth > 0), 'pressed flower shown');
        }
        const photos = await page.locator('.photo img').count();
        if (photos) {
          // with a slideshow the later photos load lazily: check the first one
          check(await page.locator('.photo img').first().evaluate((i) => i.complete && i.naturalWidth > 0),
            photos > 1 ? `photo loads (slideshow of ${photos})` : 'photo loads');
        } else {
          console.log('       (no photo)');
        }
        if (await page.locator('.signature-img').count()) {
          check(await page.locator('.signature-img').evaluate((i) => i.complete && i.naturalWidth > 0), 'handwritten signature image loads');
        } else {
          console.log('       (no signature image: name in script)');
        }
        if (await page.locator('#ps-tab').isVisible()) {
          await page.locator('#ps-tab').tap();
          check(await page.locator('#ps-note').isVisible(), 'P.S. unfolds');
          await page.waitForTimeout(700);
          await page.locator('#ps-note').scrollIntoViewIfNeeded();
          await page.screenshot({ path: path.join(OUT, 'letter-ps.png') });
        } else {
          console.log('       (no PS set: P.S. hidden)');
        }
        // wish candle (only with WISH=on)
        if ((await page.getAttribute('html', 'data-wish')) === 'off') {
          check(await page.locator('#wish-open').isHidden(), 'wish candle off: no button under the letter');
        } else {
          await page.locator('#wish-open').scrollIntoViewIfNeeded();
          await page.locator('#wish-open').tap();
          check(await page.locator('#wish').isVisible(), 'wish screen opens');
          await page.locator('#wish-input').tap();
          await page.keyboard.type('Einmal Polarlichter sehen'); // like typing on the phone keyboard
          await page.keyboard.press('Enter');
          check(!(await page.locator('#wish-candle').evaluate((b) => b.classList.contains('out'))), 'Enter in the wish field does not blow out the candle');
          check(await page.evaluate(() => document.activeElement.id !== 'wish-input'), 'Enter closes the keyboard (field loses focus)');
          await page.waitForTimeout(400);
          await page.screenshot({ path: path.join(OUT, 'wish.png') });
          await page.locator('#wish-candle').tap();
          check(await page.locator('#wish-candle').evaluate((b) => b.classList.contains('out')), 'wish candle blown out');
          await page.waitForTimeout(700);
          await page.screenshot({ path: path.join(OUT, 'wish-rise.png') });
          await page.waitForSelector('#wish-done', { state: 'visible', timeout: 3000 });
          const done = (await page.textContent('#wish-done')).trim();
          check(done === TX.wish_done, `wish: "${done}"`);
          check(await page.evaluate(() => document.activeElement.id !== 'wish-back'), `no focus frame on "${TX.wish_back}" after typing a wish`);
          await page.locator('#wish-back').tap();
          check(await page.locator('#wish').isHidden() && await page.locator('#letter').isVisible(), 'back to the letter');
          // Close right after blowing, open again: the old wish must not finish on the new screen.
          await page.locator('#wish-open').tap();
          await page.locator('#wish-candle').tap();
          await page.waitForTimeout(200);
          await page.locator('#wish-back').tap();
          await page.locator('#wish-open').tap();
          await page.waitForTimeout(1500);
          check(await page.locator('#wish-done').isHidden() && !(await page.locator('#wish-candle').evaluate((b) => b.classList.contains('out'))),
            'reopened wish screen starts fresh (no late "done" from the last wish)');
          await page.locator('#wish-back').tap();
        }
      }
      await page.waitForSelector('#confetti', { state: 'hidden', timeout: 5000 });
      await page.locator('#again').tap();
      await page.waitForTimeout(150);
      check((await page.locator('.candle.out').count()) === 0, `round ${round}: "${TX.again}" relit all candles`);
      check(await page.locator('#letter').isHidden(), `round ${round}: letter closed`);
      check((await page.locator('.hit[tabindex="0"]').count()) === n, `round ${round}: all tap targets active again`);
    }
    await finalChecks(page, problems, 'touch');
    await context.close();
  }

  // ---- Envelope screenshot ---------------------------------------------------
  {
    const { context, page } = await openPage(browser, { scale: 2 });
    await blowAllByTap(page);
    await page.waitForSelector('#envelope-screen.show');
    await page.waitForTimeout(3200);
    await page.screenshot({ path: path.join(OUT, 'envelope.png') });
    await context.close();
  }

  // ---- Overlapping taps and swipes -------------------------------------------
  console.log('Tap between candles, swipe (touch) and drag (mouse):');
  {
    const { context, page, problems } = await openPage(browser);
    const c = await candleCentres(page);
    const n = c.length;
    const outCount = () => page.locator('.candle.out').count();
    if (n >= 3) {
      const mid = Math.floor(n / 2);
      await page.touchscreen.tap(c[mid].x, c[mid].y);
      check((await outCount()) === 1, 'tap right on a candle blows out only that one');
      await page.touchscreen.tap((c[0].x + c[1].x) / 2, c[0].y);
      check((await outCount()) === 3, 'tap between two candles blows out both');
    }
    await touchSwipe(page, c[n - 1].x, c[n - 1].x + 1, c[0].y + 1, 2); // finger jitter: still a tap
    check((await outCount()) === (n >= 3 ? 4 : 1), 'a tap with a little finger jitter still counts as a tap');
    await touchSwipe(page, c[0].x - 10, c[n - 1].x + 10, c[0].y);
    await page.waitForTimeout(100);
    check((await outCount()) === n, `one swipe across the cake blows out all ${n} candles`);
    await envelopeToLetter(page, 'swipe');
    await finalChecks(page, problems, 'swipe');
    await context.close();
  }
  {
    const { context, page, problems } = await openPage(browser, { desktop: true });
    const c = await candleCentres(page);
    const n = c.length;
    await page.mouse.move(c[n - 1].x + 10, c[0].y);
    await page.mouse.down();
    await page.mouse.move(c[0].x - 10, c[0].y, { steps: 3 }); // few, far-apart moves
    await page.mouse.up();
    await page.waitForTimeout(100);
    check((await page.locator('.candle.out').count()) === n, `one mouse drag blows out all ${n} candles`);
    await page.mouse.click(c[0].x, c[0].y);
    check((await page.locator('.candle.out').count()) === n, 'mouse click after the drag changes nothing');
    await page.waitForSelector('#envelope-screen.show', { timeout: 4000 });
    check(true, 'mouse drag: envelope arrives');
    await finalChecks(page, problems, 'mouse drag');
    await context.close();
  }

  // ---- Keyboard only ---------------------------------------------------------
  console.log('Keyboard (Enter/Space):');
  {
    const { context, page, problems } = await openPage(browser);
    const n = await page.locator('.hit').count();
    await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement.classList.contains('hit')), 'Tab focuses first candle');
    if (n > 1) {
      // Holding Enter: the key repeats while focus moves on, but only one candle goes out.
      await page.keyboard.down('Enter');
      for (let r = 0; r < 4; r++) { await page.keyboard.down('Enter'); await page.waitForTimeout(30); }
      await page.keyboard.up('Enter');
      check((await page.locator('.candle.out').count()) === 1, 'holding Enter blows out one candle');
      const left = n - 1;
      const want = left === 1 ? fmt(TX.status_left_one, { n: left }) : fmt(TX.status_left_many, { n: left });
      const status = (await page.textContent('#status')).trim();
      check(status === want, `status after the first candle "${status}"`);
      const labels = await page.locator('.hit').evaluateAll((hs) => hs.slice(0, 2).map((h) => h.getAttribute('aria-label')));
      check(labels[0] === fmt(TX.candle_out_aria, { nr: 1, n }) && labels[1] === fmt(TX.candle_aria, { nr: 2, n }),
        `candle labels ${JSON.stringify(labels)}`);
    }
    for (let i = (n > 1 ? 1 : 0); i < n; i++) {
      await page.keyboard.press(i % 2 ? 'Space' : 'Enter');
      await page.waitForTimeout(60);
    }
    check((await page.locator('.candle.out').count()) === n, 'all candles out via keyboard');
    await envelopeToLetter(page, 'keyboard', { keyboard: true });
    await page.waitForTimeout(200);
    // Wish dialog (only with WISH=on): Tab and Shift+Tab stay inside it, never reach the letter below.
    if ((await page.getAttribute('html', 'data-wish')) !== 'off') {
      for (let k = 0; k < 20 && !(await page.evaluate(() => document.activeElement.id === 'wish-open')); k++) {
        await page.keyboard.press('Tab');
      }
      await page.keyboard.press('Enter');
      await page.waitForTimeout(150);
      check(await page.evaluate(() => document.activeElement.id === 'wish-input'), 'wish dialog: focus in the wish field');
      let escaped = false;
      for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
        await page.keyboard.press(key);
        if (await page.evaluate(() => !!document.activeElement.closest('#letter'))) escaped = true;
      }
      check(!escaped, 'wish dialog: Tab never reaches the letter underneath');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      check(await page.evaluate(() => document.activeElement.id === 'wish-open'), 'Escape closes the wish dialog, focus back on its button');
    }
    // a photo slideshow adds a few stops (track, arrows, dots)
    for (let k = 0; k < 20 && !(await page.evaluate(() => document.activeElement.id === 'again')); k++) {
      await page.keyboard.press('Tab');
    }
    check(await page.evaluate(() => document.activeElement.id === 'again'), `Tab reaches "${TX.again}"`);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    check((await page.locator('.candle.out').count()) === 0, 'replay via keyboard');
    check(await page.evaluate(() => document.activeElement.classList.contains('hit')), 'focus back on first candle');
    await finalChecks(page, problems, 'keyboard');
    await context.close();
  }

  // ---- Reduced motion --------------------------------------------------------
  console.log('prefers-reduced-motion: reduce:');
  {
    const { context, page, problems } = await openPage(browser, { reducedMotion: 'reduce' });
    check((await page.locator('.flame-inner').first().evaluate((e) => getComputedStyle(e).animationName)) === 'none', 'no flicker');
    let confettiSeen = false;
    await page.exposeFunction('__confettiShown', () => { confettiSeen = true; });
    await page.evaluate(() => {
      new MutationObserver(() => {
        if (!document.getElementById('confetti').hidden) window.__confettiShown();
      }).observe(document.getElementById('confetti'), { attributes: true });
    });
    const box = await page.locator('.hit').first().boundingBox();
    await page.locator('.hit').first().tap();
    check((await page.locator('.smoke').count()) === 0, 'no smoke puff');
    if ((await page.locator('.hit').count()) > 1) {
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(50);
      check((await page.locator('.candle.out').count()) === 2, 'tap on a blown-out candle blows out its lit neighbour');
    }
    await blowAllByTap(page);
    await envelopeToLetter(page, 'reduced-motion', { maxSecs: 1.2 });
    check(!confettiSeen, 'no confetti');
    await finalChecks(page, problems, 'reduced-motion');
    await context.close();
  }

  await browser.close();
  console.log(failures.length ? `\n${failures.length} check(s) FAILED` : '\nAll checks passed.');
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
