/**
 * Deterministic what-ifs for a chosen departure: the same forecast grid, replayed
 * with fog running late, slower driving, a break or a late start. These are
 * sensitivity checks, not probabilities. Pure functions, no network.
 */
import { simulateTrip } from './fog.mjs';

const MINUTE = 60;

export const SCENARIOS = Object.freeze([
  Object.freeze({ id: 'baseline', label: 'As forecast' }),
  Object.freeze({ id: 'fogLater30', label: 'Fog 30 min later than forecast', lagSec: 30 * MINUTE }),
  Object.freeze({ id: 'fogLater60', label: 'Fog 60 min later than forecast', lagSec: 60 * MINUTE }),
  Object.freeze({ id: 'slower10', label: 'Driving 10% slower', speedScale: 0.9 }),
  Object.freeze({ id: 'slower20', label: 'Driving 20% slower', speedScale: 0.8 }),
  Object.freeze({ id: 'break20', label: '20 min break half-way', stopSec: 20 * MINUTE }),
  Object.freeze({ id: 'delay30', label: 'Leaving 30 min late', delaySec: 30 * MINUTE }),
]);

/** Index of the checkpoint nearest half the route; the break is taken on reaching its stretch. */
export function halfwayIndex(pointKm) {
  const half = pointKm[pointKm.length - 1] / 2;
  return pointKm.reduce(
    (best, km, i) => (Math.abs(km - half) < Math.abs(pointKm[best] - half) ? i : best),
    0,
  );
}

function runScenario(scenario, { grid, stretches, baseSpeedKmh, departTs, breakIndex, latestArrival }) {
  const trip = simulateTrip({
    grid,
    stretches,
    departTs: departTs + (scenario.delaySec ?? 0),
    baseSpeedKmh: baseSpeedKmh * (scenario.speedScale ?? 1),
    lagSec: scenario.lagSec ?? 0,
    stop: scenario.stopSec ? { index: breakIndex, seconds: scenario.stopSec } : null,
  });
  const judged = latestArrival != null && trip.complete;
  return {
    id: scenario.id,
    label: scenario.label,
    arrive: trip.arrive,
    denseKm: trip.denseKm,
    exposure: trip.exposure,
    meetsDeadline: judged ? trip.arrive <= latestArrival : null,
    complete: trip.complete,
  };
}

/** Worst case: most dense fog, then the latest arrival, then list order. */
function worstOf(results) {
  return results.reduce(
    (worst, r) =>
      worst === null || r.denseKm > worst.denseKm || (r.denseKm === worst.denseKm && r.arrive > worst.arrive)
        ? r
        : worst,
    null,
  );
}

/**
 * Every scenario for one departure, plus a summary. Ranges and worst use complete
 * scenarios only (an incomplete one has unknown km); null when none is complete.
 */
export function scenariosFor(departTs, context) {
  const scenarios = SCENARIOS.map((s) => runScenario(s, { ...context, departTs }));
  const complete = scenarios.filter((s) => s.complete);
  const arrivals = complete.map((s) => s.arrive);
  const dense = complete.map((s) => s.denseKm);
  const range = (values, pick) => (values.length ? pick(...values) : null);
  return {
    scenarios,
    tested: scenarios.length,
    completeCount: complete.length,
    meetingDeadline: context.latestArrival == null ? null : scenarios.filter((s) => s.meetsDeadline).length,
    arriveMin: range(arrivals, Math.min),
    arriveMax: range(arrivals, Math.max),
    denseMin: range(dense, Math.min),
    denseMax: range(dense, Math.max),
    worst: worstOf(complete)?.id ?? null,
  };
}

/**
 * Stability for each distinct departure, keyed by its unix time as a string.
 * context: { grid, stretches, baseSpeedKmh, pointKm, latestArrival }.
 */
export function stabilityFor(departures, { pointKm, ...rest }) {
  const context = { ...rest, breakIndex: halfwayIndex(pointKm) };
  const unique = [...new Set(departures.filter((ts) => Number.isFinite(ts)))];
  return Object.fromEntries(unique.map((ts) => [String(ts), scenariosFor(ts, context)]));
}
