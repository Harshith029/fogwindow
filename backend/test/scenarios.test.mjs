// Deterministic what-ifs on the same grid: fog running late, slower driving,
// a half-way break and a late start.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simulateTrip } from '../src/fog.mjs';
import { halfwayIndex, scenariosFor, stabilityFor } from '../src/scenarios.mjs';

const HOUR = 3600;
const MIN = 60;

/** Three 20 km stretches at 60 km/h; the middle one is dense until 06:00. */
function route() {
  const clear = Array.from({ length: 24 }, () => 0);
  const foggyTill6 = Array.from({ length: 24 }, (_, h) => (h < 6 ? 3 : 0));
  return {
    grid: { start: 0, step: HOUR, levels: [clear, foggyTill6, clear] },
    stretches: [20, 20, 20],
    baseSpeedKmh: 60,
    pointKm: [0, 30, 60],
  };
}
const byId = (result) => Object.fromEntries(result.scenarios.map((s) => [s.id, s]));

test('the baseline scenario is the trip itself', () => {
  const r = route();
  const result = scenariosFor(5 * HOUR + 50 * MIN, { ...r, breakIndex: 1, latestArrival: null });
  const trip = simulateTrip({ ...r, departTs: 5 * HOUR + 50 * MIN });
  const s = byId(result);
  assert.equal(s.baseline.arrive, trip.arrive);
  assert.equal(s.baseline.denseKm, trip.denseKm);
  assert.equal(s.baseline.exposure, trip.exposure);
  assert.equal(s.baseline.meetsDeadline, null);
  assert.equal(result.meetingDeadline, null);
  assert.equal(result.tested, 7);
});

test('fog running 30 or 60 min late catches a driver who just missed it', () => {
  const r = route();
  // Leaving 05:50 reaches the middle stretch at 06:10, just after the fog lifts.
  const s = byId(scenariosFor(5 * HOUR + 50 * MIN, { ...r, breakIndex: 1, latestArrival: null }));
  assert.equal(s.baseline.denseKm, 0);
  assert.equal(s.fogLater30.denseKm, 20);
  assert.equal(s.fogLater60.denseKm, 20);
  assert.ok(s.fogLater30.arrive > s.baseline.arrive);
});

test('reading before the start of the forecast is unknown, not clear', () => {
  const r = route();
  const s = byId(scenariosFor(10 * MIN, { ...r, breakIndex: 1, latestArrival: 10 * HOUR }));
  assert.equal(s.baseline.complete, true);
  assert.equal(s.fogLater30.complete, false);
  assert.equal(s.fogLater30.meetsDeadline, null);
  assert.equal(s.fogLater60.complete, false);
});

test('slower driving, a break and a late start each move the arrival by the right amount', () => {
  const r = route();
  const depart = 8 * HOUR; // all clear by then: 60 km at 60 km/h
  const s = byId(scenariosFor(depart, { ...r, breakIndex: 1, latestArrival: depart + 70 * MIN }));
  assert.equal(s.baseline.arrive, depart + HOUR);
  assert.equal(s.slower10.arrive, depart + Math.round(HOUR / 0.9));
  assert.equal(s.slower20.arrive, depart + Math.round(HOUR / 0.8));
  assert.equal(s.break20.arrive, depart + HOUR + 20 * MIN);
  assert.equal(s.delay30.arrive, depart + HOUR + 30 * MIN);
  assert.deepEqual(
    Object.values(s).map((x) => x.meetsDeadline),
    [true, true, true, true, false, false, false],
  );
});

test('the summary gives ranges, the deadline count and the worst case', () => {
  const r = route();
  const result = scenariosFor(5 * HOUR + 50 * MIN, { ...r, breakIndex: 1, latestArrival: 7 * HOUR });
  const complete = result.scenarios.filter((s) => s.complete);
  assert.equal(result.completeCount, complete.length);
  assert.equal(result.arriveMin, Math.min(...complete.map((s) => s.arrive)));
  assert.equal(result.arriveMax, Math.max(...complete.map((s) => s.arrive)));
  assert.equal(result.denseMin, 0);
  assert.equal(result.denseMax, 20);
  assert.equal(result.meetingDeadline, result.scenarios.filter((s) => s.meetsDeadline === true).length);
  // fogLater30 and fogLater60 both meet 20 km of dense fog and arrive together: list order decides.
  const s = byId(result);
  assert.equal(s.fogLater30.arrive, s.fogLater60.arrive);
  assert.equal(result.worst, 'fogLater30');
});

test('worst breaks a dense-km tie by the later arrival', () => {
  const r = route();
  // Leaving 05:20: the baseline and both fog-late cases meet the fog; slower20 meets it later.
  const result = scenariosFor(5 * HOUR + 20 * MIN, { ...r, breakIndex: 1, latestArrival: null });
  const dense = result.scenarios.filter((x) => x.denseKm === result.denseMax);
  const latest = Math.max(...dense.map((x) => x.arrive));
  assert.equal(result.worst, dense.find((x) => x.arrive === latest).id);
  assert.ok(dense.length > 1);
});

test('stability is keyed by departure, once per distinct time', () => {
  const r = route();
  const result = stabilityFor([8 * HOUR, null, 8 * HOUR, 9 * HOUR], { ...r, latestArrival: null });
  assert.deepEqual(Object.keys(result), [String(8 * HOUR), String(9 * HOUR)]);
  for (const [key, checks] of Object.entries(result)) assert.equal(String(checks.depart), key);
});

test('the latest arrival is reported apart from the most dense fog', () => {
  const r = route();
  // Leaving 05:50, late fog costs 20 km of dense fog, but leaving 30 min late arrives last.
  const result = scenariosFor(5 * HOUR + 50 * MIN, { ...r, breakIndex: 1, latestArrival: null });
  const s = byId(result);
  assert.equal(result.worst, 'fogLater30');
  assert.equal(result.latest, 'delay30');
  assert.equal(s.delay30.arrive, result.arriveMax);
  assert.ok(s[result.worst].arrive < s[result.latest].arrive);
  assert.ok(s[result.latest].denseKm < s[result.worst].denseKm);
});

test('trips already driven are reused, and the answer is the same as driving them again', () => {
  const r = route();
  const departures = [5 * HOUR, 5.5 * HOUR, 6 * HOUR, 6.5 * HOUR];
  const trips = new Map(departures.map((departTs) => [departTs, simulateTrip({ ...r, departTs })]));
  const context = { ...r, latestArrival: 8 * HOUR };
  assert.deepEqual(stabilityFor(departures, { ...context, trips }), stabilityFor(departures, context));

  // A marked trip shows where the reuse happens: the baseline, and the 30 min late start.
  const marked = new Map([...trips].map(([ts, trip]) => [ts, { ...trip, denseKm: 1000 + ts }]));
  const s = byId(stabilityFor([5 * HOUR], { ...context, trips: marked })[5 * HOUR]);
  assert.equal(s.baseline.denseKm, 1000 + 5 * HOUR);
  assert.equal(s.delay30.denseKm, 1000 + 5.5 * HOUR);
  for (const id of ['fogLater30', 'fogLater60', 'slower10', 'slower20', 'break20']) assert.ok(s[id].denseKm < 1000, id);
});

test('the break is at the checkpoint nearest half the distance', () => {
  assert.equal(halfwayIndex([0, 30, 60]), 1);
  assert.equal(halfwayIndex([0, 10, 20, 45, 100]), 3);
  assert.equal(halfwayIndex([0, 100]), 0);
});

test('with no complete scenario the summary is null, not zero', () => {
  const grid = { start: 0, step: HOUR, levels: [[null], [null], [null]] };
  const result = scenariosFor(0, { grid, stretches: [20, 20, 20], baseSpeedKmh: 60, breakIndex: 1, latestArrival: HOUR });
  assert.equal(result.completeCount, 0);
  assert.equal(result.meetingDeadline, 0);
  assert.equal(result.arriveMin, null);
  assert.equal(result.denseMax, null);
  assert.equal(result.worst, null);
  assert.equal(result.latest, null);
});
