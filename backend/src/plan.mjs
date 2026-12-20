import { createHash } from 'node:crypto';
import { cached } from './cache.mjs';
import { UserError } from './errors.mjs';
import { planDepartures, round1, samplePolyline, stretchLengths } from './fog.mjs';
import { forecastGrid, geocode, route } from './sources.mjs';
import { istDateString, istMidnightTs, SECONDS_PER_DAY } from './time.mjs';
import { parsePlanQuery } from './validate.mjs';

const MAX_ROUTE_KM = 1500;
const MIN_ROUTE_KM = 1;
const TARGET_POINTS = 24;
const MIN_STEP_KM = 10;
const MAX_STEP_KM = 30;
const MAX_GEOMETRY_POINTS = 400;
const HALF_HOUR = 1800;
const REPLAY_NOW_HOUR = 18;
const TTL = Object.freeze({
  geocode: 30 * SECONDS_PER_DAY,
  route: 7 * SECONDS_PER_DAY,
  liveWeather: 30 * 60,
  replayWeather: 30 * SECONDS_PER_DAY,
});

const coordKey = (p) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
const round4 = (n) => Math.round(n * 1e4) / 1e4;

function pointsHash(points) {
  return createHash('sha1').update(points.map(coordKey).join(';')).digest('hex').slice(0, 16);
}

function thinGeometry(coords) {
  const every = Math.max(1, Math.ceil(coords.length / MAX_GEOMETRY_POINTS));
  const kept = coords.filter((_, i) => i % every === 0 || i === coords.length - 1);
  return kept.map((c) => [round4(c.lat), round4(c.lon)]);
}

function plannedDeparture(input, baseDate, nowTs, notes) {
  const planned = istMidnightTs(baseDate) + input.dayOffset * SECONDS_PER_DAY + input.leaveMinutes * 60;
  if (planned >= nowTs) return planned;
  notes.push('That departure time has already passed, so the plan starts from the next half hour.');
  return Math.ceil(nowTs / HALF_HOUR) * HALF_HOUR;
}

/**
 * Plan a trip: geocode, route, sample the road every ~20 km, fetch hourly fog
 * for each point, then score every departure in the user's flexible window.
 */
export async function planTrip(query, realNow = Math.floor(Date.now() / 1000)) {
  const input = parsePlanQuery(query, realNow);
  const isReplay = input.mode === 'replay';
  const baseDate = isReplay ? input.replayDate : istDateString(realNow);
  const nowTs = isReplay ? istMidnightTs(baseDate) + REPLAY_NOW_HOUR * 3600 : realNow;
  const notes = [];

  const [fromRes, toRes] = await Promise.all([
    cached(`geo#${input.from.toLowerCase()}`, TTL.geocode, () => geocode(input.from)),
    cached(`geo#${input.to.toLowerCase()}`, TTL.geocode, () => geocode(input.to)),
  ]);
  const from = fromRes.value;
  const to = toRes.value;

  const routeRes = await cached(
    `route#${coordKey(from)}>${coordKey(to)}`,
    TTL.route,
    () => route(from, to),
    (r) => r.source === 'osrm',
  );
  const road = routeRes.value;
  if (!(road.distanceKm > MIN_ROUTE_KM) || !(road.durationSec > 0)) {
    throw new UserError('From and To are the same place. Pick two different towns.');
  }
  if (road.distanceKm > MAX_ROUTE_KM) {
    throw new UserError(`That trip is ${Math.round(road.distanceKm)} km. FogWindow plans drives up to ${MAX_ROUTE_KM} km.`);
  }
  if (road.source !== 'osrm') {
    notes.push('The road router was unavailable, so this uses a straight-line estimate of your route.');
  }

  const stepKm = Math.min(MAX_STEP_KM, Math.max(MIN_STEP_KM, road.distanceKm / TARGET_POINTS));
  const { points, totalKm } = samplePolyline(road.coords, stepKm);
  const stretches = stretchLengths(points);
  const baseSpeedKmh = totalKm / (road.durationSec / 3600);

  const weatherKey = isReplay
    ? `wx#replay#${baseDate}#${pointsHash(points)}`
    : `wx#live#${Math.floor(realNow / HALF_HOUR)}#${pointsHash(points)}`;
  const weatherRes = await cached(
    weatherKey,
    isReplay ? TTL.replayWeather : TTL.liveWeather,
    () => forecastGrid(points, { mode: input.mode, replayDate: input.replayDate }),
  );
  const grid = weatherRes.value;

  const plannedTs = plannedDeparture(input, baseDate, nowTs, notes);
  const plan = planDepartures({
    grid,
    stretches,
    baseSpeedKmh,
    plannedTs,
    flexHours: input.flexHours,
    nowTs,
  });
  if (plan.planned.unknownKm > 0) {
    notes.push('Part of your planned drive is beyond the 3-day forecast, so it shows as unknown.');
  }

  return {
    mode: input.mode,
    replayDate: input.replayDate,
    now: nowTs,
    from,
    to,
    route: {
      source: road.source,
      distanceKm: round1(road.distanceKm),
      baseDurationMin: Math.round(road.durationSec / 60),
      geometry: thinGeometry(road.coords),
    },
    points: points.map((p) => ({ lat: round4(p.lat), lon: round4(p.lon), km: round1(p.km) })),
    grid,
    planned: plan.planned,
    best: plan.best,
    candidates: plan.candidates,
    flexHours: input.flexHours,
    notes,
    cache: { route: routeRes.cache, weather: weatherRes.cache },
  };
}
