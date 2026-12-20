/**
 * Plan model for the web app. Fills in the fields an older API leaves out (always preferring the
 * API's own numbers), picks the recommended departures and writes every comparison from the numbers.
 * Pure functions with no DOM access, so it can be checked in Node.
 */
import { IST_OFFSET_SECONDS, fmtDate, fmtDuration, fmtKm, fmtTime, fmtTimeOn, fmtTimeRange, istDate } from './dom.js?v=7';

export const SHALLOW = 1;
export const MODERATE = 2;
export const DENSE = 3;
const MINUTE = 60;
const DAY = 86400;
const TIE_RATIO = 0.05;
const TIE_MIN = 1;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const BUFFERS = Object.freeze([0, 15, 30, 60]);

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
  // From the whole minutes shown, so "5:00 am to 1:33 pm" always reads as 8 h 33 min.
  const durationMin = Math.floor(trip.arrive / MINUTE) - Math.floor(trip.depart / MINUTE);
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
    // Whole minutes, as the times are shown, so "arrive 2:45 pm" and "15 min spare" agree.
    const slack = Math.round(ctx.deadline.latestArrival / MINUTE) - Math.floor(trip.arrive / MINUTE);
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
  };
  if (!api || typeof api !== 'object') return computed;
  const pick = (key) => (Object.hasOwn(api, key) && (api[key] === null || Number.isFinite(api[key])) ? api[key] : computed[key]);
  return { original: pick('original'), lowestExposure: pick('lowestExposure'), withinDeadline: pick('withinDeadline'), earliestArrival: pick('earliestArrival') };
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
    forecast: data.forecast && typeof data.forecast === 'object' ? data.forecast : null,
    totalKm,
  };
  // The drive the page leads with: the recommendation, or the earliest arrival when nothing is on time.
  const recommended = recommendedTrip(plan) ?? tripAt(plan, plan.recommendations.earliestArrival);
  return { ...plan, recommended };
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

/** One line on the fog still left on a drive, or null when none is forecast and coverage is full. */
export function remainingFog(trip) {
  const parts = [];
  const longest = longestDense(trip);
  if (shown(trip.denseKm) > 0) {
    parts.push(`${fmtKm(trip.denseKm)} of dense fog${longest ? `, the longest run ${kmRange(longest.fromKm, longest.toKm)} at about ${fmtTimeRange(longest.enter, longest.exit)}` : ''}`);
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
  const where = first ? ` from km ${Math.round(first.fromKm)}, from about ${fmtTime(first.enter)}` : '';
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

const spareClause = (trip, deadline) => {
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
  const arrival = Math.floor(pick.arrive / MINUTE) - Math.floor(p.arrive / MINUTE);
  facts.push(arrival === 0
    ? `You arrive at the same time as your plan, ${at(pick.arrive)}.`
    : `You arrive at ${at(pick.arrive)}, ${fmtDuration(arrival)} ${arrival > 0 ? 'later' : 'earlier'} than your plan (${at(p.arrive)}).`);
  const status = deadlineStatus(pick, plan.deadline);
  if (status) facts.push(`Deadline ${at(plan.deadline.arriveByTs)}: ${status}.`);
  return facts.map((f) => (/[.]$/.test(f) ? f : `${f}.`));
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
  const at = (ts) => fmtTimeOn(ts, p.depart);
  const { deadline, recommendations: r } = plan;
  if (!plan.usable.length) {
    return { lead: 'There is not enough forecast to compare start times for this drive yet.', facts: [], remaining: gapMessage(p) };
  }
  const least = tripAt(plan, r.lowestExposure);
  const pick = recommendedTrip(plan);
  const facts = [];
  const allDense = everyOptionDense(plan);
  if (allDense) facts.push(`Every start time in your window meets some dense fog; the least is ${fmtKm(allDense.denseKm)}, leaving at ${at(allDense.depart)}.`);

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
  if (isNegligible(p, pick) && planOnTime(p, deadline)) {
    return {
      lead: `Leaving at ${at(pick.depart)} instead of ${at(p.depart)} changes the fog on your route by less than 1 km, so leave when it suits you.`,
      facts: [...facts, ...factsFor(p, pick, plan, at)],
      remaining: remainingFog(p),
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

/** The API's what-if checks for one start, in plain words; null when the API sent none. */
export function stabilityFor(plan, departTs) {
  const entry = plan.stability?.[String(departTs)];
  if (!entry || !Array.isArray(entry.scenarios) || !entry.scenarios.length) return null;
  const scenarios = entry.scenarios.map((s) => ({ ...s, words: SCENARIO_WORDS[s.id] ?? String(s.label ?? s.id ?? 'Scenario') }));
  const worst = typeof entry.worst === 'string'
    ? scenarios.find((s) => s.id === entry.worst)
    : entry.worst && typeof entry.worst === 'object' ? { ...entry.worst, words: SCENARIO_WORDS[entry.worst.id] ?? String(entry.worst.label ?? 'Worst case') } : null;
  const tested = num(entry.tested, scenarios.length);
  const meeting = num(entry.meetingDeadline, scenarios.filter((s) => s.meetsDeadline).length);
  const arrives = scenarios.map((s) => s.arrive).filter(Number.isFinite);
  const dense = scenarios.map((s) => s.denseKm).filter(Number.isFinite);
  const range = (values, min, max) => [num(min, Math.min(...values)), num(max, Math.max(...values))];
  const [arriveMin, arriveMax] = range(arrives, entry.arriveMin, entry.arriveMax);
  const [denseMin, denseMax] = range(dense, entry.denseMin, entry.denseMax);
  const incomplete = scenarios.some((s) => s.complete === false);
  let verdict = 'Stable across tested conditions';
  if (incomplete) verdict = 'Limited forecast coverage';
  else if ((plan.deadline && meeting < tested) || shown(denseMax) - shown(denseMin) > Math.max(10, denseMin * 0.25)) verdict = 'Sensitive to delays';
  return { scenarios, worst, tested, meeting, arriveMin, arriveMax, denseMin, denseMax, verdict, incomplete };
}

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
  lines.push(`Leave ${fmtDate(trip.depart)}, ${fmtTime(trip.depart)} IST → arrive ${fmtTimeOn(trip.arrive, trip.depart)} IST: ${fog}.`);
  if (plan.deadline) {
    const status = deadlineStatus(trip, plan.deadline);
    lines.push(`Arrive by ${fmtDate(plan.deadline.arriveByTs)}, ${fmtTime(plan.deadline.arriveByTs)} IST${status ? `: ${status}` : ''}.`);
  }
  lines.push('Forecasts can be wrong; drive to the conditions you see.');
  lines.push(`Open the plan: ${url}`);
  return lines.join('\n');
}

export { istDate };
