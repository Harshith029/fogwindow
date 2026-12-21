// Browser checks for the web app against a running dev server (node scripts/dev-server.mjs).
// Usage:
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/browser-check.cjs [baseUrl] [outDir]
//   CHROME_PATH=/path/to/chrome.exe ...   to use a specific Chromium build instead of Playwright's own.
//   FIXTURE=/path/to/plan.json ...       to answer the layout checks' /api/plan from a saved response
//                                        (keeps the many layout runs off the upstream weather services).
//   ONLY=layout,interaction,extra and WIDTHS=320,768 ...   to split a run into parts.
// Checks: console errors and CSP violations, horizontal overflow at phone to desktop widths in normal
// and reduced motion, the departure bars, the slider and keyboard, stale results and the request race.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const path = require('node:path');
const fs = require('node:fs');

const BASE = process.argv[2] || 'http://127.0.0.1:8787';
const OUT = process.argv[3] || path.join(process.cwd(), '.browser-check');
const WIDTHS = process.env.WIDTHS ? process.env.WIDTHS.split(',').map(Number) : [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1366, 1440];
const REPLAY = 'from=Delhi&to=Lucknow&day=tomorrow&leave=05:00&flex=6&mode=replay&replayDate=2025-12-29';
const failures = [];
const check = (ok, what) => {
  if (!ok) failures.push(what);
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
};

async function openPage(browser, { width, height = 900, reducedMotion = 'no-preference' }) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
  const page = await context.newPage();
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return { context, page, problems };
}

async function waitForPlan(page) {
  await page.waitForSelector('#result-body:not([hidden]) #verdict .headline', { timeout: 45000 });
}

/** Scrolls the whole page so every scroll reveal and the chart intro run, then returns to the top. */
async function revealAll(page) {
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y < height; y += 300) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await page.waitForTimeout(60);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(1800);
}

async function barHeights(page) {
  await page.locator('#strip').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1600);
  return page.evaluate(() => [...document.querySelectorAll('#strip .bar')].map((bar) => ({
    track: Math.round(bar.querySelector('.track').getBoundingClientRect().height),
    fill: Math.round(bar.querySelector('.fill').getBoundingClientRect().height),
  })));
}

async function layoutChecks(browser, width, reducedMotion) {
  const tag = `${width}-${reducedMotion === 'reduce' ? 'reduced' : 'motion'}`;
  const { context, page, problems } = await openPage(browser, { width, reducedMotion });
  if (process.env.FIXTURE) {
    const body = fs.readFileSync(process.env.FIXTURE, 'utf8');
    await page.route('**/api/plan?**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body }));
  }
  await page.goto(`${BASE}/?${REPLAY}&arriveBy=15:00`);
  await waitForPlan(page);
  await revealAll(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check(overflow <= 0, `${tag}: no horizontal overflow (${overflow}px)`);
  const bars = await barHeights(page);
  const fills = bars.map((b) => b.fill);
  check(bars.length === 25 && bars.every((b) => b.track > 0 && b.fill > 0), `${tag}: 25 bars with non-zero track and fill`);
  check(new Set(fills).size > 5, `${tag}: bar heights vary (${[...new Set(fills)].length} distinct)`);
  await page.screenshot({ path: path.join(OUT, `page-${tag}.png`), fullPage: true });
  await page.locator('#chart').screenshot({ path: path.join(OUT, `chart-${tag}.png`) });
  const csp = await page.evaluate(() => window.__csp);
  check(problems.length === 0 && csp.length === 0, `${tag}: no console errors or CSP violations ${JSON.stringify([...problems, ...csp])}`);
  await context.close();
}

async function interactionChecks(browser) {
  const { context, page, problems } = await openPage(browser, { width: 1280 });
  await page.goto(`${BASE}/?${REPLAY}&arriveBy=15:00`);
  await waitForPlan(page);
  await revealAll(page);
  const why = await page.textContent('#why-title');
  check(why.includes('Leave at 7:30 am to reach Lucknow by 2:46 pm: about 48% less dense fog than 5:00 am (132 km vs 254 km), with 14 min to spare.'), 'why: target sentence for the 15:00 deadline');
  check(why.includes('Leaving at 10:30 am avoids dense fog entirely but arrives at 4:08 pm, after your deadline.'), 'why: least-fog option flagged as late');

  // Slider: keyboard moves the selection, all from memory.
  let requests = 0;
  page.on('request', (r) => { if (r.url().includes('/api/')) requests += 1; });
  const slider = page.locator('#sim-range');
  await slider.scrollIntoViewIfNeeded();
  const startValue = Number(await slider.inputValue());
  const mapBefore = await page.evaluate(() => [...document.querySelectorAll('.leaflet-overlay-pane path')].map((p) => p.getAttribute('stroke')).join());
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(250);
  const afterRight = Number(await slider.inputValue());
  check(afterRight === startValue + 2, `slider: ArrowRight twice moves 2 steps (${startValue} -> ${afterRight})`);
  const valueText = await slider.getAttribute('aria-valuetext');
  check(/^Leave 8:30 am, arrive 3:12 pm, 91 km dense fog, late by 12 min/.test(valueText), `slider: aria-valuetext "${valueText}"`);
  const selectedBar = await page.evaluate(() => [...document.querySelectorAll('#strip .bar')].findIndex((b) => b.classList.contains('is-selected')));
  check(selectedBar === afterRight, `slider: bar strip follows (${selectedBar})`);
  const readout = await page.textContent('#selected');
  check(readout.includes('8:30 am') && readout.includes('late by 12 min'), `slider: readout updates "${readout.slice(0, 90)}"`);
  const mapAfter = await page.evaluate(() => [...document.querySelectorAll('.leaflet-overlay-pane path')].map((p) => p.getAttribute('stroke')).join());
  check(mapBefore !== mapAfter, 'slider: map colours change');
  await page.keyboard.press('Home');
  await page.waitForTimeout(150);
  check(Number(await slider.inputValue()) === 0, 'slider: Home goes to the first start');
  // A fog-free start empties the timeline list: no "null", "undefined" or "NaN" may reach the page.
  await page.locator('#strip button.bar[aria-label^="Leave 10:30 am,"]').first().click();
  await page.waitForTimeout(200);
  const leaked = await page.evaluate(() => (document.querySelector('#result-body').innerText.match(/null|undefined|NaN/g) ?? []).join(' '));
  check(leaked === '', `fog-free start: no null/undefined/NaN text on the page (${leaked || 'none'})`);
  await page.click('#sim-reset');
  await page.waitForTimeout(150);
  check(Number(await slider.inputValue()) === startValue, 'slider: reset returns to the recommendation');
  check(requests === 0, `slider: no network requests (${requests})`);
  await page.locator('#sim-range').screenshot({ path: path.join(OUT, 'slider.png') });
  await page.locator('#strip').screenshot({ path: path.join(OUT, 'strip.png') });

  // Clicking a fog stretch highlights it.
  const first = page.locator('.tl-item').first();
  await first.scrollIntoViewIfNeeded();
  await first.click();
  check((await first.getAttribute('aria-pressed')) === 'true', 'timeline: a stretch can be picked');
  await page.locator('#timeline').screenshot({ path: path.join(OUT, 'timeline.png') });

  // Stale results: a failed newer request hides the old answer and sharing.
  await page.route('**/api/plan?**', (route) => route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false,"error":"The weather service did not answer."}' }));
  await page.fill('#leave', '06:00');
  await page.click('#go');
  await page.waitForSelector('#result-error:not([hidden])');
  const stale = await page.evaluate(() => ({
    body: document.querySelector('#result-body').hidden,
    share: Boolean(document.querySelector('#share-wa')?.offsetParent),
    retry: !document.querySelector('#retry').hidden,
  }));
  check(stale.body && !stale.share && stale.retry, `stale: old result hidden, sharing off, retry shown ${JSON.stringify(stale)}`);
  await page.screenshot({ path: path.join(OUT, 'stale-error.png') });
  await page.unroute('**/api/plan?**');
  await page.click('#retry-results');
  await waitForPlan(page);
  check(await page.isVisible('#verdict'), 'stale: retry brings a fresh result back');

  // Latest request wins: a slow first answer can't replace a newer one.
  await page.route('**/api/plan?**', async (route) => {
    if (route.request().url().includes('leave=04%3A00')) await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  });
  await page.fill('#leave', '04:00');
  await page.click('#go');
  await page.waitForTimeout(200);
  await page.fill('#leave', '07:00');
  await page.evaluate(() => document.querySelector('#plan-form').requestSubmit());
  await page.waitForTimeout(4000);
  const planCard = await page.textContent('.option');
  check(planCard.includes('7:00 am'), `race: the newer 07:00 plan stays on screen ("${planCard.slice(0, 40)}")`);
  await page.unroute('**/api/plan?**');
  const csp = await page.evaluate(() => window.__csp);
  // The 502 above is the one this check asked for; anything else is a real problem.
  const unexpected = problems.filter((p) => !p.includes('status of 502'));
  check(unexpected.length === 0 && csp.length === 0, `interaction: no console errors or CSP violations ${JSON.stringify([...unexpected, ...csp])}`);
  await context.close();
}

async function extraPlans(browser) {
  for (const [name, query] of [['replay-no-deadline', REPLAY], ['live-delhi-agra', 'from=Delhi&to=Agra&day=tomorrow&leave=06:00&flex=6&mode=live']]) {
    const { context, page, problems } = await openPage(browser, { width: 1280 });
    await page.goto(`${BASE}/?${query}`);
    await waitForPlan(page);
    await revealAll(page);
    await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
    const csp = await page.evaluate(() => window.__csp);
    check(problems.length === 0 && csp.length === 0, `${name}: renders without errors ${JSON.stringify([...problems, ...csp])}`);
    await context.close();
  }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  process.stdout.write(`Browser ${browser.version()}\n`);
  const only = process.env.ONLY || 'layout,interaction,extra';
  if (only.includes('layout')) {
    for (const width of WIDTHS) {
      for (const motion of ['no-preference', 'reduce']) await layoutChecks(browser, width, motion);
    }
  }
  if (only.includes('interaction')) await interactionChecks(browser);
  if (only.includes('extra')) await extraPlans(browser);
  await browser.close();
  process.stdout.write(failures.length ? `\n${failures.length} failed\n` : '\nAll checks passed\n');
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
