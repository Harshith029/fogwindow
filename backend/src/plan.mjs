import { createHash } from 'node:crypto';
import { UNLIMITED } from './budget.mjs';
import { cached as defaultCached } from './cache.mjs';
import { UserError } from './errors.mjs';
import { normalizeKm, planDepartures, round1, samplePolyline, stretchLengths } from './fog.mjs';
import { moreMargin } from './margin.mjs';
import { stabilityFor } from './scenarios.mjs';
import { forecastGrid, geocode, route } from './sources.mjs';
import { etaMinute, istClockOn, istDateString, istMidnightTs, SECONDS_PER_DAY } from './time.mjs';
import { parsePlanQuery } from './validate.mjs';
import { departureWindow, resolveDeadline } from './window.mjs';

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
const FORECAST_SOURCE = Object.freeze({
  live: 'open-meteo-forecast',
  replay: 'open-meteo-historical-forecast',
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

/**
 * Checkpoints every ~20 km, with km rescaled to the router's road distance so the
 * last checkpoint is at route.distanceKm and clear-road time equals its duration.
 */
export function roadCheckpoints(road) {
  const stepKm = Math.min(MAX_STEP_KM, Math.max(MIN_STEP_KM, road.distanceKm / TARGET_POINTS));
  const points = normalizeKm(samplePolyline(road.coords, stepKm).points, road.distanceKm);
  return {
    points,
    stretches: stretchLengths(points),
    baseSpeedKmh: road.distanceKm / (road.durationSec / 3600),
  };
}

function checkRoad(road) {
  if (!(road.distanceKm > MIN_ROUTE_KM) || !(road.durationSec > 0)) {
    throw new UserError('From and To are the same place. Pick two different towns.');
  }
  if (road.distanceKm > MAX_ROUTE_KM) {
    throw new UserError(`That trip is ${Math.round(road.distanceKm)} km. FogWindow plans drives up to ${MAX_ROUTE_KM} km.`);
  }
}

function planNotes({ requestedTs, plan, deadline }) {
  const notes = [];
  const clock = (ts) => istClockOn(ts, requestedTs);
  if (plan.planned.depart !== requestedTs) {
    notes.push(`That departure time has already passed, so the plan starts from ${clock(plan.planned.depart)}.`);
  }
  if (!plan.planned.complete) {
    notes.push('Part of your planned drive is beyond the forecast, so it shows as unknown.');
  }
  if (plan.candidates.length === 0) {
    notes.push('No departure in your window is fully covered by the forecast yet, so there is no recommendation.');
  } else if (deadline && plan.earliestArrival) {
    notes.push(
      `No departure in your window arrives by ${clock(deadline.latestArrival)}. ` +
        `The earliest arrival is ${clock(etaMinute(plan.earliestArrival.arrive))}, leaving ${clock(plan.earliestArrival.depart)}.`,
    );
  }
  return notes;
}

/** Fog plan for already-fetched inputs. Pure: no network, no clock. */
export function scorePlan({ grid, road, points, stretches, baseSpeedKmh, requestedTs, flexHours, nowTs, deadline }) {
  const latestArrival = deadline?.latestArrival ?? null;
  const plan = planDepartures({ grid, stretches, baseSpeedKmh, plannedTs: requestedTs, flexHours, nowTs, latestArrival });
  // The planned start is listed too: it can be incomplete, and then it isn't a candidate.
  const stability = stabilityFor([plan.planned.depart, ...plan.candidates.map((c) => c.depart)], {
    grid,
    stretches,
    baseSpeedKmh,
    pointKm: points.map((p) => p.km),
    latestArrival,
    trips: new Map(plan.candidates.map((c) => [c.depart, c])),
  });
  const margin = deadline
    ? moreMargin({ candidates: plan.candidates, stability, recommended: plan.withinDeadline, plannedDepart: plan.planned.depart })
    : null;
  const recommendations = {
    original: plan.planned.depart,
    lowestExposure: plan.best?.depart ?? null,
    withinDeadline: plan.withinDeadline?.depart ?? null,
    earliestArrival: plan.earliestArrival?.depart ?? null,
    moreMargin: margin?.depart ?? null,
  };
  return {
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
    incomplete: plan.incomplete,
    notes: planNotes({ requestedTs, plan, deadline }),
    recommendations,
    margin,
    stability,
  };
}

/**
 * Plan a trip: geocode, route, sample the road every ~20 km, fetch hourly fog
 * for each point, then score every departure in the user's flexible window.
 * deps: { budget } caps upstream waits (see budget.mjs); { cached } swaps the cache.
 */
export async function planTrip(query, realNow = Math.floor(Date.now() / 1000), deps = {}) {
  const { budget = UNLIMITED, cached = defaultCached } = deps;
  const input = parsePlanQuery(query, realNow);
  const isReplay = input.mode === 'replay';
  const baseDate = isReplay ? input.replayDate : istDateString(realNow);
  const nowTs = isReplay ? istMidnightTs(baseDate) + REPLAY_NOW_HOUR * 3600 : realNow;
  const requestedTs = istMidnightTs(baseDate) + input.dayOffset * SECONDS_PER_DAY + input.leaveMinutes * 60;
  // Both checks need no network, so a past window fails fast.
  const window = departureWindow({ requestedTs, flexHours: input.flexHours, nowTs });
  const deadline = resolveDeadline({
    requestedTs,
    leaveMinutes: input.leaveMinutes,
    arriveByMinutes: input.arriveByMinutes,
    bufferMin: input.bufferMin,
  });

  const [fromRes, toRes] = await Promise.all([
    cached(`geo#${input.from.toLowerCase()}`, TTL.geocode, () => geocode(input.from, { budget })),
    cached(`geo#${input.to.toLowerCase()}`, TTL.geocode, () => geocode(input.to, { budget })),
  ]);
  const from = fromRes.value;
  const to = toRes.value;

  const routeRes = await cached(`route#${coordKey(from)}>${coordKey(to)}`, TTL.route, () => route(from, to, { budget }), {
    shouldStore: (r) => r.source === 'osrm',
  });
  const road = routeRes.value;
  checkRoad(road);
  const { points, stretches, baseSpeedKmh } = roadCheckpoints(road);

  const weatherKey = isReplay
    ? `wx#replay#${baseDate}#${pointsHash(points)}`
    : `wx#live#${Math.floor(realNow / HALF_HOUR)}#${pointsHash(points)}`;
  const weatherRes = await cached(weatherKey, isReplay ? TTL.replayWeather : TTL.liveWeather, () =>
    forecastGrid(points, { mode: input.mode, replayDate: input.replayDate, nowTs: realNow, budget }),
  );
  // fetchedAt travels inside cached items; items cached before it existed have none.
  const { fetchedAt = null, ...grid } = weatherRes.value;

  const scored = scorePlan({ grid, road, points, stretches, baseSpeedKmh, requestedTs, flexHours: input.flexHours, nowTs, deadline });
  return {
    mode: input.mode,
    replayDate: input.replayDate,
    now: nowTs,
    from,
    to,
    ...scored,
    flexHours: input.flexHours,
    cache: { route: routeRes.cache, weather: weatherRes.cache },
    requestedDepart: requestedTs,
    window,
    deadline,
    forecast: { fetchedAt, source: FORECAST_SOURCE[input.mode], cached: weatherRes.cache === 'hit' },
  };
}
