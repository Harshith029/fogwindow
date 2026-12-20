// The real engine on recorded inputs (Delhi to Lucknow, replay of 2025-12-29, trip on
// 30 Dec), plus the full request pipeline with stubbed upstreams. No network.
import assert from 'node:assert/strict';
import { afterEach, before, test } from 'node:test';
import { createCache } from '../src/cache.mjs';
import { normalizeKm, stretchLengths } from '../src/fog.mjs';
import { planTrip, scorePlan } from '../src/plan.mjs';
import { istClock, istMidnightTs } from '../src/time.mjs';
import { resolveDeadline } from '../src/window.mjs';
import { allFinite, fixture, fixtureFetch, jsonResponse, memoryClient } from './fixtures/support.mjs';

const realFetch = globalThis.fetch;
let handler;

before(async () => {
  delete process.env.CACHE_TABLE;
  ({ handler } = await import('../src/index.mjs'));
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const LEAVE_TS = istMidnightTs('2025-12-30') + 5 * 3600;
const at = (clock) => istMidnightTs('2025-12-30') + Number(clock.slice(0, 2)) * 3600 + Number(clock.slice(3)) * 60;
const QUERY = Object.freeze({
  from: 'Delhi', to: 'Lucknow', mode: 'replay', replayDate: '2025-12-29',
  leave: '05:00', day: 'tomorrow', flex: '6', arriveBy: '15:00', buffer: '0',
});

function scoreFixture(deadlineInput = { arriveByMinutes: 15 * 60, bufferMin: 0 }) {
  const points = normalizeKm(fixture.points, fixture.route.distanceKm);
  const road = {
    source: 'osrm',
    distanceKm: fixture.route.distanceKm,
    durationSec: fixture.route.durationSec,
    coords: fixture.route.geometry.map(([lat, lon]) => ({ lat, lon })),
  };
  const deadline = resolveDeadline({ requestedTs: LEAVE_TS, leaveMinutes: 300, ...deadlineInput });
  return scorePlan({
    grid: fixture.grid,
    road,
    points,
    stretches: stretchLengths(points),
    baseSpeedKmh: road.distanceKm / (road.durationSec / 3600),
    requestedTs: LEAVE_TS,
    flexHours: 6,
    nowTs: fixture.now,
    deadline,
  });
}

const tripAt = (plan, ts) => plan.candidates.find((c) => c.depart === ts);
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} not within ${tolerance} of ${expected}`);

function assertAcceptance(plan) {
  const { recommendations: r } = plan;
  assert.equal(r.original, at('05:00'));
  assert.equal(r.withinDeadline, at('07:30'));
  assert.equal(r.lowestExposure, at('10:30'));
  assert.equal(r.earliestArrival, null);
  assert.equal(plan.best.depart, r.lowestExposure);

  const original = tripAt(plan, r.original);
  near(original.denseKm, 253.4, 0.5, 'original dense km');
  assert.equal(istClock(original.arrive), '13:33');

  const within = tripAt(plan, r.withinDeadline);
  near(within.denseKm, 131.8, 0.5, 'withinDeadline dense km');
  assert.equal(istClock(within.arrive), '14:45');
  assert.equal(within.meetsDeadline, true);
  assert.ok(within.slackMin >= 0);

  const lowest = tripAt(plan, r.lowestExposure);
  assert.equal(lowest.denseKm, 0);
  assert.equal(istClock(lowest.arrive), '16:07');
  assert.equal(lowest.meetsDeadline, false);

  const nine = tripAt(plan, at('09:00'));
  near(nine.denseKm, 70.9, 0.5, '09:00 dense km');
  assert.equal(istClock(nine.arrive), '15:27');
  assert.equal(nine.meetsDeadline, false);
  assert.ok(nine.slackMin < 0);
}

test('acceptance: the recorded Delhi to Lucknow replay with arriveBy 15:00', () => {
  const plan = scoreFixture();
  assertAcceptance(plan);
  assert.equal(plan.candidates.length, 25);
  assert.equal(plan.incomplete.length, 0);
});

test('the engine reproduces the deployed answer for every departure', () => {
  const plan = scoreFixture();
  for (const recorded of fixture.recorded) {
    const trip = tripAt(plan, recorded.depart);
    near(trip.arrive, recorded.arrive, 5, `arrival for ${istClock(recorded.depart)}`);
    // Checkpoint km are rescaled from 486.5 to the road's 487.0 km, so km grow by about 0.1 %.
    near(trip.denseKm, recorded.denseKm, 0.5, `dense km for ${istClock(recorded.depart)}`);
  }
});

test('every trip carries the full fog breakdown, and the categories add up to the road', () => {
  const plan = scoreFixture();
  for (const t of [plan.planned, ...plan.candidates]) {
    const sum = t.clearKm + t.shallowKm + t.moderateKm + t.denseOnlyKm + t.veryDenseKm + t.unknownKm;
    near(sum, 487, 0.5, 'category sum');
    near(t.denseKm, t.denseOnlyKm + t.veryDenseKm, 0.15, 'dense split');
    near(t.fogKm, t.moderateKm + t.denseOnlyKm + t.veryDenseKm, 0.25, 'fogKm stays levels 2-4');
    near(t.allFogKm, t.shallowKm + t.fogKm, 0.25, 'allFogKm is levels 1-4');
    assert.equal(t.complete, true);
    assert.equal(t.coverage, 1);
    assert.equal(t.durationMin, Math.round((t.arrive - t.depart) / 60));
    near(t.durationMin, 338 + t.fogDelayMin, 1, 'duration = clear-road time + fog delay');
    assert.equal(t.stretches.at(-1).toKm, 487);
    assert.equal(t.stretches.at(-1).exit, t.arrive);
  }
});

test('stability is reported for the original, within-deadline and lowest-exposure departures', () => {
  const plan = scoreFixture();
  const keys = Object.keys(plan.stability).sort();
  assert.deepEqual(keys, [at('05:00'), at('07:30'), at('10:30')].map(String).sort());
  const within = plan.stability[String(at('07:30'))];
  assert.equal(within.tested, 7);
  const baseline = within.scenarios.find((s) => s.id === 'baseline');
  assert.equal(baseline.arrive, tripAt(plan, at('07:30')).arrive);
  assert.equal(baseline.denseKm, tripAt(plan, at('07:30')).denseKm);
  assert.equal(within.meetingDeadline, within.scenarios.filter((s) => s.meetsDeadline === true).length);
  assert.ok(within.denseMax >= within.denseMin);
  assert.ok(allFinite(plan));
});

test('an impossible deadline reports lateness and the earliest arrival instead', () => {
  const plan = scoreFixture({ arriveByMinutes: 9 * 60, bufferMin: 30 });
  assert.equal(plan.recommendations.withinDeadline, null);
  const earliest = tripAt(plan, plan.recommendations.earliestArrival);
  assert.equal(earliest.arrive, Math.min(...plan.candidates.map((c) => c.arrive)));
  assert.ok(plan.candidates.every((c) => c.meetsDeadline === false && c.slackMin < 0));
  assert.match(plan.notes.join(' '), /No departure in your window arrives by 08:30/);
});

test('the full request: handler, stubbed upstreams, recorded forecast', async () => {
  const { fetchStub, calls } = fixtureFetch();
  globalThis.fetch = fetchStub;
  const res = await handler({ rawPath: '/api/plan', queryStringParameters: QUERY }, { getRemainingTimeInMillis: () => 29000 });
  assert.equal(res.statusCode, 200);
  const { data } = JSON.parse(res.body);
  assertAcceptance(data);
  assert.equal(data.route.source, 'osrm');
  assert.equal(data.points.at(-1).km, data.route.distanceKm);
  assert.deepEqual(data.deadline, { arriveBy: at('15:00'), bufferMin: 0, latestArrival: at('15:00') });
  assert.equal(data.forecast.source, 'open-meteo-historical-forecast');
  assert.equal(data.forecast.cached, false);
  assert.ok(Number.isInteger(data.forecast.fetchedAt));
  assert.equal(data.grid.fetchedAt, undefined);
  assert.deepEqual(data.window, { start: at('05:00') - 6 * 3600, end: at('05:00') + 6 * 3600, stepMin: 30 });
  assert.equal(data.requestedDepart, at('05:00'));
  assert.deepEqual(calls.map((c) => c.kind).sort(), ['forecast', 'geocode', 'geocode', 'route']);
});

test('a plan without arriveBy keeps the old contract and has no deadline fields set', async () => {
  globalThis.fetch = fixtureFetch().fetchStub;
  const { arriveBy, buffer, ...query } = QUERY;
  const data = await planTrip(query);
  assert.equal(data.deadline, null);
  assert.equal(data.recommendations.withinDeadline, null);
  assert.equal(data.recommendations.earliestArrival, null);
  assert.equal(data.best.depart, at('10:30'));
  assert.ok(data.candidates.every((c) => c.meetsDeadline === null && c.slackMin === null));
  for (const key of ['mode', 'replayDate', 'now', 'from', 'to', 'route', 'points', 'grid', 'planned', 'best', 'candidates', 'flexHours', 'notes', 'cache']) {
    assert.ok(key in data, key);
  }
});

test('cached forecasts report cached: true, and items cached before fetchedAt give null', async () => {
  globalThis.fetch = fixtureFetch().fetchStub;
  const memory = memoryClient();
  const cache = createCache({ table: 't', loadClient: async () => memory.client, loadCommands: async () => memory.commands });
  const first = await planTrip(QUERY, undefined, { cached: cache.cached });
  assert.equal(first.forecast.cached, false);
  assert.ok(memory.puts.some((k) => k.startsWith('wx#replay#2025-12-29#')));

  const second = await planTrip(QUERY, undefined, { cached: cache.cached });
  assert.equal(second.forecast.cached, true);
  assert.equal(second.forecast.fetchedAt, first.forecast.fetchedAt);

  for (const [key, item] of memory.items) {
    if (!key.startsWith('wx#')) continue;
    const { fetchedAt, ...old } = JSON.parse(item.body);
    memory.items.set(key, { ...item, body: JSON.stringify(old) });
  }
  const legacy = await planTrip(QUERY, undefined, { cached: cache.cached });
  assert.equal(legacy.forecast.fetchedAt, null);
  assertAcceptance(legacy);
});

test('a failing or hanging cache still returns the plan', async () => {
  for (const options of [{ failOn: 'get' }, { failOn: 'put' }, { failOn: 'both' }, { hangOn: 'both' }]) {
    globalThis.fetch = fixtureFetch().fetchStub;
    const memory = memoryClient(options);
    const cache = createCache({
      table: 't',
      loadClient: async () => memory.client,
      loadCommands: async () => memory.commands,
      readTimeoutMs: 30,
      writeTimeoutMs: 30,
    });
    const data = await planTrip(QUERY, undefined, { cached: cache.cached });
    assertAcceptance(data);
  }
  globalThis.fetch = fixtureFetch().fetchStub;
  const broken = createCache({ table: 't', loadClient: async () => { throw new Error('no sdk'); }, loadCommands: async () => ({}) });
  const data = await planTrip(QUERY, undefined, { cached: broken.cached });
  assert.equal(data.cache.weather, 'off');
  assertAcceptance(data);
});

test('a malformed forecast is a 502 and is never cached', async () => {
  const shifted = (url) => {
    const count = new URL(url).searchParams.get('latitude').split(',').length;
    const { fetchStub } = fixtureFetch();
    return fetchStub(url).then(async (res) => {
      const body = await res.json();
      return jsonResponse(body.slice(0, count).map((loc) => ({
        ...loc,
        hourly: { ...loc.hourly, time: loc.hourly.time.map((t) => t + 3600) },
      })));
    });
  };
  globalThis.fetch = fixtureFetch({ forecast: shifted }).fetchStub;
  const memory = memoryClient();
  const cache = createCache({ table: 't', loadClient: async () => memory.client, loadCommands: async () => memory.commands });
  await assert.rejects(planTrip(QUERY, undefined, { cached: cache.cached }), { name: 'UpstreamError', status: 502 });
  assert.ok(!memory.puts.some((k) => k.startsWith('wx#')), 'no weather item stored');
  assert.ok(memory.puts.some((k) => k.startsWith('route#')), 'the good route is still cached');

  globalThis.fetch = fixtureFetch({ forecast: shifted }).fetchStub;
  const res = await handler({ rawPath: '/api/plan', queryStringParameters: QUERY });
  assert.equal(res.statusCode, 502);
  assert.match(JSON.parse(res.body).error, /weather or road service/);
});

test('no drivable road is a 400; a router outage is a 503; neither is a straight-line plan', async () => {
  globalThis.fetch = fixtureFetch({ route: () => jsonResponse({ code: 'NoRoute', message: 'Impossible route' }, 400) }).fetchStub;
  let res = await handler({ rawPath: '/api/plan', queryStringParameters: QUERY });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error, 'No drivable road route between these places.');

  globalThis.fetch = fixtureFetch({ route: () => jsonResponse({ message: 'down' }, 502) }).fetchStub;
  res = await handler({ rawPath: '/api/plan', queryStringParameters: QUERY });
  assert.equal(res.statusCode, 503);
  assert.equal(JSON.parse(res.body).error, 'Road routing is temporarily unavailable. Please try again in a minute.');
});

test('a departure window that has fully passed is a 400 before any network call', async () => {
  globalThis.fetch = () => assert.fail('no network call expected');
  const res = await handler({
    rawPath: '/api/plan',
    queryStringParameters: { ...QUERY, day: 'today', leave: '05:00', flex: '6' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error, 'That departure window has already passed. Pick a later time or tomorrow.');
});

test('a partly passed window keeps its bounds and starts from the first slot after now', async () => {
  globalThis.fetch = fixtureFetch().fetchStub;
  // Replay "now" is 18:00 IST on the replay date; 15:00 today +/- 6 h runs to 21:00.
  const data = await planTrip({ ...QUERY, day: 'today', leave: '15:00', arriveBy: '' });
  const now = istMidnightTs('2025-12-29') + 18 * 3600;
  assert.equal(data.now, now);
  assert.equal(data.planned.depart, now);
  assert.equal(data.window.end, istMidnightTs('2025-12-29') + 21 * 3600);
  assert.ok([...data.candidates, ...data.incomplete].every((c) => c.depart >= now && c.depart <= data.window.end));
  assert.match(data.notes.join(' '), /already passed, so the plan starts from 18:00/);
});
