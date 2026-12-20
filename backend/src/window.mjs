/**
 * The departure window and the arrival deadline, in unix seconds.
 * Pure functions, checked before any network call.
 */
import { UserError } from './errors.mjs';
import { SECONDS_PER_DAY } from './time.mjs';

export const STEP_MINUTES = 30;

/**
 * The requested window [requested - flex, requested + flex], in STEP_MINUTES slots.
 * It is never moved: if every slot is already before now, that is the user's to fix.
 */
export function departureWindow({ requestedTs, flexHours, nowTs, stepMinutes = STEP_MINUTES }) {
  const step = stepMinutes * 60;
  const span = Math.round((flexHours * 3600) / step);
  const start = requestedTs - span * step;
  const end = requestedTs + span * step;
  if (end < nowTs) {
    throw new UserError('That departure window has already passed. Pick a later time or tomorrow.');
  }
  return Object.freeze({ start, end, stepMin: stepMinutes });
}

/**
 * The deadline is the first arriveBy (IST clock time) after the preferred departure:
 * on the leave day, or the next day when arriveBy is at or before the leave time.
 * latestArrival = deadline - buffer. Null when no arriveBy was given.
 */
export function resolveDeadline({ requestedTs, leaveMinutes, arriveByMinutes, bufferMin }) {
  if (arriveByMinutes == null) return null;
  const leaveDayStart = requestedTs - leaveMinutes * 60;
  const sameDay = leaveDayStart + arriveByMinutes * 60;
  const arriveBy = arriveByMinutes > leaveMinutes ? sameDay : sameDay + SECONDS_PER_DAY;
  return Object.freeze({ arriveBy, bufferMin, latestArrival: arriveBy - bufferMin * 60 });
}
