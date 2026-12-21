// The web app's own numbers, words and links, checked in Node against the engine's real output.
// web/ holds plain browser modules with no package.json, so Node loads a temporary copy marked as one.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { at, fixture, LEAVE_TS, scoreFixture } from './fixtures/support.mjs';
import { resolveDeadline } from '../src/window.mjs';

const web = fileURLToPath(new URL('../../web/', import.meta.url));
const read = (name) => readFileSync(join(web, name), 'utf8');
const scripts = readdirSync(web).filter((name) => name.endsWith('.js'));
const version = /app\.js(\?v=\d+)/.exec(read('index.html'))[1];

const copy = mkdtempSync(join(tmpdir(), 'fogwindow-web-'));
scripts.forEach((name) => copyFileSync(join(web, name), join(copy, name)));
writeFileSync(join(copy, 'package.json'), '{"type":"module"}');
after(() => rmSync(copy, { recursive: true, force: true }));
const load = (name) => import(`${pathToFileURL(join(copy, name)).href}${version}`);
const dom = await load('dom.js');
const model = await load('model.js');
const link = await load('link.js');

const MINUTE = 60;
const DAY = 86400;
const BAD_WORDS = /\bnull\b|undefined|NaN|Infinity|Invalid|\b0 km less|safer|safest|guarantee|probab|chance/i;

/** What the API answers for the recorded trip: the engine's result plus the fields planTrip adds. */
function answer({ arriveBy = 15 * 60, bufferMin = 0, over = {} } = {}) {
  const deadline = arriveBy === null ? null
    : resolveDeadline({ requestedTs: LEAVE_TS, leaveMinutes: 300, arriveByMinutes: arriveBy, bufferMin });
  return {
    ...scoreFixture(undefined, { deadline, ...over }),
    from: { name: 'Delhi' }, to: { name: 'Lucknow' }, mode: 'replay', requestedDepart: over.requestedTs ?? LEAVE_TS, deadline,
  };
}
const plan = (options) => model.normalizePlan(answer(options));

test('every page asset is linked with the same version, so a deploy never mixes old and new files', () => {
  const links = ['index.html', ...scripts].flatMap((name) => [...read(name).matchAll(/([\w-]+\.(?:js|css))(\?v=\d+)?["']/g)]
    .map(([, file, v]) => ({ name, file, v }))).filter(({ file }) => file !== 'config.js' && (scripts.includes(file) || file === 'styles.css'));
  assert.ok(links.length > 10);
  assert.deepEqual(links.filter(({ v }) => v !== version), []);
});

test('each start shows its own what-ifs, worst fog and latest arrival, for every deadline', () => {
  for (const arriveBy of [null, 7 * 60, 13 * 60 + 40, 15 * 60, 23 * 60]) {
    const data = answer({ arriveBy });
    const p = model.normalizePlan(data);
    for (const trip of p.usable) {
      const raw = data.stability[String(trip.depart)];
      const shown = model.stabilityFor(p, trip.depart);
      assert.equal(shown.trip.depart, trip.depart);
      assert.equal(shown.scenarios.find((s) => s.id === 'baseline').arrive, trip.arrive);
      assert.equal(shown.meeting, arriveBy === null ? null : raw.scenarios.filter((s) => s.meetsDeadline).length);
      assert.equal(shown.worst.denseKm, Math.max(...raw.scenarios.map((s) => s.denseKm)));
      assert.equal(shown.latest.arrive, Math.max(...raw.scenarios.map((s) => s.arrive)));
    }
  }
});

test('what-ifs that belong to another start are refused, not shown', () => {
  const data = answer();
  const [seven, sevenThirty] = [at('07:00'), at('07:30')].map(String);
  const swapped = model.normalizePlan({ ...data, stability: { ...data.stability, [seven]: data.stability[sevenThirty] } });
  assert.equal(model.stabilityFor(swapped, at('07:00')), null);
  assert.equal(model.checksSummary(swapped, model.tripAt(swapped, at('07:00'))), null);
  // Without the start's own timestamp (an older API), the forecast arrival still gives it away.
  const { depart, ...anonymous } = data.stability[sevenThirty];
  const unnamed = model.normalizePlan({ ...data, stability: { [seven]: anonymous, [sevenThirty]: anonymous } });
  assert.equal(model.stabilityFor(unnamed, at('07:00')), null);
  assert.equal(model.stabilityFor(unnamed, at('07:30')).meeting, 2);
});

test('an older API response still gives a plan, without the new alternative', () => {
  const { margin, stability, recommendations: { moreMargin, ...recommendations }, ...rest } = answer();
  const p = model.normalizePlan({ ...rest, recommendations, stability: { [at('07:30')]: stability[at('07:30')] } });
  assert.equal(p.recommended.depart, at('07:30'));
  assert.equal(model.marginOption(p), null);
  assert.equal(model.stabilityFor(p, at('07:00')), null);
  assert.deepEqual(model.namedStarts(p).map((s) => s.key), ['plan', 'best', 'least']);
});

test('the shown arrival and the deadline status agree to the second, with and without a buffer', () => {
  for (const bufferMin of [0, 15, 30, 60]) {
    for (const seconds of [-3600, -61, -60, -59, -1, 0, 1, 29, 30, 59, 60, 61, 3600]) {
      const data = answer({ bufferMin });
      const { slackMin, meetsDeadline, ...trip } = data.planned;
      const moved = { ...trip, arrive: data.deadline.latestArrival + seconds };
      const p = model.normalizePlan({ ...data, planned: moved, candidates: [moved], best: null, stability: null, recommendations: undefined, margin: undefined });
      const late = (dom.etaMinute(moved.arrive) - data.deadline.latestArrival) / MINUTE;
      const label = `${seconds} s from the limit, ${bufferMin} min buffer`;
      assert.equal(p.planned.slackMin, -late || 0, label);
      assert.equal(p.planned.meetsDeadline, seconds <= 0, label);
      const text = model.deadlineStatus(p.planned, p.deadline);
      assert.equal(text.startsWith('late by'), seconds > 0, `${label}: ${text}`);
      if (late > 0) assert.ok(text.startsWith(`late by ${dom.fmtDuration(late)}`), `${label}: ${text}`);
      if (late < 0) assert.ok(text.startsWith(`on time, ${dom.fmtDuration(-late)} spare`), `${label}: ${text}`);
    }
  }
});

test('an arrival that rounds up to midnight is dated the next day', () => {
  const trip = { depart: at('18:00'), arrive: at('00:00') + DAY - 30 };
  assert.equal(model.crossesMidnight(trip), true);
  assert.match(dom.fmtEtaOn(trip.arrive, trip.depart), /^12:00 am on Wed, 31 Dec$/);
  assert.equal(model.crossesMidnight({ ...trip, arrive: trip.arrive - MINUTE }), false);
});

test('the roomier start is offered with its real cost, and only when it beats the recommendation', () => {
  const option = model.marginOption(plan());
  assert.deepEqual(
    { depart: option.trip.depart, extraMin: option.extraMin, onTime: option.onTime, tested: option.tested, cost: option.cost },
    { depart: at('07:00'), extraMin: 22, onTime: 5, tested: 7, cost: 'meets 20 km more dense fog (152 km against 132 km)' },
  );
  const data = answer();
  const same = model.normalizePlan({ ...data, recommendations: { ...data.recommendations, moreMargin: at('07:30') } });
  assert.equal(model.marginOption(same), null, 'the recommendation itself is not an alternative');
  const worse = model.normalizePlan({ ...data, recommendations: { ...data.recommendations, moreMargin: at('08:00') } });
  assert.equal(model.marginOption(worse), null, 'a later, tighter start is not an alternative');
});

test('a plan with no dense fog explains what moving would cost, and equal fog keeps your start', () => {
  const trip = (depart, arrive, moderateKm) => ({ depart, arrive, complete: true, denseKm: 0, fogKm: moderateKm, allFogKm: moderateKm });
  const original = trip(at('08:00'), at('14:00'), 35);
  assert.deepEqual(model.practicalTrade(original, trip(at('10:00'), at('16:00'), 0)), {
    lead: 'Your original departure already avoids dense fog.',
    trade: 'Leaving 2 h later reduces moderate fog by 35 km, but you would arrive 2 h later.',
    keep: 'Keeping your original departure may be more practical if your schedule matters.',
  });
  assert.equal(model.practicalTrade(original, trip(at('10:00'), at('16:00'), 35)), null);
  const clear = { ...fixture.grid, levels: fixture.grid.levels.map((row) => row.map(() => 0)) };
  const p = plan({ over: { grid: clear } });
  assert.equal(p.recommended.depart, LEAVE_TS);
  assert.match(model.explainChoice(p).lead, /already the least foggy/);
});

test('missing forecast never reads as clear, on time or tested', () => {
  const gap = { ...fixture.grid, levels: fixture.grid.levels.map((row) => row.map(() => null)) };
  const p = plan({ over: { grid: gap } });
  assert.equal(p.planned.complete, false);
  assert.equal(p.usable.length, 0);
  assert.equal(model.deadlineStatus(p.planned, p.deadline), null);
  const checks = model.stabilityFor(p, LEAVE_TS);
  assert.deepEqual([checks.completeCount, checks.meeting, checks.worst, checks.latest], [0, 0, null, null]);
  assert.equal(model.checksSummary(p, p.planned).text, 'The forecast is too short to test delays for this start.');
  // The engine drives an unknown stretch at full speed, so its arrival is a guess and is never shown.
  assert.equal(model.arrivalText(p.planned, LEAVE_TS), 'arrival unknown');
  assert.match(model.shareText(p, p.planned, 'https://x.test/'), /5:00 am IST → arrival unknown: forecast incomplete/);
});

test('no sentence contains a blank value, a chance or a promise, for any deadline, buffer or start', () => {
  for (const hour of [1, 5, 9, 15, 21]) {
    for (const arriveBy of [null, 0, 6 * 60, 9 * 60 + 30, 15 * 60, 18 * 60 + 15, 23 * 60 + 59]) {
      for (const bufferMin of arriveBy === null ? [0] : [0, 60]) {
        const requestedTs = at(`${String(hour).padStart(2, '0')}:00`);
        const deadline = arriveBy === null ? null : resolveDeadline({ requestedTs, leaveMinutes: hour * 60, arriveByMinutes: arriveBy, bufferMin });
        const p = plan({ arriveBy, bufferMin, over: { requestedTs, deadline } });
        const why = model.explainChoice({ ...p });
        const words = [why.lead, ...why.facts, why.remaining ?? '', ...p.candidates.flatMap((trip) => [
          model.checksSummary(p, trip)?.text ?? '', model.nightNote(p, trip) ?? '', model.shareText(p, trip, 'https://x.test/'),
        ])].join('\n');
        assert.doesNotMatch(words, BAD_WORDS, `leave ${hour}:00, arrive by ${arriveBy}, buffer ${bufferMin}`);
      }
    }
  }
});

test('a link round-trips every start, and keeps the selection out of the query', () => {
  const p = plan();
  for (const trip of p.candidates) {
    const url = new URL(link.planUrl('https://x.test/', 'from=Delhi&to=Lucknow', p, trip));
    const wanted = link.readFragment(url.hash);
    assert.deepEqual([...url.searchParams.keys()], ['from', 'to']);
    assert.equal(wanted.on, '2025-12-30');
    assert.equal(link.openingDrive(p, wanted).trip.depart, trip.depart);
  }
  const open = (hash) => link.openingDrive(p, link.readFragment(hash));
  assert.deepEqual([open('').shared, open('#on=2025-12-30&drive=2025-12-30T07:00').shared], ['none', 'shown']);
  for (const bad of ['2025-12-30T07:10', '2025-12-31T07:00', '2026-02-31T07:00', '2025-12-30', '25:99', '%00', '']) {
    const got = open(`#on=2025-12-30&drive=${bad}`);
    assert.deepEqual([got.shared, got.trip.depart], ['missing', at('07:30')], bad);
  }
});

test('a link never moves to another day on its own', () => {
  const request = (text) => new URLSearchParams(text);
  const lastMinute = at('23:59'); // 30 December in India
  assert.deepEqual(link.dayFor('2025-12-30', lastMinute), { status: 'ok', day: 'today' });
  assert.deepEqual(link.dayFor('2025-12-31', lastMinute), { status: 'ok', day: 'tomorrow' });
  assert.deepEqual(link.dayFor('2025-12-31', lastMinute + MINUTE), { status: 'ok', day: 'today' });
  assert.equal(link.dayFor('2025-12-30', lastMinute + MINUTE).status, 'past');
  assert.match(link.linkProblem(request('mode=live'), { on: '2025-12-29' }, lastMinute).message, /has passed, so nothing was planned/);
  assert.match(link.linkProblem(request('mode=live'), { on: '2026-01-05' }, lastMinute).message, /cover today and tomorrow/);
  assert.equal(link.linkProblem(request('mode=replay&replayDate=2025-12-29'), { on: '2025-12-30' }, lastMinute + 9 * DAY), null);
  const wrong = [['day', 'friday'], ['leave', '25:00'], ['flex', '99'], ['flex', '-1'], ['arriveBy', '7'], ['buffer', '45'], ['replayDate', '2025-02-31']];
  for (const [field, value] of wrong) {
    assert.match(link.linkProblem(request(`mode=replay&${field}=${value}`), { on: null }, lastMinute).message, /can't be read/, field);
  }
  assert.match(link.linkProblem(request('mode=weekly'), { on: null }, lastMinute).message, /forecast type in this link can't be read/);
  assert.equal(link.linkProblem(request('mode=live&day=today&leave=23:30&flex=0&arriveBy=06:00&buffer=15'), { on: '2025-12-30' }, lastMinute), null);
  assert.equal(link.parseStamp('2025-12-30T07:00'), at('07:00'));
  assert.equal(link.parseStamp('2025-02-29'), null);
});
