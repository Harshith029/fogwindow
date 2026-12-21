// Shared test helpers: the recorded Delhi to Lucknow replay, stub upstream answers
// built from it, a URL-routing fetch stub and an in-memory cache client. No network.
import { readFileSync } from 'node:fs';
import { levelFromVisibility, normalizeKm, stretchLengths } from '../../src/fog.mjs';
import { scorePlan } from '../../src/plan.mjs';
import { istMidnightTs } from '../../src/time.mjs';
import { resolveDeadline } from '../../src/window.mjs';

export const HOUR = 3600;

export const fixture = JSON.parse(
  readFileSync(new URL('./delhi-lucknow-2025-12-29.json', import.meta.url), 'utf8'),
);

/** Unix time of an IST clock time on the recorded trip's morning, 30 Dec 2025. */
export const at = (clock) => istMidnightTs('2025-12-30') + Number(clock.slice(0, 2)) * 3600 + Number(clock.slice(3)) * 60;
export const LEAVE_TS = at('05:00');

/** The recorded trip through the real engine, with any deadline. over: other scorePlan inputs. */
export function scoreFixture(deadlineInput = { arriveByMinutes: 15 * 60, bufferMin: 0 }, over = {}) {
  const points = normalizeKm(fixture.points, fixture.route.distanceKm);
  const road = {
    source: 'osrm',
    distanceKm: fixture.route.distanceKm,
    durationSec: fixture.route.durationSec,
    coords: fixture.route.geometry.map(([lat, lon]) => ({ lat, lon })),
  };
  return scorePlan({
    grid: fixture.grid,
    road,
    points,
    stretches: stretchLengths(points),
    baseSpeedKmh: road.distanceKm / (road.durationSec / 3600),
    requestedTs: LEAVE_TS,
    flexHours: 6,
    nowTs: fixture.now,
    deadline: resolveDeadline({ requestedTs: LEAVE_TS, leaveMinutes: 300, ...deadlineInput }),
    ...over,
  });
}

/** A visibility that maps to the given level on its own (no humidity boost). */
const TYPICAL_VISIBILITY = Object.freeze([20000, 800, 350, 120, 30]);

/** Open-Meteo hourly block for one location whose fog levels equal `levels`. */
export function hourlyFor({ start, levels, visibility = [] }) {
  const vis = levels.map((level, h) => {
    if (level === null) return null;
    const recorded = visibility[h];
    return levelFromVisibility(recorded) === level ? recorded : TYPICAL_VISIBILITY[level];
  });
  return {
    latitude: 0,
    longitude: 0,
    utc_offset_seconds: 0,
    timezone: 'GMT',
    hourly_units: { time: 'unixtime', visibility: 'm', relative_humidity_2m: '%', wind_speed_10m: 'km/h' },
    hourly: {
      time: levels.map((_, h) => start + h * HOUR),
      visibility: vis,
      relative_humidity_2m: levels.map((l) => (l === null ? null : 50)),
      wind_speed_10m: levels.map((l) => (l === null ? null : 10)),
    },
  };
}

/** The multi-location forecast answer for `count` requested points, from a grid. */
export function forecastAnswer(grid, count) {
  return Array.from({ length: count }, (_, i) =>
    hourlyFor({ start: grid.start, levels: grid.levels[i], visibility: grid.visibility?.[i] }),
  );
}

export const jsonResponse = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const requestedPoints = (url) => new URL(url).searchParams.get('latitude').split(',').length;

/**
 * Stub upstream answers for the recorded trip. overrides: { geocode, route, forecast }
 * are functions (url, call) => response (or a thrown error) replacing the default.
 */
export function fixtureFetch(overrides = {}) {
  const calls = [];
  const places = { delhi: fixture.from, lucknow: fixture.to };
  const handlers = {
    geocode: (url) => {
      const name = new URL(url).searchParams.get('name').toLowerCase();
      const place = places[name];
      const [city, admin1] = place.name.split(', ');
      return jsonResponse({ results: [{ name: city, admin1, latitude: place.lat, longitude: place.lon }] });
    },
    route: () =>
      jsonResponse({
        code: 'Ok',
        routes: [{
          distance: fixture.route.distanceKm * 1000,
          duration: fixture.route.durationSec,
          geometry: { coordinates: fixture.route.geometry.map(([lat, lon]) => [lon, lat]) },
        }],
      }),
    forecast: (url) => jsonResponse(forecastAnswer(fixture.grid, requestedPoints(url))),
    ...overrides,
  };
  const fetchStub = async (url, init) => {
    const kind = url.includes('geocoding-api') ? 'geocode' : url.includes('project-osrm') ? 'route' : 'forecast';
    calls.push({ kind, url });
    return handlers[kind](url, { init, count: calls.filter((c) => c.kind === kind).length });
  };
  return { fetchStub, calls };
}

/** A fetch that never answers until its abort signal fires (a hung upstream). */
export const hangingFetch = async (_url, { signal }) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));

/** In-memory document client. failOn: 'get' | 'put' | 'both' rejects; hangOn hangs. */
export function memoryClient({ failOn = null, hangOn = null } = {}) {
  const items = new Map();
  const puts = [];
  const commands = {
    GetCommand: class { constructor(input) { this.kind = 'get'; this.input = input; } },
    PutCommand: class { constructor(input) { this.kind = 'put'; this.input = input; } },
  };
  const client = {
    async send(command) {
      if (failOn === command.kind || failOn === 'both') throw Object.assign(new Error('boom'), { name: 'ServiceUnavailable' });
      if (hangOn === command.kind || hangOn === 'both') return new Promise(() => {});
      if (command.kind === 'get') return { Item: items.get(command.input.Key.pk) };
      puts.push(command.input.Item.pk);
      items.set(command.input.Item.pk, command.input.Item);
      return {};
    },
  };
  return { client, commands, items, puts };
}

/** Every number in a JSON-like value is finite. */
export function allFinite(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(allFinite);
  if (value && typeof value === 'object') return Object.values(value).every(allFinite);
  return true;
}
