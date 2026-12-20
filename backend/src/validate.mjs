import { UserError } from './errors.mjs';
import { addDays, istDateString, isRealDate } from './time.mjs';

const PLACE_PATTERN = /^[\p{L}\p{M}0-9 ,.'()-]{2,80}$/u;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAYS = Object.freeze({ today: 0, tomorrow: 1 });
const MODES = Object.freeze(['live', 'replay']);
const MAX_FLEX_HOURS = 12;
const DEFAULT_FLEX_HOURS = 6;
const DEFAULT_LEAVE = '05:00';
const EARLIEST_REPLAY_DATE = '2022-01-01';
const BUFFER_CHOICES = Object.freeze(['0', '15', '30', '60']);
const REPLAY_LAG_DAYS = 3;

/** A real dense-fog night over Delhi and the Yamuna/Agra-Lucknow expressways. */
export const DEFAULT_REPLAY_DATE = '2025-12-29';

function place(value, label) {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!PLACE_PATTERN.test(text)) {
    throw new UserError(`${label}: enter a town or city name (2 to 80 characters).`);
  }
  return text;
}

function clockMinutes(match) {
  return Number(match[1]) * 60 + Number(match[2]);
}

function leaveMinutes(value) {
  const match = TIME_PATTERN.exec(String(value ?? DEFAULT_LEAVE));
  if (!match) throw new UserError('Departure time must look like 05:30.');
  return clockMinutes(match);
}

// Optional fields: a missing or empty value (an empty form field) means "not set".
const isUnset = (value) => value == null || value === '';

/** Arrive-by clock time in IST, as minutes after midnight, or null when not set. */
function arriveByMinutes(value) {
  if (isUnset(value)) return null;
  const match = TIME_PATTERN.exec(String(value));
  if (!match) throw new UserError('Arrive-by time must look like 15:00.');
  return clockMinutes(match);
}

/** Safety buffer before the arrive-by time, in minutes (only used with arriveBy). */
function bufferMinutes(value) {
  if (isUnset(value)) return 0;
  if (!BUFFER_CHOICES.includes(String(value))) {
    throw new UserError('Buffer must be 0, 15, 30 or 60 minutes.');
  }
  return Number(value);
}

function dayOffset(value) {
  const key = value ?? 'tomorrow';
  if (!Object.hasOwn(DAYS, key)) throw new UserError('Day must be today or tomorrow.');
  return DAYS[key];
}

// Plain digits only: Number() would also accept '', '1e0', '0x3' and ' 3'.
const WHOLE_HOURS = /^\d{1,2}$/;

function flexHours(value) {
  if (value == null) return DEFAULT_FLEX_HOURS;
  if (!WHOLE_HOURS.test(value) || Number(value) > MAX_FLEX_HOURS) {
    throw new UserError(`Flexibility must be a whole number of hours from 0 to ${MAX_FLEX_HOURS}.`);
  }
  return Number(value);
}

function mode(value) {
  const m = value ?? 'live';
  if (!MODES.includes(m)) throw new UserError('Mode must be live or replay.');
  return m;
}

function replayDate(value, nowTs) {
  const date = String(value ?? DEFAULT_REPLAY_DATE);
  const latest = addDays(istDateString(nowTs), -REPLAY_LAG_DAYS);
  if (!DATE_PATTERN.test(date) || !isRealDate(date) || date < EARLIEST_REPLAY_DATE || date > latest) {
    throw new UserError(`Replay date must be between ${EARLIEST_REPLAY_DATE} and ${latest}.`);
  }
  return date;
}

/** Validate /api/plan query parameters. Throws UserError with a friendly message. */
export function parsePlanQuery(query, nowTs) {
  const q = query ?? {};
  const from = place(q.from, 'From');
  const to = place(q.to, 'To');
  if (from.toLowerCase() === to.toLowerCase()) {
    throw new UserError('From and To are the same place.');
  }
  const m = mode(q.mode);
  return Object.freeze({
    from,
    to,
    leaveMinutes: leaveMinutes(q.leave),
    dayOffset: dayOffset(q.day),
    flexHours: flexHours(q.flex),
    mode: m,
    replayDate: m === 'replay' ? replayDate(q.replayDate, nowTs) : null,
    arriveByMinutes: arriveByMinutes(q.arriveBy),
    bufferMin: bufferMinutes(q.buffer),
  });
}
