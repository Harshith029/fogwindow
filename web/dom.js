/**
 * Shared constants, IST formatters and a tiny DOM builder for the FogWindow web app.
 * Text always enters the DOM through text nodes, never innerHTML, so place names
 * returned by the API cannot inject markup.
 */
export const TZ = 'Asia/Kolkata';
export const IST_OFFSET_SECONDS = 19800;
export const REPLAY_DATE = '2025-12-29';

/** IMD fog levels. The index is the level number the API returns; `dot` is LED brightness. */
export const LEVELS = Object.freeze([
  Object.freeze({ label: 'Clear', range: 'over 1 km', color: '#3ddc97', dot: 0 }),
  Object.freeze({ label: 'Shallow fog', range: '500 m to 1 km', color: '#93a8ff', dot: 0.22 }),
  Object.freeze({ label: 'Moderate fog', range: '200 to 500 m', color: '#ffc44d', dot: 0.45 }),
  Object.freeze({ label: 'Dense fog', range: '50 to 200 m', color: '#ff8a3d', dot: 0.72 }),
  Object.freeze({ label: 'Very dense fog', range: 'under 50 m', color: '#ff4d5e', dot: 0.95 }),
]);

const timeFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });
// hourCycle h23, not hour12:false, so midnight prints as 00:00 rather than 24:00.
const clockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
const shortDayFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, day: 'numeric', month: 'short' });
const dateFmt = new Intl.DateTimeFormat('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

const toDate = (ts) => new Date(ts * 1000);

/** @param {number} ts Unix seconds. @returns {string} e.g. "10:30 am" */
export const fmtTime = (ts) => timeFmt.format(toDate(ts));
/** @param {number} ts Unix seconds. @returns {string} e.g. "05:30" */
export const fmtClock = (ts) => clockFmt.format(toDate(ts));
/** @param {number} ts Unix seconds. @returns {string} e.g. "Tue, 30 Dec" */
export const fmtDay = (ts) => dayFmt.format(toDate(ts));
/** @param {number} ts Unix seconds. @returns {string} e.g. "30 Dec" */
export const fmtShortDay = (ts) => shortDayFmt.format(toDate(ts));
/** @param {number} ts Unix seconds. @returns {string} e.g. "Tue, 30 Dec, 2025" */
export const fmtDate = (ts) => dateFmt.format(toDate(ts));
export const fmtWhen = (ts) => `${fmtDay(ts)}, ${fmtTime(ts)}`;
export const fmtKm = (km) => `${Math.round(km)} km`;
/** @param {number} ts Unix seconds. @returns {string} the IST calendar date, e.g. "2025-12-30" */
export const istDate = (ts) => new Date((ts + IST_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);
/** "7:30 am", or "11:00 pm on Mon, 29 Dec" when `ts` falls on a different IST date from `refTs`. */
export const fmtTimeOn = (ts, refTs) => (istDate(ts) === istDate(refTs) ? fmtTime(ts) : `${fmtTime(ts)} on ${fmtDay(ts)}`);

/**
 * Every estimated time on the page is rounded up to the next whole minute, here and nowhere else.
 * The API compares arrivals with the deadline to the second, so rounding down could show a 2:45 pm
 * arrival against a 2:45 pm deadline for a drive that misses it by 29 seconds. Whole minutes,
 * such as start times and deadlines, come out unchanged.
 */
export const etaMinute = (ts) => Math.ceil(ts / 60) * 60;
export const fmtEta = (ts) => fmtTime(etaMinute(ts));
export const fmtEtaOn = (ts, refTs) => fmtTimeOn(etaMinute(ts), refTs);

/**
 * "6:40–7:30 am" for two estimated times: the first period is dropped when both share it.
 * `dated` adds the day, for drives that cross midnight.
 */
export function fmtEtaRange(a, b, { dated = false } = {}) {
  const [from, to] = [etaMinute(a), etaMinute(b)];
  if (dated && istDate(from) !== istDate(to)) {
    return `${fmtTime(from)}, ${fmtShortDay(from)} – ${fmtTime(to)}, ${fmtShortDay(to)}`;
  }
  // Some engines put a narrow no-break space before am/pm, which \s also matches.
  const [fromClock, fromPeriod] = fmtTime(from).split(/\s+/);
  const toPeriod = fmtTime(to).split(/\s+/)[1];
  const range = `${fromPeriod && fromPeriod === toPeriod ? fromClock : fmtTime(from)}–${fmtTime(to)}`;
  return dated ? `${range}, ${fmtShortDay(from)}` : range;
}

/** @param {number} minutes @returns {string} e.g. "5 h 38 min" */
export function fmtDuration(minutes) {
  const total = Math.round(Math.abs(minutes));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours && mins) return `${hours} h ${mins} min`;
  return hours ? `${hours} h` : `${mins} min`;
}

/**
 * Splits a time into the clock face and the AM/PM marker for the big LED readout.
 * @param {number} ts Unix seconds.
 * @returns {{ clock: string, period: string }}
 */
export function clockParts(ts) {
  const parts = timeFmt.formatToParts(toDate(ts));
  const part = (type) => parts.find((p) => p.type === type)?.value ?? '';
  return { clock: `${part('hour')}:${part('minute')}`, period: part('dayPeriod').toUpperCase() };
}

export const $ = (selector, root = document) => root.querySelector(selector);

export const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Builds an element. `class` sets className, `text` sets textContent, `on<event>` takes a
 * listener function; any other key becomes an attribute. Null or false values are skipped.
 * @param {string} tag
 * @param {Record<string, unknown>} [attrs]
 * @param {...unknown} children Nodes, strings, numbers or arrays of them; null/false are skipped.
 * @returns {HTMLElement}
 */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = String(value);
    else if (key === 'text') node.textContent = String(value);
    else if (key.startsWith('on')) {
      if (typeof value === 'function') node.addEventListener(key.slice(2), value);
    } else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : String(child));
  }
  return node;
}
