/**
 * Outside data: Open-Meteo (geocoding + hourly forecasts, free, no key) and the
 * public OSRM router (OpenStreetMap roads). Every call has a timeout.
 */
import { UserError } from './errors.mjs';
import { fogLevel, haversineKm } from './fog.mjs';
import { addDays } from './time.mjs';

const USER_AGENT = 'FogWindow/1.0 (+https://github.com/Harshith029/fogwindow)';
// Worst case, run in sequence: geocode 4 + 0.25 + 4 s (both ends in parallel), route 6 s,
// forecast 5 + 0.25 + 5 s = 24.5 s, leaving room for the DynamoDB cache inside the 29 s
// Lambda timeout. Upstreams normally answer in about 1 s.
const GEOCODE_TIMEOUT_MS = 4000;
const ROUTE_TIMEOUT_MS = 6000;
const FORECAST_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 250;
const MAX_ROUTE_COORDS = 1500;
const FALLBACK_DETOUR = 1.25;
const FALLBACK_SPEED_KMH = 55;
const INDIA_BOUNDS = Object.freeze({ minLat: 6, maxLat: 37.5, minLon: 68, maxLon: 97.5 });
const HOURLY_VARS = 'visibility,relative_humidity_2m,wind_speed_10m';
const LAT_LON_PATTERN = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

/** A weather or road service failed, timed out or sent something unreadable. */
export class UpstreamError extends Error {
  constructor(message, retryable, options) {
    super(message, options);
    this.name = 'UpstreamError';
    this.retryable = retryable;
  }
}

const isRetryable = (err) =>
  (err instanceof UpstreamError && err.retryable) || err.name === 'TimeoutError' || err.name === 'TypeError';

/**
 * GET JSON with a timeout; retries once on timeouts, network errors, 429 and 5xx.
 * Every failure leaves as an UpstreamError, so callers can tell it apart from a bug.
 */
async function getJson(url, timeoutMs, retries = 0) {
  const host = new URL(url).host;
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new UpstreamError(`${host} responded ${res.status}`, res.status === 429 || res.status >= 500);
    }
    return await res.json();
  } catch (err) {
    if (retries > 0 && isRetryable(err)) {
      console.warn(JSON.stringify({ msg: 'upstream_retry', host, reason: err.message }));
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      return getJson(url, timeoutMs, retries - 1);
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
export async function geocode(query) {
  const match = LAT_LON_PATTERN.exec(query);
  if (match) {
    const point = { name: query.trim(), lat: Number(match[1]), lon: Number(match[2]) };
    if (!inIndia(point)) throw new UserError('FogWindow covers trips inside India for now.');
    return point;
  }
  const url =
    'https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&countryCode=IN&name=' +
    encodeURIComponent(query);
  const data = await getJson(url, GEOCODE_TIMEOUT_MS, 1);
  const hit = data.results?.[0];
  if (!hit) throw new UserError(`Couldn't find "${query}" in India. Try a nearby city.`);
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

/** Driving route. Falls back to a straight-line estimate if OSRM is down. */
export async function route(from, to) {
  const url =
    `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}` +
    '?overview=full&geometries=geojson';
  try {
    const data = await getJson(url, ROUTE_TIMEOUT_MS);
    const best = data.routes?.[0];
    if (!best) throw new Error(`OSRM returned ${data.code ?? 'no route'}`);
    const coords = best.geometry.coordinates.map(([lon, lat]) => ({ lat, lon }));
    return {
      source: 'osrm',
      distanceKm: best.distance / 1000,
      durationSec: best.duration,
      coords: thin(coords, MAX_ROUTE_COORDS),
    };
  } catch (err) {
    console.warn(JSON.stringify({ msg: 'osrm_fallback', reason: err.message }));
    const km = haversineKm(from, to) * FALLBACK_DETOUR;
    return {
      source: 'straight-line',
      distanceKm: km,
      durationSec: (km / FALLBACK_SPEED_KMH) * 3600,
      coords: [from, to],
    };
  }
}

/**
 * Hourly fog levels for every sample point. Live mode uses today's forecast;
 * replay mode uses the archived forecast for a past date (Open-Meteo
 * historical forecast API), so a real foggy night can be replayed.
 */
export async function forecastGrid(points, { mode, replayDate }) {
  const lat = points.map((p) => p.lat.toFixed(3)).join(',');
  const lon = points.map((p) => p.lon.toFixed(3)).join(',');
  const base =
    mode === 'replay'
      ? 'https://historical-forecast-api.open-meteo.com/v1/forecast'
      : 'https://api.open-meteo.com/v1/forecast';
  const range =
    mode === 'replay'
      ? `&start_date=${replayDate}&end_date=${addDays(replayDate, 2)}`
      : '&forecast_days=3';
  const url =
    `${base}?latitude=${lat}&longitude=${lon}&hourly=${HOURLY_VARS}` +
    `&timeformat=unixtime&timezone=GMT${range}`;

  const data = await getJson(url, FORECAST_TIMEOUT_MS, 1);
  const locations = Array.isArray(data) ? data : [data];
  if (locations.length !== points.length || !locations[0]?.hourly) {
    throw new Error('Forecast did not cover every point on the route');
  }
  const times = locations[0].hourly.time;
  return {
    start: times[0],
    step: 3600,
    hours: times.length,
    levels: locations.map((loc) =>
      loc.hourly.time.map((_, i) =>
        fogLevel({
          visibility: loc.hourly.visibility[i],
          humidity: loc.hourly.relative_humidity_2m[i],
          wind: loc.hourly.wind_speed_10m[i],
        }),
      ),
    ),
    visibility: locations.map((loc) =>
      loc.hourly.visibility.map((v) => (typeof v === 'number' ? Math.round(v / 10) * 10 : null)),
    ),
  };
}
