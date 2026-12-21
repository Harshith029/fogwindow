// End-to-end checks of the planner against scripts/offline-server.mjs. Nothing calls the weather or
// routing services, so this can run as often as needed.
// Usage: PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/browser-flows.cjs [outDir]
//   CHROME_PATH=/path/to/chrome.exe   use that browser instead of Playwright's own
//   BASE=http://127.0.0.1:8799        use a server that is already running instead of starting one
//   ONLY=starts,links                 run some groups: answer, starts, cards, slider, links, examples, edges, layout
//   WIDTHS=320,768                    check the layout at these widths only (to split it over several runs)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = process.env.BASE || 'http://127.0.0.1:8799';
const OUT = process.argv[2] || path.join(os.tmpdir(), 'fogwindow-flows');
const WIDTHS = process.env.WIDTHS ? process.env.WIDTHS.split(',').map(Number) : [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1366, 1440];
const MAIN = Object.freeze({ from: 'Delhi', to: 'Lucknow', day: 'tomorrow', leave: '05:00', flex: '6', mode: 'replay', replayDate: '2025-12-29', arriveBy: '15:00' });
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const failures = [];
let passed = 0;
const check = (ok, what) => {
  if (ok) passed += 1;
  else failures.push(what);
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${what}\n`);
};

// ---------- expected values, worked out here from the API's numbers ----------

const IST = { timeZone: 'Asia/Kolkata' };
const clock = (ts) => new Intl.DateTimeFormat('en-IN', { ...IST, hour: 'numeric', minute: '2-digit', hour12: true }).format(ts * 1000).replace(/\s/g, ' ');
const isoDay = (ts) => new Date((ts + 19800) * 1000).toISOString().slice(0, 10);
const stamp = (ts) => new Date((ts + 19800) * 1000).toISOString().slice(0, 16);
const up = (ts) => Math.ceil(ts / 60) * 60;
const query = (over = {}) => new URLSearchParams(Object.entries({ ...MAIN, ...over }).filter(([, v]) => v !== null)).toString();
const api = async (over) => (await (await fetch(`${BASE}/api/plan?${query(over)}`)).json()).data;

// ---------- page helpers ----------

const assets = new Map();
async function serveAsset(route) {
  const url = route.request().url();
  if (url.includes('tile')) return route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL });
  if (!assets.has(url)) {
    const res = await route.fetch();
    assets.set(url, { status: res.status(), headers: res.headers(), body: await res.body() });
  }
  return route.fulfill(assets.get(url));
}

async function open(browser, { search = '', hash = '', width = 1280, height = 900, reducedMotion = 'reduce', answer = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await context.route((url) => !url.href.startsWith(BASE), serveAsset);
  const page = await context.newPage();
  const seen = { problems: [], requests: [] };
  page.on('console', (m) => { if (m.type() === 'error') seen.problems.push(m.text()); });
  page.on('pageerror', (e) => seen.problems.push(e.message));
  page.on('request', (r) => { if (r.url().includes('/api/plan')) seen.requests.push(new URL(r.url()).searchParams); });
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => console.error(`CSP ${e.violatedDirective} ${e.blockedURI}`)));
  if (answer) await page.route('**/api/plan?**', answer);
  await page.goto(`${BASE}/${search ? `?${search}` : ''}${hash}`);
  return { context, page, seen };
}

const waitForPlan = async (page) => {
  await page.waitForSelector('#result-body:not([hidden]):not(.is-stale) #verdict .headline', { timeout: 20000 });
  await page.waitForFunction(() => !document.querySelector('#go').disabled);
};

async function openPlan(browser, over = {}, opts = {}) {
  const view = await open(browser, { ...opts, search: query(over) });
  await waitForPlan(view.page);
  return view;
}

/** Everything on the page that names the drive on view, read back as the user would see it. */
const readView = (page) => page.evaluate(() => {
  const text = (s) => (document.querySelector(s)?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const share = decodeURIComponent(document.querySelector('#share-wa')?.href.split('text=')[1] ?? '');
  return {
    title: text('#drive-title'), day: text('#drive-day'), selected: text('#selected'), when: text('#robust-when'), robust: text('#robust-body'),
    slider: Number(document.querySelector('#sim-range').value), spoken: document.querySelector('#sim-range').getAttribute('aria-valuetext'),
    bars: [...document.querySelectorAll('#strip .bar')].flatMap((b, i) => (b.getAttribute('aria-pressed') === 'true' && b.classList.contains('is-selected') ? [i] : [])),
    viewing: [...document.querySelectorAll('.option.is-viewing')].map((c) => Number(c.dataset.depart)),
    pressed: [...document.querySelectorAll('.option [data-view][aria-pressed="true"]')].map((b) => Number(b.dataset.view)),
    cards: [...document.querySelectorAll('.option')].map((c) => Number(c.dataset.depart)),
    timeline: text('#timeline .tl-summary'), hash: location.hash, href: location.href, share,
  };
});

/** Bad words, sideways scroll and console trouble: none may appear in any state. */
async function clean(page, seen, name, { ignore = null } = {}) {
  const found = await page.evaluate(() => {
    const links = [...document.querySelectorAll('#result-body a')].map((a) => decodeURIComponent(a.href)).join(' ');
    const labels = [...document.querySelectorAll('#result-body [aria-label], #result-body [aria-valuetext]')].map((n) => `${n.getAttribute('aria-label') ?? ''} ${n.getAttribute('aria-valuetext') ?? ''}`).join(' ');
    return {
      words: `${document.querySelector('#results').innerText} ${links} ${labels}`.match(/\bnull\b|undefined|NaN|Infinity|Invalid Date|\[object/g) ?? [],
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  const problems = seen.problems.filter((p) => !(ignore && ignore.test(p)));
  check(!found.words.length && found.sideways <= 0 && !problems.length, `${name}: clean page ${JSON.stringify({ ...found, problems })}`);
}

/** Waits for a smooth scroll to finish: the position has to hold for a while, as a busy page starts late. */
const settle = async (page) => {
  let last = -1;
  let still = 0;
  for (let i = 0; i < 60 && still < 5; i += 1) {
    const y = await page.evaluate(() => window.scrollY);
    still = y === last ? still + 1 : 0;
    last = y;
    await page.waitForTimeout(80);
  }
  return last;
};
const panelTop = (page) => page.evaluate(() => Math.round(document.querySelector('#drive').getBoundingClientRect().top));
/**
 * Waits until the selected drive sits just below the header; the check itself reports it if it never does.
 * Polled from here because Playwright's in-page polling uses eval, which the page's CSP rightly blocks.
 */
const shown = async (page) => {
  for (let i = 0; i < 50; i += 1) {
    const top = await panelTop(page);
    if (top >= 0 && top <= 140) break;
    await page.waitForTimeout(100);
  }
  return settle(page);
};
const focused = (page) => page.evaluate(() => document.activeElement?.id || document.activeElement?.dataset?.view || document.activeElement?.tagName);

// ---------- groups ----------

async function answer(browser) {
  const { context, page, seen } = await openPlan(browser);
  const data = await api({});
  const tripAt = (ts) => data.candidates.find((c) => c.depart === ts);
  const [lead, alt] = [tripAt(data.recommendations.withinDeadline), tripAt(data.recommendations.moreMargin)];
  const meets = (t) => data.stability[String(t.depart)].scenarios.filter((s) => s.meetsDeadline).length;
  const verdict = await page.evaluate(() => document.querySelector('#verdict').innerText.replace(/\s+/g, ' '));
  for (const line of [
    'Less fog or more time to spare?',
    'Both departures meet your 3:00 pm deadline in the base forecast.',
    `Leaving 30 min earlier gives you ${alt.slackMin - lead.slackMin} min more to spare, with about ${Math.round(alt.denseKm) - Math.round(lead.denseKm)} km more dense fog.`,
    '122 km less dense fog than your 5:00 am plan',
    'These are tested scenarios, not probabilities.',
  ]) check(verdict.includes(line), `answer: "${line}"`);
  check(!verdict.includes('instead of') && !(await page.$('#verdict .saving')) && !(await page.$('#verdict .stats')) && !(await page.$('#verdict .answer-time')),
    'answer: no single headline, saving line or one-sided stats when two starts are weighed');
  // Both starts, read back from the page and compared with the API's own numbers.
  const panels = await page.$$eval('#verdict .choice', (n) => n.map((c) => {
    const time = c.querySelector('.choice-time');
    const css = getComputedStyle(time);
    return {
      depart: Number(c.dataset.depart), label: c.querySelector('.choice-label').textContent, time: time.textContent.replace(/\s+/g, ' ').trim(),
      rows: Object.fromEntries([...c.querySelectorAll('.choice-rows div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent])),
      count: c.querySelector('.choice-count').textContent, on: c.querySelectorAll('.seg.is-on').length, segs: c.querySelectorAll('.seg').length,
      button: c.querySelector('[data-view]').textContent, size: css.fontSize, weight: css.fontWeight, width: Math.round(c.getBoundingClientRect().width),
      hidden: [...c.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'hidden'),
    };
  }));
  check(panels.length === 2 && panels[0].depart === lead.depart && panels[1].depart === alt.depart, `answer: two starts, ${clock(lead.depart)} and ${clock(alt.depart)} (${panels.map((p) => p.depart).join()})`);
  for (const [panel, trip, label] of [[panels[0], lead, 'Less dense fog'], [panels[1], alt, 'More time to spare']]) {
    if (!panel) continue;
    const want = {
      label: panel.label === label,
      depart: panel.time.toLowerCase() === clock(trip.depart).toLowerCase(),
      arrive: panel.rows.Arrive === clock(up(trip.arrive)),
      dense: panel.rows['Dense fog'] === `${Math.round(trip.denseKm)} km`,
      spare: panel.rows['To spare'] === `${trip.slackMin} min`,
      count: panel.count === `${meets(trip)} of 7 tested scenarios ${meets(trip) === 1 ? 'meets' : 'meet'} your deadline` && panel.on === meets(trip) && panel.segs === 7,
      button: panel.button === `View ${clock(trip.depart)} drive`,
      clipped: !panel.hidden,
    };
    const bad = Object.keys(want).filter((k) => !want[k]);
    check(!bad.length, `answer: ${label} panel shows ${clock(trip.depart)}'s own numbers ${bad.join(',')} ${JSON.stringify(panel)}`);
  }
  check(panels.length === 2 && panels[0].size === panels[1].size && panels[0].weight === panels[1].weight && Math.abs(panels[0].width - panels[1].width) <= 1,
    `answer: both starts get the same size and weight (${panels.map((p) => `${p.size}/${p.weight}/${p.width}`).join(' vs ')})`);
  // Either button opens its own drive, the one on view still reveals, and nothing is fetched again.
  for (const [n, trip] of [[2, alt], [1, lead], [1, lead]]) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.click(`#verdict .choice:nth-child(${n}) [data-view]`);
    await shown(page);
    const v = await readView(page);
    const marks = await page.evaluate(() => ({
      viewing: [...document.querySelectorAll('.choice.is-viewing')].map((c) => c.dataset.depart).join(),
      pressed: [...document.querySelectorAll('.choice [data-view][aria-pressed="true"]')].map((b) => b.dataset.view).join(),
    }));
    check(v.title === `Leave ${clock(trip.depart)}, arrive ${clock(up(trip.arrive))}` && marks.viewing === String(trip.depart) && marks.pressed === String(trip.depart)
      && (await focused(page)) === 'drive-title' && v.slider === data.candidates.indexOf(trip), `answer: the ${clock(trip.depart)} button opens that drive (${v.title}, ${JSON.stringify(marks)})`);
  }
  check(seen.requests.length === 1, `answer: choosing a start sends no extra API request (${seen.requests.length})`);
  check((await page.$$eval('[id]', (n) => n.map((e) => e.id))).every((id, i, all) => all.indexOf(id) === i), 'answer: no duplicate element IDs');
  const titles = await page.$$eval('.option .option-title', (n) => n.map((t) => t.textContent));
  check(titles.join('|') === 'Your plan|Least fog before your deadline|More time to spare|Least fog overall', `answer: four cards (${titles.join('|')})`);
  check(!/probab|chance|guarantee|safest|safer|100%/i.test(await page.evaluate(() => document.querySelector('#result-body').innerText.replace(/not probabilities/g, ''))), 'answer: no safety or probability claims');
  await clean(page, seen, 'answer');
  await page.screenshot({ path: path.join(OUT, 'answer.png') });
  await context.close();
}

/** Every start in the replay: each view must show that start's own numbers, taken from the API. */
async function starts(browser) {
  for (const over of [{}, { arriveBy: null }, { leave: '01:00', arriveBy: '09:30', buffer: '30' }]) {
    const name = `starts ${over.arriveBy === null ? 'no deadline' : over.arriveBy ?? '15:00'}`;
    const plan = await api(over);
    const { context, page, seen } = await openPlan(browser, over);
    const wrong = [];
    for (const [i, trip] of plan.candidates.entries()) {
      await page.evaluate((n) => document.querySelectorAll('#strip .bar')[n].click(), i);
      const v = await readView(page);
      const [leave, arrive] = [clock(trip.depart), clock(up(trip.arrive))];
      const entry = plan.stability[String(trip.depart)];
      const meets = entry.scenarios.filter((s) => s.meetsDeadline).length;
      const [most, latest] = [entry.worst, entry.latest].map((id) => entry.scenarios.find((s) => s.id === id));
      const expect = {
        title: v.title === `Leave ${leave}, arrive ${arrive}`,
        selected: v.selected.includes(leave) && v.selected.includes(`arrive ${arrive}`) && v.selected.includes(`${Math.round(trip.denseKm)} km dense`),
        slider: v.slider === i && v.spoken.startsWith(`Leave ${leave}`),
        bars: v.bars.join() === String(i),
        cards: v.viewing.join() === (v.cards.includes(trip.depart) ? String(trip.depart) : '') && v.pressed.join() === v.viewing.join(),
        when: v.when.toLowerCase().startsWith(`if you leave at ${leave}`),
        count: !plan.deadline || (meets === entry.meetingDeadline && (v.robust.includes(`${meets} of 7 tested scenarios`) || (meets === 7 && v.robust.includes('All 7 tested scenarios')) || (meets === 0 && v.robust.includes('None of the 7 tested scenarios')))),
        late: !plan.deadline || trip.slackMin >= 0 || v.selected.includes('late by'),
        most: v.robust.includes(`${Math.round(most.denseKm)} km dense`) && v.robust.includes(`arrive ${clock(up(latest.arrive))}`),
        extremes: most.id === latest.id ? v.robust.includes('Most dense fog and latest arrival.') : v.robust.includes('Most dense fog.') && v.robust.includes('Latest arrival.'),
        baseline: v.robust.includes(`As forecast arrive ${arrive}`),
        hash: v.hash === `#on=${isoDay(plan.requestedDepart)}&drive=${stamp(trip.depart)}`,
        share: v.share.includes(leave) && v.share.includes(`arrive ${arrive}`) && v.share.endsWith(v.href),
        date: isoDay(trip.depart) === isoDay(up(trip.arrive)) || / to /.test(v.day),
      };
      const bad = Object.keys(expect).filter((k) => !expect[k]);
      if (bad.length) wrong.push(`${leave}: ${bad.join(',')}`);
    }
    check(plan.candidates.length > 15 && !wrong.length, `${name}: all ${plan.candidates.length} starts agree in every view ${wrong.slice(0, 4).join(' / ')}`);
    check(seen.requests.length === 1, `${name}: no extra API requests (${seen.requests.length})`);
    await clean(page, seen, name);
    await context.close();
  }
}

async function cards(browser) {
  for (const reducedMotion of ['reduce', 'no-preference']) {
    const { context, page, seen } = await openPlan(browser, {}, { reducedMotion });
    await settle(page);
    const ids = await page.$$eval('.option', (n) => n.map((c) => Number(c.dataset.depart)));
    const sizes = () => page.$$eval('.option', (n) => n.map((c) => Math.round(c.getBoundingClientRect().height)).join());
    const before = await sizes();
    for (const id of ids) {
      const button = page.locator(`.option[data-depart="${id}"] [data-view]`);
      for (const round of ['first click', 'already on view']) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await button.click();
        await shown(page);
        const [top, focus, v] = [await panelTop(page), await focused(page), await readView(page)];
        check(top >= 0 && top <= 140 && focus === 'drive-title' && v.viewing.join() === String(id), `cards ${reducedMotion}: ${clock(id)} ${round} shows its details (top ${top}, focus ${focus})`);
      }
    }
    check((await page.$$eval('.option.is-recommended', (n) => n.map((c) => c.dataset.depart).join())) === String(ids[1]), `cards ${reducedMotion}: Recommended stays put while Viewing moves`);
    check((await sizes()) === before, `cards ${reducedMotion}: cards keep their size`);
    await page.click('#back-to-cards');
    await settle(page);
    check((await focused(page)) === String(ids[ids.length - 1]) && await page.locator('#compare').evaluate((n) => n.getBoundingClientRect().top >= 0 && n.getBoundingClientRect().top < 200), `cards ${reducedMotion}: back to the cards, on the one being viewed`);
    await page.locator(`.option[data-depart="${ids[2]}"] [data-view]`).focus();
    await page.keyboard.press('Enter');
    await settle(page);
    check((await focused(page)) === 'drive-title' && (await readView(page)).title.includes(clock(ids[2])), `cards ${reducedMotion}: Enter works like a click`);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.click('#verdict .choice.is-time [data-view]');
    await settle(page);
    check((await readView(page)).title.includes('7:00 am'), `cards ${reducedMotion}: the verdict's alternative opens too`);
    check(seen.requests.length === 1, `cards ${reducedMotion}: no extra API requests`);
    await clean(page, seen, `cards ${reducedMotion}`);
    if (reducedMotion === 'reduce') await page.screenshot({ path: path.join(OUT, 'selected-drive.png') });
    await context.close();
  }
}

async function slider(browser) {
  const { context, page, seen } = await openPlan(browser, {}, { reducedMotion: 'no-preference' });
  await page.locator('#sim-range').scrollIntoViewIfNeeded();
  await settle(page);
  await page.waitForTimeout(1100); // the panel's own fade-in moves it by a few pixels first
  const rail = await page.locator('#sim-range').boundingBox();
  const spot = () => page.evaluate(() => `${Math.round(window.scrollY)}/${Math.round(document.querySelector('#sim-range').getBoundingClientRect().top)}`);
  const start = await spot();
  const places = new Set();
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await page.mouse.down();
  for (let step = 0; step <= 20; step += 1) {
    await page.mouse.move(rail.x + (rail.width * step) / 20, rail.y + rail.height / 2);
    await page.waitForTimeout(25);
    places.add(await spot());
  }
  await page.mouse.up();
  check(places.size === 1 && places.has(start), `slider: a full drag moves neither the page nor the slider (${[...places].join(' ')})`);
  check((await readView(page)).slider === 24, 'slider: the drag ends on the last start');
  await page.waitForTimeout(400);
  const v = await readView(page);
  check(v.hash.endsWith('drive=2025-12-30T11:00') && v.share.endsWith(v.href), `slider: the link follows once the drag stops (${v.hash})`);
  await page.locator('#sim-range').press('Home');
  await page.waitForTimeout(400);
  check((await readView(page)).title.startsWith('Leave 11:00 pm') && /to Tue, 30 Dec/.test((await readView(page)).day), 'slider: Home shows the night-before start with both dates');
  await page.click('#sim-reset');
  const reset = await readView(page);
  check(reset.title.includes('7:30 am') && reset.hash.endsWith('T07:30') && (await focused(page)) === 'sim-range' && await page.isDisabled('#sim-reset'), 'slider: reset restores the recommendation, the link and the focus');
  check(seen.requests.length === 1, `slider: no API requests (${seen.requests.length - 1})`);
  await clean(page, seen, 'slider');
  await context.close();
}

const formState = (page) => page.evaluate(() => {
  const value = (id) => document.querySelector(`#${id}`).value;
  return { from: value('from'), to: value('to'), day: value('day'), leave: value('leave'), flex: value('flex'), arriveBy: value('arriveBy'), buffer: value('buffer'), mode: document.querySelector('input[name=mode]:checked').value, replayDate: value('replayDate') };
});

async function links(browser) {
  // Share a start that isn't the recommended one, then open it as somebody else would.
  const over = { arriveBy: '15:00', buffer: '15', flex: '4', leave: '06:00' };
  const { context, page } = await openPlan(browser, over);
  await page.evaluate(() => document.querySelectorAll('#strip .bar')[0].click());
  await page.click('#copy-plan');
  const copied = (await page.evaluate(() => navigator.clipboard.readText())).replaceAll('\r\n', '\n');
  const sent = await readView(page);
  check(copied === sent.share && copied.endsWith(sent.href), 'links: copied text, WhatsApp text and address bar are the same plan');
  await context.close();
  const other = await open(browser, { search: sent.href.split('?')[1] });
  await waitForPlan(other.page);
  const got = await readView(other.page);
  check(got.title === sent.title && got.href === sent.href, `links: a fresh browser opens the shared drive (${got.title})`);
  const form = await formState(other.page);
  check(JSON.stringify(form) === JSON.stringify({ from: 'Delhi', to: 'Lucknow', day: 'tomorrow', leave: '06:00', flex: '4', arriveBy: '15:00', buffer: '15', mode: 'replay', replayDate: '2025-12-29' }), `links: every field is restored ${JSON.stringify(form)}`);
  check(!other.seen.requests[0].has('drive') && !other.seen.requests[0].has('on'), 'links: the selection stays out of the API request');
  check((await other.page.innerText('#link-note')).includes('This link opens the'), 'links: the reader is told which start was shared');
  await other.page.click('#sim-reset');
  const lead = await readView(other.page);
  check(lead.href !== sent.href && lead.share.endsWith(lead.href), 'links: reset updates the link');
  // Another start of the same plan pasted into the open page, then a section link.
  await other.page.evaluate((h) => { location.hash = h; }, sent.hash);
  await other.page.waitForTimeout(200);
  check((await readView(other.page)).title === sent.title && other.seen.requests.length === 1, 'links: a new start in the address bar is followed without a request');
  await other.page.evaluate(() => { location.hash = '#how'; });
  await other.page.waitForTimeout(200);
  check((await readView(other.page)).href === sent.href, 'links: section links keep the plan in the address bar');
  await clean(other.page, other.seen, 'links');
  await other.context.close();

  const live = { mode: 'live', replayDate: null, arriveBy: null, leave: '23:30' };
  const now = Date.now() / 1000;
  const today = isoDay(now);
  const cases = [
    ['yesterday\'s "tomorrow" is today', live, `#on=${today}&drive=${today}T23:30`, { day: 'today' }],
    ['a date still ahead stays tomorrow', { ...live, day: 'today' }, `#on=${isoDay(now + 86400)}&drive=${isoDay(now + 86400)}T23:00`, { day: 'tomorrow' }],
    ['a passed date is not moved', live, `#on=${isoDay(now - 86400)}&drive=${isoDay(now - 86400)}T23:30`, { message: 'which has passed', tomorrow: true }],
    ['a far date is not moved', live, `#on=${isoDay(now + 5 * 86400)}`, { message: 'cover today and tomorrow', tomorrow: true }],
    ['31 February is ignored', { arriveBy: null }, '#on=2026-02-31&drive=2026-02-31T07:00', { note: 'isn\'t one this plan offers' }],
    ['a start outside the window', {}, '#on=2025-12-30&drive=2025-12-30T18:00', { note: 'isn\'t one this plan offers' }],
    ['a start between the offered ones', {}, '#on=2025-12-30&drive=2025-12-30T07:10', { note: 'isn\'t one this plan offers' }],
    ['a nonsense fragment', {}, '#on=%00&drive=<b>x</b>', { note: 'isn\'t one this plan offers' }],
    ['an unreadable start time', { leave: '25:99' }, '', { message: 'start time in this link can\'t be read' }],
    ['an unsupported buffer', { buffer: '45' }, '', { message: 'buffer in this link can\'t be read' }],
    ['an unsupported flexibility', { flex: '99' }, '', { message: 'flexibility in this link can\'t be read' }],
    ['an unreadable replay date', { replayDate: '2025-02-31' }, '', { message: 'replay date in this link can\'t be read' }],
    ['another replay night is kept', { replayDate: '2026-01-05', arriveBy: null }, '', { replayDate: '2026-01-05' }],
    ['a link from before this version', {}, '', { title: 'Leave 7:30 am, arrive 2:46 pm' }],
  ];
  for (const [name, change, hash, want] of cases) {
    const view = await open(browser, { search: query(change), hash });
    if (want.message) {
      await view.page.waitForSelector('#status.is-error');
      const status = await view.page.innerText('#status');
      check(status.includes(want.message) && view.seen.requests.length === 0, `links: ${name} ("${status}")`);
      check(await view.page.isVisible('#retry') === Boolean(want.tomorrow), `links: ${name}, tomorrow is ${want.tomorrow ? 'offered' : 'not offered'}`);
      if (want.tomorrow) {
        await view.page.click('#retry');
        await waitForPlan(view.page);
        check(view.seen.requests[0].get('day') === 'tomorrow', `links: ${name}, until the reader asks`);
      }
    } else {
      await waitForPlan(view.page);
      const [sentParams, v] = [view.seen.requests[0], await readView(view.page)];
      if (want.day) check(sentParams.get('day') === want.day && v.hash === hash, `links: ${name} (${sentParams.get('day')}, ${v.hash})`);
      if (want.note) check((await view.page.innerText('#link-note')).includes(want.note), `links: ${name}`);
      if (want.replayDate) check(sentParams.get('replayDate') === want.replayDate && (await view.page.innerText('#replay-name')).includes('6 Jan 2026'), `links: ${name}`);
      if (want.title) check(v.title === want.title && await view.page.isHidden('#link-note'), `links: ${name}`);
    }
    await clean(view.page, view.seen, `links: ${name}`);
    await view.context.close();
  }
}

async function examples(browser) {
  const { context, page, seen } = await open(browser);
  const last = () => Object.fromEntries(seen.requests[seen.requests.length - 1]);
  const dirty = async () => page.evaluate(() => {
    const set = (id, v) => { document.querySelector(`#${id}`).value = v; };
    set('from', 'Patna'); set('day', 'today'); set('leave', '19:45'); set('flex', '12'); set('arriveBy', '08:15'); set('buffer', '60'); set('replayDate', '2026-01-05');
    document.querySelector('input[name=mode][value=live]').checked = true;
  });
  const wanted = [
    { from: 'Delhi', to: 'Lucknow', leave: '05:00' }, { from: 'Delhi', to: 'Lucknow', leave: '05:00', arriveBy: '15:00' },
    { from: 'Noida', to: 'Gurugram', leave: '07:00' }, { from: 'Delhi', to: 'Agra', leave: '06:00' },
  ];
  const buttons = page.locator('[data-replay]');
  check((await buttons.count()) === wanted.length, `examples: ${await buttons.count()} archived examples`);
  for (const [i, want] of wanted.entries()) {
    await dirty();
    await buttons.nth(i).click();
    await waitForPlan(page);
    const full = { from: want.from, to: want.to, day: 'tomorrow', leave: want.leave, flex: '6', mode: 'replay', replayDate: '2025-12-29', ...(want.arriveBy ? { arriveBy: want.arriveBy } : {}) };
    check(JSON.stringify(last()) === JSON.stringify(full), `examples: ${want.from} to ${want.to}${want.arriveBy ? ' by 15:00' : ''} restores everything ${JSON.stringify(last())}`);
  }
  // Route chips only change the route.
  await dirty();
  const chips = page.locator('#presets .chip');
  const routes = await chips.allInnerTexts();
  check(routes.length === 8, `chips: eight routes (${routes.join(', ')})`);
  for (const [i, name] of routes.entries()) {
    await chips.nth(i).click();
    await waitForPlan(page);
    const sent = last();
    const [from, to] = name.split(' → ');
    check(sent.from === from && sent.to === to && sent.day === 'today' && sent.leave === '19:45' && sent.flex === '12' && sent.arriveBy === '08:15' && sent.buffer === '60' && sent.mode === 'live', `chips: ${name} keeps the other fields`);
    check((await page.innerText('#verdict')).includes(from) && (await page.innerText('#verdict .tag')).startsWith('LIVE'), `chips: ${name} renders a live plan`);
    await clean(page, seen, `chips: ${name}`);
  }
  await page.fill('#from', 'Agra');
  await page.fill('#to', 'Jaipur');
  await page.click('#swap');
  await page.click('#go');
  await waitForPlan(page);
  check(last().from === 'Jaipur' && last().to === 'Agra', 'form: swap turns the trip round');
  await context.close();
}

async function edges(browser) {
  // [name, what to ask, text the verdict must have, text it must not have]
  const plans = [
    ['impossible deadline', { arriveBy: '07:00' }, 'No start time gets you to Lucknow by 7:00 am.', 'More time to spare'],
    ['impossible with buffer', { arriveBy: '07:00', buffer: '60' }, 'with your 60 min buffer', 'More time to spare'],
    ['buffer 15', { buffer: '15' }, '3:00 pm deadline with the 15 min buffer', 'NaN'],
    ['buffer 30', { buffer: '30' }, '3:00 pm deadline with the 30 min buffer', 'NaN'],
    ['buffer 60', { buffer: '60' }, '3:00 pm deadline with the 60 min buffer', 'NaN'],
    ['easy deadline', { arriveBy: '23:30' }, 'All 7 tested scenarios meet your 11:30 pm deadline.', 'More time to spare'],
    ['arrives after midnight', { leave: '18:00', arriveBy: null }, 'Your original departure already avoids dense fog.', 'instead of'],
    ['one candidate', { flex: '0' }, '5:00 am is already your best on-time start.', 'instead of'],
    ['original already best', { leave: '10:30', arriveBy: null }, '10:30 am is already your best start.', 'instead of'],
    ['no deadline', { arriveBy: null }, 'Across 7 tested scenarios you arrive between', 'deadline.'],
    ['forecast gap', { to: 'Gapville', mode: 'live', replayDate: null, leave: '12:00', arriveBy: null }, 'runs past the forecast', 'NaN'],
    ['no forecast at all', { to: 'Blankton', mode: 'live', replayDate: null }, 'The forecast does not cover this drive yet.', 'spare'],
  ];
  for (const [name, over, has, hasNot] of plans) {
    const { context, page, seen } = await openPlan(browser, over);
    const text = (await page.innerText('#verdict')).replace(/\s+/g, ' ');
    check(text.includes(has) && !text.includes(hasNot), `edges: ${name} ("${has}")${text.includes(has) ? '' : ` got "${text.slice(0, 400)}"`}`);
    // Two starts side by side only when the API offers a distinct start with more time to spare.
    const data = await api(over);
    const r = data.recommendations ?? {};
    const shownStarts = await page.$$eval('#verdict .choice', (n) => n.map((c) => Number(c.dataset.depart)).join());
    const offered = text.includes('Less fog or more time to spare?');
    check(offered ? shownStarts === `${r.withinDeadline},${r.moreMargin}` : shownStarts === '',
      `edges: ${name}, ${offered ? 'both starts side by side' : 'the single answer'} (${shownStarts || 'none'})`);
    if (name === 'impossible deadline') {
      const titles = await page.$$eval('.option-title', (n) => n.map((t) => t.textContent).join('|'));
      const v = await readView(page);
      check(titles.includes('Earliest arrival') && !titles.includes('Least fog before') && v.robust.includes('None of the 7 tested scenarios meets') && (await page.innerText('#sim-reset')) === 'Back to earliest arrival', `edges: earliest arrival leads, with its own what-ifs (${titles})`);
      await page.screenshot({ path: path.join(OUT, 'impossible-deadline.png'), fullPage: true });
    }
    if (['forecast gap', 'no forecast at all'].includes(name)) {
      // With no forecast at all there is nothing to compare, so the plan is already on view and has no card.
      const planCard = await page.evaluate(() => { document.querySelector('.option [data-view]')?.click(); return document.querySelector('.option')?.innerText ?? null; });
      check((planCard === null) === (name === 'no forecast at all'), `edges: ${name}, cards appear only when there is something to compare`);
      const v = await readView(page);
      const texts = [v.title, v.share, ...(planCard === null ? [] : [v.selected, v.spoken, planCard])];
      const guesses = texts.filter((t) => !t?.includes('arrival unknown') || /arrive \d/.test(t));
      check(!guesses.length, `edges: ${name}, a guess at the arrival is never shown (${guesses.join(' / ') || v.title})`);
      check(v.timeline.includes(planCard === null ? 'There is no forecast for this drive yet' : 'part of this drive has none'), `edges: ${name}, the fog timeline says so (${v.timeline})`);
      check(!(await page.innerText('#compare')).includes('later than your plan'), `edges: ${name}, nothing is compared with that guess`);
    }
    if (name === 'no forecast at all') await page.screenshot({ path: path.join(OUT, 'no-forecast.png') });
    if (name === 'one candidate') check(await page.isHidden('#back-to-cards') && await page.isDisabled('#sim-range'), 'edges: a single start has nothing to compare or slide');
    await clean(page, seen, `edges: ${name}`);
    await context.close();
  }

  // An API from before this version: what-ifs for three starts, no margin, no "depart" on them.
  const old = await api({});
  const keep = [old.planned.depart, old.recommendations.withinDeadline, old.recommendations.lowestExposure].map(String);
  const data = { ...old, margin: undefined, recommendations: { ...old.recommendations, moreMargin: undefined } };
  data.stability = Object.fromEntries(keep.map((k) => [k, { ...old.stability[k], depart: undefined, latest: undefined, completeCount: undefined }]));
  const before = await openPlan(browser, {}, { answer: (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) }) });
  check((await before.page.$$('.option')).length === 3 && (await readView(before.page)).robust.includes('2 of 7 tested scenarios'), 'edges: an older API still gives a full page, without the new card');
  await before.page.evaluate(() => document.querySelectorAll('#strip .bar')[14].click());
  check((await readView(before.page)).robust === 'No what-if checks are available for this start.', 'edges: a start without its own what-ifs says so');
  await clean(before.page, before.seen, 'edges: older API');
  await before.context.close();

  // Failures, retry and rapid requests.
  const view = await openPlan(browser);
  await view.page.fill('#from', 'Nowhereville');
  await view.page.click('#go');
  await view.page.waitForSelector('#result-error:not([hidden])');
  check((await view.page.innerText('#status')).includes('Couldn\'t find') && await view.page.isHidden('#result-body'), 'errors: an unknown place is explained and the old plan is gone');
  await view.page.screenshot({ path: path.join(OUT, 'error.png') });
  await view.page.fill('#from', 'Delhi');
  await view.page.route('**/api/plan?**', (route) => route.abort());
  await view.page.click('#go');
  // Polled from here: Playwright's in-page polling uses eval, which the page's CSP rightly blocks.
  for (let i = 0; i < 100 && !(await view.page.textContent('#status')).includes('Could not reach'); i += 1) await view.page.waitForTimeout(100);
  await view.page.unroute('**/api/plan?**');
  await view.page.click('#retry');
  await waitForPlan(view.page);
  check((await readView(view.page)).title.includes('7:30 am'), 'errors: retry brings the plan back');
  const slow = async (route) => {
    if (route.request().url().includes('leave=04')) await new Promise((r) => setTimeout(r, 900));
    await route.continue();
  };
  await view.page.route('**/api/plan?**', slow);
  for (const leave of ['04:00', '04:30', '06:30']) {
    await view.page.fill('#leave', leave);
    await view.page.evaluate(() => document.querySelector('#plan-form').requestSubmit());
  }
  await view.page.waitForTimeout(2200);
  const final = await readView(view.page);
  check((await view.page.innerText('.option .option-depart')) === '6:30 am' && final.href.includes('leave=06%3A30') && final.share.endsWith(final.href), 'errors: of three quick requests only the last one counts');
  await clean(view.page, view.seen, 'errors', { ignore: /400|ERR_FAILED/ });
  await view.context.close();

  // A failed shared link keeps its start for the retry.
  let fail = true;
  const shared = await open(browser, { search: query(), hash: '#on=2025-12-30&drive=2025-12-30T06:00', answer: (route) => (fail ? route.fulfill({ status: 502, contentType: 'application/json', body: '{"ok":false,"error":"The weather service did not answer."}' }) : route.continue()) });
  await shared.page.waitForSelector('#result-error:not([hidden])');
  fail = false;
  await shared.page.click('#retry-results');
  await waitForPlan(shared.page);
  check((await readView(shared.page)).title.includes('6:00 am'), 'errors: retrying a shared link still opens its start');
  await shared.context.close();
}

/** Rectangles that must not touch, text that must not be cut, and a heading that must not resize. */
const measure = (page) => page.evaluate(() => {
  const seenBox = (n) => n.offsetParent !== null && getComputedStyle(n).visibility !== 'hidden';
  const rect = (n, text) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    const r = (text ? range : n).getBoundingClientRect();
    return { l: r.left, r: r.right, t: r.top, b: r.bottom, name: `${n.className} "${n.textContent.slice(0, 22)}"` };
  };
  const groups = {
    key: ['#sim-key li', true], tags: ['.bar-tag', true], hours: ['.bar .t:not(:empty)', true], cards: ['.option', false], stats: ['.stat', false],
    foot: ['.sim-foot > *', false], head: ['.drive-head > *', false], pills: ['#selected > *', false], top: ['.verdict-top > *', false], share: ['.share > *', false],
    checks: ['.checks > *', false], badges: ['.option.is-viewing .badge', false], sections: ['#result-body > *', false],
    ...Object.fromEntries([...document.querySelectorAll('.option')].map((c, i) => { c.dataset.n = i; return [`card ${i}`, [`.option[data-n="${i}"] > *, .option[data-n="${i}"] dd, .option[data-n="${i}"] dt`, false]]; })),
  };
  const hits = [];
  for (const [group, [selector, text]] of Object.entries(groups)) {
    const nodes = [...document.querySelectorAll(selector)].filter(seenBox);
    const boxes = nodes.map((n) => rect(n, text));
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        if (nodes[i].contains(nodes[j]) || nodes[j].contains(nodes[i])) continue;
        const [a, b] = [boxes[i], boxes[j]];
        if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 0.5 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 0.5) hits.push(`${group}: ${a.name} / ${b.name}`);
      }
    }
  }
  const cut = [...document.querySelectorAll('#results *')].filter((n) => {
    if (!seenBox(n) || n.closest('#strip, .leaflet-container, .sr-only') || !n.childElementCount === false) return false;
    const r = n.getBoundingClientRect();
    return r.width > 0 && (r.right > document.documentElement.clientWidth + 0.5 || r.left < -0.5 || (getComputedStyle(n).overflowX !== 'visible' && n.scrollWidth > n.clientWidth + 1));
  }).map((n) => `${n.className || n.id}`);
  const bars = [...document.querySelectorAll('#strip .bar')];
  return {
    hits, cut: [...new Set(cut)],
    bars: bars.length, hidden: bars.filter((b) => b.querySelector('.track').offsetHeight < 60 || b.querySelector('.fill').offsetHeight < 2).length,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});

async function layout(browser) {
  for (const width of WIDTHS) {
    for (const [name, over] of [['3 pm', {}], ['neighbours', { leave: '07:30', arriveBy: '15:05', flex: '2' }], ['buffer', { buffer: '60' }], ['too late', { arriveBy: '07:00', leave: '01:00', flex: '12' }]]) {
      const { context, page, seen } = await openPlan(browser, over, { width, height: 800 });
      const spots = new Set();
      const bad = [];
      const n = await page.locator('#strip .bar').count();
      for (let i = 0; i < n; i += 1) {
        await page.evaluate((k) => { const r = document.querySelector('#sim-range'); r.value = String(k); r.dispatchEvent(new Event('input')); }, i);
        await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
        spots.add(await page.evaluate(() => Math.round(document.querySelector('#sim-range').getBoundingClientRect().top + window.scrollY)));
        const m = await measure(page);
        if (m.hits.length || m.cut.length || m.hidden || m.sideways > 0) bad.push(`start ${i}: ${JSON.stringify(m)}`);
      }
      check(n > 5 && !bad.length, `layout ${width} ${name}: ${n} starts, nothing overlaps, is cut or hidden ${bad.slice(0, 1).join('')}`);
      check(spots.size === 1, `layout ${width} ${name}: the slider never moves (${[...spots].join(', ')})`);
      if (name === '3 pm') {
        await page.click('#sim-reset');
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await page.screenshot({ path: path.join(OUT, `page-${width}.png`), fullPage: true });
      }
      await clean(page, seen, `layout ${width} ${name}`);
      await context.close();
    }
  }
}

// ---------- run ----------

async function startServer() {
  if (process.env.BASE) return null;
  const child = spawn(process.execPath, [path.join(__dirname, 'offline-server.mjs')], { env: { ...process.env, PORT: new URL(BASE).port }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ready, fail) => {
    child.stdout.on('data', (line) => { if (String(line).includes('http://')) ready(); });
    child.on('exit', (code) => fail(new Error(`offline server stopped (${code}); is ${BASE} in use?`)));
  });
  return child;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  process.stdout.write(`Browser ${browser.version()}, screenshots in ${OUT}\n`);
  try {
    const groups = { answer, starts, cards, slider, links, examples, edges, layout };
    const only = process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(groups);
    for (const name of only) await groups[name](browser);
  } finally {
    await browser.close();
    server?.kill();
  }
  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n${failures.map((f) => `  ${f}\n`).join('')}`);
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  process.stderr.write(`${err.stack || err}\n`);
  process.exit(1);
});
