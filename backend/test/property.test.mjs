// Deterministic property tests: 4,000 seeded synthetic trips through the planner. Half are
// random grids with gaps, half are foggy mornings that lift, with a deadline to make.
// A failure prints its seed, so it can be replayed exactly.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTrips, forecastEnd, planDepartures, simulateTrip, SPEED_FACTOR, stretchLengths } from '../src/fog.mjs';
import { scorePlan } from '../src/plan.mjs';
import { stabilityFor } from '../src/scenarios.mjs';
import { departureWindow } from '../src/window.mjs';
import { allFinite } from './fixtures/support.mjs';

const RUNS = 2000;
const SEED = 20261221;
const MORNING_SEED = SEED + 1_000_000;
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

function draw(seed) {
  const rand = rng(seed);
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  return { rand, int, pick: (list) => list[int(0, list.length - 1)] };
}

function randomTrip(seed) {
  const { rand, int, pick } = draw(seed);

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

/** A winter morning on a long road: fog on part of the route that thins hour by hour, and a deadline. */
function foggyMorning(seed) {
  const { rand, int } = draw(seed);
  const pointCount = int(8, 25);
  const kms = Array.from({ length: pointCount }, (_, i) => i * 20);
  const stretches = stretchLengths(kms.map((km) => ({ km })));
  const start = 1798000000 - (1798000000 % HOUR);
  const patchStart = int(0, pointCount - 3);
  const patchEnd = int(patchStart + 2, pointCount - 1);
  const levels = kms.map((_, i) => {
    const thinsAt = int(7, 13);
    const thickest = i >= patchStart && i <= patchEnd ? int(2, 4) : int(0, 2);
    return Array.from({ length: 48 }, (_, h) => Math.max(0, thickest - Math.max(0, h - thinsAt)));
  });
  const visibility = levels.map((row) => row.map((l) => [5000, 700, 300, 100, 30][l]));
  const baseSpeedKmh = 55 + rand() * 45;
  const plannedTs = start + int(3, 9) * HOUR;
  const clearSec = (kms.at(-1) / baseSpeedKmh) * HOUR;
  return {
    grid: { start, step: HOUR, levels, visibility },
    stretches,
    pointKm: kms,
    baseSpeedKmh,
    plannedTs,
    flexHours: int(2, 8),
    nowTs: start + int(0, 2 * HOUR),
    latestArrival: plannedTs + Math.round(clearSec) + int(0, 5 * HOUR),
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

/**
 * Time only moves forward along a drive, and fog can only slow it down. A later start is
 * not always a later arrival (it can miss fog that lifts), but in unchanging weather it is.
 */
function checkClock(s, trip, totalKm, where) {
  const clearSec = (totalKm / s.baseSpeedKmh) * HOUR;
  const seconds = trip.arrive - trip.depart;
  assert.ok(seconds >= clearSec - 1, `${where}: faster than the clear road`);
  assert.ok(seconds <= clearSec / Math.min(...SPEED_FACTOR) + 1, `${where}: slower than very dense fog allows`);
  assert.equal(trip.offsets[0], 0, `${where}: starts at the start`);
  assert.ok(trip.offsets.every((m, i) => i === 0 || m >= trip.offsets[i - 1]), `${where}: checkpoints in order`);
  trip.stretches.forEach((run, i) => {
    assert.ok(run.exit >= run.enter, `${where}: stretch ${i} runs forward`);
    if (i > 0) assert.equal(run.enter, trip.stretches[i - 1].exit, `${where}: stretch ${i} joins on`);
  });
  assert.equal(trip.stretches.at(-1).exit, trip.arrive, `${where}: the last stretch ends at the arrival`);
}

function checkSteadyWeather(s, trip, where) {
  const steady = { ...s.grid, levels: s.grid.levels.map((row, i) => row.map(() => trip.levels[i])) };
  const drive = (departTs) => simulateTrip({ ...s, grid: steady, departTs });
  const now = drive(trip.depart);
  const later = drive(trip.depart - STEP); // stays inside the forecast when the trip itself does
  assert.ok(Math.abs(now.arrive - later.arrive - STEP) <= 1, `${where}: same weather, same drive time`);
}

/** Independent count of the what-ifs that are fully known and arrive in time. */
const onTimeCount = (checks, latestArrival) =>
  checks.scenarios.filter((x) => x.complete && x.arrive <= latestArrival).length;

function checkStability(s, checks, trip, where) {
  assert.equal(checks.depart, trip.depart, `${where}: belongs to its departure`);
  assert.equal(checks.tested, 7, where);
  assert.equal(checks.scenarios.length, 7, where);
  const baseline = checks.scenarios[0];
  assert.equal(baseline.arrive, trip.arrive, `${where}: baseline arrival`);
  assert.equal(baseline.denseKm, trip.denseKm, `${where}: baseline dense km`);
  assert.equal(baseline.complete, trip.complete, `${where}: baseline coverage`);

  const complete = checks.scenarios.filter((x) => x.complete);
  assert.equal(checks.completeCount, complete.length, where);
  for (const x of checks.scenarios) {
    const judged = s.latestArrival !== null && x.complete;
    assert.equal(x.meetsDeadline, judged ? x.arrive <= s.latestArrival : null, `${where}: ${x.id} verdict`);
  }
  assert.equal(checks.meetingDeadline, s.latestArrival === null ? null : onTimeCount(checks, s.latestArrival), where);
  if (complete.length === 0) {
    assert.deepEqual([checks.arriveMin, checks.arriveMax, checks.denseMin, checks.denseMax, checks.worst, checks.latest], Array(6).fill(null), where);
    return;
  }
  const find = (id) => complete.find((x) => x.id === id);
  assert.equal(checks.arriveMax, Math.max(...complete.map((x) => x.arrive)), where);
  assert.equal(checks.denseMax, Math.max(...complete.map((x) => x.denseKm)), where);
  assert.equal(find(checks.latest).arrive, checks.arriveMax, `${where}: latest arrives last`);
  assert.equal(find(checks.worst).denseKm, checks.denseMax, `${where}: worst meets the most dense fog`);
}

/** The "more time to spare" rule written out on its own, sharing no code with margin.mjs. */
function referenceMargin(plan, latestArrival) {
  const least = plan.candidates.find((c) => c.depart === plan.recommendations.withinDeadline);
  if (!least) return null;
  const checksOf = (c) => plan.stability[c.depart];
  const known = (c) => checksOf(c).scenarios.every((x) => x.complete);
  const onTime = (c) => onTimeCount(checksOf(c), latestArrival);
  if (!known(least)) return null;
  const rank = (c) => [c.denseKm, c.exposure, Math.abs(c.depart - plan.planned.depart), c.arrive, c.depart];
  const order = (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    const i = x.findIndex((v, k) => v !== y[k]);
    return i < 0 ? 0 : x[i] - y[i];
  };
  const minutesEarly = (c) => Math.floor((latestArrival - c.arrive) / 60);
  const rows = plan.candidates.filter(
    (c) => c.arrive <= latestArrival && known(c) && onTime(c) >= 5 && onTime(c) > onTime(least) &&
      minutesEarly(c) >= minutesEarly(least) + 10,
  );
  return rows.sort(order)[0]?.depart ?? null;
}

/** The whole scorer on the same inputs: the wiring between ranking, what-ifs and the alternative. */
function score(s) {
  const distanceKm = s.pointKm.at(-1);
  const points = s.pointKm.map((km, i) => ({ lat: 20 + i / 10, lon: 80, km }));
  return scorePlan({
    grid: s.grid,
    road: { source: 'osrm', distanceKm, durationSec: (distanceKm / s.baseSpeedKmh) * HOUR, coords: points },
    points,
    stretches: s.stretches,
    baseSpeedKmh: s.baseSpeedKmh,
    requestedTs: s.plannedTs,
    flexHours: s.flexHours,
    nowTs: s.nowTs,
    deadline: s.latestArrival === null ? null : { arriveBy: s.latestArrival, bufferMin: 0, latestArrival: s.latestArrival },
  });
}

/** Every property on RUNS trips from one generator; returns how often each branch was reached. */
function checkFamily(makeTrip, firstSeed) {
  let planned = 0;
  let recommended = 0;
  let withDeadline = 0;
  let withMargin = 0;
  let checked = 0;
  const statuses = new Set();
  for (let run = 0; run < RUNS; run += 1) {
    const seed = firstSeed + run;
    const s = makeTrip(seed);
    const where = `${makeTrip.name} seed ${seed}`;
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
      checkClock(s, trip, totalKm, where);
    }
    if (plan.best && plan.best.depart - STEP >= s.grid.start) checkSteadyWeather(s, plan.best, where);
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

    const scored = score(s);
    assert.deepEqual(scored.candidates, plan.candidates, `${where}: the scorer ranks the same trips`);
    const departures = [plan.planned.depart, ...plan.candidates.map((c) => c.depart)];
    assert.deepEqual(Object.keys(scored.stability).map(Number).sort((a, b) => a - b), [...new Set(departures)].sort((a, b) => a - b), where);
    // Reusing trips the planner already drove must give exactly what driving them again gives.
    assert.deepEqual(scored.stability, stabilityFor(departures, s), `${where}: reuse changes nothing`);
    for (const trip of [plan.planned, ...plan.candidates]) {
      checkStability(s, scored.stability[String(trip.depart)], trip, `${where} at ${trip.depart}`);
      checked += 1;
    }

    const { moreMargin } = scored.recommendations;
    if (s.latestArrival === null) {
      assert.equal(scored.margin, null, `${where}: no deadline, no margin block`);
      assert.equal(moreMargin, null, where);
    } else {
      statuses.add(scored.margin.status);
      assert.equal(moreMargin, referenceMargin(scored, s.latestArrival), `${where}: more time to spare`);
      assert.equal(scored.margin.status === 'found', moreMargin !== null, where);
      assert.equal(scored.margin.depart, moreMargin, where);
      if (moreMargin !== null) {
        withMargin += 1;
        const least = plan.withinDeadline;
        const pick = plan.candidates.find((c) => c.depart === moreMargin);
        assert.notEqual(pick.depart, least.depart, where);
        assert.equal(scored.margin.extraMarginMin, pick.slackMin - least.slackMin, where);
        assert.ok(compareTrips(least, pick, plan.planned.depart) < 0, `${where}: the recommendation stays first`);
      }
    }
    assert.ok(allFinite(plan) && allFinite(scored), `${where}: NaN or Infinity`);
    assert.doesNotMatch(JSON.stringify(scored.notes), /undefined|null|NaN|Infinity/, where);
  }
  return { planned, recommended, withDeadline, withMargin, checked, statuses: [...statuses].sort() };
}

// Each generator must actually exercise the branches it is there for.
test(`property: ${RUNS} random grids with gaps`, (t) => {
  const seen = checkFamily(randomTrip, SEED);
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.planned > RUNS * 0.5, `planned ${seen.planned}`);
  assert.ok(seen.recommended > RUNS * 0.2, `recommended ${seen.recommended}`);
  assert.ok(seen.withDeadline > RUNS * 0.05, `withinDeadline ${seen.withDeadline}`);
  assert.deepEqual(seen.statuses, ['already-robust', 'found', 'incomplete', 'no-on-time-start', 'none']);
});

test(`property: ${RUNS} foggy mornings with a deadline`, (t) => {
  const seen = checkFamily(foggyMorning, MORNING_SEED);
  t.diagnostic(JSON.stringify(seen));
  assert.equal(seen.planned, RUNS);
  assert.equal(seen.recommended, RUNS);
  assert.ok(seen.withDeadline > RUNS * 0.5, `withinDeadline ${seen.withDeadline}`);
  assert.ok(seen.withMargin > RUNS * 0.1, `more time to spare ${seen.withMargin}`);
  assert.ok(seen.checked > RUNS * 10, `departures checked ${seen.checked}`);
});
