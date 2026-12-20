/** India Standard Time helpers. IST is UTC+05:30 all year (no daylight saving). */
export const IST_OFFSET_SECONDS = 19800;
export const SECONDS_PER_DAY = 86400;

/** YYYY-MM-DD of a unix time, as seen in India. */
export function istDateString(ts) {
  return new Date((ts + IST_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);
}

/** Unix time of 00:00 IST on a YYYY-MM-DD date. */
export function istMidnightTs(dateString) {
  const [y, m, d] = dateString.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 1000 - IST_OFFSET_SECONDS;
}

export function addDays(dateString, days) {
  const [y, m, d] = dateString.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function isRealDate(dateString) {
  const [y, m, d] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.toISOString().slice(0, 10) === dateString;
}

/** HH:MM of a unix time, as seen in India. */
export function istClock(ts) {
  return new Date((ts + IST_OFFSET_SECONDS) * 1000).toISOString().slice(11, 16);
}
