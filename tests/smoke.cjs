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

async function openPage(browser, opts = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: opts.scale || 1,
    isMobile: true,
    hasTouch: true,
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
  check(await page.locator('#envelope-screen').isHidden(), 'starts with the cake (no envelope yet)');
  const u = new URL(TARGET);
  if (u.pathname !== '/' && !opts.skipRootCheck) {
    const root = await page.request.get(u.origin + '/');
    check(root.status() === 404, `bare domain ${u.origin}/ -> ${root.status()} (secret path ${u.pathname})`);
  }
  return { context, page, problems };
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
  check(/^Für .+/.test(to), `${label}: envelope says "${to}"`);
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
  check(/Alles Gute, .+!\s🎉/.test(title), `${label}: letter unfolds, title "${title}"`);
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
    check(/^(Guten Morgen|Schönen Tag|Schönen Abend|Gute Nacht) · für dich$/.test(greet), `greeting "${greet}"`);

    const hitBox = await page.locator('.hit').first().boundingBox();
    console.log(`       tap target ~${Math.round(hitBox.width)}x${Math.round(hitBox.height)} css px`);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'cake.png') });

    for (let round = 1; round <= 2; round++) {
      const n = await blowAllByTap(page);
      check((await page.locator('.candle.out').count()) === n, `round ${round}: all ${n} candles out`);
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
        if (await page.locator('.photo img').count()) {
          check(await page.locator('.photo img').evaluate((i) => i.complete && i.naturalWidth > 0), 'photo loads');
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
        // wish candle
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
        check(true, 'wish: "Möge er in Erfüllung gehen."');
        check(await page.evaluate(() => document.activeElement.id !== 'wish-back'), 'no focus frame on "Zurück zum Brief" after typing a wish');
        await page.locator('#wish-back').tap();
        check(await page.locator('#wish').isHidden() && await page.locator('#letter').isVisible(), 'back to the letter');
      }
      await page.waitForSelector('#confetti', { state: 'hidden', timeout: 5000 });
      await page.locator('#again').tap();
      await page.waitForTimeout(150);
      check((await page.locator('.candle.out').count()) === 0, `round ${round}: "Nochmal anzünden" relit all candles`);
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

  // ---- Keyboard only ---------------------------------------------------------
  console.log('Keyboard (Enter/Space):');
  {
    const { context, page, problems } = await openPage(browser);
    const n = await page.locator('.hit').count();
    await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement.classList.contains('hit')), 'Tab focuses first candle');
    for (let i = 0; i < n; i++) {
      await page.keyboard.press(i % 2 ? 'Space' : 'Enter');
      await page.waitForTimeout(60);
    }
    check((await page.locator('.candle.out').count()) === n, 'all candles out via keyboard');
    await envelopeToLetter(page, 'keyboard', { keyboard: true });
    await page.waitForTimeout(200);
    for (let k = 0; k < 6 && !(await page.evaluate(() => document.activeElement.id === 'again')); k++) {
      await page.keyboard.press('Tab');
    }
    check(await page.evaluate(() => document.activeElement.id === 'again'), 'Tab reaches "Nochmal anzünden"');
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
