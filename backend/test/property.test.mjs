// Deterministic property test: 2,000 seeded synthetic grids through the planner.
// A failure prints its seed, so it can be replayed exactly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTrips, forecastEnd, planDepartures, SPEED_FACTOR, stretchLengths } from '../src/fog.mjs';
import { stabilityFor } from '../src/scenarios.mjs';
import { departureWindow } from '../src/window.mjs';
import { allFinite } from './fixtures/support.mjs';

const RUNS = 2000;
const SEED = 20261221;
const HOUR = 3600;
const STEP = 1800;

/** mulberry32: a small, fast, seeded PRNG. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function scenario(seed) {
  const rand = rng(seed);
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = (list) => list[int(0, list.length - 1)];

  const pointCount = int(2, 12);
  const kms = [0];
  for (let i = 1; i < pointCount; i += 1) kms.push(kms[i - 1] + 2 + rand() * 28);
  const stretches = stretchLengths(kms.map((km) => ({ km })));
  const hours = int(4, 72);
  const start = 1798000000 - (1798000000 % HOUR) + int(-48, 48) * HOUR;
  const nullShare = pick([0, 0, 0, 0.02, 0.2, 1]);
  const missingRow = rand() < 0.1 ? int(0, pointCount - 1) : -1;
  const levels = kms.map((_, i) =>
    Array.from({ length: hours }, () =>
      i === missingRow || rand() < nullShare ? null : pick([0, 0, 0, 1, 2, 3, 4]),
    ),
  );
  const visibility = levels.map((row) => row.map((l) => (l === null ? null : [5000, 700, 300, 100, 30][l])));
  const plannedTs = start + int(-4, hours + 4) * HOUR + pick([0, 900, 1800, 2700]);
  return {
    grid: { start, step: HOUR, levels, visibility },
    stretches,
    pointKm: kms,
    baseSpeedKmh: 30 + rand() * 70,
    plannedTs,
    flexHours: int(0, 12),
    nowTs: start + int(-6 * HOUR, (hours + 6) * HOUR),
    latestArrival: rand() < 0.3 ? null : plannedTs + int(0, 30 * HOUR),
  };
}

/** Independent reference for the level of each stretch (null = unknown). */
function referenceLevels({ grid, stretches, baseSpeedKmh }, departTs) {
  let clock = departTs;
  return stretches.map((km, i) => {
    const row = grid.levels[i];
    const h = Math.floor((clock - grid.start) / grid.step);
    const seen = h >= 0 && h < row.length ? row[h] : null;
    clock += (km / (baseSpeedKmh * (seen === null ? 1 : SPEED_FACTOR[seen]))) * HOUR;
    return seen !== null && clock <= grid.start + row.length * grid.step ? seen : null;
  });
}

function checkTrip(s, trip, totalKm, where) {
  const sum = trip.clearKm + trip.shallowKm + trip.moderateKm + trip.denseOnlyKm + trip.veryDenseKm + trip.unknownKm;
  for (const key of ['clearKm', 'shallowKm', 'moderateKm', 'denseOnlyKm', 'veryDenseKm', 'unknownKm', 'exposure', 'fogDelayMin']) {
    assert.ok(trip[key] >= 0, `${where}: ${key} is negative`);
  }
  assert.ok(Math.abs(sum - totalKm) <= 0.5, `${where}: categories sum to ${sum}, route is ${totalKm}`);
  assert.ok(trip.denseKm <= trip.allFogKm && trip.allFogKm <= totalKm + 0.05, `${where}: dense <= allFog <= distance`);
  assert.ok(trip.arrive > trip.depart, `${where}: arrives after it departs`);

  const expected = referenceLevels(s, trip.depart);
  assert.deepEqual(trip.levels, expected, `${where}: levels match the reference`);
  const clearKm = s.stretches.reduce((acc, km, i) => acc + (expected[i] === 0 ? km : 0), 0);
  assert.ok(Math.abs(trip.clearKm - clearKm) <= 0.05, `${where}: unknown never counted as clear`);

  assert.equal(trip.complete, expected.every((l) => l !== null), `${where}: complete flag`);
  if (trip.complete) {
    assert.equal(trip.coverage, 1, `${where}: coverage`);
    const horizon = Math.min(...s.grid.levels.map((_, i) => forecastEnd(s.grid, i)));
    assert.ok(trip.arrive <= horizon + 1, `${where}: covered through arrival`);
  } else {
    assert.ok(trip.coverage < 1 && trip.coverage >= 0, `${where}: incomplete coverage`);
    assert.equal(trip.meetsDeadline, null, `${where}: incomplete trips are not judged`);
  }
  if (s.latestArrival !== null && trip.complete) {
    assert.equal(trip.meetsDeadline, trip.arrive <= s.latestArrival, `${where}: meetsDeadline`);
    assert.equal(trip.meetsDeadline, trip.slackMin >= 0, `${where}: slack sign`);
  }
}

test(`property: ${RUNS} seeded synthetic grids`, () => {
  let planned = 0;
  let recommended = 0;
  let withDeadline = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const seed = SEED + run;
    const s = scenario(seed);
    const where = `seed ${seed}`;
    let window;
    try {
      window = departureWindow({ requestedTs: s.plannedTs, flexHours: s.flexHours, nowTs: s.nowTs });
    } catch (err) {
      assert.equal(err.name, 'UserError', where);
      assert.ok(s.plannedTs + s.flexHours * HOUR < s.nowTs, `${where}: only a fully elapsed window is refused`);
      continue;
    }
    planned += 1;
    const plan = planDepartures(s);
    const again = planDepartures(s);
    assert.deepEqual(again, plan, `${where}: deterministic`);
    const totalKm = s.stretches.reduce((a, b) => a + b, 0);

    for (const trip of [...plan.candidates, ...plan.incomplete]) {
      assert.ok(trip.depart >= s.nowTs, `${where}: departs before now`);
      assert.ok(trip.depart >= window.start && trip.depart <= window.end, `${where}: outside the window`);
      assert.ok(Math.abs(trip.depart - s.plannedTs) % STEP === 0, `${where}: off the slot grid`);
      checkTrip(s, trip, totalKm, where);
    }
    checkTrip(s, plan.planned, totalKm, `${where} planned`);
    assert.ok(plan.candidates.every((c) => c.complete) && plan.incomplete.every((c) => !c.complete), where);

    if (plan.best) {
      recommended += 1;
      for (const c of plan.candidates) {
        if (c !== plan.best) assert.ok(compareTrips(plan.best, c, plan.planned.depart) < 0, `${where}: best is the top rank`);
      }
    } else {
      assert.equal(plan.candidates.length, 0, `${where}: a candidate but no best`);
    }

    if (plan.withinDeadline) {
      withDeadline += 1;
      assert.equal(plan.withinDeadline.meetsDeadline, true, `${where}: withinDeadline meets the deadline`);
      assert.ok(plan.withinDeadline.complete && plan.withinDeadline.arrive <= s.latestArrival, where);
      assert.equal(plan.earliestArrival, null, `${where}: earliestArrival only when nothing meets it`);
    } else if (s.latestArrival !== null && plan.candidates.length) {
      assert.ok(plan.candidates.every((c) => c.meetsDeadline === false), `${where}: something meets it`);
      assert.equal(plan.earliestArrival.arrive, Math.min(...plan.candidates.map((c) => c.arrive)), where);
    } else {
      assert.equal(plan.earliestArrival, null, where);
    }

    const stability = stabilityFor([plan.planned.depart, plan.withinDeadline?.depart, plan.best?.depart], s);
    for (const [key, result] of Object.entries(stability)) {
      assert.equal(result.tested, 7, where);
      const trip = [plan.planned, plan.withinDeadline, plan.best].find((t) => String(t?.depart) === key);
      const baseline = result.scenarios[0];
      assert.equal(baseline.arrive, trip.arrive, `${where}: baseline arrival`);
      assert.equal(baseline.denseKm, trip.denseKm, `${where}: baseline dense km`);
    }
    assert.ok(allFinite(plan) && allFinite(stability), `${where}: NaN or Infinity`);
  }
  // The generator must actually exercise each branch.
  assert.ok(planned > RUNS * 0.5, `planned ${planned}`);
  assert.ok(recommended > RUNS * 0.2, `recommended ${recommended}`);
  assert.ok(withDeadline > RUNS * 0.05, `withinDeadline ${withDeadline}`);
});
