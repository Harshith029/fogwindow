/**
 * Outside data: Open-Meteo (geocoding + hourly forecasts, free, no key) and the
 * public OSRM router (OpenStreetMap roads). Every call has a timeout, capped by the
 * request's time budget, and every answer is checked before it is used or cached.
 */
import { UNLIMITED } from './budget.mjs';
import { UserError } from './errors.mjs';
import { fogLevel } from './fog.mjs';
import { addDays } from './time.mjs';

const USER_AGENT = 'FogWindow/1.0 (+https://github.com/Harshith029/fogwindow)';
// Per-call ceilings. The request's time budget (budget.mjs) caps every wait and retry
// further, so a slow upstream can never push the answer past the 29 s Lambda timeout.
const GEOCODE_TIMEOUT_MS = 4000;
const ROUTE_TIMEOUT_MS = 6000;
const FORECAST_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 250;
// Not worth starting (or retrying) a request with less time than this.
const MIN_ATTEMPT_MS = 800;
const MAX_ROUTE_COORDS = 1500;
const INDIA_BOUNDS = Object.freeze({ minLat: 6, maxLat: 37.5, minLon: 68, maxLon: 97.5 });
const HOURLY_VARS = 'visibility,relative_humidity_2m,wind_speed_10m';
const LAT_LON_PATTERN = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;
const HOUR = 3600;
const MAX_FORECAST_HOURS = 16 * 24;
// OSRM: NoRoute = no road connects the points, NoSegment = a point is nowhere near a road.
const NO_ROUTE_CODES = new Set(['NoRoute', 'NoSegment']);
const NO_ROAD_MESSAGE = 'No drivable road route between these places.';
const ROUTING_DOWN_MESSAGE = 'Road routing is temporarily unavailable. Please try again in a minute.';
const ROUTING_DOWN_STATUS = 503;

/** Expected unit and plausible range of each hourly forecast variable. */
const FORECAST_FIELDS = Object.freeze({
  visibility: Object.freeze({ unit: 'm', min: 0, max: 200000 }),
  relative_humidity_2m: Object.freeze({ unit: '%', min: 0, max: 100 }),
  wind_speed_10m: Object.freeze({ unit: 'km/h', min: 0, max: 500 }),
});

/**
 * A weather or road service failed, timed out or sent something unreadable.
 * options.status is the HTTP status for the client (default 502) and
 * options.userMessage a client-safe message (default: the generic outage text).
 */
export class UpstreamError extends Error {
  constructor(message, retryable, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'UpstreamError';
    this.retryable = retryable;
    this.status = options.status ?? 502;
    this.userMessage = options.userMessage ?? null;
  }
}

const isRetryable = (err) =>
  (err instanceof UpstreamError && err.retryable) || err.name === 'TimeoutError' || err.name === 'TypeError';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET JSON with a timeout capped by the budget; retries on timeouts, network errors,
 * 429 and 5xx while the budget allows. okStatuses are non-2xx answers whose JSON body
 * the caller wants to read (OSRM explains NoRoute in a 400). Every failure leaves as
 * an UpstreamError, so callers can tell it apart from a bug.
 */
async function getJson(url, timeoutMs, { retries = 0, budget = UNLIMITED, okStatuses = [] } = {}) {
  const host = new URL(url).host;
  const allowedMs = Math.min(timeoutMs, budget.timeLeftMs());
  if (allowedMs < MIN_ATTEMPT_MS) throw new UpstreamError(`${host} skipped: out of time`, false);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(allowedMs),
    });
    if (!res.ok && !okStatuses.includes(res.status)) {
      throw new UpstreamError(`${host} responded ${res.status}`, res.status === 429 || res.status >= 500);
    }
    return await res.json();
  } catch (err) {
    if (retries > 0 && isRetryable(err) && budget.timeLeftMs() >= RETRY_DELAY_MS + MIN_ATTEMPT_MS) {
      console.warn(JSON.stringify({ msg: 'upstream_retry', host, reason: err.message }));
      await sleep(RETRY_DELAY_MS);
      return getJson(url, timeoutMs, { retries: retries - 1, budget, okStatuses });
    }
    if (err instanceof UpstreamError) throw err;
    throw new UpstreamError(`${host} failed: ${err.message}`, false, { cause: err });
  }
}

function inIndia({ lat, lon }) {
  return (
    lat >= INDIA_BOUNDS.minLat && lat <= INDIA_BOUNDS.maxLat &&
    lon >= INDIA_BOUNDS.minLon && lon <= INDIA_BOUNDS.maxLon
  );
}

/** Place name (or "lat,lon") to {name, lat, lon}, limited to India. */
export async function geocode(query, { budget } = {}) {
  const match = LAT_LON_PATTERN.exec(query);
  if (match) {
    const point = { name: query.trim(), lat: Number(match[1]), lon: Number(match[2]) };
    if (!inIndia(point)) throw new UserError('FogWindow covers trips inside India for now.');
    return point;
  }
  const url =
    'https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&countryCode=IN&name=' +
    encodeURIComponent(query);
  const data = await getJson(url, GEOCODE_TIMEOUT_MS, { retries: 1, budget });
  const hit = data.results?.[0];
  if (!hit) throw new UserError(`Couldn't find "${query}" in India. Try a nearby city.`);
  if (!Number.isFinite(hit.latitude) || !Number.isFinite(hit.longitude)) {
    throw new UpstreamError('geocoding-api.open-meteo.com returned a place without coordinates', false);
  }
  return {
    name: [hit.name, hit.admin1].filter(Boolean).join(', '),
    lat: hit.latitude,
    lon: hit.longitude,
  };
}

function thin(coords, max) {
  if (coords.length <= max) return coords;
  const every = Math.ceil(coords.length / max);
  const kept = coords.filter((_, i) => i % every === 0);
  return kept[kept.length - 1] === coords[coords.length - 1] ? kept : [...kept, coords[coords.length - 1]];
}

function routingUnavailable(reason, cause) {
  return new UpstreamError(`router: ${reason}`, false, {
    cause,
    status: ROUTING_DOWN_STATUS,
    userMessage: ROUTING_DOWN_MESSAGE,
  });
}

function isNoRoute(data) {
  if (NO_ROUTE_CODES.has(data?.code)) return true;
  const answered = data?.code === 'Ok' || data?.code === undefined;
  return answered && Array.isArray(data?.routes) && data.routes.length === 0;
}

const isLonLat = (c) =>
  Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90;
const isNonNegative = (n) => Number.isFinite(n) && n >= 0;

function readRoute(best) {
  const raw = best?.geometry?.coordinates;
  const valid =
    Array.isArray(raw) && raw.length >= 2 && raw.every(isLonLat) &&
    isNonNegative(best.distance) && isNonNegative(best.duration);
  if (!valid) throw routingUnavailable('unreadable route');
  return {
    source: 'osrm',
    distanceKm: best.distance / 1000,
    durationSec: best.duration,
    coords: thin(raw.map(([lon, lat]) => ({ lat, lon })), MAX_ROUTE_COORDS),
  };
}

/**
 * Driving route from OSRM. There is no straight-line fallback: no road route is a
 * UserError (400), and an outage, timeout or unreadable answer is a 503.
 */
export async function route(from, to, { budget } = {}) {
  const url =
    `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}` +
    '?overview=full&geometries=geojson';
  let data;
  try {
    data = await getJson(url, ROUTE_TIMEOUT_MS, { retries: 1, budget, okStatuses: [400] });
  } catch (err) {
    throw routingUnavailable(err.message, err);
  }
  if (isNoRoute(data)) throw new UserError(NO_ROAD_MESSAGE);
  if (data?.code !== 'Ok') throw routingUnavailable(`OSRM answered ${String(data?.code ?? 'nothing')}`);
  return readRoute(data.routes[0]);
}

const malformed = (detail) => new UpstreamError(`forecast rejected: ${detail}`, false);

function checkTimes(times, { expectedStart, nowTs }) {
  if (!Array.isArray(times) || times.length === 0 || times.length > MAX_FORECAST_HOURS) {
    throw malformed('hourly times missing');
  }
  const consecutive = times.every((t, i) =>
    Number.isInteger(t) && (i === 0 ? t % HOUR === 0 : t - times[i - 1] === HOUR),
  );
  if (!consecutive) throw malformed('hourly times are not consecutive whole hours');
  if (expectedStart != null && times[0] !== expectedStart) throw malformed('forecast starts at the wrong hour');
  if (nowTs != null && !(times[0] <= nowTs && nowTs < times[0] + times.length * HOUR)) {
    throw malformed('forecast does not cover the current time');
  }
  return times;
}

/** One hourly series: units and range checked; a missing value becomes null (unknown). */
function readSeries(loc, name, spec, index, length) {
  const unit = loc.hourly_units?.[name];
  if (unit !== spec.unit) throw malformed(`location ${index} ${name} unit is ${String(unit)}`);
  const values = loc.hourly[name];
  if (!Array.isArray(values) || values.length !== length) {
    throw malformed(`location ${index} ${name} has the wrong length`);
  }
  return Array.from(values, (v) => {
    if (v === null || v === undefined) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < spec.min || v > spec.max) {
      throw malformed(`location ${index} ${name} is out of range`);
    }
    return v;
  });
}

function readLocation(loc, index, times) {
  const hourly = loc?.hourly;
  if (!hourly || typeof hourly !== 'object') throw malformed(`location ${index} has no hourly data`);
  if (loc.utc_offset_seconds !== undefined && loc.utc_offset_seconds !== 0) {
    throw malformed(`location ${index} is not in GMT`);
  }
  const own = hourly.time;
  if (!Array.isArray(own) || own.length !== times.length || own.some((t, h) => t !== times[h])) {
    throw malformed(`location ${index} hours are not aligned`);
  }
  return Object.fromEntries(
    Object.entries(FORECAST_FIELDS).map(([name, spec]) => [name, readSeries(loc, name, spec, index, times.length)]),
  );
}

/**
 * Check an Open-Meteo multi-location answer and turn it into the fog grid.
 * Anything malformed or shifted throws UpstreamError (so it is never cached).
 * expectedStart: the exact first hour (replay); nowTs: the forecast must cover it (live).
 */
export function parseForecast(data, { pointCount, expectedStart = null, nowTs = null }) {
  const locations = Array.isArray(data) ? data : [data];
  if (locations.length !== pointCount) {
    throw malformed(`${locations.length} locations for ${pointCount} points`);
  }
  const times = checkTimes(locations[0]?.hourly?.time, { expectedStart, nowTs });
  const columns = locations.map((loc, i) => readLocation(loc, i, times));
  return {
    start: times[0],
    step: HOUR,
    hours: times.length,
    levels: columns.map((c) =>
      c.visibility.map((visibility, h) =>
        fogLevel({ visibility, humidity: c.relative_humidity_2m[h], wind: c.wind_speed_10m[h] }),
      ),
    ),
    visibility: columns.map((c) => c.visibility.map((v) => (v === null ? null : Math.round(v / 10) * 10))),
  };
}

const utcMidnightTs = (dateString) => Date.parse(`${dateString}T00:00:00Z`) / 1000;

/**
 * Hourly fog levels for every sample point. Live mode uses today's forecast;
 * replay mode uses the archived forecast for a past date (Open-Meteo
 * historical forecast API), so a real foggy night can be replayed.
 * fetchedAt (unix seconds) records when the forecast was downloaded.
 */
export async function forecastGrid(points, { mode, replayDate, nowTs = null, budget } = {}) {
  const lat = points.map((p) => p.lat.toFixed(3)).join(',');
  const lon = points.map((p) => p.lon.toFixed(3)).join(',');
  const isReplay = mode === 'replay';
  const base = isReplay
    ? 'https://historical-forecast-api.open-meteo.com/v1/forecast'
    : 'https://api.open-meteo.com/v1/forecast';
  const range = isReplay ? `&start_date=${replayDate}&end_date=${addDays(replayDate, 2)}` : '&forecast_days=3';
  const url =
    `${base}?latitude=${lat}&longitude=${lon}&hourly=${HOURLY_VARS}` +
    `&timeformat=unixtime&timezone=GMT${range}`;

  const data = await getJson(url, FORECAST_TIMEOUT_MS, { retries: 1, budget });
  const grid = parseForecast(data, {
    pointCount: points.length,
    expectedStart: isReplay ? utcMidnightTs(replayDate) : null,
    nowTs: isReplay ? null : nowTs,
  });
  return { ...grid, fetchedAt: Math.floor(Date.now() / 1000) };
}
