#!/usr/bin/env node
/**
 * FogWindow evaluation on archived forecasts.
 *
 * Asks the deployed public API for replay plans (mode=replay: "now" is 18:00 IST on the
 * replay date and the trip runs the next morning) for each preset route and replay date,
 * keeps every raw response in eval/cache/, and compares four departures per route-date:
 *   A  the preferred departure (data.planned)
 *   B  leaving at 09:00 IST, a common rule of thumb, when it falls inside the window
 *   C  FogWindow's own pick (data.best: least dense fog, then lowest exposure, then nearest the
 *      plan, then earliest arrival, then earliest departure; no tolerance band)
 *   D  a deadline-aware pick made here: least dense fog, then least exposure, among the
 *      scored departures that arrive no later than A's arrival + DEADLINE_TOLERANCE_MIN
 *      (D-late: the same rule without departures earlier than A, as a sensitivity check)
 * It also re-checks the API's arithmetic from the raw grid in each response.
 *
 * Usage, from the repo root (Node 22+, no dependencies, no credentials):
 *   node scripts/evaluate.mjs               fetch missing responses, then analyse
 *   node scripts/evaluate.mjs --offline     analyse the cached responses only (no network)
 *   node scripts/evaluate.mjs --max-new 1   fetch at most N new route-dates in this run
 *
 * Writes eval/results.json and refreshes the generated block in docs/EVALUATION.md.
 * This measures FogWindow's own model on archived model data. It is not a validation
 * against observed fog, and not a safety validation.
 *
 * Deliberately one self-contained file (fetching, analysis and report), so the evaluation
 * reruns with nothing but Node; that is why it runs past the repo's usual module size.
 */
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CACHE_DIR = join(ROOT, 'eval', 'cache');
const RESULTS_PATH = join(ROOT, 'eval', 'results.json');
const DOC_PATH = join(ROOT, 'docs', 'EVALUATION.md');
const REQUEST_LOG = join(CACHE_DIR, 'requests.jsonl');
const DOC_BEGIN = '<!-- BEGIN GENERATED RESULTS: scripts/evaluate.mjs rewrites this block -->';
const DOC_END = '<!-- END GENERATED RESULTS -->';

const API_BASE = (process.env.FOGWINDOW_API_BASE || 'https://ddb8k5861l.execute-api.ap-south-1.amazonaws.com')
  .replace(/\/+$/, '');
const USER_AGENT = 'FogWindow-eval/1.0';

const MIN_GAP_MS = 3000; // from one response to the next request (the brief asks for at least 2.5 s)
const MAX_TOTAL_REQUESTS = 90; // every HTTP attempt in every run, counted from the request log
const MAX_ATTEMPTS = 4;
const BACKOFF_MS = Object.freeze([5000, 15000, 30000]);
const MAX_RETRY_AFTER_MS = 60000;
const TIMEOUT_MS = 35000; // API Gateway itself gives up after 30 s

const DEADLINE_TOLERANCE_MIN = 90;
const RULE_OF_THUMB = '09:00';
const STEP_S = 1800; // the API scores one departure every 30 minutes
const IST_OFFSET_S = 19800;
const DAY_S = 86400;
const SHALLOW_LEVEL = 1;
const MODERATE_LEVEL = 2;
const DENSE_LEVEL = 3;
// FogWindow's own heuristics (backend/src/fog.mjs at ae7fef5), used only to check the API's output.
const SPEED_FACTOR = Object.freeze([1, 0.9, 0.7, 0.5, 0.35]);
const EXPOSURE_WEIGHT = Object.freeze([0, 0.15, 1, 3, 6]);
const KM_TOLERANCE = 0.5;
const NEWER_FIELDS = Object.freeze(['allFogKm', 'shallowKm', 'complete', 'recommendations']);
const STRATEGIES = Object.freeze(['A', 'B', 'C', 'D', 'DLate']);

/**
 * The app's presets at 73bbea1: the eight route chips in web/app.js keep the form defaults in
 * web/index.html (leave 05:00, flexible by ±6 h); the three "real nights" cards in
 * web/index.html set their own departure (05:00, 07:00, 06:00) with ±6 h.
 */
const ROUTES = Object.freeze([
  preset('Delhi', 'Lucknow', '05:00', 'night card + chip'),
  preset('Noida', 'Gurugram', '07:00', 'night card + chip'),
  preset('Delhi', 'Agra', '06:00', 'night card + chip'),
  preset('Delhi', 'Chandigarh', '05:00', 'chip, form default time'),
  preset('Delhi', 'Jaipur', '05:00', 'chip, form default time'),
  preset('Amritsar', 'Delhi', '05:00', 'chip, form default time'),
  preset('Kanpur', 'Varanasi', '05:00', 'chip, form default time'),
  preset('Patna', 'Varanasi', '05:00', 'chip, form default time'),
]);

/** Replay dates: "now" is 18:00 IST on each date and the drive is the next morning. */
const PRIMARY_DATES = Object.freeze([
  '2025-12-14', '2025-12-18', '2025-12-22', '2025-12-26', '2025-12-29',
  '2026-01-03', '2026-01-08', '2026-01-14', '2026-01-20', '2026-02-10',
]);
/** Used in order, while the request budget lasts, for any primary date with no valid route. */
const SPARE_DATES = Object.freeze(['2026-01-11', '2025-12-31']);

function preset(from, to, leave, source) {
  return Object.freeze({ from, to, leave, flex: 6, source });
}

// ---------- small helpers ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round1 = (n) => Math.round(n * 10) / 10;
const sum = (values) => values.reduce((a, b) => a + b, 0);
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stat(values) {
  if (values.length === 0) return { n: 0, total: null, median: null, min: null, max: null };
  return {
    n: values.length,
    total: round1(sum(values)),
    median: round1(median(values)),
    min: round1(Math.min(...values)),
    max: round1(Math.max(...values)),
  };
}

function share(count, n) {
  return { count, n, pct: n ? round1((100 * count) / n) : null };
}

function istMidnight(date) {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 1000 - IST_OFFSET_S;
}

function addDays(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const istIso = (ts) => new Date((ts + IST_OFFSET_S) * 1000).toISOString();

/** "05:30", or "23:30 (-1d)" when the time falls on another day than the trip morning. */
function clockLabel(ts, tripDate) {
  const iso = istIso(ts);
  const dayDiff = Math.round((istMidnight(iso.slice(0, 10)) - istMidnight(tripDate)) / DAY_S);
  const hm = iso.slice(11, 16);
  return dayDiff === 0 ? hm : `${hm} (${dayDiff > 0 ? '+' : '-'}${Math.abs(dayDiff)}d)`;
}

function signedHm(minutes) {
  if (minutes == null) return 'n/a';
  const abs = Math.abs(Math.round(minutes));
  const sign = minutes > 0 ? '+' : minutes < 0 ? '-' : '';
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

const cacheKey = (r, replayDate) =>
  `${slug(r.from)}-${slug(r.to)}_${r.leave.replace(':', '')}_f${r.flex}_${replayDate}`;

function planUrl(r, replayDate) {
  const query = new URLSearchParams({
    from: r.from,
    to: r.to,
    day: 'tomorrow',
    leave: r.leave,
    flex: String(r.flex),
    mode: 'replay',
    replayDate,
  });
  return `${API_BASE}/api/plan?${query}`;
}

async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Cannot read ${path}: ${err.message}`, { cause: err });
  }
}

async function readRequestLog() {
  try {
    const text = await readFile(REQUEST_LOG, 'utf8');
    return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function parseArgs(argv) {
  const offline = argv.includes('--offline');
  const at = argv.indexOf('--max-new');
  let maxNew = Infinity;
  if (at >= 0) {
    maxNew = Number(argv[at + 1]);
    if (!Number.isInteger(maxNew) || maxNew < 0) throw new Error('--max-new needs a whole number, e.g. --max-new 1');
  }
  return Object.freeze({ offline, maxNew });
}

// ---------- fetching (paced, retried, cached) ----------

let lastResponseAt = 0;

async function httpGet(url) {
  const wait = lastResponseAt + MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    const headers = Object.fromEntries(
      ['date', 'content-type', 'cache-control', 'retry-after']
        .filter((h) => res.headers.has(h))
        .map((h) => [h, res.headers.get(h)]),
    );
    return { status: res.status, text, headers, ms: Date.now() - t0, startedAt };
  } catch (err) {
    return { status: null, text: null, headers: {}, ms: Date.now() - t0, startedAt, error: `${err.name}: ${err.message}` };
  } finally {
    lastResponseAt = Date.now();
  }
}

function parsesAsJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function backoffMs(attempt, retryAfter) {
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  return BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)];
}

/** Fetches one route-date, retrying 429, 5xx, timeouts and unreadable bodies. Caches 200 and 400. */
async function fetchCase(r, replayDate, budget) {
  const key = cacheKey(r, replayDate);
  const url = planUrl(r, replayDate);
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    if (budget.used >= MAX_TOTAL_REQUESTS) return { key, outcome: 'budget' };
    const res = await httpGet(url);
    budget.used += 1;
    const readable = res.text !== null && parsesAsJson(res.text);
    await appendFile(REQUEST_LOG, `${JSON.stringify({
      at: res.startedAt, key, attempt, status: res.status, ms: res.ms, error: res.error ?? (readable ? undefined : 'unreadable body'),
    })}\n`);
    if ((res.status === 200 || res.status === 400) && readable) {
      await writeFile(join(CACHE_DIR, `${key}.json`), res.text);
      await writeFile(join(CACHE_DIR, `${key}.meta.json`), `${JSON.stringify({
        url, status: res.status, fetchedAt: res.startedAt, ms: res.ms, attempt, headers: res.headers,
      }, null, 2)}\n`);
      return { key, outcome: res.status === 200 ? 'ok' : 'rejected', status: res.status, attempt };
    }
    const retryable = res.status === null || res.status === 429 || res.status >= 500 || !readable;
    if (!retryable || attempt === MAX_ATTEMPTS) {
      return { key, outcome: 'failed', status: res.status, error: res.error, attempt };
    }
    await sleep(backoffMs(attempt, res.headers['retry-after']));
  }
  return { key, outcome: 'failed' };
}

async function fetchMissing(pairs, budget, maxNew) {
  let fetched = 0;
  for (const [r, replayDate] of pairs) {
    const key = cacheKey(r, replayDate);
    if (await readJsonFile(join(CACHE_DIR, `${key}.meta.json`))) continue;
    if (fetched >= maxNew) break;
    if (budget.used >= MAX_TOTAL_REQUESTS) {
      process.stdout.write(`Request budget of ${MAX_TOTAL_REQUESTS} reached; ${key} not fetched.\n`);
      continue;
    }
    const result = await fetchCase(r, replayDate, budget);
    fetched += 1;
    process.stdout.write(`${result.outcome.padEnd(8)} ${key} (HTTP ${result.status ?? '-'}, attempt ${result.attempt ?? '-'}, ` +
      `${budget.used}/${MAX_TOTAL_REQUESTS} requests used)\n`);
  }
}

// ---------- analysis ----------

/** Road length each checkpoint stands for, as in backend/src/fog.mjs stretchLengths. */
function stretchLengths(kms) {
  return kms.map((km, i) => {
    const start = i === 0 ? km : (kms[i - 1] + km) / 2;
    const end = i === kms.length - 1 ? km : (km + kms[i + 1]) / 2;
    return end - start;
  });
}

function expectedSlots(plannedTs, flexHours, nowTs) {
  const span = Math.round((flexHours * 3600) / STEP_S);
  return Array.from({ length: 2 * span + 1 }, (_, i) => plannedTs + (i - span) * STEP_S)
    .filter((ts) => ts >= nowTs - 60).length;
}

/** Km per fog band for one trip, from its per-stretch levels. */
function bandKm(levels, stretches) {
  const pick = (test) => sum(stretches.filter((_, i) => levels[i] !== null && levels[i] !== undefined && test(levels[i])));
  return {
    shallow: pick((lv) => lv === SHALLOW_LEVEL),
    any: pick((lv) => lv >= SHALLOW_LEVEL),
    moderateOrWorse: pick((lv) => lv >= MODERATE_LEVEL),
    dense: pick((lv) => lv >= DENSE_LEVEL),
    exposure: sum(stretches.map((km, i) => (levels[i] == null ? 0 : km * EXPOSURE_WEIGHT[levels[i]]))),
  };
}

function describeTrip(t, stretches, tripDate) {
  if (!t) return null;
  const km = bandKm(t.levels ?? [], stretches);
  return {
    depart: t.depart,
    departIst: clockLabel(t.depart, tripDate),
    arrive: t.arrive,
    arriveIst: clockLabel(t.arrive, tripDate),
    driveMin: Math.round((t.arrive - t.depart) / 60),
    denseKm: t.denseKm,
    moderateOrWorseKm: t.fogKm,
    allFogKm: round1(t.allFogKm ?? km.any),
    shallowKm: round1(t.shallowKm ?? km.shallow),
    allFogSource: t.allFogKm === undefined ? 'derived from levels' : 'api',
    exposure: t.exposure,
    unknownKm: t.unknownKm,
    derivedDenseKm: round1(km.dense),
    derivedModerateOrWorseKm: round1(km.moderateOrWorse),
  };
}

/**
 * D: least dense km, then least exposure, then nearest the plan, then earliest, among departures
 * arriving by A's arrival + the tolerance. With notBefore, departures before that time are excluded.
 */
function deadlinePick(candidates, planned, plannedTs, notBefore = -Infinity) {
  if (!planned) return null;
  const deadline = planned.arrive + DEADLINE_TOLERANCE_MIN * 60;
  const eligible = candidates.filter((c) => c.arrive <= deadline && c.depart >= notBefore);
  if (eligible.length === 0) return null;
  const order = (x, y) =>
    x.denseKm - y.denseKm ||
    x.exposure - y.exposure ||
    Math.abs(x.depart - plannedTs) - Math.abs(y.depart - plannedTs) ||
    x.depart - y.depart;
  return eligible.reduce((best, c) => (order(c, best) < 0 ? c : best));
}

/** FogWindow's documented rule (compareTrips in backend/src/fog.mjs): dense km, exposure, nearest the plan, earliest arrival, earliest departure. */
function documentedPick(candidates, plannedTs) {
  if (candidates.length === 0) return null;
  const order = (x, y) =>
    x.denseKm - y.denseKm ||
    x.exposure - y.exposure ||
    Math.abs(x.depart - plannedTs) - Math.abs(y.depart - plannedTs) ||
    x.arrive - y.arrive ||
    x.depart - y.depart;
  return candidates.reduce((best, c) => (order(c, best) < 0 ? c : best));
}

/** Re-drives one departure from the raw grid, as a check on the API's arithmetic. */
function resimulate(grid, stretches, departTs, speedKmh) {
  let clock = departTs;
  let denseKm = 0;
  const clocks = [];
  const levels = stretches.map((km, i) => {
    clocks.push(clock);
    const row = grid.levels[i];
    const idx = Math.floor((clock - grid.start) / grid.step);
    const level = row && idx >= 0 && idx < row.length ? row[idx] : null;
    if (level !== null && level >= DENSE_LEVEL) denseKm += km;
    clock += (km / (speedKmh * (level === null ? 1 : SPEED_FACTOR[level]))) * 3600;
    return level;
  });
  return { levels, clocks, denseKm, arrive: Math.round(clock) };
}

/** Seconds between a time and the nearest hour boundary of the forecast grid. */
function secondsToGridBoundary(grid, ts) {
  const into = (((ts - grid.start) % grid.step) + grid.step) % grid.step;
  return Math.min(into, grid.step - into);
}

/**
 * The no-fog cruising speed implied by one scored drive: its time is the sum of each stretch's
 * km / (speed x speed factor). The response only carries the router's duration rounded to the
 * minute, which is too coarse near the hour boundaries where the fog level is looked up.
 */
function impliedSpeedKmh(trip, stretches) {
  const levelAt = (i) => trip.levels?.[i];
  const weightedKm = sum(stretches.map((km, i) => km / (levelAt(i) == null ? 1 : SPEED_FACTOR[levelAt(i)])));
  return weightedKm / ((trip.arrive - trip.depart) / 3600);
}

function consistencyChecks(d, stretches, candidates) {
  const speedKmh = impliedSpeedKmh(d.planned, stretches);
  const rows = candidates.map((c) => {
    const km = bandKm(c.levels ?? [], stretches);
    const sim = resimulate(d.grid, stretches, c.depart, speedKmh);
    const firstDiff = sim.levels.findIndex((lv, i) => lv !== (c.levels ?? [])[i]);
    return {
      sumMismatch: Math.abs(km.dense - c.denseKm) > KM_TOLERANCE || Math.abs(km.moderateOrWorse - c.fogKm) > KM_TOLERANCE,
      levelMismatch: firstDiff >= 0,
      // Where the first differing level was read: a few seconds from an hour boundary points to rounding.
      boundarySeconds: firstDiff >= 0 ? Math.round(secondsToGridBoundary(d.grid, sim.clocks[firstDiff])) : null,
      denseMismatch: Math.abs(sim.denseKm - c.denseKm) > KM_TOLERANCE,
      exposureMismatch: Math.abs(km.exposure - c.exposure) > KM_TOLERANCE,
      arriveDiffMin: Math.abs(sim.arrive - c.arrive) / 60,
    };
  });
  const rederived = documentedPick(candidates, d.planned?.depart);
  return {
    candidatesChecked: rows.length,
    bestPickMatchesRule: Boolean(rederived && d.best && rederived.depart === d.best.depart),
    exposureMismatches: rows.filter((r) => r.exposureMismatch).length,
    levelSumMismatches: rows.filter((r) => r.sumMismatch).length,
    resimLevelMismatches: rows.filter((r) => r.levelMismatch).length,
    resimMismatchMaxSecondsFromHourBoundary: rows.some((r) => r.levelMismatch)
      ? Math.max(...rows.filter((r) => r.levelMismatch).map((r) => r.boundarySeconds))
      : null,
    resimDenseMismatches: rows.filter((r) => r.denseMismatch).length,
    resimMaxArrivalDiffMin: round1(Math.max(0, ...rows.map((r) => r.arriveDiffMin))),
  };
}

function schemaOf(d) {
  const trips = [d.planned, d.best, d.candidates?.[0]].filter(Boolean);
  return {
    dataKeys: Object.keys(d).sort(),
    tripKeys: Object.keys(d.planned ?? {}).sort(),
    newerFieldsPresent: NEWER_FIELDS.filter((f) => f in d || trips.some((t) => f in t)),
  };
}

function findIssues(d, plannedTs, candidates, slots) {
  const issues = [];
  if (d.route?.source !== 'osrm') issues.push(`route is a ${d.route?.source ?? 'missing'} estimate, not a road route`);
  if (d.planned?.depart !== plannedTs) issues.push('the API moved the preferred departure');
  if (d.planned?.unknownKm !== 0) issues.push(`${d.planned?.unknownKm} km of the preferred drive has no forecast`);
  if (candidates.length < slots) issues.push(`${slots - candidates.length} of ${slots} departures lacked a complete forecast`);
  if (!d.best) issues.push('the API returned no recommendation');
  if (d.complete === false) issues.push('the API marked the plan incomplete');
  for (const note of d.notes ?? []) issues.push(`API note: ${note}`);
  return issues;
}

function analyseResponse(base, r, d) {
  const plannedTs = istMidnight(base.tripDate) + minutesOf(r.leave) * 60;
  const stretches = stretchLengths(d.points.map((p) => p.km));
  const candidates = d.candidates ?? [];
  const slots = expectedSlots(plannedTs, d.flexHours, d.now);
  const issues = findIssues(d, plannedTs, candidates, slots);
  const trip = (t) => describeTrip(t, stretches, base.tripDate);

  const nineTs = istMidnight(base.tripDate) + minutesOf(RULE_OF_THUMB) * 60;
  const nineInWindow = Math.abs(nineTs - plannedTs) <= d.flexHours * 3600 && nineTs >= d.now - 60;
  const nineRaw = candidates.find((c) => c.depart === nineTs) ?? null;
  const A = trip(d.planned);
  const B = trip(nineRaw);
  const C = trip(d.best);
  const D = trip(deadlinePick(candidates, d.planned, plannedTs));
  // Sensitivity variant of D: the same rule, but never leaving earlier than the preferred time.
  const DLate = trip(deadlinePick(candidates, d.planned, plannedTs, plannedTs));
  const minutes = (x, y) => (x && y ? Math.round((x - y) / 60) : null);
  const tol = DEADLINE_TOLERANCE_MIN * 60;

  return {
    ...base,
    status: issues.length === 0 && A && C && D && DLate ? 'valid' : 'incomplete',
    issues,
    routeSource: d.route?.source,
    routeKm: d.route?.distanceKm,
    scoredKm: round1(d.points[d.points.length - 1].km),
    checkpoints: d.points.length,
    baseDriveMin: d.route?.baseDurationMin,
    candidates: candidates.length,
    expectedSlots: slots,
    apiCache: d.cache ?? null,
    bStatus: !nineInWindow ? 'outside window' : nineRaw ? 'scored' : 'no complete forecast',
    A, B, C, D, DLate,
    deltas: A && C && D && DLate ? {
      denseAvoidedC: round1(A.denseKm - C.denseKm),
      denseAvoidedD: round1(A.denseKm - D.denseKm),
      denseAvoidedDLate: round1(A.denseKm - DLate.denseKm),
      arrivalChangeDLateMin: minutes(DLate.arrive, A.arrive),
      allFogAvoidedC: round1(A.allFogKm - C.allFogKm),
      allFogAvoidedD: round1(A.allFogKm - D.allFogKm),
      exposureAvoidedC: round1(A.exposure - C.exposure),
      exposureAvoidedD: round1(A.exposure - D.exposure),
      arrivalChangeBMin: B ? minutes(B.arrive, A.arrive) : null,
      arrivalChangeCMin: minutes(C.arrive, A.arrive),
      arrivalChangeDMin: minutes(D.arrive, A.arrive),
      departShiftCMin: minutes(C.depart, A.depart),
      departShiftDMin: minutes(D.depart, A.depart),
      bMeetsDeadline: B ? B.arrive <= A.arrive + tol : null,
    } : null,
    checks: consistencyChecks(d, stretches, candidates),
    schema: schemaOf(d),
  };
}

async function analyseCase(r, replayDate, attemptsByKey) {
  const key = cacheKey(r, replayDate);
  const base = {
    route: `${r.from} → ${r.to}`,
    leave: r.leave,
    flex: r.flex,
    replayDate,
    tripDate: addDays(replayDate, 1),
    cacheFile: `eval/cache/${key}.json`,
  };
  const meta = await readJsonFile(join(CACHE_DIR, `${key}.meta.json`));
  if (!meta) {
    const attempts = attemptsByKey.get(key) ?? [];
    const last = attempts[attempts.length - 1];
    return {
      ...base,
      status: attempts.length ? 'failed' : 'not fetched',
      issues: attempts.length
        ? [`no usable response after ${attempts.length} attempt(s); last: ${last.status ?? last.error}`]
        : ['not fetched (offline run or request budget reached)'],
    };
  }
  const body = await readJsonFile(join(CACHE_DIR, `${key}.json`));
  if (meta.status !== 200 || !body?.ok || !body.data) {
    return { ...base, status: 'rejected', issues: [`HTTP ${meta.status}: ${body?.error ?? 'no data in the response'}`] };
  }
  return { ...analyseResponse(base, r, body.data), fetchedAt: meta.fetchedAt };
}

// ---------- aggregation ----------

function summarise(cases) {
  const valid = cases.filter((c) => c.status === 'valid');
  const withB = valid.filter((c) => c.B);
  const aDense = valid.filter((c) => c.A.denseKm > 0);
  const count = (list, test) => list.filter(test).length;
  const caseId = (c) => `${c.route} ${c.tripDate}`;
  const aClear = valid.filter((c) => c.A.denseKm === 0);
  const listFor = (k) => (k === 'B' ? withB : valid);
  // One stat block per strategy for a field of the trip, e.g. perStrategy((t) => t.denseKm).
  const perStrategy = (field) =>
    Object.fromEntries(STRATEGIES.map((k) => [k, stat(listFor(k).map((c) => field(c[k])))]));
  const arrival = (k, c) => Math.round((c[k].arrive - c.A.arrive) / 60);
  const departShift = (k, c) => Math.round((c[k].depart - c.A.depart) / 60);
  const improves = (k) => (c) => c[k].denseKm < c.A.denseKm;

  return {
    routeDatesPlanned: cases.length,
    validRouteDates: valid.length,
    incompleteRouteDates: count(cases, (c) => c.status === 'incomplete'),
    failedRouteDates: count(cases, (c) => ['failed', 'rejected', 'not fetched'].includes(c.status)),
    candidatesEvaluated: sum(valid.map((c) => c.candidates)),
    denseKm: perStrategy((t) => t.denseKm),
    routeDatesWithDense: Object.fromEntries(STRATEGIES.map((k) =>
      [k, share(count(listFor(k), (c) => c[k].denseKm > 0), listFor(k).length)])),
    moderateOrWorseKm: perStrategy((t) => t.moderateOrWorseKm),
    allFogKm: perStrategy((t) => t.allFogKm),
    exposure: perStrategy((t) => t.exposure),
    denseKmAvoided: Object.fromEntries(['C', 'D', 'DLate'].flatMap((k) => [
      [`Aminus${k}`, stat(valid.map((c) => round1(c.A.denseKm - c[k].denseKm)))],
      [`Aminus${k}WhenADense`, stat(aDense.map((c) => round1(c.A.denseKm - c[k].denseKm)))],
    ])),
    arrivalChangeVsAMin: Object.fromEntries(['B', 'C', 'D', 'DLate'].flatMap((k) => [
      [k, stat(listFor(k).map((c) => arrival(k, c)))],
      [`${k}WhenItImproves`, stat(listFor(k).filter(improves(k)).map((c) => arrival(k, c)))],
    ])),
    departureShiftVsAMin: {
      ...Object.fromEntries(['C', 'D', 'DLate'].flatMap((k) => [
        [k, stat(valid.map((c) => departShift(k, c)))],
        [`${k}EarlierThanA`, count(valid, (c) => departShift(k, c) < 0)],
        [`${k}LaterThanA`, count(valid, (c) => departShift(k, c) > 0)],
      ])),
      CLaterMedianMin: median(valid.map((c) => departShift('C', c)).filter((m) => m > 0)),
      DEarlierMedianMin: median(valid.map((c) => departShift('D', c)).filter((m) => m < 0)),
      DEarlierWhenADense: count(aDense, (c) => departShift('D', c) < 0),
      CAtWindowEnd: count(valid, (c) => departShift('C', c) === c.flex * 60),
      DAtWindowStart: count(valid, (c) => departShift('D', c) === -c.flex * 60),
    },
    improvesOnA: {
      C: share(count(valid, improves('C')), valid.length),
      D: share(count(valid, improves('D')), valid.length),
      DLate: share(count(valid, improves('DLate')), valid.length),
      CorD: share(count(valid, (c) => improves('C')(c) || improves('D')(c)), valid.length),
      CWhenADense: share(count(aDense, improves('C')), aDense.length),
      DWhenADense: share(count(aDense, improves('D')), aDense.length),
      DLateWhenADense: share(count(aDense, improves('DLate')), aDense.length),
      CExposure: share(count(valid, (c) => c.C.exposure < c.A.exposure), valid.length),
    },
    worseThanA: {
      CMoreDense: share(count(valid, (c) => c.C.denseKm > c.A.denseKm), valid.length),
      CMoreAllFog: share(count(valid, (c) => c.C.allFogKm > c.A.allFogKm), valid.length),
      DMoreAllFog: share(count(valid, (c) => c.D.allFogKm > c.A.allFogKm), valid.length),
      cases: valid.filter((c) => c.C.denseKm > c.A.denseKm).map(caseId),
    },
    whenANoDense: {
      routeDates: aClear.length,
      cMovedDeparture: share(count(aClear, (c) => c.C.depart !== c.A.depart), aClear.length),
      cArrivalChangeMin: stat(aClear.map((c) => arrival('C', c))),
      cMetDense: share(count(aClear, (c) => c.C.denseKm > 0), aClear.length),
      aModerateOrWorseKm: stat(aClear.map((c) => c.A.moderateOrWorseKm)),
      aAllFogKm: stat(aClear.map((c) => c.A.allFogKm)),
    },
    nineAmRule: {
      applicable: withB.length,
      stillMeetsDense: share(count(withB, (c) => c.B.denseKm > 0), withB.length),
      stillMeetsDenseWhenADense: share(count(withB.filter((c) => c.A.denseKm > 0), (c) => c.B.denseKm > 0),
        withB.filter((c) => c.A.denseKm > 0).length),
      denseWhenANoDense: share(count(withB.filter((c) => c.A.denseKm === 0), (c) => c.B.denseKm > 0),
        withB.filter((c) => c.A.denseKm === 0).length),
      arrivesWithinDeadline: share(count(withB, (c) => c.deltas.bMeetsDeadline), withB.length),
      moreDenseThanC: share(count(withB, (c) => c.B.denseKm > c.C.denseKm), withB.length),
      lessDenseThanC: share(count(withB, (c) => c.B.denseKm < c.C.denseKm), withB.length),
      moreDenseThanD: share(count(withB, (c) => c.B.denseKm > c.D.denseKm), withB.length),
      lessDenseThanD: share(count(withB, (c) => c.B.denseKm < c.D.denseKm), withB.length),
    },
    noImprovement: {
      aHadNoDense: aClear.map(caseId),
      aDenseButCNoLess: aDense.filter((c) => !improves('C')(c)).map(caseId),
      aDenseButDNoLess: aDense.filter((c) => !improves('D')(c)).map(caseId),
      aDenseButDLateNoLess: aDense.filter((c) => !improves('DLate')(c)).map(caseId),
    },
    incomplete: cases.filter((c) => c.status === 'incomplete').map((c) => ({ case: caseId(c), issues: c.issues })),
    failed: cases.filter((c) => ['failed', 'rejected', 'not fetched'].includes(c.status))
      .map((c) => ({ case: caseId(c), status: c.status, issues: c.issues })),
    apiCacheStates: {
      weather: Object.fromEntries([...Map.groupBy(valid, (c) => c.apiCache?.weather ?? 'unknown')].map(([k, v]) => [k, v.length])),
      route: Object.fromEntries([...Map.groupBy(valid, (c) => c.apiCache?.route ?? 'unknown')].map(([k, v]) => [k, v.length])),
    },
    checks: {
      candidatesChecked: sum(valid.map((c) => c.checks.candidatesChecked)),
      bestPickMatchesRule: share(count(valid, (c) => c.checks.bestPickMatchesRule), valid.length),
      exposureMismatches: sum(valid.map((c) => c.checks.exposureMismatches)),
      levelSumMismatches: sum(valid.map((c) => c.checks.levelSumMismatches)),
      resimLevelMismatches: sum(valid.map((c) => c.checks.resimLevelMismatches)),
      resimDenseMismatches: sum(valid.map((c) => c.checks.resimDenseMismatches)),
      resimMismatchMaxSecondsFromHourBoundary: valid.some((c) => c.checks.resimMismatchMaxSecondsFromHourBoundary !== null)
        ? Math.max(...valid.map((c) => c.checks.resimMismatchMaxSecondsFromHourBoundary).filter((x) => x !== null))
        : null,
      resimMaxArrivalDiffMin: round1(Math.max(0, ...valid.map((c) => c.checks.resimMaxArrivalDiffMin))),
      scoredKmVsRouteKm: stat(valid.map((c) => round1((100 * c.scoredKm) / c.routeKm))),
    },
  };
}

function groupRows(valid, keyOf) {
  const groups = new Map();
  for (const c of valid) groups.set(keyOf(c), [...(groups.get(keyOf(c)) ?? []), c]);
  return [...groups.entries()].map(([key, list]) => ({
    key,
    validRouteDates: list.length,
    aWithDense: list.filter((c) => c.A.denseKm > 0).length,
    denseKmTotal: {
      A: round1(sum(list.map((c) => c.A.denseKm))),
      B: list.every((c) => c.B) ? round1(sum(list.map((c) => c.B.denseKm))) : null,
      C: round1(sum(list.map((c) => c.C.denseKm))),
      D: round1(sum(list.map((c) => c.D.denseKm))),
      DLate: round1(sum(list.map((c) => c.DLate.denseKm))),
    },
    medianArrivalChangeCMin: median(list.map((c) => c.deltas.arrivalChangeCMin)),
    medianArrivalChangeDMin: median(list.map((c) => c.deltas.arrivalChangeDMin)),
  }));
}

function schemaSummary(cases) {
  const seen = new Map();
  for (const c of cases.filter((x) => x.schema)) {
    const id = JSON.stringify(c.schema);
    seen.set(id, { ...c.schema, responses: (seen.get(id)?.responses ?? 0) + 1 });
  }
  return [...seen.values()];
}

// ---------- markdown ----------

const km = (n) => (n == null ? 'n/a' : n.toFixed(1));
const pct = (s) => `${s.count} of ${s.n} (${s.pct ?? 'n/a'}%)`;
const tripCell = (t) => (t ? `${t.departIst} · ${km(t.denseKm)}` : 'n/a');

function renderHeadline(s) {
  const d = s.denseKm;
  const shift = s.departureShiftVsAMin;
  const unchanged = (k) => s.validRouteDates - shift[`${k}LaterThanA`] - shift[`${k}EarlierThanA`];
  const nc = s.whenANoDense;
  return [
    '### Headline numbers',
    '',
    `- Route-dates: ${s.validRouteDates} valid of ${s.routeDatesPlanned} planned ` +
      `(${s.incompleteRouteDates} incomplete, ${s.failedRouteDates} failed). Departures scored: ${s.candidatesEvaluated}.`,
    `- Preferred departure (A) met dense fog on ${pct(s.routeDatesWithDense.A)} route-dates: ` +
      `${km(d.A.total)} km in total, median ${km(d.A.median)} km.`,
    `- FogWindow's pick (C) had less dense fog than A on ${pct(s.improvesOnA.C)}; dense km ${km(d.A.total)} → ` +
      `${km(d.C.total)} (${km(s.denseKmAvoided.AminusC.total)} km avoided; median per route-date ` +
      `${km(s.denseKmAvoided.AminusC.median)} km, or ${km(s.denseKmAvoided.AminusCWhenADense.median)} km where A met dense fog). ` +
      `Arrival change against A: median ${signedHm(s.arrivalChangeVsAMin.C.median)}, ` +
      `range ${signedHm(s.arrivalChangeVsAMin.C.min)} to ${signedHm(s.arrivalChangeVsAMin.C.max)}.`,
    `- Deadline-aware pick (D, arriving by A + ${DEADLINE_TOLERANCE_MIN} min) had less dense fog than A on ${pct(s.improvesOnA.D)}; ` +
      `dense km ${km(d.A.total)} → ${km(d.D.total)} (${km(s.denseKmAvoided.AminusD.total)} km avoided, ` +
      `median ${km(s.denseKmAvoided.AminusD.median)} km). Median arrival change ${signedHm(s.arrivalChangeVsAMin.D.median)}, ` +
      `because D usually leaves earlier: earlier than A on ${shift.DEarlierThanA} (median ${signedHm(shift.DEarlierMedianMin)} ` +
      `on those; ${shift.DEarlierWhenADense} with dense fog at A), later on ${shift.DLaterThanA}, unchanged on ${unchanged('D')} ` +
      `route-dates. ${shift.DAtWindowStart} of D's picks were the first departure in the window.`,
    `- The same deadline rule without earlier departures (D-late) had less dense fog than A on ${pct(s.improvesOnA.DLate)}; ` +
      `dense km ${km(d.A.total)} → ${km(d.DLate.total)} (${km(s.denseKmAvoided.AminusDLate.total)} km avoided). ` +
      `Median arrival change ${signedHm(s.arrivalChangeVsAMin.DLate.median)}, at most ${signedHm(s.arrivalChangeVsAMin.DLate.max)}.`,
    `- C or D improved on A on ${pct(s.improvesOnA.CorD)}. Where A met dense fog, C improved on ` +
      `${pct(s.improvesOnA.CWhenADense)}, D on ${pct(s.improvesOnA.DWhenADense)} and D-late on ${pct(s.improvesOnA.DLateWhenADense)}.`,
    `- C moved the departure later on ${shift.CLaterThanA} (median ${signedHm(shift.CLaterMedianMin)} on those), earlier on ` +
      `${shift.CEarlierThanA} and kept it on ${unchanged('C')} route-dates. ${shift.CAtWindowEnd} of C's picks were the last ` +
      'departure in the window.',
    `- Leaving at ${RULE_OF_THUMB} (B) still met dense fog on ${pct(s.nineAmRule.stillMeetsDense)} route-dates ` +
      `(${km(d.B.total)} km in total): on ${pct(s.nineAmRule.stillMeetsDenseWhenADense)} of those where A met dense fog, and on ` +
      `${pct(s.nineAmRule.denseWhenANoDense)} where A had none. B arrived within A + ${DEADLINE_TOLERANCE_MIN} min on ` +
      `${pct(s.nineAmRule.arrivesWithinDeadline)}. C had fewer dense km than B on ${pct(s.nineAmRule.moreDenseThanC)}, more on ` +
      `${pct(s.nineAmRule.lessDenseThanC)}.`,
    `- No dense fog at the preferred time, so no dense km to avoid: ${nc.routeDates} route-dates. ` +
      `C still moved the departure on ${pct(nc.cMovedDeparture)} of them (median arrival change ` +
      `${signedHm(nc.cArrivalChangeMin.median)}) to avoid shallow or moderate fog, and met dense fog on ${pct(nc.cMetDense)}.`,
    `- Dense fog at A but no improvement: C ${s.noImprovement.aDenseButCNoLess.length}, D ${s.noImprovement.aDenseButDNoLess.length}, ` +
      `D-late ${s.noImprovement.aDenseButDLateNoLess.length} route-dates.`,
    `- C had more dense fog than A on ${pct(s.worseThanA.CMoreDense)}` +
      `${s.worseThanA.cases.length ? ` (${s.worseThanA.cases.join(', ')})` : ''}. ` +
      `C had more fog of any level (1-4) than A on ${pct(s.worseThanA.CMoreAllFog)}.`,
  ];
}

function renderStrategyTable(s) {
  const cols = STRATEGIES;
  const row = (label, cell) => `| ${label} | ${cols.map(cell).join(' | ')} |`;
  return [
    '### Summary by strategy',
    '',
    `| Metric (valid route-dates) | A preferred | B ${RULE_OF_THUMB} | C FogWindow pick | D deadline-aware | D-late (no earlier than A) |`,
    '|---|---:|---:|---:|---:|---:|',
    row('Route-dates', (k) => s.denseKm[k].n),
    row('With any dense fog (levels 3-4)', (k) => pct(s.routeDatesWithDense[k])),
    row('Dense km, total', (k) => km(s.denseKm[k].total)),
    row('Dense km, median', (k) => km(s.denseKm[k].median)),
    row('Moderate or worse (levels 2-4) km, total', (k) => km(s.moderateOrWorseKm[k].total)),
    row('Fog of any level (1-4) km, total', (k) => km(s.allFogKm[k].total)),
    row('Exposure score, median', (k) => km(s.exposure[k].median)),
    row('Arrival vs A, median (h:mm)', (k) => (k === 'A' ? '0:00' : signedHm(s.arrivalChangeVsAMin[k].median))),
    row('Arrival vs A, max (h:mm)', (k) => (k === 'A' ? '0:00' : signedHm(s.arrivalChangeVsAMin[k].max))),
    row('Departure vs A, median (h:mm)', (k) =>
      (k === 'A' ? '0:00' : k === 'B' ? 'fixed 09:00' : signedHm(s.departureShiftVsAMin[k].median))),
  ];
}

function renderCaseTable(cases) {
  return [
    '### Every route-date',
    '',
    'Cells show departure (IST) · dense km. Arrival changes are against A. "-1d" means the evening before.',
    '',
    '| Route | Trip morning | A preferred | B 09:00 | C FogWindow | C arrival | D deadline-aware | D arrival | D-late | D-late arrival | Status |',
    '|---|---|---|---|---|---:|---|---:|---|---:|---|',
    ...cases.map((c) => `| ${c.route} | ${c.tripDate} | ${tripCell(c.A)} | ${tripCell(c.B)} | ${tripCell(c.C)} | ` +
      `${signedHm(c.deltas?.arrivalChangeCMin)} | ${tripCell(c.D)} | ${signedHm(c.deltas?.arrivalChangeDMin)} | ` +
      `${tripCell(c.DLate)} | ${signedHm(c.deltas?.arrivalChangeDLateMin)} | ${c.status} |`),
  ];
}

function renderGroups(results) {
  const totals = (g) => ['A', 'B', 'C', 'D', 'DLate'].map((k) => km(g.denseKmTotal[k])).join(' | ');
  return [
    '### By trip morning',
    '',
    'Dense km totals per strategy.',
    '',
    '| Trip morning | Valid routes | A with dense fog | A | B | C | D | D-late |',
    '|---|---:|---:|---:|---:|---:|---:|---:|',
    ...results.byDate.map((g) => `| ${g.key} | ${g.validRouteDates} | ${g.aWithDense} | ${totals(g)} |`),
    '',
    '### By route',
    '',
    '| Route | Valid dates | A with dense fog | A | B | C | D | D-late | Median arrival C | Median arrival D |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...results.byRoute.map((g) => `| ${g.key} | ${g.validRouteDates} | ${g.aWithDense} | ${totals(g)} | ` +
      `${signedHm(g.medianArrivalChangeCMin)} | ${signedHm(g.medianArrivalChangeDMin)} |`),
  ];
}

function renderChecks(results) {
  const s = results.summary;
  return [
    '### Incomplete and failed route-dates',
    '',
    ...(s.incomplete.length + s.failed.length === 0
      ? ['None.']
      : [...s.incomplete, ...s.failed].map((x) => `- ${x.case}: ${x.issues.join('; ')}`)),
    '',
    '### Checks on the API output',
    '',
    `- Re-driving all ${s.checks.candidatesChecked} scored departures from the raw hourly grid in each response ` +
      '(at the cruising speed implied by the preferred drive): ' +
      `${s.checks.resimLevelMismatches} differed in at least one stretch's fog level, ${s.checks.resimDenseMismatches} differed ` +
      `by more than ${KM_TOLERANCE} km of dense fog, and arrival times agreed within ${s.checks.resimMaxArrivalDiffMin} min.` +
      (s.checks.resimLevelMismatches
        ? ` Every differing level was read within ${s.checks.resimMismatchMaxSecondsFromHourBoundary} s of an hour boundary ` +
          'of the forecast grid, where the rounded inputs in the response (checkpoint km to 0.1 km) can tip a lookup into the ' +
          'neighbouring hour; the later stretches of those drives then diverge.'
        : ''),
    `- Dense and moderate-or-worse km re-added from each departure's per-stretch levels: ${s.checks.levelSumMismatches} ` +
      `mismatches over ${KM_TOLERANCE} km. Exposure re-added with the weights above: ${s.checks.exposureMismatches} mismatches ` +
      `over ${KM_TOLERANCE}.`,
    `- FogWindow's pick re-derived from the scored departures with the documented rule (least dense fog, then lowest exposure, ` +
      `then nearest the preferred time, then earliest arrival, then earliest departure) matched the API's pick on ${pct(s.checks.bestPickMatchesRule)} route-dates.`,
    `- Scored road length as a share of the router's distance: median ${s.checks.scoredKmVsRouteKm.median}% ` +
      `(range ${s.checks.scoredKmVsRouteKm.min}% to ${s.checks.scoredKmVsRouteKm.max}%).`,
    `- The API's own DynamoDB cache state for the weather grid, per valid route-date: ` +
      `${Object.entries(s.apiCacheStates.weather).map(([k, v]) => `${k} ${v}`).join(', ')}.`,
    `- Response fields seen: ${results.api.responseSchemas.map((x) => `trip fields [${x.tripKeys.join(', ')}], newer fields ` +
      `[${x.newerFieldsPresent.join(', ') || 'none'}] in ${x.responses} responses`).join('; ')}.`,
    `- Responses fetched between ${results.api.fetchedBetween[0]} and ${results.api.fetchedBetween[1]} (UTC).`,
    `- Requests made: ${results.requests.total} in total over all runs (budget ${MAX_TOTAL_REQUESTS}); ` +
      `by HTTP status: ${Object.entries(results.requests.byStatus).map(([k, v]) => `${k} x${v}`).join(', ')}.`,
  ];
}

function renderMarkdown(results) {
  return [
    DOC_BEGIN,
    '',
    `_Generated ${results.generatedAt} by \`node scripts/evaluate.mjs\` from the cached responses in \`eval/cache/\`. ` +
      'Rerun the script instead of editing this block._',
    '',
    ...renderHeadline(results.summary),
    '',
    ...renderStrategyTable(results.summary),
    '',
    ...renderCaseTable(results.cases),
    '',
    ...renderGroups(results),
    '',
    ...renderChecks(results),
    '',
    DOC_END,
  ].join('\n');
}

async function refreshDoc(markdown) {
  let doc;
  try {
    doc = await readFile(DOC_PATH, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    return false;
  }
  const start = doc.indexOf(DOC_BEGIN);
  const end = doc.indexOf(DOC_END);
  if (start < 0 || end < start) return false;
  await writeFile(DOC_PATH, doc.slice(0, start) + markdown + doc.slice(end + DOC_END.length));
  return true;
}

// ---------- main ----------

/** Primary dates, with any date that has no valid route swapped for the next spare. */
async function chooseDates(attemptsByKey) {
  const dates = [];
  const replaced = [];
  const spares = [...SPARE_DATES];
  for (const date of PRIMARY_DATES) {
    const cases = await Promise.all(ROUTES.map((r) => analyseCase(r, date, attemptsByKey)));
    const settled = cases.every((c) => c.status !== 'not fetched');
    if (settled && cases.every((c) => c.status !== 'valid') && spares.length > 0) {
      const spare = spares.shift();
      replaced.push({ date, replacement: spare, reason: cases.map((c) => c.issues.join('; ')).join(' | ') });
      dates.push(spare);
    } else {
      dates.push(date);
    }
  }
  return { dates, replaced };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  await mkdir(CACHE_DIR, { recursive: true });
  const budget = { used: (await readRequestLog()).length };
  const pairsFor = (dates) => dates.flatMap((date) => ROUTES.map((r) => [r, date]));

  if (!args.offline) await fetchMissing(pairsFor(PRIMARY_DATES), budget, args.maxNew);
  let log = await readRequestLog();
  let attemptsByKey = Map.groupBy(log, (e) => e.key);
  let choice = await chooseDates(attemptsByKey);
  if (!args.offline && choice.replaced.length > 0) {
    await fetchMissing(pairsFor(choice.dates), budget, args.maxNew);
    log = await readRequestLog();
    attemptsByKey = Map.groupBy(log, (e) => e.key);
    choice = await chooseDates(attemptsByKey);
  }

  const cases = [];
  for (const [r, date] of pairsFor(choice.dates)) cases.push(await analyseCase(r, date, attemptsByKey));
  const valid = cases.filter((c) => c.status === 'valid');
  const results = {
    generatedAt: new Date().toISOString(),
    description: 'FogWindow replay evaluation on archived Open-Meteo forecasts. A model-on-model simulation, not observed fog.',
    api: {
      base: API_BASE,
      endpoint: '/api/plan?mode=replay&day=tomorrow',
      responseSchemas: schemaSummary(cases),
      fetchedBetween: [cases.map((c) => c.fetchedAt).filter(Boolean).sort()[0] ?? null,
        cases.map((c) => c.fetchedAt).filter(Boolean).sort().at(-1) ?? null],
    },
    config: {
      routes: ROUTES,
      primaryDates: PRIMARY_DATES,
      datesUsed: choice.dates,
      datesReplaced: choice.replaced,
      ruleOfThumb: RULE_OF_THUMB,
      deadlineToleranceMin: DEADLINE_TOLERANCE_MIN,
      deadlinePickOrder: ['denseKm asc', 'exposure asc', '|depart - preferred| asc', 'depart asc'],
      improvementDefinition: 'strictly fewer dense km (IMD levels 3-4) than the preferred departure A',
      minGapMs: MIN_GAP_MS,
      maxTotalRequests: MAX_TOTAL_REQUESTS,
    },
    requests: {
      total: log.length,
      byStatus: Object.fromEntries([...Map.groupBy(log, (e) => String(e.status ?? e.error))].map(([k, v]) => [k, v.length])),
      log: 'eval/cache/requests.jsonl',
    },
    summary: summarise(cases),
    byDate: groupRows(valid, (c) => c.tripDate).sort((a, b) => a.key.localeCompare(b.key)),
    byRoute: groupRows(valid, (c) => c.route),
    cases,
  };

  await writeFile(RESULTS_PATH, `${JSON.stringify(results, null, 2)}\n`);
  const markdown = renderMarkdown(results);
  const docUpdated = await refreshDoc(markdown);
  if (!docUpdated) process.stdout.write(`${markdown}\n`);
  const s = results.summary;
  process.stdout.write(
    `\n${s.validRouteDates}/${s.routeDatesPlanned} valid route-dates, ${s.candidatesEvaluated} departures scored, ` +
    `${results.requests.total} requests in total.\nWrote ${RESULTS_PATH}${docUpdated ? ` and refreshed ${DOC_PATH}` : ''}.\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`evaluate: ${err.stack ?? err.message}\n`);
  process.exitCode = 1;
});
