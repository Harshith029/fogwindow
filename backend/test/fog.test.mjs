import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fogLevel,
  haversineKm,
  levelFromVisibility,
  planDepartures,
  samplePolyline,
  simulateTrip,
  stretchLengths,
} from '../src/fog.mjs';

const HOUR = 3600;

/** Two sample points 100 km apart: the first always clear, the second dense until 06:00. */
function twoPointRoute() {
  const clear = Array.from({ length: 24 }, () => 0);
  const foggyMorning = Array.from({ length: 24 }, (_, h) => (h < 6 ? 3 : 0));
  return {
    grid: { start: 0, step: HOUR, levels: [clear, foggyMorning] },
    stretches: [50, 50],
    baseSpeedKmh: 100,
  };
}

test('maps visibility to IMD fog categories', () => {
  assert.equal(levelFromVisibility(30), 4);
  assert.equal(levelFromVisibility(150), 3);
  assert.equal(levelFromVisibility(350), 2);
  assert.equal(levelFromVisibility(800), 1);
  assert.equal(levelFromVisibility(5000), 0);
  assert.equal(levelFromVisibility(null), null);
});

test('humid, calm air raises the fog level but never lowers it', () => {
  assert.equal(fogLevel({ visibility: 5000, humidity: 99, wind: 3 }), 2);
  assert.equal(fogLevel({ visibility: 5000, humidity: 96, wind: 8 }), 1);
  assert.equal(fogLevel({ visibility: 5000, humidity: 99, wind: 20 }), 0);
  assert.equal(fogLevel({ visibility: 100, humidity: 40, wind: 20 }), 3);
  assert.equal(fogLevel({ visibility: null, humidity: 99, wind: 1 }), null);
});

test('haversine puts Delhi to Agra at roughly 180 km', () => {
  const km = haversineKm({ lat: 28.61, lon: 77.21 }, { lat: 27.18, lon: 78.01 });
  assert.ok(km > 170 && km < 185, `got ${km}`);
});

test('samples a polyline evenly, and stretches add up to the route length', () => {
  const { points, totalKm } = samplePolyline([{ lat: 28, lon: 77 }, { lat: 28, lon: 78 }], 20);
  assert.equal(points[0].km, 0);
  assert.ok(Math.abs(points.at(-1).km - totalKm) < 1e-9);
  const sum = stretchLengths(points).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - totalKm) < 1e-6);
});

test('rejects a route with fewer than two points', () => {
  assert.throws(() => samplePolyline([{ lat: 28, lon: 77 }], 20), /two coordinates/);
});

test('a trip meets the fog that is there when the driver arrives, and slows down in it', () => {
  const { grid, stretches, baseSpeedKmh } = twoPointRoute();
  const trip = simulateTrip({ grid, stretches, departTs: 0, baseSpeedKmh });
  assert.deepEqual(trip.levels, [0, 3]);
  assert.equal(trip.denseKm, 50);
  assert.equal(trip.exposure, 150);
  // 50 km clear at 100 km/h (30 min) + 50 km dense at 50 km/h (60 min)
  assert.equal(trip.arrive, 1.5 * HOUR);
});

test('recommends the closest departure that avoids the fog', () => {
  const route = twoPointRoute();
  const plan = planDepartures({ ...route, plannedTs: 0, flexHours: 6, nowTs: 0 });
  assert.equal(plan.planned.denseKm, 50);
  assert.equal(plan.best.denseKm, 0);
  // Leaving 05:30 reaches the second stretch at 06:00, after the fog lifts.
  assert.equal(plan.best.depart, 5.5 * HOUR);
});

test('keeps the planned time when it is already clear', () => {
  const route = twoPointRoute();
  const plan = planDepartures({ ...route, plannedTs: 8 * HOUR, flexHours: 2, nowTs: 0 });
  assert.equal(plan.best.depart, 8 * HOUR);
});

test('never suggests leaving in the past or beyond the forecast', () => {
  const route = twoPointRoute();
  const plan = planDepartures({ ...route, plannedTs: 20 * HOUR, flexHours: 6, nowTs: 19 * HOUR });
  assert.ok(plan.candidates.every((c) => c.depart >= 19 * HOUR - 60));
  assert.ok(plan.candidates.every((c) => c.unknownKm === 0));
  assert.ok(plan.planned.unknownKm === 0);
});
