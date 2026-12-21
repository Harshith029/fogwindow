/**
 * Result views built from the plan model: the verdict, comparison cards, the selected drive, "why",
 * the fog timeline and the what-if checks. Every number reaches the page through text nodes.
 */
import {
  LEVELS, clockParts, el, etaMinute, fmtDay, fmtDuration, fmtEta, fmtEtaOn, fmtEtaRange, fmtKm, fmtTime,
} from './dom.js?v=10';
import {
  arrivalShift, arrivalText, byDeadline, checksSummary, crossesMidnight, deadlineStatus, explainChoice, fogSaving, gapMessage, isNegligible,
  kmChange, longestDense, marginOption, namesFor, nightNote, percentLess, placeName, planOnTime, practicalTrade,
  recommendedTrip, shiftText, spareClause, stabilityFor, tripAt,
} from './model.js?v=10';

export const UNKNOWN_STYLE = Object.freeze({ label: 'No forecast', color: '#8a93a6' });
const levelLabel = (level) => (level == null ? UNKNOWN_STYLE.label : LEVELS[level]?.label ?? UNKNOWN_STYLE.label);

/** From this many minutes later than planned, the page points at the arrive-by option. */
const LATE_ENOUGH_TO_ASK_MIN = 60;

/** "View 7:00 am drive": the same button wherever a start is offered. markViewing() keeps its state. */
const viewButton = (trip, onShow) => el('button', {
  type: 'button', class: 'btn btn-ghost btn-sm', 'data-view': trip.depart, 'aria-pressed': 'false',
  text: `View ${fmtTime(trip.depart)} drive`, onclick: () => onShow(trip),
});

// ---------- verdict ----------

function kmStat(label, trip, key, { base = null, saving = null, note = null } = {}) {
  if (!trip.complete) return { label, value: '—', note: 'incomplete forecast' };
  const stat = { label, value: fmtKm(trip[key]), note };
  if (!base?.complete || base === trip) return { ...stat, good: Math.round(trip[key]) === 0 };
  const change = kmChange(base[key], trip[key]);
  return {
    ...stat,
    was: fmtKm(base[key]),
    same: change.kind === 'same',
    // The saving line above the numbers already gives this change, so it isn't said twice.
    change: saving?.key === key ? null : change.text,
    good: change.kind === 'down',
    bad: change.kind === 'up',
  };
}

function deadlineStat(plan, trip) {
  const { deadline } = plan;
  if (!deadline || !Number.isFinite(trip.slackMin)) return null;
  const late = trip.slackMin < 0;
  const spare = trip.slackMin === 0 ? 'No minutes spare' : `${fmtDuration(trip.slackMin)} ${late ? 'late' : 'spare'}`;
  return {
    label: `Deadline ${fmtEtaOn(deadline.arriveByTs, plan.planned.depart)}`,
    value: spare,
    note: `${late ? 'misses it' : 'on time'}${deadline.bufferMin ? `, with your ${deadline.bufferMin} min buffer` : ''}`,
    good: !late,
    bad: late,
  };
}

function tripStats(plan, trip, { base = null, saving = null } = {}) {
  const compared = base?.complete && base !== trip;
  const deadline = deadlineStat(plan, trip);
  const shallow = Math.round(trip.shallowKm) > 0 ? `incl. ${fmtKm(trip.shallowKm)} shallow` : null;
  return [
    kmStat('Dense fog', trip, 'denseKm', { base, saving }),
    deadline ? null : kmStat('Moderate or worse', trip, 'fogKm', { base, saving }),
    kmStat('Any fog', trip, 'allFogKm', { base, saving, note: shallow }),
    !trip.complete ? { label: 'You arrive', value: '—', note: 'needs a full forecast' } : {
      label: 'You arrive',
      value: fmtEta(trip.arrive),
      note: `${fmtDay(etaMinute(trip.arrive))} · ${fmtDuration(trip.durationMin)} drive`,
      was: compared ? fmtEtaOn(base.arrive, etaMinute(trip.arrive)) : null,
    },
    deadline,
  ].filter(Boolean);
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

/** The answer when your own start is the one to keep. */
function keepPlanVerdict(plan, at) {
  const p = plan.planned;
  const pick = recommendedTrip(plan);
  const [clean, noDense] = [Math.round(p.allFogKm) === 0, Math.round(p.denseKm) === 0];
  const arrive = `You should arrive around ${at(p.arrive)}${spareClause(p, plan.deadline)}.`;
  let fog = `Expect about ${fmtKm(p.denseKm)} of dense fog and ${fmtKm(p.fogKm)} moderate or worse, so drive slowly with low beams.`;
  if (clean) fog = `No fog is forecast on your ${fmtKm(plan.route.distanceKm)} drive.`;
  else if (noDense) fog = `Your original departure already avoids dense fog. Lighter fog is forecast on ${fmtKm(p.allFogKm)}.`;
  const window = plan.keepsPlan
    ? `Leaving at ${at(pick.depart)} changes the fog by less than 1 km.`
    : `Moving your start within ±${plan.flexHours} h doesn't meet less fog${plan.deadline ? ' and still arrive in time' : ''}.`;
  return {
    tone: clean || noDense ? 'clear' : 'warn',
    label: plan.keepsPlan ? 'Your start works' : 'Your start',
    sign: remainingSign(p),
    headline: plan.keepsPlan
      ? `${at(p.depart)} is about as good as any start.`
      : `${at(p.depart)} is already your best ${plan.deadline ? 'on-time ' : ''}start.`,
    detail: clean ? `${fog} ${arrive}` : `${fog} ${window} ${arrive}`,
    stats: tripStats(plan, p),
  };
}

/** The answer when another start meets less fog, or is the way to make the deadline. */
function moveVerdict(plan, drive, at) {
  const p = plan.planned;
  const saving = fogSaving(p, drive);
  const shared = { label: 'Leave at', sign: [leaveSign(drive.depart), 'green'], stats: tripStats(plan, drive, { base: p, saving }) };
  const onTime = planOnTime(p, plan.deadline);
  const trade = onTime ? practicalTrade(p, drive) : null;
  if (trade) {
    return { ...shared, tone: 'clear', label: 'Least fog at', headline: trade.lead, detail: [trade.trade, trade.keep].filter(Boolean).join(' ') };
  }
  const shift = arrivalShift(p, drive);
  const dense = kmChange(p.denseKm, drive.denseKm);
  const detail = [
    `You reach ${placeName(plan.to)} at ${at(drive.arrive)}, ${shiftText(shift)}${spareClause(drive, plan.deadline)}.`,
    onTime ? null : `Your ${at(p.depart)} start would arrive at ${at(p.arrive)}, ${deadlineStatus(p, plan.deadline)}.`,
    dense.kind === 'up' ? `This start meets ${fmtKm(drive.denseKm)} of dense fog, ${dense.km} km more than your plan.` : null,
  ];
  return {
    ...shared,
    tone: 'go',
    headline: `Leave at ${at(drive.depart)} instead of ${at(p.depart)}.`,
    detail: detail.filter(Boolean).join(' '),
    saving,
    askDeadline: !plan.deadline && shift >= LATE_ENOUGH_TO_ASK_MIN,
  };
}

// ---------- two starts, side by side ----------

/** One start's what-if results as counts, never chances; null when it has no checks of its own. */
function choiceChecks(plan, trip) {
  const s = stabilityFor(plan, trip.depart);
  if (!s) return null;
  const n = s.meeting;
  let text = `${n} of ${s.tested} tested scenarios ${n === 1 ? 'meets' : 'meet'} your deadline`;
  if (n === s.tested) text = `All ${s.tested} tested scenarios meet your deadline`;
  else if (n === 0) text = `None of the ${s.tested} tested scenarios meets your deadline`;
  if (s.incomplete) text += `; the forecast covers only ${s.completeCount} of them`;
  const marks = s.scenarios.map((x) => (!x.complete ? 'unknown' : x.meetsDeadline === true ? 'on' : 'late'));
  return { text, marks };
}

/** How the least foggy start compares with your own plan. */
function leadNote(p, lead, at) {
  if (lead.depart === p.depart) return 'Your original start';
  if (!p.complete) return null;
  const c = kmChange(p.denseKm, lead.denseKm);
  if (c.kind === 'down') return `${c.km} km less dense fog than your ${at(p.depart)} plan`;
  if (c.kind === 'up') return `${c.km} km more dense fog than your ${at(p.depart)} plan`;
  return `Same dense fog as your ${at(p.depart)} plan`;
}

/** The trade between the two starts, in one sentence, from their own numbers. */
function tradeoffText(lead, alt, deadline, extraMin) {
  const shift = Math.round((alt.depart - lead.depart) / 60);
  const extra = fmtDuration(extraMin);
  const buffer = deadline.bufferMin ? ` on top of your ${deadline.bufferMin} min buffer` : '';
  const start = shift < 0
    ? `Leaving ${fmtDuration(-shift)} earlier gives you ${extra} more to spare${buffer}`
    : `Leaving ${fmtDuration(shift)} later still gets you there ${extra} sooner, so ${extra} more to spare${buffer}`;
  const dense = kmChange(lead.denseKm, alt.denseKm);
  const any = kmChange(lead.allFogKm, alt.allFogKm);
  let fog = 'with about the same fog';
  if (dense.kind === 'up') fog = `with about ${dense.km} km more dense fog`;
  else if (dense.kind === 'down') fog = `and ${dense.km} km less dense fog`;
  else if (any.kind === 'up') fog = `with the same dense fog but about ${any.km} km more fog overall`;
  else if (any.kind === 'down') fog = `with the same dense fog and ${any.km} km less fog overall`;
  return `${start}, ${fog}.`;
}

/**
 * The least foggy start in time and the API's start with more time to spare, both on time in the
 * base forecast, for the page to show with equal weight. Null unless both are real and distinct.
 */
function decisionModel(plan, option, at) {
  const lead = option?.lead;
  const alt = option?.trip;
  if (!plan.deadline || !lead || !alt || lead.depart === alt.depart) return null;
  if (!lead.complete || !alt.complete || lead.meetsDeadline !== true || alt.meetsDeadline !== true) return null;
  const [leadChecks, altChecks] = [choiceChecks(plan, lead), choiceChecks(plan, alt)];
  if (!leadChecks || !altChecks) return null;
  const p = plan.planned;
  const { bufferMin } = plan.deadline;
  const same = fmtKm(lead.denseKm) === fmtKm(alt.denseKm);
  const altNote = `${fmtDuration(option.extraMin)} more to spare than ${at(lead.depart)}`;
  return {
    at,
    bufferMin,
    goal: `your ${at(plan.deadline.arriveByTs)} deadline${bufferMin ? ` with the ${bufferMin} min buffer` : ''}`,
    tradeoff: tradeoffText(lead, alt, plan.deadline, option.extraMin),
    options: [
      { key: 'fog', label: same ? 'Least fog on time' : 'Less dense fog', trip: lead, checks: leadChecks, note: leadNote(p, lead, at) },
      { key: 'time', label: 'More time to spare', trip: alt, checks: altChecks, note: alt.depart === p.depart ? `Your original start · ${altNote}` : altNote },
    ],
  };
}

/** Swaps the single headline answer for the two starts when both are worth weighing. */
function withChoice(plan, v, at) {
  const choice = decisionModel(plan, v.margin, at);
  if (!choice) return v;
  const p = plan.planned;
  const past = p.complete ? '' : `Your ${at(p.depart)} plan runs past the forecast. `;
  const headline = 'Less fog or more time to spare?';
  const [a, b] = choice.options;
  return {
    ...v,
    tone: 'choice',
    sign: ['PICK YOUR START', 'green'],
    headline,
    detail: `${past}Both departures meet ${choice.goal} in the base forecast. Here's how they perform if conditions change.`,
    saving: null,
    stats: [],
    choice,
    announce: `${headline} ${a.label}: leave ${at(a.trip.depart)}. ${b.label}: leave ${at(b.trip.depart)}.`,
  };
}

const spareText = (slackMin) => (slackMin === 0 ? 'None' : fmtDuration(slackMin));

function choiceCard(o, d, onShow) {
  const { clock, period } = clockParts(o.trip.depart);
  const button = viewButton(o.trip, onShow);
  button.classList.add('choice-btn');
  const row = (k, v, more) => el('div', {}, el('dt', { text: k }), el('dd', {}, v, more ? el('small', { text: more }) : null));
  return el('section', { class: `choice is-${o.key}`, 'data-depart': o.trip.depart, 'aria-label': `${o.label}: leave ${d.at(o.trip.depart)}` },
    el('header', { class: 'choice-head' },
      el('h3', { class: 'choice-label', text: o.label }),
      el('span', { class: 'badge badge-viewing', text: 'Viewing' })),
    el('p', { class: 'choice-time' }, el('span', { text: clock }), el('span', { class: 'choice-period', text: ` ${period}` })),
    el('p', { class: 'choice-day', text: fmtDay(o.trip.depart) }),
    el('dl', { class: 'choice-rows' },
      row('Arrive', d.at(o.trip.arrive)),
      row('Dense fog', fmtKm(o.trip.denseKm)),
      row('To spare', spareText(o.trip.slackMin), d.bufferMin ? `beyond your ${d.bufferMin} min buffer` : null)),
    el('p', { class: 'choice-checks' },
      el('span', { class: 'segments', 'aria-hidden': 'true' }, o.checks.marks.map((m) => el('span', { class: `seg is-${m}` }))),
      el('span', { class: 'choice-count', text: o.checks.text })),
    el('div', { class: 'choice-end' },
      o.note ? el('p', { class: 'choice-note', text: o.note }) : null,
      button));
}

/** The two starts with equal weight, the trade between them and what the counts mean. */
export function decisionBlock(v, onShow) {
  const d = v.choice;
  return el('div', { class: 'decision' },
    el('h2', { class: 'headline', id: 'verdict-title', text: v.headline }),
    el('p', { class: 'detail', text: v.detail }),
    el('div', { class: 'choices' }, d.options.map((o) => choiceCard(o, d, onShow))),
    el('p', { class: 'tradeoff', text: d.tradeoff }),
    v.note ? el('p', { class: 'detail-note', text: v.note }) : null,
    el('p', { class: 'choice-foot', text: 'These are tested scenarios, not probabilities. Actual road conditions can differ.' }));
}

/** The headline answer, picked from the numbers. */
export function verdictModel(plan) {
  const p = plan.planned;
  const at = (ts) => fmtEtaOn(ts, p.depart);
  const drive = plan.recommended;
  const base = {
    at: drive?.depart ?? null, gap: gapMessage(p), note: null, saving: null, stats: [], askDeadline: false,
    checks: drive ? checksSummary(plan, drive) : null,
    margin: marginOption(plan),
    marginUnknown: false,
  };
  if (!plan.usable.length || !drive) {
    return {
      ...base, at: null, checks: null, tone: 'none', label: 'No forecast yet', sign: ['NO FORECAST', 'amber'],
      headline: 'The forecast does not cover this drive yet.',
      detail: 'Forecasts reach about two days ahead. Try an earlier start, or a shorter window.',
    };
  }
  const note = nightNote(plan, drive);
  if (plan.deadline && !recommendedTrip(plan)) {
    return {
      ...base, note, tone: 'late', label: 'Earliest arrival', sign: ['RUNNING LATE', 'red'], stats: tripStats(plan, drive),
      headline: `No start time gets you to ${placeName(plan.to)} ${byDeadline(plan.deadline, at)}.`,
      detail: `The earliest arrival is ${at(drive.arrive)}, leaving at ${at(drive.depart)}: ${deadlineStatus(drive, plan.deadline)}. Widen your window or move your deadline.`,
    };
  }
  // Only worth saying when this drive's own what-ifs are complete; otherwise that is the message.
  const marginUnknown = plan.margin?.status === 'incomplete' && stabilityFor(plan, drive.depart)?.incomplete === false;
  const known = { ...base, note, marginUnknown };
  if (!p.complete) {
    return withChoice(plan, {
      ...known, tone: 'go', label: 'Leave at', sign: [leaveSign(drive.depart), 'green'], stats: tripStats(plan, drive),
      headline: `Leave at ${at(drive.depart)}. Your ${at(p.depart)} plan runs past the forecast.`,
      detail: `Of the start times with a full forecast, this one meets the least fog. You arrive at ${at(drive.arrive)}${spareClause(drive, plan.deadline)}.`,
    }, at);
  }
  const answer = drive.depart === p.depart ? keepPlanVerdict(plan, at) : moveVerdict(plan, drive, at);
  return withChoice(plan, { ...known, gap: null, ...answer }, at);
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
      s.was ? el('span', { class: 'stat-was' }, 'Your plan: ', s.same ? el('span', { text: s.was }) : el('s', { text: s.was }),
        s.change ? ` · ${s.change}` : '') : null))));
}

/** How the answer copes with delays, next to the start that copes better and what that costs. */
export function checksBlock(v, onShow) {
  if (!v.checks && !v.margin) return null;
  const { margin } = v;
  return el('div', { class: 'checks' },
    v.checks ? el('p', { class: `checks-line is-${v.checks.tone}`, text: v.checks.text }) : null,
    margin ? el('p', { class: 'checks-alt' },
      el('strong', { text: 'More time to spare: ' }),
      `leaving at ${fmtTime(margin.trip.depart)} arrives on time in ${margin.onTime} of ${margin.tested}${margin.cost ? `, but ${margin.cost}` : ''}.`) : null,
    margin ? viewButton(margin.trip, onShow) : null,
    v.marginUnknown ? el('p', { class: 'checks-alt', text: 'The forecast is too short to suggest a start with more time to spare.' }) : null);
}

// ---------- comparison cards ----------

/**
 * One card per distinct start: your plan, the least foggy one in time, the one with more time to
 * spare and the least foggy of all. A fog difference under 1 km isn't worth another card.
 */
export function compareModel(plan) {
  const r = plan.recommendations;
  const lead = plan.recommended;
  const least = tripAt(plan, r.lowestExposure);
  const best = recommendedTrip(plan);
  const entries = [
    { title: 'Your plan', trip: plan.planned },
    plan.deadline && best && !plan.keepsPlan ? { title: 'Least fog before your deadline', trip: best } : null,
    plan.deadline && !best ? { title: 'Earliest arrival', trip: tripAt(plan, r.earliestArrival) } : null,
    { title: 'More time to spare', trip: marginOption(plan)?.trip },
    least && lead && (least.depart === lead.depart || !isNegligible(lead, least))
      ? { title: plan.deadline ? 'Least fog overall' : 'Least fog', trip: least }
      : null,
  ].filter((e) => e?.trip);
  const cards = [];
  for (const { title, trip } of entries) {
    const same = cards.find((c) => c.trip.depart === trip.depart);
    if (same) same.titles.push(title);
    else cards.push({ titles: [title], trip });
  }
  return cards.map((c) => ({ ...c, recommended: Boolean(best) && c.trip.depart === lead?.depart }));
}

function denseNote(p, trip) {
  if (trip === p || !p.complete) return '';
  const [before, after] = [Math.round(p.denseKm), Math.round(trip.denseKm)];
  if (before === 0) return after === 0 ? 'none in either' : kmChange(p.denseKm, trip.denseKm).text;
  if (after === 0) return `none, against ${fmtKm(p.denseKm)} in your plan`;
  if (after === before) return 'same as your plan';
  return `${Math.abs(percentLess(p.denseKm, trip.denseKm))}% ${after < before ? 'less' : 'more'} than your plan`;
}

function cardRows(plan, trip) {
  const p = plan.planned;
  const rows = trip.complete
    ? [
      ['Dense fog', fmtKm(trip.denseKm), denseNote(p, trip)],
      ['Any fog', fmtKm(trip.allFogKm), Math.round(trip.shallowKm) > 0 ? `incl. ${fmtKm(trip.shallowKm)} shallow` : ''],
    ]
    : [['Fog totals', 'Incomplete', `no forecast for ${fmtKm(trip.unknownKm)}`]];
  if (trip.complete) rows.push(['Drive', fmtDuration(trip.durationMin), '']);
  if (plan.deadline && Number.isFinite(trip.slackMin)) {
    const slack = trip.slackMin;
    const note = slack > 0 ? `${fmtDuration(slack)} spare` : slack === 0 ? 'no minutes spare' : `by ${fmtDuration(slack)}`;
    rows.push(['Deadline', trip.meetsDeadline ? 'On time' : 'Late', `${note}${plan.deadline.bufferMin ? `, with your ${plan.deadline.bufferMin} min buffer` : ''}`]);
    const checks = stabilityFor(plan, trip.depart);
    if (checks) {
      rows.push(checks.incomplete
        ? ['What-ifs', 'Unknown', `the forecast covers ${checks.completeCount} of ${checks.tested}`]
        : ['What-ifs', `${checks.meeting} of ${checks.tested}`, 'arrive on time']);
    }
  }
  if (trip !== p && p.complete && trip.complete) {
    const shift = arrivalShift(p, trip);
    rows.push(['Arrival', shift === 0 ? 'Same time' : `${fmtDuration(shift)} ${shift > 0 ? 'later' : 'earlier'}`, shift === 0 ? 'as your plan' : 'than your plan']);
  }
  return rows;
}

/** What the roomier start costs, on its own card, so more margin is never read as less fog. */
function tradeNote(plan, trip) {
  const option = marginOption(plan);
  if (!option || option.trip.depart !== trip.depart) return null;
  return `${fmtDuration(option.extraMin)} more to spare than ${fmtTime(option.lead.depart)}${option.cost ? `, but it ${option.cost}` : ''}. Chosen for its margin, not for less fog.`;
}

export function renderCompare(box, plan, onShow) {
  const cards = compareModel(plan);
  box.hidden = cards.length < 2;
  if (box.hidden) {
    box.replaceChildren();
    return;
  }
  const at = (ts) => fmtEtaOn(ts, plan.planned.depart);
  // With two starts weighed side by side above, no card is badged as the one answer.
  const weighed = Boolean(marginOption(plan));
  box.replaceChildren(...cards.map(({ titles, trip, recommended }) => {
    const late = plan.deadline && trip.meetsDeadline === false;
    const note = tradeNote(plan, trip);
    return el('article', {
      class: `option card${recommended ? ' is-recommended' : ''}${late ? ' is-late' : ''}`,
      'data-depart': trip.depart,
      'aria-label': `${titles.join(', ')}: leave ${at(trip.depart)}`,
    },
    el('header', { class: 'option-head' },
      el('p', { class: 'option-title', text: titles.join(' · ') }),
      // The row is always there, so a card never changes size when it becomes the one on view.
      el('p', { class: 'option-badges' },
        recommended && !weighed ? el('span', { class: 'badge', text: 'Recommended' }) : null,
        el('span', { class: 'badge badge-viewing', text: 'Viewing' }))),
    el('p', { class: 'option-times' },
      el('span', { class: 'option-depart', text: at(trip.depart) }),
      el('span', { class: 'option-arrow', 'aria-hidden': 'true', text: '→' }),
      el('span', { class: 'option-arrive', text: arrivalText(trip, plan.planned.depart) })),
    el('dl', { class: 'option-rows' }, cardRows(plan, trip).map(([k, v, more]) => el('div', {},
      el('dt', { text: k }),
      el('dd', {}, el('strong', { text: v }), more ? el('span', { text: ` ${more}` }) : null)))),
    note ? el('p', { class: 'option-note', text: note }) : null,
    viewButton(trip, onShow));
  }));
}

/** Marks the start on view, on its card and on every button that opens it. Rebuilds nothing. */
export function markViewing(root, trip) {
  for (const card of root.querySelectorAll('.option, .choice')) card.classList.toggle('is-viewing', Number(card.dataset.depart) === trip.depart);
  for (const button of root.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(Number(button.dataset.view) === trip.depart));
}

// ---------- the selected drive ----------

/** Heading of the selected-drive panel. CSS reserves its height, so a drag never moves the slider. */
export function renderDriveHead(title, day, plan, trip) {
  title.textContent = `Leave ${fmtTime(trip.depart)}, ${arrivalText(trip)}`;
  const date = trip.complete && crossesMidnight(trip) ? `${fmtDay(trip.depart)} to ${fmtDay(etaMinute(trip.arrive))}` : fmtDay(trip.depart);
  day.textContent = [date, ...namesFor(plan, trip).map((name) => name.label)].join(' · ');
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
    return `Longest dense stretch: km ${Math.round(longest.fromKm)}–${Math.round(longest.toKm)}, about ${fmtEtaRange(longest.enter, longest.exit, { dated: crossesMidnight(trip) })}.`;
  }
  const stretches = fogStretches(trip);
  if (!stretches.length) return 'No fog is forecast anywhere on this drive at this start time.';
  if (!trip.complete) {
    return trip.stretches.some((s) => s.level != null)
      ? 'No dense fog where there is a forecast, but part of this drive has none, so the fog there is unknown.'
      : 'There is no forecast for this drive yet, so its fog is unknown.';
  }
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
  const dated = crossesMidnight(trip);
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
      el('span', { class: 'tl-time', text: s.level == null ? `from ${fmtEtaOn(s.enter, trip.depart)}` : fmtEtaRange(s.enter, s.exit, { dated }) }),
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

// ---------- what-if checks ----------

const TONES = Object.freeze({ Stable: 'good', Limited: 'none' });

/** One what-if as text: "arrive 3:16 pm, 112 km dense, late by 16 min". */
function scenarioText(plan, sc, at) {
  if (!sc.complete) return 'not covered by the forecast';
  const slackMin = plan.deadline ? Math.floor((plan.deadline.latestArrival - sc.arrive) / 60) : null;
  const status = deadlineStatus({ slackMin }, plan.deadline);
  return `arrive ${at(sc.arrive)}, ${fmtKm(sc.denseKm)} dense${status ? `, ${status}` : ''}`;
}

/** The most dense fog and the latest arrival, on one line only when one what-if causes both. */
function extremes(s) {
  if (!s.worst || !s.latest) return [];
  if (s.worst.id === s.latest.id) return [['Most dense fog and latest arrival', s.worst]];
  return [['Most dense fog', s.worst], ['Latest arrival', s.latest]];
}

/**
 * The API's what-if checks for the drive on view, and only that one. Hidden when the API is too
 * old to send any; a start without its own checks says so instead of borrowing another's.
 */
export function renderRobustness({ section, when, body }, plan, trip) {
  section.hidden = !plan.stability;
  if (section.hidden) {
    body.replaceChildren();
    return;
  }
  const at = (ts) => fmtEtaOn(ts, plan.planned.depart);
  when.textContent = `If you leave at ${at(trip.depart)}`;
  const s = stabilityFor(plan, trip.depart);
  if (!s) {
    body.replaceChildren(el('p', { class: 'robust-verdict is-none', text: 'No what-if checks are available for this start.' }));
    return;
  }
  const summary = checksSummary(plan, trip);
  const ranges = [
    s.completeCount ? `Arrival between ${at(s.arriveMin)} and ${at(s.arriveMax)}.` : null,
    s.completeCount ? (Math.round(s.denseMin) === Math.round(s.denseMax)
      ? `Dense fog stays at ${fmtKm(s.denseMin)}.`
      : `Dense fog between ${fmtKm(s.denseMin)} and ${fmtKm(s.denseMax)}.`) : null,
  ].filter(Boolean);
  body.replaceChildren(...[
    el('p', { class: `robust-verdict is-${TONES[s.verdict.split(' ')[0]] ?? 'warn'}`, text: s.verdict }),
    el('ul', { class: 'robust-lines' }, [summary.text, ...ranges].map((line) => el('li', { text: line }))),
    ...extremes(s).map(([name, sc]) => el('p', { class: 'robust-worst' }, el('strong', { text: `${name}. ` }), `${sc.words}: ${scenarioText(plan, sc, at)}.`)),
    el('ul', { class: 'robust-list' }, s.scenarios.map((sc) => el('li', { class: sc.complete && sc.meetsDeadline === false ? 'is-late' : '' },
      el('span', { class: 'robust-what', text: sc.words }),
      el('span', { class: 'robust-result', text: scenarioText(plan, sc, at) })))),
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
