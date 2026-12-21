/**
 * Result views built from the plan model: the verdict, comparison cards, "why", the fog timeline
 * and the robustness checks. Every number reaches the page through text nodes.
 */
import { LEVELS, clockParts, el, fmtDay, fmtDuration, fmtKm, fmtTime, fmtTimeOn, fmtTimeRange } from './dom.js?v=8';
import {
  byDeadline, deadlineStatus, explainChoice, gapMessage, isNegligible, kmChange, longestDense, percentLess, placeName,
  planOnTime, recommendedTrip, stabilityFor, tripAt,
} from './model.js?v=8';

export const UNKNOWN_STYLE = Object.freeze({ label: 'No forecast', color: '#8a93a6' });
const levelLabel = (level) => (level == null ? UNKNOWN_STYLE.label : LEVELS[level]?.label ?? UNKNOWN_STYLE.label);

// ---------- verdict ----------

function kmStat(label, trip, key, base, note = null) {
  if (!trip.complete) return { label, value: '—', note: 'incomplete forecast' };
  const stat = { label, value: fmtKm(trip[key]), note };
  if (base && base !== trip && base.complete) {
    const change = kmChange(base[key], trip[key]);
    return { ...stat, was: fmtKm(base[key]), change: change.text, good: change.kind === 'down', bad: change.kind === 'up' };
  }
  return { ...stat, good: Math.round(trip[key]) === 0 };
}

function tripStats(trip, base = null) {
  const compared = base && base !== trip;
  return [
    kmStat('Dense fog', trip, 'denseKm', base),
    kmStat('Moderate or worse', trip, 'fogKm', base),
    kmStat('Any fog', trip, 'allFogKm', base, Math.round(trip.shallowKm) > 0 ? `incl. ${fmtKm(trip.shallowKm)} shallow` : null),
    {
      label: 'You arrive',
      value: fmtTime(trip.arrive),
      note: `${fmtDay(trip.arrive)} · ${fmtDuration(trip.durationMin)} drive`,
      was: compared ? fmtTime(base.arrive) : null,
    },
  ];
}

function savingFor(p, pick) {
  if (!p.complete || !pick.complete) return null;
  for (const [key, what] of [['denseKm', 'dense fog'], ['fogKm', 'moderate or worse fog'], ['allFogKm', 'fog of any kind']]) {
    const change = kmChange(p[key], pick[key]);
    if (change.kind === 'down') return { km: change.km, what };
  }
  return null;
}

function remainingSign(trip) {
  if (Math.round(trip.allFogKm) === 0) return ['NO FOG FORECAST', 'green'];
  if (Math.round(trip.denseKm) === 0) return ['NO DENSE FOG', 'green'];
  return ['DRIVE SLOW', 'amber'];
}

const leaveSign = (ts) => {
  const { clock, period } = clockParts(ts);
  return `LEAVE ${clock} ${period}`;
};

/** The headline answer, picked from the numbers. */
export function verdictModel(plan) {
  const p = plan.planned;
  const pick = recommendedTrip(plan);
  const at = (ts) => fmtTimeOn(ts, p.depart);
  const dest = placeName(plan.to);
  const gap = gapMessage(p);
  if (!plan.usable.length) {
    return {
      tone: 'none', label: 'No forecast yet', at: null, sign: ['NO FORECAST', 'amber'],
      headline: 'The forecast does not cover this drive yet.',
      detail: 'Forecasts reach about two days ahead. Try an earlier start, or a shorter window.',
      gap, stats: [], saving: null,
    };
  }
  if (plan.deadline && !pick) {
    const early = tripAt(plan, plan.recommendations.earliestArrival);
    return {
      tone: 'late', label: 'Earliest arrival', at: early?.depart ?? null, sign: ['RUNNING LATE', 'red'],
      headline: `No start time gets you to ${dest} ${byDeadline(plan.deadline, at)}.`,
      detail: early
        ? `The earliest arrival is ${at(early.arrive)}, leaving at ${at(early.depart)}: ${deadlineStatus(early, plan.deadline)}. Widen your window or move your deadline.`
        : 'Widen your window or move your deadline.',
      gap, stats: early ? tripStats(early) : [], saving: null,
    };
  }
  if (!p.complete) {
    return {
      tone: 'go', label: 'Leave at', at: pick.depart, sign: [leaveSign(pick.depart), 'green'],
      headline: `Leave at ${at(pick.depart)}. Your ${at(p.depart)} plan runs past the forecast.`,
      detail: `Of the start times with a full forecast, this one meets the least fog. You arrive ${at(pick.arrive)}${plan.deadline ? `, ${deadlineStatus(pick, plan.deadline)}` : ''}.`,
      gap, stats: tripStats(pick), saving: null,
    };
  }
  if (pick.depart === p.depart || (isNegligible(p, pick) && planOnTime(p, plan.deadline))) {
    const same = pick.depart === p.depart;
    const clean = Math.round(p.allFogKm) === 0;
    return {
      tone: clean ? 'clear' : 'warn',
      label: same ? 'Your start' : 'Your start works',
      at: p.depart,
      sign: remainingSign(p),
      headline: same
        ? `${at(p.depart)} is already your best ${plan.deadline ? 'on-time ' : ''}start.`
        : `${at(p.depart)} is about as good as any start.`,
      detail: clean
        ? `No fog is forecast on your ${fmtKm(plan.route.distanceKm)} drive. You should arrive around ${at(p.arrive)}${plan.deadline ? `, ${deadlineStatus(p, plan.deadline)}` : ''}.`
        : `Expect about ${fmtKm(p.denseKm)} of dense fog and ${fmtKm(p.fogKm)} moderate or worse. ${same ? `Moving your start within ±${plan.flexHours} h doesn't meet less fog${plan.deadline ? ' and still arrive in time' : ''}` : `Leaving at ${at(pick.depart)} changes the fog by less than 1 km`}, so drive slowly with low beams.`,
      gap: null, stats: tripStats(p), saving: null,
    };
  }
  const change = kmChange(p.denseKm, pick.denseKm);
  const moderate = kmChange(p.fogKm, pick.fogKm);
  const arrival = Math.floor(pick.arrive / 60) - Math.floor(p.arrive / 60);
  const arrivalText = arrival === 0 ? 'at the same time as planned' : `${fmtDuration(arrival)} ${arrival > 0 ? 'later' : 'earlier'} than planned`;
  return {
    tone: 'go', label: 'Leave at', at: pick.depart, sign: [leaveSign(pick.depart), 'green'],
    headline: `Leave at ${at(pick.depart)} instead of ${at(p.depart)}.`,
    detail: `Dense fog ${change.kind === 'same' ? `unchanged at ${fmtKm(pick.denseKm)}` : `${change.text} (${fmtKm(p.denseKm)} → ${fmtKm(pick.denseKm)})`}; moderate or worse ${moderate.text}. You arrive ${at(pick.arrive)}, ${arrivalText}${plan.deadline ? `, ${deadlineStatus(pick, plan.deadline)}` : ''}.`,
    gap: null, stats: tripStats(pick, p), saving: savingFor(p, pick),
  };
}

export function answerBlock(v) {
  const label = el('p', { class: 'answer-label', text: v.label });
  if (v.at == null) return el('div', { class: 'answer' }, label, el('p', { class: 'answer-time', text: '--:--' }));
  const { clock, period } = clockParts(v.at);
  return el('div', { class: 'answer' },
    label,
    el('p', { class: 'answer-time' }, el('span', { text: clock }), el('span', { class: 'answer-period', text: period })),
    el('p', { class: 'answer-day', text: fmtDay(v.at) }));
}

export function statsList(stats) {
  return el('dl', { class: 'stats' }, stats.map((s) => el('div', { class: 'stat' },
    el('dt', { text: s.label }),
    el('dd', {},
      el('span', { class: `stat-value${s.good ? ' is-good' : ''}${s.bad ? ' is-bad' : ''}`, text: s.value }),
      s.note ? el('span', { class: 'stat-note', text: s.note }) : null,
      s.was ? el('span', { class: 'stat-was' }, 'Your plan: ', s.change === 'unchanged' ? el('span', { text: s.was }) : el('s', { text: s.was }),
        s.change ? ` · ${s.change}` : '') : null))));
}

// ---------- comparison cards ----------

/** "Your plan" / "Best before your deadline" / "Least fog", one card per distinct start. */
export function compareModel(plan) {
  const r = plan.recommendations;
  const entries = [
    { key: 'plan', title: 'Your plan', trip: plan.planned },
    plan.deadline ? { key: 'deadline', title: 'Best before your deadline', trip: tripAt(plan, r.withinDeadline) } : null,
    plan.deadline && !r.withinDeadline ? { key: 'earliest', title: 'Earliest arrival', trip: tripAt(plan, r.earliestArrival) } : null,
    { key: 'least', title: 'Least fog', trip: tripAt(plan, r.lowestExposure) },
  ].filter((e) => e?.trip);
  const cards = [];
  for (const entry of entries) {
    const same = cards.find((c) => c.trip.depart === entry.trip.depart);
    if (same) same.titles.push(entry.title);
    else cards.push({ key: entry.key, titles: [entry.title], trip: entry.trip });
  }
  const recommended = recommendedTrip(plan)?.depart;
  return cards.map((c) => ({ ...c, recommended: c.trip.depart === recommended }));
}

function cardRows(plan, trip) {
  const p = plan.planned;
  const rows = [];
  if (trip.complete) {
    const pct = p.complete && trip !== p ? percentLess(p.denseKm, trip.denseKm) : null;
    let denseNote = '';
    if (trip !== p && p.complete) {
      if (Math.round(p.denseKm) === 0 && Math.round(trip.denseKm) === 0) denseNote = 'none in either';
      else if (pct === null) denseNote = kmChange(p.denseKm, trip.denseKm).text;
      else if (Math.round(trip.denseKm) === 0) denseNote = `none, against ${fmtKm(p.denseKm)} in your plan`;
      else if (pct > 0) denseNote = `${pct}% less than your plan`;
      else if (pct < 0) denseNote = `${-pct}% more than your plan`;
      else denseNote = 'same as your plan';
    }
    rows.push(['Dense fog', fmtKm(trip.denseKm), denseNote]);
    rows.push(['Any fog', fmtKm(trip.allFogKm), Math.round(trip.shallowKm) > 0 ? `incl. ${fmtKm(trip.shallowKm)} shallow` : '']);
  } else {
    rows.push(['Fog totals', 'Incomplete', `no forecast for ${fmtKm(trip.unknownKm)}`]);
  }
  rows.push(['Drive', fmtDuration(trip.durationMin), '']);
  if (plan.deadline && Number.isFinite(trip.slackMin)) {
    const slack = trip.slackMin;
    const note = slack > 0 ? `${fmtDuration(slack)} spare` : slack === 0 ? 'no minutes spare' : `by ${fmtDuration(-slack)}`;
    const buffer = plan.deadline.bufferMin ? `, with your ${plan.deadline.bufferMin} min buffer` : '';
    rows.push(['Deadline', trip.meetsDeadline ? 'On time' : 'Late', `${note}${buffer}`]);
  }
  if (trip !== p) {
    const arrival = Math.floor(trip.arrive / 60) - Math.floor(p.arrive / 60);
    rows.push(['Arrival', arrival === 0 ? 'Same time' : `${fmtDuration(arrival)} ${arrival > 0 ? 'later' : 'earlier'}`, 'than your plan']);
  }
  return rows;
}

export function renderCompare(box, plan, onShow) {
  const cards = compareModel(plan);
  if (cards.length < 2) {
    box.hidden = true;
    box.replaceChildren();
    return;
  }
  box.hidden = false;
  const p = plan.planned;
  box.replaceChildren(...cards.map((card) => {
    const { trip } = card;
    const late = plan.deadline && trip.meetsDeadline === false;
    const show = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: 'Show this drive', onclick: () => onShow(trip) });
    return el('article', { class: `option card${card.recommended ? ' is-recommended' : ''}${late ? ' is-late' : ''}`, 'aria-label': `${card.titles.join(', ')}: leave ${fmtTimeOn(trip.depart, p.depart)}` },
      el('header', { class: 'option-head' },
        el('p', { class: 'option-title', text: card.titles.join(' · ') }),
        card.recommended ? el('span', { class: 'badge', text: 'Recommended' }) : null),
      el('p', { class: 'option-times' },
        el('span', { class: 'option-depart', text: fmtTimeOn(trip.depart, p.depart) }),
        el('span', { class: 'option-arrow', 'aria-hidden': 'true', text: '→' }),
        el('span', { class: 'option-arrive', text: `arrive ${fmtTimeOn(trip.arrive, p.depart)}` })),
      el('dl', { class: 'option-rows' }, cardRows(plan, trip).map(([k, v, note]) => el('div', {},
        el('dt', { text: k }),
        el('dd', {}, el('strong', { text: v }), note ? el('span', { text: ` ${note}` }) : null)))),
      show);
  }));
}

// ---------- why ----------

export function renderWhy(box, plan) {
  const why = explainChoice(plan);
  box.replaceChildren(...[
    el('header', { class: 'card-head' },
      el('p', { class: 'eyebrow', text: 'Why this departure?' }),
      el('h2', { id: 'why-title', class: 'why-lead', text: why.lead })),
    why.facts.length ? el('ul', { class: 'why-facts' }, why.facts.map((fact) => el('li', { text: fact }))) : null,
    why.remaining ? el('p', { class: 'why-remaining', text: why.remaining }) : null,
    el('p', { class: 'why-note', text: 'How this is worked out: each start is driven through the hourly forecast for every stretch, slowing to 90% of normal speed in shallow fog, 70% in moderate, 50% in dense and 35% in very dense fog, with no stops. Forecasts can be wrong, so drive to what you see.' }),
  ].filter(Boolean));
}

// ---------- fog timeline ----------

function visibilityText(s) {
  if (s.level == null) return 'no forecast data';
  if (!Number.isFinite(s.minVisibilityM)) return 'visibility not given';
  if (s.minVisibilityM >= 1000 && s.level > 0) return 'fog likely from humid, calm air';
  return s.minVisibilityM >= 1000
    ? `visibility over ${Math.floor(s.minVisibilityM / 1000)} km`
    : `visibility down to ${Math.round(s.minVisibilityM)} m`;
}

/** Fog stretches (shallow and worse, plus gaps) for the selected drive. */
export function fogStretches(trip) {
  return (trip.stretches ?? []).filter((s) => s.level == null || s.level > 0);
}

export function timelineSummary(trip) {
  const longest = longestDense(trip);
  if (longest) {
    return `Longest dense stretch: km ${Math.round(longest.fromKm)}–${Math.round(longest.toKm)}, about ${fmtTimeRange(longest.enter, longest.exit)}.`;
  }
  const stretches = fogStretches(trip);
  if (!stretches.length) return 'No fog is forecast anywhere on this drive at this start time.';
  if (stretches.every((s) => s.level == null)) return 'No dense fog in the forecast, but part of the drive has no forecast at all.';
  return 'No dense fog is forecast on this drive. Lighter fog may remain on the stretches below.';
}

function routeBar(trip, total, highlighted) {
  const bar = el('div', { class: 'route-bar', 'aria-hidden': 'true' });
  for (const s of trip.stretches ?? []) {
    const seg = el('span', { class: `route-seg${s.level == null ? ' is-unknown' : ''}${highlighted && s.fromKm === highlighted.fromKm ? ' is-on' : ''}` });
    seg.style.setProperty('--w', `${(((s.toKm - s.fromKm) / (total || 1)) * 100).toFixed(2)}%`);
    if (s.level != null) seg.style.setProperty('--c', LEVELS[s.level].color);
    bar.append(seg);
  }
  return bar;
}

/**
 * @param {HTMLElement} box
 * @param {object} trip The selected drive.
 * @param {{ total: number, highlighted: object|null, onPick: (s: object|null) => void }} opts
 */
export function renderTimeline(box, trip, { total, highlighted, onPick }) {
  const stretches = fogStretches(trip);
  const items = stretches.map((s) => {
    const on = highlighted && highlighted.fromKm === s.fromKm && highlighted.toKm === s.toKm;
    const level = el('span', { class: `tl-level${s.level == null ? ' is-unknown' : ''}`, text: levelLabel(s.level) });
    if (s.level != null) level.style.setProperty('--c', LEVELS[s.level].color);
    const extraMin = Math.round(s.delayMin || 0);
    const extra = s.level != null && extraMin > 0 ? `about ${extraMin} min extra` : null;
    return el('li', {},
      el('button', {
        type: 'button', class: `tl-item${on ? ' is-on' : ''}`, 'aria-pressed': String(Boolean(on)),
        onclick: () => onPick(on ? null : s),
      },
      el('span', { class: 'tl-km', text: `km ${Math.round(s.fromKm)}–${Math.round(s.toKm)}` }),
      level,
      el('span', { class: 'tl-time', text: fmtTimeRange(s.enter, s.exit) }),
      el('span', { class: 'tl-vis', text: visibilityText(s) }),
      extra ? el('span', { class: 'tl-extra', text: extra }) : null));
  });
  // replaceChildren would print a null as the text "null", so drop the missing parts first.
  box.replaceChildren(...[
    el('p', { class: 'tl-summary', text: timelineSummary(trip) }),
    routeBar(trip, total, highlighted),
    items.length ? el('ol', { class: 'tl-list' }, items) : null,
    items.length ? el('p', { class: 'hint', text: 'Tap a stretch to light it up on the map and the chart. Times are when you would reach and leave it.' }) : null,
  ].filter(Boolean));
}

// ---------- robustness ----------

/** Shows the API's what-if checks for the selected (or recommended) start; hides itself without them. */
export function renderRobustness(section, body, plan, trip) {
  const target = stabilityFor(plan, trip.depart) ? trip : recommendedTrip(plan) ?? plan.planned;
  const s = stabilityFor(plan, target.depart);
  if (!s) {
    section.hidden = true;
    body.replaceChildren();
    return;
  }
  section.hidden = false;
  const p = plan.planned;
  const lines = [];
  if (plan.deadline) lines.push(`${s.meeting} of ${s.tested} tested scenarios still arrive by ${fmtTimeOn(plan.deadline.arriveByTs, p.depart)}.`);
  else lines.push(`${s.tested} scenarios tested.`);
  if (Number.isFinite(s.arriveMin) && Number.isFinite(s.arriveMax)) lines.push(`Arrival between ${fmtTimeOn(s.arriveMin, p.depart)} and ${fmtTimeOn(s.arriveMax, p.depart)}.`);
  if (Number.isFinite(s.denseMin) && Number.isFinite(s.denseMax)) {
    lines.push(Math.round(s.denseMin) === Math.round(s.denseMax) ? `Dense fog stays at ${fmtKm(s.denseMin)}.` : `Dense fog between ${fmtKm(s.denseMin)} and ${fmtKm(s.denseMax)}.`);
  }
  const worst = s.worst && s.worst.id !== 'baseline'
    ? `${s.worst.words}: arrive ${Number.isFinite(s.worst.arrive) ? fmtTimeOn(s.worst.arrive, p.depart) : 'later'}, ${Number.isFinite(s.worst.denseKm) ? `${fmtKm(s.worst.denseKm)} dense` : 'fog unknown'}${s.worst.complete === false ? ' (incomplete forecast)' : ''}.`
    : null;
  const tone = s.verdict.startsWith('Stable') ? 'good' : s.verdict.startsWith('Limited') ? 'none' : 'warn';
  body.replaceChildren(...[
    el('p', { class: `robust-verdict is-${tone}`, text: `${s.verdict} · leaving ${fmtTimeOn(target.depart, p.depart)}` }),
    el('ul', { class: 'robust-lines' }, lines.map((line) => el('li', { text: line }))),
    worst ? el('p', { class: 'robust-worst' }, el('strong', { text: 'Worst tested case. ' }), worst) : null,
    el('details', { class: 'robust-all' },
      el('summary', { text: 'Every scenario' }),
      el('ul', {}, s.scenarios.map((sc) => el('li', {
        text: `${sc.words}: arrive ${Number.isFinite(sc.arrive) ? fmtTimeOn(sc.arrive, p.depart) : '—'}, ${Number.isFinite(sc.denseKm) ? `${fmtKm(sc.denseKm)} dense` : 'fog unknown'}${plan.deadline && typeof sc.meetsDeadline === 'boolean' ? (sc.meetsDeadline ? ', on time' : ', late') : ''}${sc.complete === false ? ', incomplete forecast' : ''}.`,
      })))),
    el('p', { class: 'hint', text: 'These are what-if checks on the same forecast, not probabilities.' }),
  ].filter(Boolean));
}

// ---------- legend ----------

/** Fog keys for the chart (LED brightness) or the map (colours), plus "No forecast". */
export function legendKeys(kind) {
  const fog = LEVELS.slice(kind === 'map' ? 0 : 1).map((level) => {
    const dot = el('span', { class: kind === 'map' ? 'legend-swatch' : 'legend-dot', 'aria-hidden': 'true' });
    if (kind === 'map') dot.style.setProperty('--c', level.color);
    else dot.style.setProperty('--a', String(level.dot));
    return el('span', { class: 'key' }, dot, `${level.label} (${level.range})`);
  });
  const unknown = el('span', { class: 'key' }, el('span', { class: kind === 'map' ? 'legend-swatch is-unknown' : 'legend-dot is-unknown', 'aria-hidden': 'true' }), UNKNOWN_STYLE.label);
  return [...fog, unknown];
}
