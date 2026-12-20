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
const FOG_LEVEL = 2;
const DENSE_LEVEL = 3;
const TIE_TOLERANCE_RATIO = 0.05;
const TIE_TOLERANCE_MIN = 1;

export const round1 = (n) => Math.round(n * 10) / 10;
const toRad = (deg) => (deg * Math.PI) / 180;

/** Visibility in metres to an IMD fog level (0..4), or null when unknown. */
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

/** Length of road each sample point stands for (half-way to its neighbours). */
export function stretchLengths(points) {
  return points.map((p, i) => {
    const start = i === 0 ? p.km : (points[i - 1].km + p.km) / 2;
    const end = i === points.length - 1 ? p.km : (p.km + points[i + 1].km) / 2;
    return end - start;
  });
}

/** Fog level at a sample point at a unix time, or null outside the forecast. */
export function levelAt(grid, pointIndex, ts) {
  const row = grid.levels[pointIndex];
  const idx = Math.floor((ts - grid.start) / grid.step);
  if (!row || idx < 0 || idx >= row.length) return null;
  return row[idx];
}

/**
 * Drive the route from departTs, slowing down in fog, and tally how much
 * fog the driver meets at the time they actually reach each stretch.
 */
export function simulateTrip({ grid, stretches, departTs, baseSpeedKmh }) {
  let clock = departTs;
  let exposure = 0;
  let denseKm = 0;
  let fogKm = 0;
  let unknownKm = 0;
  const levels = [];
  const offsets = [];

  stretches.forEach((km, i) => {
    offsets.push(Math.round((clock - departTs) / 60));
    const level = levelAt(grid, i, clock);
    levels.push(level);
    if (level === null) {
      unknownKm += km;
      clock += (km / baseSpeedKmh) * SECONDS_PER_HOUR;
      return;
    }
    exposure += km * EXPOSURE_WEIGHT[level];
    if (level >= DENSE_LEVEL) denseKm += km;
    if (level >= FOG_LEVEL) fogKm += km;
    clock += (km / (baseSpeedKmh * SPEED_FACTOR[level])) * SECONDS_PER_HOUR;
  });

  return {
    depart: departTs,
    arrive: Math.round(clock),
    exposure: round1(exposure),
    denseKm: round1(denseKm),
    fogKm: round1(fogKm),
    unknownKm: round1(unknownKm),
    levels,
    offsets,
  };
}

/**
 * Try every departure in the flexible window (every stepMinutes) and pick the
 * least foggy one; among near-ties, the one closest to the planned time.
 */
export function planDepartures({
  grid,
  stretches,
  baseSpeedKmh,
  plannedTs,
  flexHours,
  nowTs,
  stepMinutes = 30,
}) {
  const step = stepMinutes * 60;
  const span = Math.round((flexHours * SECONDS_PER_HOUR) / step);
  const candidates = [];
  for (let k = -span; k <= span; k += 1) {
    const departTs = plannedTs + k * step;
    if (departTs < nowTs - 60) continue;
    const trip = simulateTrip({ grid, stretches, departTs, baseSpeedKmh });
    if (trip.unknownKm === 0) candidates.push(trip);
  }

  const planned = simulateTrip({ grid, stretches, departTs: plannedTs, baseSpeedKmh });
  if (candidates.length === 0) return { candidates, planned, best: null };

  const minExposure = Math.min(...candidates.map((c) => c.exposure));
  const tolerance = Math.max(TIE_TOLERANCE_MIN, minExposure * TIE_TOLERANCE_RATIO);
  const best = candidates
    .filter((c) => c.exposure <= minExposure + tolerance)
    .reduce((a, b) => (Math.abs(b.depart - plannedTs) < Math.abs(a.depart - plannedTs) ? b : a));

  return { candidates, planned, best };
}
