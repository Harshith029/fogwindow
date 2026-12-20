// Regression tests for the fog engine: categories, unknown weather, the forecast
// horizon, the departure window, ranking, stretches and the arrival deadline.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserError } from '../src/errors.mjs';
import {
  compareTrips,
  levelFromVisibility,
  normalizeKm,
  planDepartures,
  simulateTrip,
  withDeadline,
} from '../src/fog.mjs';
import { istClock, istMidnightTs } from '../src/time.mjs';
import { departureWindow, resolveDeadline } from '../src/window.mjs';

const HOUR = 3600;
const MIN = 60;
const row = (hours, level) => Array.from({ length: hours }, () => level);
const sumCategories = (t) => t.clearKm + t.shallowKm + t.moderateKm + t.denseOnlyKm + t.veryDenseKm + t.unknownKm;

test('classification at exactly 50, 200, 500 and 1000 m goes to the lighter category', () => {
  assert.equal(levelFromVisibility(49.9), 4);
  assert.equal(levelFromVisibility(50), 3);
  assert.equal(levelFromVisibility(199.9), 3);
  assert.equal(levelFromVisibility(200), 2);
  assert.equal(levelFromVisibility(499.9), 2);
  assert.equal(levelFromVisibility(500), 1);
  assert.equal(levelFromVisibility(999.9), 1);
  assert.equal(levelFromVisibility(1000), 0);
  assert.equal(levelFromVisibility(0), 4);
  assert.equal(levelFromVisibility(undefined), null);
  assert.equal(levelFromVisibility(Number.NaN), null);
});

test('shallow fog is counted: allFogKm is levels 1-4 while fogKm stays levels 2-4', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, 0), row(24, 1), row(24, 2), row(24, 3), row(24, 4)] };
  const trip = simulateTrip({ grid, stretches: [10, 10, 10, 10, 10], departTs: 0, baseSpeedKmh: 60 });
  assert.equal(trip.clearKm, 10);
  assert.equal(trip.shallowKm, 10);
  assert.equal(trip.moderateKm, 10);
  assert.equal(trip.denseOnlyKm, 10);
  assert.equal(trip.veryDenseKm, 10);
  assert.equal(trip.fogKm, 30);
  assert.equal(trip.denseKm, 20);
  assert.equal(trip.allFogKm, 40);
  assert.equal(trip.unknownKm, 0);
  assert.equal(sumCategories(trip), 50);
  assert.equal(trip.complete, true);
  assert.equal(trip.coverage, 1);
  // 10 km each at 60 km/h x [1, 0.9, 0.7, 0.5, 0.35]
  const minutes = [10, 10 / 0.9, 10 / 0.7, 10 / 0.5, 10 / 0.35];
  assert.equal(trip.durationMin, Math.round(minutes.reduce((a, b) => a + b)));
  assert.equal(trip.fogDelayMin, Math.round(minutes.reduce((a, b) => a + b) - 50));
});

test('all-null weather is unknown, never clear, and nothing is recommended', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, null), row(24, null)], visibility: [row(24, null), row(24, null)] };
  const trip = simulateTrip({ grid, stretches: [25, 25], departTs: 2 * HOUR, baseSpeedKmh: 50 });
  assert.equal(trip.clearKm, 0);
  assert.equal(trip.unknownKm, 50);
  assert.equal(trip.complete, false);
  assert.equal(trip.coverage, 0);
  assert.deepEqual(trip.levels, [null, null]);
  assert.deepEqual(trip.stretches.map((s) => s.level), [null]);
  assert.equal(trip.stretches[0].minVisibilityM, null);

  const plan = planDepartures({ grid, stretches: [25, 25], baseSpeedKmh: 50, plannedTs: 6 * HOUR, flexHours: 2, nowTs: 0, latestArrival: 12 * HOUR });
  assert.equal(plan.candidates.length, 0);
  assert.equal(plan.incomplete.length, 9);
  assert.equal(plan.best, null);
  assert.equal(plan.withinDeadline, null);
  assert.equal(plan.earliestArrival, null);
  assert.ok(plan.incomplete.every((t) => t.meetsDeadline === null && t.slackMin === null));
});

test('one missing segment makes every trip incomplete, with that stretch unknown', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, 0), row(24, null), row(24, 0)] };
  const plan = planDepartures({ grid, stretches: [10, 20, 10], baseSpeedKmh: 60, plannedTs: 4 * HOUR, flexHours: 1, nowTs: 0 });
  assert.equal(plan.best, null);
  assert.equal(plan.candidates.length, 0);
  for (const t of plan.incomplete) {
    assert.deepEqual(t.levels, [0, null, 0]);
    assert.equal(t.unknownKm, 20);
    assert.equal(t.clearKm, 20);
    assert.equal(t.coverage, 0.5);
    assert.deepEqual(t.stretches.map((s) => [s.fromKm, s.toKm, s.level]), [[0, 10, 0], [10, 30, null], [30, 40, 0]]);
  }
});

test('a garbage cell in the grid is unknown, not clear', () => {
  const grid = { start: 0, step: HOUR, levels: [[0, undefined, 'x', 7, -1, 1.5]] };
  for (let h = 1; h < 6; h += 1) {
    const trip = simulateTrip({ grid, stretches: [1], departTs: h * HOUR, baseSpeedKmh: 60 });
    assert.equal(trip.levels[0], null, `hour ${h}`);
    assert.equal(trip.clearKm, 0);
  }
});

test('a trip that runs past the end of the forecast is incomplete (00:30-01:10 vs a 01:00 horizon)', () => {
  const grid = { start: 0, step: HOUR, levels: [[0], [0]] };
  const trip = simulateTrip({ grid, stretches: [20, 20], departTs: 30 * MIN, baseSpeedKmh: 60 });
  assert.equal(trip.arrive, 70 * MIN);
  assert.equal(trip.complete, false);
  assert.deepEqual(trip.levels, [0, null]);
  assert.equal(trip.unknownKm, 20);
  assert.ok(trip.coverage < 1);

  const plan = planDepartures({ grid, stretches: [20, 20], baseSpeedKmh: 60, plannedTs: 30 * MIN, flexHours: 0, nowTs: 0 });
  assert.equal(plan.best, null);
  assert.equal(plan.candidates.length, 0);
  assert.equal(plan.incomplete.length, 1);

  // Arriving exactly at the horizon is covered.
  const onTime = simulateTrip({ grid, stretches: [20, 20], departTs: 20 * MIN, baseSpeedKmh: 60 });
  assert.equal(onTime.arrive, HOUR);
  assert.equal(onTime.complete, true);
});

test('a fully covered alternative is recommended over an incomplete planned trip', () => {
  const grid = { start: 0, step: HOUR, levels: [row(6, 0), row(6, 0)] };
  // Planned 05:30 reaches its second stretch at 06:00, when the forecast has ended.
  const plan = planDepartures({ grid, stretches: [30, 30], baseSpeedKmh: 60, plannedTs: 5.5 * HOUR, flexHours: 2, nowTs: 0 });
  assert.equal(plan.planned.complete, false);
  assert.deepEqual(plan.planned.levels, [0, null]);
  assert.ok(plan.best.complete);
  assert.ok(plan.best.arrive <= 6 * HOUR);
  assert.equal(plan.best.depart, 5 * HOUR);
  assert.ok(plan.candidates.every((c) => c.complete && c.arrive <= 6 * HOUR));
});

test('never offers a departure before now, and keeps the requested window', () => {
  const grid = { start: 0, step: HOUR, levels: [row(48, 0)] };
  const base = { grid, stretches: [10], baseSpeedKmh: 60, plannedTs: 10 * HOUR, flexHours: 3 };
  const plan = planDepartures({ ...base, nowTs: 9 * HOUR + 1 });
  const departs = plan.candidates.map((c) => c.depart);
  assert.equal(Math.min(...departs), 9.5 * HOUR);
  assert.equal(Math.max(...departs), 13 * HOUR);
  assert.equal(plan.planned.depart, 10 * HOUR);

  const exact = planDepartures({ ...base, nowTs: 9 * HOUR });
  assert.equal(Math.min(...exact.candidates.map((c) => c.depart)), 9 * HOUR);

  const passed = planDepartures({ ...base, nowTs: 11 * HOUR + 10 * MIN });
  assert.equal(passed.planned.depart, 11.5 * HOUR);
  assert.ok(passed.candidates.every((c) => c.depart >= 11 * HOUR + 10 * MIN && c.depart <= 13 * HOUR));
});

test('a fully elapsed window is a UserError, not a silent move into the future', () => {
  const requestedTs = 10 * HOUR;
  assert.throws(
    () => departureWindow({ requestedTs, flexHours: 2, nowTs: 12 * HOUR + 1 }),
    (err) => err instanceof UserError && err.message === 'That departure window has already passed. Pick a later time or tomorrow.',
  );
  assert.throws(() => departureWindow({ requestedTs, flexHours: 0, nowTs: requestedTs + 1 }), UserError);
  assert.deepEqual(departureWindow({ requestedTs, flexHours: 2, nowTs: 12 * HOUR }), { start: 8 * HOUR, end: 12 * HOUR, stepMin: 30 });
});

test('IST midnight rollover: a window and drive that cross midnight', () => {
  const day = istMidnightTs('2026-12-21');
  const requestedTs = day + 23 * HOUR + 30 * MIN;
  const window = departureWindow({ requestedTs, flexHours: 1, nowTs: day });
  assert.equal(istClock(window.start), '22:30');
  assert.equal(istClock(window.end), '00:30');
  const deadline = resolveDeadline({ requestedTs, leaveMinutes: 23 * 60 + 30, arriveByMinutes: 60, bufferMin: 0 });
  assert.equal(deadline.arriveBy, day + 25 * HOUR);
  const grid = { start: day, step: HOUR, levels: [row(48, 0)] };
  const plan = planDepartures({ grid, stretches: [60], baseSpeedKmh: 60, plannedTs: requestedTs, flexHours: 1, nowTs: day, latestArrival: deadline.latestArrival });
  assert.equal(plan.withinDeadline.depart, requestedTs);
  assert.equal(istClock(plan.withinDeadline.arrive), '00:30');
  assert.equal(plan.withinDeadline.slackMin, 30);
  const late = planDepartures({ grid, stretches: [60], baseSpeedKmh: 60, plannedTs: requestedTs, flexHours: 1, nowTs: day, latestArrival: day + 24 * HOUR });
  // Due by midnight: 23:00 arrives exactly at 00:00 and is the closest that makes it.
  assert.equal(late.withinDeadline.depart, requestedTs - 30 * MIN);
  assert.equal(istClock(late.withinDeadline.arrive), '00:00');
  assert.equal(late.withinDeadline.slackMin, 0);
});

test('arriveBy at or before the leave time means the next day; buffer moves the latest arrival', () => {
  const day = istMidnightTs('2026-12-22');
  const at = (h, m = 0) => day + h * HOUR + m * MIN;
  assert.deepEqual(resolveDeadline({ requestedTs: at(5), leaveMinutes: 300, arriveByMinutes: 900, bufferMin: 0 }), {
    arriveBy: at(15), bufferMin: 0, latestArrival: at(15),
  });
  assert.equal(resolveDeadline({ requestedTs: at(5), leaveMinutes: 300, arriveByMinutes: 300, bufferMin: 0 }).arriveBy, at(29));
  assert.equal(resolveDeadline({ requestedTs: at(5), leaveMinutes: 300, arriveByMinutes: 240, bufferMin: 0 }).arriveBy, at(28));
  assert.equal(resolveDeadline({ requestedTs: at(5), leaveMinutes: 300, arriveByMinutes: 900, bufferMin: 30 }).latestArrival, at(14, 30));
  assert.equal(resolveDeadline({ requestedTs: at(5), leaveMinutes: 300, arriveByMinutes: null, bufferMin: 30 }), null);
});

test('deadline fields: met, late, buffer and incomplete trips', () => {
  const trip = { depart: 0, arrive: 2 * HOUR, complete: true };
  assert.deepEqual(withDeadline(trip, 2 * HOUR), { ...trip, meetsDeadline: true, slackMin: 0 });
  assert.deepEqual(withDeadline(trip, 2 * HOUR - 1), { ...trip, meetsDeadline: false, slackMin: -1 });
  assert.deepEqual(withDeadline(trip, 3 * HOUR), { ...trip, meetsDeadline: true, slackMin: 60 });
  assert.deepEqual(withDeadline(trip, null), { ...trip, meetsDeadline: null, slackMin: null });
  assert.deepEqual(withDeadline({ ...trip, complete: false }, 3 * HOUR), { ...trip, complete: false, meetsDeadline: null, slackMin: null });
});

test('an impossible deadline: nothing meets it, earliestArrival is the earliest complete arrival', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, 3)] };
  const plan = planDepartures({ grid, stretches: [60], baseSpeedKmh: 60, plannedTs: 6 * HOUR, flexHours: 2, nowTs: 0, latestArrival: 5 * HOUR });
  assert.equal(plan.withinDeadline, null);
  assert.equal(plan.earliestArrival.depart, 4 * HOUR);
  assert.equal(plan.earliestArrival.arrive, 6 * HOUR);
  assert.equal(plan.earliestArrival.slackMin, -60);
  assert.ok(plan.candidates.every((c) => c.meetsDeadline === false));
});

test('ties: exposure 0 beats 0.6, however close the 0.6 option is to the plan', () => {
  // A 4 km stretch in shallow fog at 06:00 only: exposure 4 x 0.15 = 0.6.
  const levels = row(24, 0);
  levels[6] = 1;
  const grid = { start: 0, step: HOUR, levels: [levels] };
  const plan = planDepartures({ grid, stretches: [4], baseSpeedKmh: 60, plannedTs: 6 * HOUR, flexHours: 3, nowTs: 0 });
  assert.equal(plan.planned.exposure, 0.6);
  assert.equal(plan.best.exposure, 0);
  assert.equal(plan.best.depart, 5.5 * HOUR);
});

test('ties: equally good and equally close departures go to the earlier arrival', () => {
  const grid = { start: 0, step: 1800, levels: [[0, 0, 0, 0, 3, 0, 0, 0, 0, 0]] };
  const plan = planDepartures({ grid, stretches: [10], baseSpeedKmh: 60, plannedTs: 2 * HOUR, flexHours: 1, nowTs: 0 });
  assert.equal(plan.planned.denseKm, 10);
  assert.equal(plan.best.depart, 1.5 * HOUR);
  const again = planDepartures({ grid, stretches: [10], baseSpeedKmh: 60, plannedTs: 2 * HOUR, flexHours: 1, nowTs: 0 });
  assert.deepEqual(again, plan);
});

test('ranking order: dense km, then exposure, then closeness, then arrival, then departure', () => {
  const t = (over) => ({ depart: 0, arrive: 100, denseKm: 0, exposure: 0, ...over });
  const planned = 1000;
  assert.ok(compareTrips(t({ denseKm: 1, exposure: 0 }), t({ denseKm: 2, exposure: 0 }), planned) < 0);
  assert.ok(compareTrips(t({ denseKm: 1, exposure: 9 }), t({ denseKm: 2, exposure: 1 }), planned) < 0);
  assert.ok(compareTrips(t({ exposure: 1 }), t({ exposure: 2, depart: planned }), planned) < 0);
  assert.ok(compareTrips(t({ depart: 900 }), t({ depart: 800 }), planned) < 0);
  assert.ok(compareTrips(t({ depart: 900, arrive: 50 }), t({ depart: 1100, arrive: 60 }), planned) < 0);
  assert.equal(compareTrips(t({ depart: 900 }), t({ depart: 900 }), planned), 0);
});

test('zero exposure everywhere keeps the planned time', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, 0), row(24, 0)] };
  const plan = planDepartures({ grid, stretches: [30, 30], baseSpeedKmh: 60, plannedTs: 8 * HOUR, flexHours: 4, nowTs: 0 });
  assert.equal(plan.best.depart, 8 * HOUR);
  assert.equal(plan.best.exposure, 0);
  assert.equal(plan.best.fogDelayMin, 0);
  assert.equal(plan.best.clearKm, 60);
  assert.equal(plan.best.allFogKm, 0);
});

test('dense fog throughout: every km is dense and the drive takes twice as long', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, 3), row(24, 3)] };
  const plan = planDepartures({ grid, stretches: [30, 30], baseSpeedKmh: 60, plannedTs: 8 * HOUR, flexHours: 2, nowTs: 0 });
  assert.equal(plan.best.depart, 8 * HOUR);
  for (const c of plan.candidates) {
    assert.equal(c.denseKm, 60);
    assert.equal(c.allFogKm, 60);
    assert.equal(c.clearKm, 0);
    assert.equal(c.durationMin, 120);
    assert.equal(c.fogDelayMin, 60);
  }
});

test('stretches merge neighbouring checkpoints at the same level and chain in time', () => {
  const grid = {
    start: 0,
    step: HOUR,
    levels: [row(24, 0), row(24, 0), row(24, 3), row(24, 3), row(24, 0)],
    visibility: [row(24, 9000), row(24, 7000), row(24, 150), row(24, 90), row(24, null)],
  };
  const trip = simulateTrip({ grid, stretches: [5, 10, 10, 10, 5], departTs: 0, baseSpeedKmh: 60 });
  assert.deepEqual(trip.stretches.map((s) => [s.fromKm, s.toKm, s.level, s.minVisibilityM]), [
    [0, 15, 0, 7000],
    [15, 35, 3, 90],
    [35, 40, 0, null],
  ]);
  assert.equal(trip.stretches[0].enter, 0);
  for (let i = 1; i < trip.stretches.length; i += 1) {
    assert.equal(trip.stretches[i].enter, trip.stretches[i - 1].exit);
  }
  assert.equal(trip.stretches.at(-1).exit, trip.arrive);
  assert.deepEqual(trip.stretches.map((s) => s.delayMin), [0, 20, 0]);
});

test('checkpoint km are rescaled so the last one is the road distance', () => {
  const points = normalizeKm([{ km: 0 }, { km: 49 }, { km: 98.2 }], 122.7);
  assert.equal(points.at(-1).km, 122.7);
  assert.ok(Math.abs(points[1].km - (49 * 122.7) / 98.2) < 1e-9);
  assert.deepEqual(normalizeKm([{ km: 0 }, { km: 0 }, { km: 0 }], 10).map((p) => p.km), [0, 5, 10]);
});

test('coverage never rounds up to 1 while any km is unknown', () => {
  const grid = { start: 0, step: HOUR, levels: [row(24, 0), row(24, null)] };
  const trip = simulateTrip({ grid, stretches: [1999.5, 0.5], departTs: 0, baseSpeedKmh: 100 });
  assert.equal(trip.complete, false);
  assert.equal(trip.coverage, 0.999);
});
