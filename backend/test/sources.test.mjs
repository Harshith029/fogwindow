// Upstream handling with a stubbed fetch: OSRM failures, forecast validation,
// retries and the request time budget. No network.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { createBudget } from '../src/budget.mjs';
import { UserError } from '../src/errors.mjs';
import { forecastGrid, parseForecast, route, UpstreamError } from '../src/sources.mjs';
import { hangingFetch, hourlyFor, jsonResponse } from './fixtures/support.mjs';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const DELHI = { lat: 28.61, lon: 77.21 };
const AGRA = { lat: 27.18, lon: 78.01 };
const HOUR = 3600;
const START = Date.UTC(2025, 11, 29) / 1000;
const ROUTING_DOWN = 'Road routing is temporarily unavailable. Please try again in a minute.';

const osrmOk = (over = {}) => ({
  code: 'Ok',
  routes: [{ distance: 230000, duration: 10800, geometry: { coordinates: [[77.21, 28.61], [78.01, 27.18]] }, ...over }],
});

const isRoutingDown = (err) =>
  err instanceof UpstreamError && err.status === 503 && err.userMessage === ROUTING_DOWN;

test('OSRM NoRoute, NoSegment and an empty route list are a "no drivable road" UserError', async () => {
  for (const [body, status] of [
    [{ code: 'NoRoute', message: 'Impossible route between points' }, 400],
    [{ code: 'NoSegment', message: 'Could not find a matching segment' }, 400],
    [{ code: 'Ok', routes: [] }, 200],
  ]) {
    globalThis.fetch = async () => jsonResponse(body, status);
    await assert.rejects(route(DELHI, AGRA), (err) =>
      err instanceof UserError && err.message === 'No drivable road route between these places.',
    );
  }
});

test('an OSRM timeout is a controlled 503, never a straight-line route', async () => {
  let calls = 0;
  globalThis.fetch = (url, init) => {
    calls += 1;
    return hangingFetch(url, init);
  };
  const started = Date.now();
  await assert.rejects(route(DELHI, AGRA, { budget: createBudget(900, 0) }), isRoutingDown);
  assert.ok(Date.now() - started < 2000, 'gave up inside the budget');
  assert.equal(calls, 1, 'no retry without time for one');
});

test('OSRM outages and unreadable answers are a 503', async () => {
  const answers = [
    () => jsonResponse({ message: 'Bad gateway' }, 502),
    () => jsonResponse({ code: 'TooBig' }, 400),
    () => jsonResponse(null),
    () => jsonResponse(osrmOk({ distance: 'far' })),
    () => jsonResponse(osrmOk({ geometry: { coordinates: [[77.2, 28.6]] } })),
    () => jsonResponse(osrmOk({ geometry: { coordinates: [[77.2, 28.6], [null, 27]] } })),
    () => jsonResponse(osrmOk({ duration: -1 })),
    () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }),
    () => { throw new TypeError('fetch failed'); },
  ];
  for (const answer of answers) {
    globalThis.fetch = async () => answer();
    await assert.rejects(route(DELHI, AGRA), isRoutingDown, String(answer));
  }
});

test('a good OSRM answer is read as an OSRM route', async () => {
  globalThis.fetch = async () => jsonResponse(osrmOk());
  const road = await route(DELHI, AGRA);
  assert.equal(road.source, 'osrm');
  assert.equal(road.distanceKm, 230);
  assert.equal(road.durationSec, 10800);
  assert.deepEqual(road.coords, [{ lat: 28.61, lon: 77.21 }, { lat: 27.18, lon: 78.01 }]);
});

test('OSRM is retried once after a 503', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1 ? jsonResponse({}, 503) : jsonResponse(osrmOk());
  };
  assert.equal((await route(DELHI, AGRA)).source, 'osrm');
  assert.equal(calls, 2);
});

/** A valid two-location answer, levels clear except a null hour; tweak() edits it. */
function forecast(tweak = (locs) => locs) {
  const levels = [0, 0, null, 3];
  const locs = [hourlyFor({ start: START, levels }), hourlyFor({ start: START, levels })];
  return tweak(structuredClone(locs));
}
const parse = (data, opts = {}) => parseForecast(data, { pointCount: 2, expectedStart: START, ...opts });

test('a valid forecast parses, and a missing value stays unknown', () => {
  const grid = parse(forecast());
  assert.equal(grid.start, START);
  assert.equal(grid.hours, 4);
  assert.deepEqual(grid.levels, [[0, 0, null, 3], [0, 0, null, 3]]);
  assert.deepEqual(grid.visibility[0], [20000, 20000, null, 120]);
});

test('humidity or wind missing for an hour leaves visibility in charge', () => {
  const grid = parse(forecast((locs) => {
    locs[0].hourly.relative_humidity_2m[0] = null;
    locs[0].hourly.wind_speed_10m[1] = null;
    return locs;
  }));
  assert.deepEqual(grid.levels[0], [0, 0, null, 3]);
});

test('malformed or shifted forecasts are rejected as UpstreamError', () => {
  const cases = {
    'wrong location count': (l) => [l[0]],
    'not an array or object': () => 'nope',
    'shifted start': (l) => l.map((x) => ({ ...x, hourly: { ...x.hourly, time: x.hourly.time.map((t) => t + HOUR) } })),
    'misaligned location': (l) => { l[1].hourly.time = l[1].hourly.time.map((t) => t + HOUR); return l; },
    'gap in hours': (l) => { for (const x of l) x.hourly.time[3] += HOUR; return l; },
    'half-hour times': (l) => { for (const x of l) x.hourly.time = x.hourly.time.map((t) => t + 1800); return l; },
    'short visibility array': (l) => { l[1].hourly.visibility.pop(); return l; },
    'missing humidity array': (l) => { delete l[0].hourly.relative_humidity_2m; return l; },
    'visibility in feet': (l) => { l[0].hourly_units.visibility = 'ft'; return l; },
    'wind in m/s': (l) => { l[1].hourly_units.wind_speed_10m = 'm/s'; return l; },
    'no units': (l) => { delete l[0].hourly_units; return l; },
    'negative visibility': (l) => { l[0].hourly.visibility[0] = -5; return l; },
    'humidity over 100': (l) => { l[0].hourly.relative_humidity_2m[0] = 140; return l; },
    'string value': (l) => { l[1].hourly.visibility[1] = '900'; return l; },
    'not GMT': (l) => { l[0].utc_offset_seconds = 19800; return l; },
    'no hourly block': (l) => { delete l[1].hourly; return l; },
    'empty hours': (l) => l.map((x) => ({ ...x, hourly: { time: [], visibility: [], relative_humidity_2m: [], wind_speed_10m: [] } })),
  };
  for (const [name, tweak] of Object.entries(cases)) {
    assert.throws(() => parse(forecast(tweak)), (err) => err instanceof UpstreamError && err.status === 502, name);
  }
  assert.throws(() => parse(null), UpstreamError, 'null body');
});

test('a live forecast must cover the current time', () => {
  const data = forecast();
  assert.equal(parseForecast(data, { pointCount: 2, nowTs: START + 2 * HOUR }).start, START);
  assert.throws(() => parseForecast(data, { pointCount: 2, nowTs: START + 4 * HOUR }), UpstreamError);
  assert.throws(() => parseForecast(data, { pointCount: 2, nowTs: START - 1 }), UpstreamError);
});

test('the forecast is retried after a 429 and records when it was fetched', async () => {
  const statuses = [];
  globalThis.fetch = async () => {
    statuses.push(statuses.length === 0 ? 429 : 200);
    return statuses.length === 1 ? jsonResponse({ reason: 'Too many requests' }, 429) : jsonResponse(forecast());
  };
  const before = Math.floor(Date.now() / 1000);
  const grid = await forecastGrid([DELHI, AGRA], { mode: 'replay', replayDate: '2025-12-29' });
  assert.deepEqual(statuses, [429, 200]);
  assert.ok(grid.fetchedAt >= before);
  assert.deepEqual(grid.levels[0], [0, 0, null, 3]);
});

test('a forecast that keeps failing becomes an UpstreamError after one retry', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({}, 503);
  };
  await assert.rejects(forecastGrid([DELHI, AGRA], { mode: 'replay', replayDate: '2025-12-29' }), UpstreamError);
  assert.equal(calls, 2);
});

test('with no time left in the budget, no request is started', async () => {
  globalThis.fetch = () => assert.fail('no network call expected');
  const spent = { timeLeftMs: () => 100 };
  await assert.rejects(
    forecastGrid([DELHI, AGRA], { mode: 'replay', replayDate: '2025-12-29', budget: spent }),
    (err) => err instanceof UpstreamError && /out of time/.test(err.message),
  );
  await assert.rejects(route(DELHI, AGRA, { budget: spent }), isRoutingDown);
});

test('upstream waits are capped by the budget, retries included', async () => {
  let calls = 0;
  globalThis.fetch = (url, init) => {
    calls += 1;
    return hangingFetch(url, init);
  };
  const started = Date.now();
  // 2.5 s left: the first try gets it all, and no time is left for a retry.
  await assert.rejects(
    forecastGrid([DELHI, AGRA], { mode: 'replay', replayDate: '2025-12-29', budget: createBudget(2500, 0) }),
    UpstreamError,
  );
  const took = Date.now() - started;
  assert.ok(took < 3200, `took ${took} ms`);
  assert.equal(calls, 1);
});
