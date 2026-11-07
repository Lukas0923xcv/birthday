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
      return [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.style} ${f.weight}`);
    });
    check(fonts.length === 5, `all 5 self-hosted fonts load (${fonts.length})`);

    const hitBox = await page.locator('.hit').first().boundingBox();
    console.log(`       tap target ~${Math.round(hitBox.width)}x${Math.round(hitBox.height)} css px`);

    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(OUT, 'cake.png') });

    for (let round = 1; round <= 2; round++) {
      const n = await blowAllByTap(page);
      check((await page.locator('.candle.out').count()) === n, `round ${round}: all ${n} candles out`);
      const t0 = Date.now();
      await page.waitForSelector('#confetti:not([hidden])', { timeout: 2000 });
      check(true, `round ${round}: confetti canvas shown`);
      await page.waitForSelector('#card.show', { timeout: 3000 });
      const secs = (Date.now() - t0) / 1000;
      check(secs < 1.6, `round ${round}: card appeared ${secs.toFixed(1)}s after the last flame`);
      await page.waitForSelector('#confetti', { state: 'hidden', timeout: 5000 });
      check(true, `round ${round}: confetti finished`);
      const title = await page.textContent('#card-title');
      check(/Alles Gute, .+! 🎉/.test(title), `round ${round}: card title "${title.trim()}"`);
      if (round === 1) {
        await page.waitForTimeout(900);
        await page.screenshot({ path: path.join(OUT, 'card.png') });
      }
      await page.locator('#again').tap();
      await page.waitForTimeout(150);
      check((await page.locator('.candle.out').count()) === 0, `round ${round}: replay relit all candles`);
      check(await page.locator('#card').isHidden(), `round ${round}: card hidden after replay`);
      check((await page.locator('.hit[tabindex="0"]').count()) === n, `round ${round}: all tap targets active again`);
    }
    await finalChecks(page, problems, 'touch');
    await context.close();
  }

  // ---- Temporary preview control (?vorschau) ----------------------------------
  console.log('Preview control (?vorschau):');
  {
    const plain = await openPage(browser);
    check((await plain.page.locator('.preview').count()) === 0, 'no preview control without ?vorschau');
    await plain.context.close();

    const sep = TARGET.includes('?') ? '&' : '?';
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const problems = [];
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(TARGET + sep + 'vorschau');
    const start = await page.locator('.candle').count();
    const plus = page.locator('.preview button').nth(1);
    const minus = page.locator('.preview button').nth(0);
    const want = start < 15 ? start + 1 : start - 1;
    await (start < 15 ? plus : minus).tap();
    check((await page.locator('.candle').count()) === want, `preview: ${start} -> ${want} candles`);
    for (let i = 0; i < 20; i++) await plus.tap();
    check((await page.locator('.candle').count()) === 15, 'preview: capped at 15');
    for (let i = 0; i < 20; i++) await minus.tap();
    check((await page.locator('.candle').count()) === 1, 'preview: at least 1');
    await page.locator('.hit').first().tap();
    await page.waitForSelector('#card.show', { timeout: 3000 });
    check(true, 'preview: card still works after changing count');
    check(problems.length === 0, `preview: no console errors ${problems.length ? JSON.stringify(problems) : ''}`);
    await ctx.close();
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
    await page.waitForSelector('#card.show', { timeout: 6000 });
    check(true, 'card appeared');
    await page.waitForTimeout(100);
    await page.keyboard.press('Tab');
    check(await page.evaluate(() => document.activeElement.id === 'again'), 'Tab reaches "Nochmal anzünden"');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    check((await page.locator('.candle.out').count()) === 0, 'replay via keyboard');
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
    await page.waitForSelector('#card.show', { timeout: 2000 });
    check(!confettiSeen, 'no confetti');
    check(true, 'card appears directly');
    await finalChecks(page, problems, 'reduced-motion');
    await context.close();
  }

  await browser.close();
  console.log(failures.length ? `\n${failures.length} check(s) FAILED` : '\nAll checks passed.');
  process.exit(failures.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
