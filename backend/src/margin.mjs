/**
 * "More time to spare": a second on-time departure for people who would rather have
 * arrival margin than avoid the last few km of dense fog. Pure functions.
 *
 * The least foggy on-time start often arrives close to the deadline, so a small delay
 * breaks it. This looks for the least foggy start that still meets the deadline in most
 * of the tested what-ifs, does so more often than the recommendation, and arrives
 * noticeably earlier. It never replaces the recommendation, and more margin is not a
 * safety claim: the alternative usually meets more fog, which is why the cost is returned.
 */
import { compareTrips, round1 } from './fog.mjs';

/** Product choices, not safety limits: how many what-ifs must be on time, and the least extra margin. */
export const MARGIN_RULE = Object.freeze({ minOnTime: 5, minExtraMin: 10 });

const fullyChecked = (checks) => Boolean(checks) && checks.completeCount === checks.tested;

/**
 * @param {{ candidates: object[], stability: Record<string, object>, recommended: object|null, plannedDepart: number }} input
 *   candidates: complete trips with their deadline fields; stability: what-ifs keyed by departure;
 *   recommended: the least foggy on-time trip, or null when no start is on time.
 * @returns {object} status is one of:
 *   found             `depart` meets every rule and ranks first among those that do
 *   already-robust    the recommendation meets the deadline in every what-if
 *   none              no start meets the rules
 *   incomplete        the forecast doesn't cover the what-ifs needed to tell
 *   no-on-time-start  nothing meets the deadline, so there is nothing to improve on
 */
export function moreMargin({ candidates, stability, recommended, plannedDepart }) {
  const checksFor = (trip) => stability[String(trip.depart)];
  const own = recommended ? checksFor(recommended) : null;
  const result = (status, extra = {}) => ({
    status,
    depart: null,
    extraMarginMin: null,
    extraDenseKm: null,
    onTime: null,
    recommendedOnTime: own?.meetingDeadline ?? null,
    tested: own?.tested ?? null,
    rule: MARGIN_RULE,
    ...extra,
  });

  if (!recommended) return result('no-on-time-start');
  // Unknown what-ifs can't be compared, so the counts must cover all of them on both sides.
  if (!fullyChecked(own)) return result('incomplete');
  if (own.meetingDeadline === own.tested) return result('already-robust');

  const roomier = candidates.filter(
    (trip) => trip.meetsDeadline === true && trip.slackMin - recommended.slackMin >= MARGIN_RULE.minExtraMin,
  );
  const qualifying = roomier.filter((trip) => {
    const checks = checksFor(trip);
    return fullyChecked(checks) &&
      checks.meetingDeadline >= MARGIN_RULE.minOnTime &&
      checks.meetingDeadline > own.meetingDeadline;
  });
  if (qualifying.length === 0) {
    return result(roomier.every((trip) => fullyChecked(checksFor(trip))) ? 'none' : 'incomplete');
  }

  const pick = qualifying.reduce((best, trip) => (compareTrips(trip, best, plannedDepart) < 0 ? trip : best));
  return result('found', {
    depart: pick.depart,
    extraMarginMin: pick.slackMin - recommended.slackMin,
    extraDenseKm: round1(pick.denseKm - recommended.denseKm),
    onTime: checksFor(pick).meetingDeadline,
  });
}
