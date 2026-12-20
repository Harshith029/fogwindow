/**
 * Fog maths for FogWindow. Pure functions only (no network, no AWS),
 * so everything here is unit-tested in test/fog.test.mjs.
 */

/** IMD fog categories, keyed by horizontal visibility. */
export const LEVELS = Object.freeze([
  Object.freeze({ level: 0, key: 'clear', label: 'Clear', range: 'over 1 km' }),
  Object.freeze({ level: 1, key: 'shallow', label: 'Shallow fog', range: '500 m to 1 km' }),
  Object.freeze({ level: 2, key: 'moderate', label: 'Moderate fog', range: '200 to 500 m' }),
  Object.freeze({ level: 3, key: 'dense', label: 'Dense fog', range: '50 to 200 m' }),
  Object.freeze({ level: 4, key: 'very_dense', label: 'Very dense fog', range: 'under 50 m' }),
]);

/** How heavily one km driven at each level counts towards a trip's fog exposure. */
export const EXPOSURE_WEIGHT = Object.freeze([0, 0.15, 1, 3, 6]);

/**
 * Share of normal cruising speed that keeps stopping distance inside the
 * visibility at each level. A planning assumption, documented in the README.
 */
export const SPEED_FACTOR = Object.freeze([1, 0.9, 0.7, 0.5, 0.35]);

const EARTH_RADIUS_KM = 6371;
const SECONDS_PER_HOUR = 3600;
const COVERAGE_DECIMALS = 1000;

export const round1 = (n) => Math.round(n * 10) / 10;
const toRad = (deg) => (deg * Math.PI) / 180;

/**
 * Visibility in metres to an IMD fog level (0..4), or null when unknown.
 * A value exactly on a boundary belongs to the lighter category:
 * 50 m is dense (3), 200 m moderate (2), 500 m shallow (1), 1000 m clear (0).
 */
export function levelFromVisibility(visibilityM) {
  if (typeof visibilityM !== 'number' || !Number.isFinite(visibilityM)) return null;
  if (visibilityM < 50) return 4;
  if (visibilityM < 200) return 3;
  if (visibilityM < 500) return 2;
  if (visibilityM < 1000) return 1;
  return 0;
}

/**
 * Weather models under-forecast radiation fog. Near-saturated, calm air is the
 * classic set-up for it, so humidity can raise the level (never lower it).
 */
export function levelFromHumidity(humidityPct, windKmh) {
  if (!Number.isFinite(humidityPct) || !Number.isFinite(windKmh)) return 0;
  if (humidityPct >= 98 && windKmh <= 6) return 2;
  if (humidityPct >= 95 && windKmh <= 9) return 1;
  return 0;
}

export function fogLevel({ visibility, humidity, wind }) {
  const fromVisibility = levelFromVisibility(visibility);
  if (fromVisibility === null) return null;
  return Math.max(fromVisibility, levelFromHumidity(humidity, wind));
}

export function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Evenly spaced points along a polyline of {lat, lon}, each tagged with its km. */
export function samplePolyline(coords, stepKm) {
  if (!Array.isArray(coords) || coords.length < 2) {
    throw new Error('A route needs at least two coordinates');
  }
  if (!(stepKm > 0)) throw new Error('stepKm must be positive');

  const cumulative = [0];
  for (let i = 1; i < coords.length; i += 1) {
    cumulative.push(cumulative[i - 1] + haversineKm(coords[i - 1], coords[i]));
  }
  const totalKm = cumulative[cumulative.length - 1];
  const count = Math.max(2, Math.round(totalKm / stepKm) + 1);

  const points = [];
  let seg = 0;
  for (let i = 0; i < count; i += 1) {
    const target = (totalKm * i) / (count - 1);
    while (seg < cumulative.length - 2 && cumulative[seg + 1] < target) seg += 1;
    const span = cumulative[seg + 1] - cumulative[seg];
    const t = span > 0 ? Math.min(1, Math.max(0, (target - cumulative[seg]) / span)) : 0;
    points.push({
      lat: coords[seg].lat + (coords[seg + 1].lat - coords[seg].lat) * t,
      lon: coords[seg].lon + (coords[seg + 1].lon - coords[seg].lon) * t,
      km: target,
    });
  }
  return { points, totalKm };
}

/**
 * Rescale checkpoint km so the last checkpoint sits exactly at the road distance.
 * The polyline is measured point to point, the router measures the road itself.
 */
export function normalizeKm(points, distanceKm) {
  const lastIndex = points.length - 1;
  const measured = points[lastIndex].km;
  return points.map((p, i) => {
    if (i === lastIndex) return { ...p, km: distanceKm };
    const km = measured > 0 ? (p.km * distanceKm) / measured : (distanceKm * i) / lastIndex;
    return { ...p, km };
  });
}

/** Length of road each sample point stands for (half-way to its neighbours). */
export function stretchLengths(points) {
  return points.map((p, i) => {
    const start = i === 0 ? p.km : (points[i - 1].km + p.km) / 2;
    const end = i === points.length - 1 ? p.km : (p.km + points[i + 1].km) / 2;
    return end - start;
  });
}

/** Index of the forecast hour holding ts for a point, or -1 outside the forecast. */
function hourIndex(grid, pointIndex, ts) {
  const row = grid.levels?.[pointIndex];
  if (!Array.isArray(row) || !Number.isFinite(ts)) return -1;
  const idx = Math.floor((ts - grid.start) / grid.step);
  return idx >= 0 && idx < row.length ? idx : -1;
}

/** The forecast for a point covers times before this unix time. */
export function forecastEnd(grid, pointIndex) {
  const row = grid.levels?.[pointIndex];
  return grid.start + (Array.isArray(row) ? row.length : 0) * grid.step;
}

/** Fog level at a sample point at a unix time, or null when unknown or outside the forecast. */
export function levelAt(grid, pointIndex, ts) {
  const idx = hourIndex(grid, pointIndex, ts);
  if (idx < 0) return null;
  const level = grid.levels[pointIndex][idx];
  return Number.isInteger(level) && level >= 0 && level < LEVELS.length ? level : null;
}

function visibilityAt(grid, pointIndex, ts) {
  const idx = hourIndex(grid, pointIndex, ts);
  const value = idx < 0 ? null : grid.visibility?.[pointIndex]?.[idx];
  return Number.isFinite(value) ? value : null;
}

/**
 * Drive each stretch in turn. The level is read when the driver enters a stretch;
 * the stretch only counts as known when the forecast also covers its exit, so a
 * trip that runs past the end of the forecast is never scored as clear.
 * lagSec reads conditions from that much earlier (fog running late);
 * stop = { index, seconds } pauses before entering stretch `index`.
 */
function driveLegs({ grid, stretches, departTs, baseSpeedKmh, lagSec, stop }) {
  let clock = departTs;
  let fromKm = 0;
  return stretches.map((km, i) => {
    if (stop && stop.index === i) clock += stop.seconds;
    const enter = clock;
    const readTs = enter - lagSec;
    const seen = levelAt(grid, i, readTs);
    const hours = km / (baseSpeedKmh * (seen === null ? 1 : SPEED_FACTOR[seen]));
    clock += hours * SECONDS_PER_HOUR;
    const covered = seen !== null && clock - lagSec <= forecastEnd(grid, i);
    const leg = {
      fromKm,
      toKm: fromKm + km,
      km,
      level: covered ? seen : null,
      enter,
      exit: clock,
      visibilityM: covered ? visibilityAt(grid, i, readTs) : null,
      delayMin: (hours - km / baseSpeedKmh) * 60,
    };
    fromKm += km;
    return leg;
  });
}

const minKnown = (a, b) => (a === null ? b : b === null ? a : Math.min(a, b));

/** Contiguous legs at the same level (unknown included) merged into compact stretches. */
function mergeLegs(legs) {
  const runs = [];
  for (const leg of legs) {
    const last = runs[runs.length - 1];
    if (last && last.level === leg.level) {
      runs[runs.length - 1] = {
        ...last,
        toKm: leg.toKm,
        exit: leg.exit,
        minVisibilityM: minKnown(last.minVisibilityM, leg.visibilityM),
        delayMin: last.delayMin + leg.delayMin,
      };
    } else {
      const { fromKm, toKm, level, enter, exit, visibilityM, delayMin } = leg;
      runs.push({ fromKm, toKm, level, enter, exit, minVisibilityM: visibilityM, delayMin });
    }
  }
  return runs.map((r) => ({
    fromKm: round1(r.fromKm),
    toKm: round1(r.toKm),
    level: r.level,
    enter: Math.round(r.enter),
    exit: Math.round(r.exit),
    minVisibilityM: r.minVisibilityM,
    delayMin: round1(r.delayMin),
  }));
}

function coverageShare(knownKm, totalKm, complete) {
  if (complete) return 1;
  if (!(totalKm > 0)) return 0;
  const share = Math.floor((knownKm / totalKm) * COVERAGE_DECIMALS) / COVERAGE_DECIMALS;
  return Math.min(share, 1 - 1 / COVERAGE_DECIMALS);
}

function summarizeTrip(departTs, legs) {
  const levelKm = LEVELS.map(() => 0);
  let unknownKm = 0;
  let exposure = 0;
  let delayMin = 0;
  for (const leg of legs) {
    delayMin += leg.delayMin;
    if (leg.level === null) {
      unknownKm += leg.km;
    } else {
      levelKm[leg.level] += leg.km;
      exposure += leg.km * EXPOSURE_WEIGHT[leg.level];
    }
  }
  const [clear, shallow, moderate, dense, veryDense] = levelKm;
  const totalKm = legs.reduce((sum, leg) => sum + leg.km, 0);
  const complete = legs.every((leg) => leg.level !== null);
  const arrive = Math.round(legs.length ? legs[legs.length - 1].exit : departTs);
  return {
    depart: departTs,
    arrive,
    exposure: round1(exposure),
    denseKm: round1(dense + veryDense),
    fogKm: round1(moderate + dense + veryDense),
    unknownKm: round1(unknownKm),
    levels: legs.map((leg) => leg.level),
    offsets: legs.map((leg) => Math.round((leg.enter - departTs) / 60)),
    clearKm: round1(clear),
    shallowKm: round1(shallow),
    moderateKm: round1(moderate),
    denseOnlyKm: round1(dense),
    veryDenseKm: round1(veryDense),
    allFogKm: round1(shallow + moderate + dense + veryDense),
    coverage: coverageShare(totalKm - unknownKm, totalKm, complete),
    complete,
    durationMin: Math.round((arrive - departTs) / 60),
    fogDelayMin: Math.round(delayMin),
    stretches: mergeLegs(legs),
  };
}

/**
 * Drive the route from departTs, slowing down in fog, and tally how much
 * fog the driver meets at the time they actually reach each stretch.
 * fogKm counts levels 2-4 (moderate or worse), denseKm levels 3-4,
 * allFogKm levels 1-4; unknown km are never counted as clear.
 */
export function simulateTrip({ grid, stretches, departTs, baseSpeedKmh, lagSec = 0, stop = null }) {
  return summarizeTrip(departTs, driveLegs({ grid, stretches, departTs, baseSpeedKmh, lagSec, stop }));
}

/**
 * Deadline fields for a trip. Only a complete trip can be judged:
 * an incomplete one gets null rather than a guess.
 */
export function withDeadline(trip, latestArrival) {
  if (latestArrival == null || !trip.complete) return { ...trip, meetsDeadline: null, slackMin: null };
  return {
    ...trip,
    meetsDeadline: trip.arrive <= latestArrival,
    slackMin: Math.floor((latestArrival - trip.arrive) / 60),
  };
}

/**
 * The one ranking behind every recommendation. Deterministic, no tolerance:
 *   1. less dense fog (denseKm, levels 3-4)
 *   2. lower exposure score
 *   3. closer to the planned departure (a plan that is already as good is kept)
 *   4. earlier arrival
 *   5. earlier departure
 */
export function compareTrips(a, b, plannedTs) {
  return (
    a.denseKm - b.denseKm ||
    a.exposure - b.exposure ||
    Math.abs(a.depart - plannedTs) - Math.abs(b.depart - plannedTs) ||
    a.arrive - b.arrive ||
    a.depart - b.depart
  );
}

function pickFirst(trips, compare) {
  return trips.reduce((best, trip) => (best === null || compare(trip, best) < 0 ? trip : best), null);
}

/**
 * Try every departure in the flexible window (every stepMinutes, never before now)
 * and rank the complete ones. The window stays centred on the requested time; when
 * that time has passed, the plan compares against the first slot after now.
 * Returns trips: candidates (complete), incomplete, planned, best (= lowest
 * exposure by the ranking above), withinDeadline and earliestArrival.
 */
export function planDepartures({
  grid,
  stretches,
  baseSpeedKmh,
  plannedTs,
  flexHours,
  nowTs,
  stepMinutes = 30,
  latestArrival = null,
}) {
  const step = stepMinutes * 60;
  const span = Math.round((flexHours * SECONDS_PER_HOUR) / step);
  const simulate = (departTs) =>
    withDeadline(simulateTrip({ grid, stretches, departTs, baseSpeedKmh }), latestArrival);

  const trips = [];
  for (let k = -span; k <= span; k += 1) {
    const departTs = plannedTs + k * step;
    if (departTs >= nowTs) trips.push(simulate(departTs));
  }
  const candidates = trips.filter((t) => t.complete);
  const incomplete = trips.filter((t) => !t.complete);

  const plannedDepart = plannedTs >= nowTs ? plannedTs : (trips[0]?.depart ?? plannedTs);
  const planned = trips.find((t) => t.depart === plannedDepart) ?? simulate(plannedDepart);
  const rank = (a, b) => compareTrips(a, b, plannedDepart);
  const best = pickFirst(candidates, rank);
  const hasDeadline = latestArrival != null;
  const withinDeadline = hasDeadline ? pickFirst(candidates.filter((c) => c.meetsDeadline), rank) : null;
  const earliestArrival =
    hasDeadline && withinDeadline === null
      ? pickFirst(candidates, (a, b) => a.arrive - b.arrive || rank(a, b))
      : null;

  return { candidates, incomplete, planned, best, withinDeadline, earliestArrival };
}
