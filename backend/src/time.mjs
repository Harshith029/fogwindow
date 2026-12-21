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

/**
 * An estimated arrival rounded up to the next whole minute, as the web app shows it.
 * Rounding down could print the deadline's own time for a drive that misses it by seconds.
 */
export const etaMinute = (ts) => Math.ceil(ts / 60) * 60;

/** HH:MM, plus the date when it falls on another day than refTs: "23:30 on 2025-12-29". */
export function istClockOn(ts, refTs) {
  const day = istDateString(ts);
  return day === istDateString(refTs) ? istClock(ts) : `${istClock(ts)} on ${day}`;
}
