/**
 * Links to a plan. The query string is the request, exactly as the API gets it; the fragment
 * holds the trip's calendar date and the start being viewed:
 *   /?from=Delhi&to=Lucknow&day=tomorrow&…#on=2025-12-30&drive=2025-12-30T07:00
 * Browsers never send a fragment, so the selection can't split the API's cache. "Tomorrow" means
 * another day once midnight passes, which is why the date travels with the link.
 * Pure functions with no DOM access, so they can be checked in Node.
 */
import { IST_OFFSET_SECONDS, fmtClock, fmtDay, istDate } from './dom.js?v=10';
import { BUFFERS, MAX_FLEX_HOURS, tripAt } from './model.js?v=10';

const DAY = 86400;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const STAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/;

/** Unix time of "2025-12-30" or "2025-12-30T07:00" in India, or null when it isn't a real one. */
export function parseStamp(text) {
  const match = STAMP_PATTERN.exec(String(text ?? ''));
  if (!match) return null;
  const [, year, month, day, hour = '0', minute = '0'] = match;
  const ts = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)) / 1000 - IST_OFFSET_SECONDS;
  // Date.UTC rolls 31 February over into March, so the date has to come back unchanged.
  return istDate(ts) === `${year}-${month}-${day}` ? ts : null;
}

/** The query and fragment that reopen this plan on this drive. */
export function planUrl(base, params, plan, trip) {
  const on = istDate(plan.requestedDepart ?? plan.planned.depart);
  return `${base}?${params}#on=${on}&drive=${istDate(trip.depart)}T${fmtClock(trip.depart)}`;
}

/**
 * What a link's fragment asks for.
 * @returns {{ on: string|null, drive: number|null, hasDrive: boolean }} hasDrive with a null drive
 *   means the link named a start that isn't a real time.
 */
export function readFragment(hash) {
  const params = new URLSearchParams(String(hash ?? '').replace(/^#/, ''));
  const on = params.get('on');
  const drive = params.get('drive');
  return {
    on: on && DATE_PATTERN.test(on) && parseStamp(on) !== null ? on : null,
    drive: drive && !DATE_PATTERN.test(drive) ? parseStamp(drive) : null,
    hasDrive: params.has('drive'),
  };
}

/** Which choice in the form a link's date means now; none once that date has gone by. */
export function dayFor(on, nowTs) {
  const today = istDate(nowTs);
  if (on === today) return { status: 'ok', day: 'today' };
  if (on === istDate(nowTs + DAY)) return { status: 'ok', day: 'tomorrow' };
  return { status: on < today ? 'past' : 'future', day: null };
}

/** What each part of a link may hold: the choices the form and the API both have. */
const READABLE = [
  ['day', 'day', (v) => v === 'today' || v === 'tomorrow'],
  ['leave', 'start time', (v) => TIME_PATTERN.test(v)],
  ['flex', 'flexibility', (v) => /^\d{1,2}$/.test(v) && Number(v) <= MAX_FLEX_HOURS],
  ['arriveBy', 'arrive-by time', (v) => TIME_PATTERN.test(v)],
  ['buffer', 'buffer', (v) => BUFFERS.map(String).includes(v)],
  ['mode', 'forecast type', (v) => v === 'live' || v === 'replay'],
  ['replayDate', 'replay date', (v) => DATE_PATTERN.test(v) && parseStamp(v) !== null],
];

/**
 * Why a link can't be planned as it stands, or null when it can. Nothing is guessed: planning
 * another time or another day than the one that was shared has to be the reader's choice.
 * @returns {{ message: string, offerTomorrow: boolean }|null}
 */
export function linkProblem(params, { on }, nowTs) {
  const unreadable = READABLE.find(([key, , valid]) => params.get(key) && !valid(params.get(key)));
  if (unreadable) {
    return { message: `The ${unreadable[1]} in this link can't be read, so nothing was planned. Check the form, then try again.`, offerTomorrow: false };
  }
  if (params.get('mode') === 'replay' || !on) return null;
  const { status } = dayFor(on, nowTs);
  if (status === 'ok') return null;
  const date = fmtDay(parseStamp(on));
  return {
    message: status === 'past'
      ? `This link was for ${date}, which has passed, so nothing was planned.`
      : `This link is for ${date}. Live plans cover today and tomorrow, so nothing was planned.`,
    offerTomorrow: true,
  };
}

/**
 * The drive a plan opens on: the one the link names when this plan still has it, else the
 * recommendation. A start that is gone is reported, never swapped for another without saying so.
 * @returns {{ trip: object, shared: 'none'|'shown'|'missing' }}
 */
export function openingDrive(plan, wanted) {
  const lead = plan.recommended ?? plan.planned;
  if (!wanted?.hasDrive) return { trip: lead, shared: 'none' };
  const trip = tripAt(plan, wanted.drive);
  if (!trip) return { trip: lead, shared: 'missing' };
  return { trip, shared: trip.depart === lead.depart ? 'none' : 'shown' };
}
