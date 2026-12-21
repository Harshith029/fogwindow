/**
 * Plan model for the web app. Fills in the fields an older API leaves out (always preferring the
 * API's own numbers), picks the recommended departures and writes every comparison from the numbers.
 * Pure functions with no DOM access, so it can be checked in Node.
 */
import {
  IST_OFFSET_SECONDS, etaMinute, fmtClock, fmtDate, fmtDay, fmtDuration, fmtEtaOn, fmtEtaRange, fmtKm, fmtTime, istDate,
} from './dom.js?v=10';

export const SHALLOW = 1;
export const MODERATE = 2;
export const DENSE = 3;
const MINUTE = 60;
const DAY = 86400;
const TIE_RATIO = 0.05;
const TIE_MIN = 1;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const BUFFERS = Object.freeze([0, 15, 30, 60]);
export const MAX_FLEX_HOURS = 12;

/** What-if checks the API runs; these plain words are used whatever label it sends. */
const SCENARIO_WORDS = Object.freeze({
  baseline: 'As forecast',
  fogLater30: 'If fog lingers 30 min longer',
  fogLater60: 'If fog lingers an hour longer',
  slower10: 'If you drive 10% slower',
  slower20: 'If you drive 20% slower',
  break20: 'If you stop for a 20 min break',
  delay30: 'If you leave 30 min late',
});

const isLevel = (v) => Number.isInteger(v) && v >= 0 && v <= 4;
const num = (value, fallback) => (Number.isFinite(value) ? value : fallback);
/** Whole km as shown on screen, so every comparison agrees with the numbers beside it. */
const shown = (km) => Math.round(km);

/** Length of road each checkpoint stands for: half-way to its neighbours. */
export function checkpointLengths(points) {
  return points.map((p, i) => {
    const start = i === 0 ? p.km : (points[i - 1].km + p.km) / 2;
    const end = i === points.length - 1 ? p.km : (p.km + points[i + 1].km) / 2;
    return Math.max(0, end - start);
  });
}

export const stretchStartKm = (points, i) => (i === 0 ? 0 : (points[i - 1].km + points[i].km) / 2);
export const stretchEndKm = (points, i) => (i === points.length - 1 ? points[i].km : (points[i].km + points[i + 1].km) / 2);

function levelTotals(levels, lengths) {
  const km = [0, 0, 0, 0, 0];
  let unknown = 0;
  lengths.forEach((len, i) => {
    const level = levels?.[i];
    if (isLevel(level)) km[level] += len;
    else unknown += len;
  });
  return { clearKm: km[0], shallowKm: km[1], moderateKm: km[2], denseOnlyKm: km[3], veryDenseKm: km[4], unknownKm: unknown };
}

function visibilityAt(grid, i, ts) {
  const row = grid?.visibility?.[i];
  const idx = Math.floor((ts - grid?.start) / (grid?.step || 3600));
  return row && idx >= 0 && idx < row.length && Number.isFinite(row[idx]) ? row[idx] : null;
}

/** Runs of equal fog level along a drive, rebuilt from the per-checkpoint levels and times. */
export function computeStretches(trip, ctx) {
  const { points, grid, totalKm, baseDurationMin } = ctx;
  const n = points.length;
  if (!n || !Array.isArray(trip.levels) || !Array.isArray(trip.offsets)) return [];
  const minPerKm = totalKm > 0 ? baseDurationMin / totalKm : 0;
  const enterAt = (i) => trip.depart + num(trip.offsets[i], 0) * MINUTE;
  const exitAt = (i) => (i === n - 1 ? trip.arrive : enterAt(i + 1));
  const level = (i) => (isLevel(trip.levels[i]) ? trip.levels[i] : null);
  const stretches = [];
  let start = 0;
  for (let i = 1; i <= n; i += 1) {
    if (i < n && level(i) === level(start)) continue;
    const fromKm = stretchStartKm(points, start);
    const toKm = stretchEndKm(points, i - 1);
    const vis = [];
    for (let k = start; k < i; k += 1) {
      const v = visibilityAt(grid, k, enterAt(k));
      if (v !== null) vis.push(v);
    }
    const minutes = (exitAt(i - 1) - enterAt(start)) / MINUTE;
    stretches.push({
      fromKm,
      toKm,
      level: level(start),
      enter: enterAt(start),
      exit: exitAt(i - 1),
      minVisibilityM: vis.length ? Math.min(...vis) : null,
      delayMin: Math.max(0, Math.round(minutes - (toKm - fromKm) * minPerKm)),
    });
    start = i;
  }
  return stretches;
}

function deriveTrip(trip, ctx) {
  const t = levelTotals(trip.levels, ctx.lengths);
  const shallowKm = num(trip.shallowKm, t.shallowKm);
  const moderateKm = num(trip.moderateKm, t.moderateKm);
  const denseOnlyKm = num(trip.denseOnlyKm, t.denseOnlyKm);
  const veryDenseKm = num(trip.veryDenseKm, t.veryDenseKm);
  const denseKm = num(trip.denseKm, denseOnlyKm + veryDenseKm);
  const fogKm = num(trip.fogKm, moderateKm + denseKm);
  const unknownKm = num(trip.unknownKm, t.unknownKm);
  const hasGap = unknownKm > 0.05 || !Array.isArray(trip.levels) || trip.levels.some((l) => !isLevel(l));
  // From the whole minutes shown, so "5:00 am to 1:34 pm" always reads as 8 h 34 min.
  const durationMin = (etaMinute(trip.arrive) - etaMinute(trip.depart)) / MINUTE;
  const derived = {
    ...trip,
    clearKm: num(trip.clearKm, t.clearKm),
    shallowKm,
    moderateKm,
    denseOnlyKm,
    veryDenseKm,
    denseKm,
    fogKm,
    allFogKm: num(trip.allFogKm, shallowKm + fogKm),
    unknownKm,
    // Unknown stays unknown: a gap in the levels outweighs any flag that says otherwise.
    complete: (typeof trip.complete === 'boolean' ? trip.complete : true) && !hasGap,
    coverage: num(trip.coverage, ctx.totalKm > 0 ? Math.min(1, Math.max(0, 1 - unknownKm / ctx.totalKm)) : 0),
    durationMin,
    fogDelayMin: num(trip.fogDelayMin, Math.max(0, Math.round(durationMin - ctx.baseDurationMin))),
    stretches: Array.isArray(trip.stretches) ? trip.stretches : computeStretches(trip, ctx),
  };
  if (ctx.deadline && derived.complete) {
    // Whole minutes left, as the API counts them: "arrive 2:46 pm" and "14 min spare" agree.
    const slack = Math.floor((ctx.deadline.latestArrival - trip.arrive) / MINUTE);
    derived.slackMin = num(trip.slackMin, slack);
    derived.meetsDeadline = typeof trip.meetsDeadline === 'boolean' ? trip.meetsDeadline : derived.slackMin >= 0;
  } else if (ctx.deadline) {
    // A drive with a forecast gap has no trustworthy arrival, so it gets no deadline status at all.
    derived.slackMin = null;
    derived.meetsDeadline = null;
  }
  return derived;
}

const istMidnight = (ts) => Math.floor((ts + IST_OFFSET_SECONDS) / DAY) * DAY - IST_OFFSET_SECONDS;

/** The first `arriveBy` (HH:MM IST) after the planned start, less the buffer. */
export function clientDeadline(arriveBy, bufferMin, plannedTs) {
  const match = TIME_PATTERN.exec(String(arriveBy ?? ''));
  if (!match || !Number.isFinite(plannedTs)) return null;
  const buffer = BUFFERS.includes(Number(bufferMin)) ? Number(bufferMin) : 0;
  let arriveByTs = istMidnight(plannedTs) + (Number(match[1]) * 60 + Number(match[2])) * MINUTE;
  if (arriveByTs <= plannedTs) arriveByTs += DAY;
  return { arriveBy: match[0], bufferMin: buffer, arriveByTs, latestArrival: arriveByTs - buffer * MINUTE };
}

function apiDeadline(deadline) {
  if (!deadline || !Number.isFinite(deadline.latestArrival)) return null;
  const bufferMin = num(Number(deadline.bufferMin), 0);
  return { ...deadline, bufferMin, arriveByTs: deadline.latestArrival + bufferMin * MINUTE };
}

/** Least exposure; among near-ties, the one closest to the planned start (as the API does). */
function leastFog(trips, plannedTs) {
  if (!trips.length) return null;
  const min = Math.min(...trips.map((t) => t.exposure));
  const tolerance = Math.max(TIE_MIN, min * TIE_RATIO);
  return trips
    .filter((t) => t.exposure <= min + tolerance)
    .reduce((a, b) => (Math.abs(b.depart - plannedTs) < Math.abs(a.depart - plannedTs) ? b : a));
}

function recommendationsFor(api, { planned, best, usable, deadline }) {
  const onTime = deadline ? usable.filter((t) => t.meetsDeadline) : [];
  const within = deadline ? leastFog(onTime, planned.depart) : null;
  const earliest = deadline && !within && usable.length ? usable.reduce((a, b) => (b.arrive < a.arrive ? b : a)) : null;
  const computed = {
    original: planned.depart,
    lowestExposure: (best ?? leastFog(usable, planned.depart))?.depart ?? null,
    withinDeadline: within?.depart ?? null,
    earliestArrival: earliest?.depart ?? null,
    // Needs the API's what-ifs for every start, so an older API simply has no such option.
    moreMargin: null,
  };
  if (!api || typeof api !== 'object') return computed;
  const pick = (key) => (Object.hasOwn(api, key) && (api[key] === null || Number.isFinite(api[key])) ? api[key] : computed[key]);
  return Object.fromEntries(Object.keys(computed).map((key) => [key, pick(key)]));
}

/**
 * The API response plus every derived field the views use. Never mutates `data`.
 * @param {object} data The API's `data`.
 * @param {{ arriveBy?: string, buffer?: string|number }} request What the user asked for.
 */
export function normalizePlan(data, request = {}) {
  const points = Array.isArray(data.points) ? data.points : [];
  const totalKm = points.length ? points[points.length - 1].km : 0;
  // A new API reports its own deadline (null when none was asked for); an old one ignores arriveBy.
  const deadline = Object.hasOwn(data, 'deadline')
    ? apiDeadline(data.deadline)
    : clientDeadline(request.arriveBy, request.buffer, data.planned?.depart);
  const ctx = {
    points, grid: data.grid, lengths: checkpointLengths(points), totalKm,
    baseDurationMin: num(data.route?.baseDurationMin, 0), deadline,
  };
  const candidates = (data.candidates ?? []).map((c) => deriveTrip(c, ctx));
  const byDepart = new Map(candidates.map((c) => [c.depart, c]));
  // Reuse the candidate objects, so a selection can be compared by identity or by start time.
  const planned = byDepart.get(data.planned.depart) ?? deriveTrip(data.planned, ctx);
  const best = data.best ? byDepart.get(data.best.depart) ?? deriveTrip(data.best, ctx) : null;
  const usable = candidates.filter((c) => c.complete);
  const plan = {
    ...data,
    planned,
    best,
    candidates,
    usable,
    deadline,
    recommendations: recommendationsFor(data.recommendations, { planned, best, usable, deadline }),
    stability: data.stability && typeof data.stability === 'object' ? data.stability : null,
    margin: data.margin && typeof data.margin === 'object' ? data.margin : null,
    forecast: data.forecast && typeof data.forecast === 'object' ? data.forecast : null,
    totalKm,
  };
  // The drive the page leads with: your own start when nothing beats it by a whole km of fog,
  // else the recommendation, or the earliest arrival when no start is on time.
  const pick = recommendedTrip(plan);
  const keepsPlan = Boolean(pick) && planned.complete && pick.depart !== planned.depart
    && isNegligible(planned, pick) && planOnTime(planned, deadline);
  const recommended = keepsPlan ? planned : pick ?? tripAt(plan, plan.recommendations.earliestArrival);
  return { ...plan, keepsPlan, recommended };
}

/** The candidate (or the planned trip) that starts at `ts`. */
export function tripAt(plan, ts) {
  if (ts == null) return null;
  return plan.candidates.find((c) => c.depart === ts) ?? (plan.planned.depart === ts ? plan.planned : null);
}

/** With a deadline, the least foggy on-time start (null if none is on time); otherwise the least foggy. */
export function recommendedTrip(plan) {
  const r = plan.recommendations;
  return tripAt(plan, plan.deadline ? r.withinDeadline : r.lowestExposure);
}

// ---------- words, always derived from the numbers ----------

/**
 * Change between two distances as shown on screen.
 * @returns {{ kind: 'down'|'up'|'same'|'unknown', km: number, text: string }}
 */
export function kmChange(before, after) {
  if (!Number.isFinite(before) || !Number.isFinite(after)) return { kind: 'unknown', km: 0, text: 'incomplete forecast' };
  const diff = shown(after) - shown(before);
  if (diff === 0) return { kind: 'same', km: 0, text: 'unchanged' };
  return diff < 0 ? { kind: 'down', km: -diff, text: `down ${-diff} km` } : { kind: 'up', km: diff, text: `up ${diff} km` };
}

/** Percentage less, from the shown values; null when the baseline is zero. */
export function percentLess(before, after) {
  const b = shown(before);
  return b > 0 ? Math.round(((b - shown(after)) / b) * 100) : null;
}

const describeChange = (name, before, after) => {
  if (shown(before) === 0 && shown(after) === 0) return `${name}: none forecast at either time`;
  const change = kmChange(before, after);
  if (change.kind === 'same') return `${name}: unchanged at ${fmtKm(after)}`;
  return `${name}: ${change.text}, from ${fmtKm(before)} to ${fmtKm(after)}`;
};

/** "on time, 15 min spare" / "late by 27 min"; null without a deadline. */
export function deadlineStatus(trip, deadline) {
  if (!deadline || !Number.isFinite(trip.slackMin)) return null;
  const b = deadline.bufferMin;
  if (trip.slackMin > 0) return `on time, ${fmtDuration(trip.slackMin)} spare${b ? ` plus your ${b} min buffer` : ''}`;
  if (trip.slackMin === 0) return b ? `on time, keeping your ${b} min buffer` : 'on time, no minutes spare';
  return `late by ${fmtDuration(-trip.slackMin)}${b ? `, counting your ${b} min buffer` : ''}`;
}

/** Merged runs of dense or very dense fog. */
export function denseRuns(trip) {
  const runs = [];
  for (const s of trip.stretches ?? []) {
    if (!(s.level >= DENSE)) continue;
    const last = runs[runs.length - 1];
    if (last && Math.abs(last.toKm - s.fromKm) < 0.01) Object.assign(last, { toKm: s.toKm, exit: s.exit });
    else runs.push({ fromKm: s.fromKm, toKm: s.toKm, enter: s.enter, exit: s.exit });
  }
  return runs;
}

export function longestDense(trip) {
  return denseRuns(trip).reduce((a, b) => (!a || b.toKm - b.fromKm > a.toKm - a.fromKm ? b : a), null);
}

const kmRange = (a, b) => `km ${Math.round(a)}–${Math.round(b)}`;

/** A drive that arrives on another date than it leaves gets its days written out. */
export const crossesMidnight = (trip) => istDate(trip.depart) !== istDate(etaMinute(trip.arrive));

/** When a drive arrives, as shown. With part of its forecast missing that would be a guess, so none is given. */
export const arrivalText = (trip, refTs = etaMinute(trip.arrive)) => (trip.complete ? `arrive ${fmtEtaOn(trip.arrive, refTs)}` : 'arrival unknown');

/** Minutes `pick` arrives after `p` (negative: before it), from the arrival times as shown. */
export const arrivalShift = (p, pick) => (etaMinute(pick.arrive) - etaMinute(p.arrive)) / MINUTE;

/** "1 h 12 min later than planned", or that nothing changes. */
export function shiftText(minutes) {
  if (minutes === 0) return 'at the same time as planned';
  return `${fmtDuration(minutes)} ${minutes > 0 ? 'later' : 'earlier'} than planned`;
}

/**
 * The first kind of fog, worst first, that `pick` has less of than `p` by a whole km.
 * @returns {{ key: string, km: number, what: string }|null}
 */
export function fogSaving(p, pick) {
  if (!p.complete || !pick.complete) return null;
  const none = (key) => shown(p[key]) === 0 && shown(pick[key]) === 0;
  const kinds = [
    ['denseKm', 'dense fog'],
    ['fogKm', none('denseKm') ? 'moderate fog' : 'moderate or worse fog'],
    ['allFogKm', none('fogKm') ? 'shallow fog' : 'fog of any kind'],
  ];
  for (const [key, what] of kinds) {
    const change = kmChange(p[key], pick[key]);
    if (change.kind === 'down') return { key, km: change.km, what };
  }
  return null;
}

/** Moving the start or the arrival by this much is a real cost, so the page says so. */
const BIG_SHIFT_MIN = 60;

/**
 * What another start is worth when the planned one has no dense fog to avoid: less of the lighter
 * fog, against the hours it moves. Null when that isn't the situation.
 * @returns {{ lead: string, trade: string, keep: string|null }|null}
 */
export function practicalTrade(p, pick) {
  if (!p.complete || shown(p.denseKm) > 0 || pick.depart === p.depart) return null;
  const saving = fogSaving(p, pick);
  if (!saving) return null;
  const wait = (pick.depart - p.depart) / MINUTE;
  const shift = arrivalShift(p, pick);
  const arrive = shift === 0
    ? 'and you would arrive at the same time'
    : `${shift > 0 ? 'but' : 'and'} you would arrive ${fmtDuration(shift)} ${shift > 0 ? 'later' : 'earlier'}`;
  return {
    lead: 'Your original departure already avoids dense fog.',
    trade: `Leaving ${fmtDuration(wait)} ${wait > 0 ? 'later' : 'earlier'} reduces ${saving.what} by ${saving.km} km, ${arrive}.`,
    keep: Math.max(Math.abs(wait), Math.abs(shift)) >= BIG_SHIFT_MIN
      ? 'Keeping your original departure may be more practical if your schedule matters.'
      : null,
  };
}

const NIGHT_FROM_HOUR = 22;
const NIGHT_UNTIL_HOUR = 4;

/** Night starts are compared on fog alone, and one on the day before needs its date said aloud. */
export function nightNote(plan, trip) {
  if (trip.depart === plan.planned.depart) return null;
  const hour = Number(fmtClock(trip.depart).slice(0, 2));
  const parts = [];
  if (istDate(trip.depart) < istDate(plan.planned.depart)) {
    parts.push(`This start is on ${fmtDay(trip.depart)}, the day before you planned to leave.`);
  }
  if (hour >= NIGHT_FROM_HOUR || hour < NIGHT_UNTIL_HOUR) {
    parts.push('Only fog is compared here, not how dark or tiring a night drive is.');
  }
  return parts.length ? parts.join(' ') : null;
}

/** One line on the fog still left on a drive, or null when none is forecast and coverage is full. */
export function remainingFog(trip) {
  const parts = [];
  const longest = longestDense(trip);
  if (shown(trip.denseKm) > 0) {
    parts.push(`${fmtKm(trip.denseKm)} of dense fog${longest ? `, the longest run ${kmRange(longest.fromKm, longest.toKm)} at about ${fmtEtaRange(longest.enter, longest.exit, { dated: crossesMidnight(trip) })}` : ''}`);
  }
  if (shown(trip.moderateKm) > 0) parts.push(`${fmtKm(trip.moderateKm)} of moderate fog`);
  if (shown(trip.shallowKm) > 0) parts.push(`shallow fog may remain on ${fmtKm(trip.shallowKm)}`);
  if (!trip.complete) parts.push(`no forecast for ${fmtKm(trip.unknownKm)}`);
  if (!parts.length) return null;
  return `Still forecast on this drive: ${parts.join('; ')}.`;
}

/** Why a trip's totals are missing, or null when its forecast is complete. */
export function gapMessage(trip) {
  if (trip.complete) return null;
  const first = (trip.stretches ?? []).find((s) => s.level == null);
  const where = first ? ` from km ${Math.round(first.fromKm)}, from about ${fmtEtaOn(first.enter, trip.depart)}` : '';
  return `No forecast for ${fmtKm(trip.unknownKm)} of this drive${where}, so its fog totals and savings are left out.`;
}

/** True when moving the start changes no fog total by a whole km. */
export function isNegligible(a, b) {
  return ['denseKm', 'fogKm', 'allFogKm'].every((key) => kmChange(a[key], b[key]).kind === 'same');
}

const denseVs = (p, pick, at) => {
  const [before, after] = [shown(p.denseKm), shown(pick.denseKm)];
  if (before === 0 && after === 0) return 'no dense fog forecast at either time';
  if (after === 0) return `no dense fog forecast, against ${fmtKm(p.denseKm)} at ${at(p.depart)}`;
  if (after < before) return `about ${percentLess(p.denseKm, pick.denseKm)}% less dense fog than ${at(p.depart)} (${fmtKm(pick.denseKm)} vs ${fmtKm(p.denseKm)})`;
  // Only claim less fog overall when the any-fog total really fell by a whole km.
  const overall = kmChange(p.allFogKm, pick.allFogKm).kind === 'down' ? ', but less fog overall' : '';
  if (after === before) return `the same ${fmtKm(pick.denseKm)} of dense fog as ${at(p.depart)}${overall}`;
  return `${fmtKm(pick.denseKm)} of dense fog, ${after - before} km more than ${at(p.depart)}${overall}`;
};

/** "by 3:00 pm", or "by 3:00 pm with your 30 min buffer": the time the on-time test really uses. */
export function byDeadline(deadline, at) {
  return `by ${at(deadline.arriveByTs)}${deadline.bufferMin ? ` with your ${deadline.bufferMin} min buffer` : ''}`;
}

/** Why a late drive misses: after the deadline itself, or only inside the buffer before it. */
const missedWhen = (trip, deadline) => (deadline.bufferMin && trip.arrive <= deadline.arriveByTs
  ? `inside your ${deadline.bufferMin} min buffer`
  : 'after your deadline');

/** A plan that would arrive late can't be "good enough", however little the fog changes. */
export const planOnTime = (p, deadline) => !deadline || p.meetsDeadline !== false;

export const spareClause = (trip, deadline) => {
  if (!deadline) return '';
  const b = deadline.bufferMin;
  if (trip.slackMin > 0) return `, with ${fmtDuration(trip.slackMin)} to spare${b ? ` plus your ${b} min buffer` : ''}`;
  return b ? `, keeping your ${b} min buffer` : ', just in time';
};

/** "no dense fog" or "132 km dense". */
const denseText = (trip) => (shown(trip.denseKm) === 0 ? 'no dense fog' : `${fmtKm(trip.denseKm)} dense`);

/** "Lucknow" from "Lucknow, Uttar Pradesh". */
export const placeName = (place) => String(place?.name ?? '').split(',')[0].trim() || 'your destination';

function factsFor(p, pick, plan, at) {
  const facts = [
    describeChange('Dense fog', p.denseKm, pick.denseKm),
    describeChange('Moderate or worse', p.fogKm, pick.fogKm),
  ];
  if (shown(p.shallowKm) > 0 || shown(pick.shallowKm) > 0) facts.push(describeChange('Any fog, shallow included', p.allFogKm, pick.allFogKm));
  const wait = (pick.depart - p.depart) / MINUTE;
  if (wait !== 0) facts.push(`You set off ${fmtDuration(wait)} ${wait > 0 ? 'later' : 'earlier'} than planned.`);
  const drive = Math.round(p.durationMin - pick.durationMin);
  if (drive !== 0) {
    facts.push(`${fmtDuration(pick.durationMin)} on the road instead of ${fmtDuration(p.durationMin)}: ${fmtDuration(drive)} ${drive > 0 ? 'less' : 'more'} driving, as fog slows traffic.`);
  }
  const arrival = arrivalShift(p, pick);
  facts.push(arrival === 0
    ? `You arrive at the same time as your plan, ${at(pick.arrive)}.`
    : `You arrive at ${at(pick.arrive)}, ${fmtDuration(arrival)} ${arrival > 0 ? 'later' : 'earlier'} than your plan (${at(p.arrive)}).`);
  const status = deadlineStatus(pick, plan.deadline);
  if (status) facts.push(`Deadline ${at(plan.deadline.arriveByTs)}: ${status}.`);
  const night = nightNote(plan, pick);
  if (night) facts.push(night);
  return facts.map((f) => (/[.]$/.test(f) ? f : `${f}.`));
}

/** Why the second suggestion exists and what it costs, with the rule that picked it. */
function marginFact(plan, at) {
  const option = marginOption(plan);
  if (!option) return null;
  const need = plan.margin?.rule?.minOnTime;
  const rule = Number.isFinite(need) ? ` FogWindow suggests a start like this when at least ${need} of ${option.tested} do; that is a rule of thumb, not a safety limit.` : '';
  return `Leaving at ${at(option.trip.depart)} gives ${fmtDuration(option.trip.slackMin)} to spare and arrives on time in ${option.onTime} of ${option.tested} tested scenarios${option.cost ? `, but ${option.cost}` : ''}.${rule}`;
}

function everyOptionDense(plan) {
  const least = plan.usable.reduce((a, b) => (!a || b.denseKm < a.denseKm ? b : a), null);
  return least && shown(least.denseKm) > 0 ? least : null;
}

/**
 * "Why this departure?", built only from the numbers.
 * @returns {{ lead: string, facts: string[], remaining: string|null }}
 */
export function explainChoice(plan) {
  const p = plan.planned;
  const dest = placeName(plan.to);
  const at = (ts) => fmtEtaOn(ts, p.depart);
  const { deadline, recommendations: r } = plan;
  if (!plan.usable.length) {
    return { lead: 'There is not enough forecast to compare start times for this drive yet.', facts: [], remaining: gapMessage(p) };
  }
  const least = tripAt(plan, r.lowestExposure);
  const pick = recommendedTrip(plan);
  const facts = [];
  const allDense = everyOptionDense(plan);
  if (allDense) facts.push(`Every start time in your window meets some dense fog; the least is ${fmtKm(allDense.denseKm)}, leaving at ${at(allDense.depart)}.`);
  const roomier = marginFact(plan, at);
  if (roomier) facts.push(roomier);

  if (deadline && !pick) {
    const early = tripAt(plan, r.earliestArrival);
    const lead = early
      ? `No start time in your window reaches ${dest} ${byDeadline(deadline, at)}. The earliest arrival is ${at(early.arrive)}, leaving at ${at(early.depart)}, which is ${deadlineStatus(early, deadline)}.`
      : `No start time in your window reaches ${dest} ${byDeadline(deadline, at)}.`;
    if (least && least.depart !== early?.depart) {
      facts.push(`Leaving at ${at(least.depart)} meets the least fog (${denseText(least)}) and arrives at ${at(least.arrive)}.`);
    }
    return { lead, facts, remaining: early ? remainingFog(early) : null };
  }
  if (!p.complete) {
    return {
      lead: `Your planned ${at(p.depart)} start runs past the end of the forecast, so it can't be compared. Of the start times with a full forecast, leaving at ${at(pick.depart)} has the least fog (${denseText(pick)}), arriving at ${at(pick.arrive)}${spareClause(pick, deadline)}.`,
      facts,
      remaining: remainingFog(pick),
    };
  }
  const leastFog = (trip) => (shown(trip.denseKm) === 0 ? 'avoids dense fog entirely' : `meets the least fog (${denseText(trip)})`);
  // A late plan that is itself the least-fog start is described once, in the "late" sentence below.
  const leastIsLatePlan = least && least.depart === p.depart && !planOnTime(p, deadline);
  const missed = deadline && least && least.depart !== pick.depart && !least.meetsDeadline && !leastIsLatePlan
    ? `Leaving at ${at(least.depart)} ${leastFog(least)} but arrives at ${at(least.arrive)}, ${missedWhen(least, deadline)}.`
    : null;
  if (pick.depart === p.depart) {
    const scope = deadline ? `start that reaches ${dest} ${byDeadline(deadline, at)}` : 'start in your window';
    return { lead: `Your ${at(p.depart)} start is already the least foggy ${scope}.${missed ? ` ${missed}` : ''}`, facts, remaining: remainingFog(p) };
  }
  if (plan.keepsPlan) {
    return {
      lead: `Leaving at ${at(pick.depart)} instead of ${at(p.depart)} changes the fog on your route by less than 1 km, so your original time stands. Leave when it suits you.`,
      facts,
      remaining: remainingFog(p),
    };
  }
  const trade = planOnTime(p, deadline) ? practicalTrade(p, pick) : null;
  if (trade) {
    return {
      lead: `${trade.lead} ${trade.trade}${trade.keep ? ` ${trade.keep}` : ''}`,
      facts: [...facts, ...factsFor(p, pick, plan, at)],
      remaining: remainingFog(pick),
    };
  }
  // When your own start would be late, that is the reason to move, so say it.
  const late = planOnTime(p, deadline)
    ? ''
    : ` Your ${at(p.depart)} start ${leastIsLatePlan ? `${leastFog(p)} but arrives` : 'arrives'} at ${at(p.arrive)}, ${deadlineStatus(p, deadline)}.`;
  const lead = `Leave at ${at(pick.depart)} to reach ${dest} by ${at(pick.arrive)}: ${denseVs(p, pick, at)}${spareClause(pick, deadline)}.${late}${missed ? ` ${missed}` : ''}`;
  return { lead, facts: [...facts, ...factsFor(p, pick, plan, at)], remaining: remainingFog(pick) };
}

// ---------- robustness ----------

/** Dense fog has to swing by more than this across the what-ifs before a drive is called sensitive. */
const DENSE_SWING_KM = 10;
const DENSE_SWING_RATIO = 0.25;

/**
 * True when the checks were run for exactly this drive: the same start and, as forecast, the same
 * arrival. Showing one start's what-ifs under another is worse than showing none.
 */
function checksBelongTo(entry, trip) {
  if (entry.depart !== undefined && entry.depart !== trip.depart) return false;
  const baseline = entry.scenarios.find((s) => s.id === 'baseline');
  return !baseline || baseline.arrive === trip.arrive;
}

/**
 * The API's what-if checks for exactly one start, in plain words; null when it sent none for it.
 * Ranges, the most dense fog and the latest arrival come from what-ifs with a full forecast only.
 */
export function stabilityFor(plan, departTs) {
  const trip = tripAt(plan, departTs);
  const entry = plan.stability?.[String(departTs)];
  if (!trip || !Array.isArray(entry?.scenarios) || !entry.scenarios.length || !checksBelongTo(entry, trip)) return null;
  const scenarios = entry.scenarios.map((s) => ({
    ...s,
    complete: s.complete !== false && Number.isFinite(s.arrive) && Number.isFinite(s.denseKm),
    words: SCENARIO_WORDS[s.id] ?? String(s.label ?? s.id ?? 'Scenario'),
  }));
  const complete = scenarios.filter((s) => s.complete);
  const most = (key, tie) => complete.reduce((a, b) => (!a || b[key] > a[key] || (b[key] === a[key] && b[tie] > a[tie]) ? b : a), null);
  const named = (id) => complete.find((s) => s.id === id);
  const arrivals = complete.map((s) => s.arrive);
  const dense = complete.map((s) => s.denseKm);
  const range = (values) => (values.length ? [Math.min(...values), Math.max(...values)] : [null, null]);
  const [arriveMin, arriveMax] = range(arrivals);
  const [denseMin, denseMax] = range(dense);
  const meeting = plan.deadline ? complete.filter((s) => s.meetsDeadline === true).length : null;
  const incomplete = complete.length < scenarios.length;
  let verdict = 'Stable across tested conditions';
  if (incomplete) verdict = 'Limited forecast coverage';
  else if ((plan.deadline && meeting < scenarios.length)
    || shown(denseMax) - shown(denseMin) > Math.max(DENSE_SWING_KM, denseMin * DENSE_SWING_RATIO)) verdict = 'Sensitive to delays';
  return {
    trip, scenarios, tested: scenarios.length, completeCount: complete.length, meeting,
    // Most dense fog and latest arrival are often two different what-ifs, so both are named.
    worst: named(entry.worst) ?? most('denseKm', 'arrive'),
    latest: named(entry.latest) ?? most('arrive', 'denseKm'),
    arriveMin, arriveMax, denseMin, denseMax, verdict, incomplete,
  };
}

/**
 * One start's what-ifs in a sentence: how many meet the deadline, or the arrival range when there
 * is none. These are counts of tested cases, never chances.
 * @returns {{ text: string, tone: 'good'|'warn'|'none' }|null}
 */
export function checksSummary(plan, trip) {
  const s = stabilityFor(plan, trip.depart);
  if (!s) return null;
  const at = (ts) => fmtEtaOn(ts, plan.planned.depart);
  if (s.incomplete) {
    return {
      text: s.completeCount
        ? `The forecast covers only ${s.completeCount} of ${s.tested} tested scenarios for this start, so how it copes with delays isn't clear.`
        : 'The forecast is too short to test delays for this start.',
      tone: 'none',
    };
  }
  if (!plan.deadline) {
    const same = etaMinute(s.arriveMin) === etaMinute(s.arriveMax);
    return { text: `Across ${s.tested} tested scenarios you arrive ${same ? `at ${at(s.arriveMin)}` : `between ${at(s.arriveMin)} and ${at(s.arriveMax)}`}.`, tone: 'none' };
  }
  const goal = `your ${at(plan.deadline.arriveByTs)} deadline${plan.deadline.bufferMin ? ` with the ${plan.deadline.bufferMin} min buffer` : ''}`;
  if (s.meeting === s.tested) return { text: `All ${s.tested} tested scenarios meet ${goal}.`, tone: 'good' };
  if (s.meeting === 0) return { text: `None of the ${s.tested} tested scenarios meets ${goal}.`, tone: 'warn' };
  const only = s.meeting * 2 <= s.tested ? 'Only ' : '';
  return { text: `${only}${s.meeting} of ${s.tested} tested scenarios ${s.meeting === 1 ? 'meets' : 'meet'} ${goal}.`, tone: only ? 'warn' : 'none' };
}

const DEFAULT_EXTRA_MIN = 10;

/**
 * The API's "more time to spare" start next to the drive the page leads with, and what it costs.
 * Null unless it really has more margin and more on-time what-ifs than that drive.
 */
export function marginOption(plan) {
  const trip = tripAt(plan, plan.recommendations.moreMargin);
  const lead = plan.recommended;
  if (!plan.deadline || !trip || !lead || trip.depart === lead.depart) return null;
  const [checks, own] = [stabilityFor(plan, trip.depart), stabilityFor(plan, lead.depart)];
  const extraMin = trip.slackMin - lead.slackMin;
  if (!checks || !own || checks.meeting <= own.meeting || extraMin < num(plan.margin?.rule?.minExtraMin, DEFAULT_EXTRA_MIN)) return null;
  const dense = kmChange(lead.denseKm, trip.denseKm);
  const any = kmChange(lead.allFogKm, trip.allFogKm);
  let cost = '';
  if (dense.kind === 'up') cost = `meets ${dense.km} km more dense fog (${fmtKm(trip.denseKm)} against ${fmtKm(lead.denseKm)})`;
  else if (any.kind === 'up') cost = `meets ${any.km} km more fog overall`;
  return { trip, lead, extraMin, cost, onTime: checks.meeting, tested: checks.tested };
}

// ---------- which start is which ----------

/**
 * The named starts of a plan, for the tags, the slider's key and the spoken labels. A least-fog
 * start is only listed when it isn't the one already recommended.
 * @returns {{ key: 'plan'|'best'|'early'|'margin'|'least', label: string, spoken: string, ts: number }[]}
 */
export function namedStarts(plan) {
  const lead = plan.recommended;
  const onTime = Boolean(recommendedTrip(plan));
  const least = tripAt(plan, plan.recommendations.lowestExposure);
  const margin = marginOption(plan);
  return [
    { key: 'plan', label: 'Your plan', spoken: 'your planned start', ts: plan.planned.depart },
    lead && onTime ? { key: 'best', label: 'Recommended', spoken: 'recommended', ts: lead.depart } : null,
    lead && !onTime ? { key: 'early', label: 'Earliest arrival', spoken: 'earliest arrival', ts: lead.depart } : null,
    margin ? { key: 'margin', label: 'More time to spare', spoken: 'more time to spare', ts: margin.trip.depart } : null,
    least && lead && least.depart !== lead.depart && !isNegligible(lead, least)
      ? { key: 'least', label: 'Least fog overall', spoken: 'least fog overall', ts: least.depart }
      : null,
  ].filter(Boolean);
}

export const namesFor = (plan, trip) => namedStarts(plan).filter((s) => s.ts === trip.depart);

// ---------- sharing ----------

/** Plain text for WhatsApp and the clipboard, with absolute IST dates. */
export function shareText(plan, trip, url) {
  const source = plan.mode === 'replay'
    ? 'Replay of an archived forecast, not today\'s weather'
    : `Live forecast${plan.forecast?.fetchedAt ? `, fetched ${fmtDate(plan.forecast.fetchedAt)} ${fmtTime(plan.forecast.fetchedAt)} IST` : ''}`;
  const lines = [`FogWindow · ${plan.from.name} → ${plan.to.name} · ${source}`];
  const fog = trip.complete
    ? `${fmtKm(trip.denseKm)} dense fog, ${fmtKm(trip.allFogKm)} any fog`
    : `forecast incomplete (${fmtKm(trip.unknownKm)} without data)`;
  lines.push(`Leave ${fmtDate(trip.depart)}, ${fmtTime(trip.depart)} IST → ${arrivalText(trip, trip.depart)}${trip.complete ? ' IST' : ''}: ${fog}.`);
  if (plan.deadline) {
    const status = deadlineStatus(trip, plan.deadline);
    const checks = stabilityFor(plan, trip.depart);
    const tested = checks && !checks.incomplete ? ` ${checks.meeting} of ${checks.tested} tested what-ifs arrive on time.` : '';
    lines.push(`Arrive by ${fmtDate(plan.deadline.arriveByTs)}, ${fmtTime(plan.deadline.arriveByTs)} IST${status ? `: ${status}` : ''}.${tested}`);
  }
  lines.push('Forecasts can be wrong; drive to the conditions you see.');
  lines.push(`Open the plan: ${url}`);
  return lines.join('\n');
}

export { istDate };
