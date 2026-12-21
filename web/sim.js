/**
 * Departure simulator: the LED bar strip and a range slider over the same start times, kept in
 * sync. Moving either only re-uses data already in memory; nothing here touches the network.
 */
import { el, fmtClock, fmtDuration, fmtKm, fmtTimeOn, fmtWhen } from './dom.js?v=8';
import { deadlineStatus, recommendedTrip, tripAt } from './model.js?v=8';

/** Marks closer than this share of the track go on a second row so their labels don't collide. */
const MARK_CROWD = 0.16;


/** Spoken value for the slider: "Leave 7:30 am, arrive 2:45 pm, 132 km dense fog". */
export function valueText(plan, trip) {
  const ref = plan.planned.depart;
  const roles = [
    trip.depart === plan.planned.depart && 'your planned start',
    trip.depart === recommendedTrip(plan)?.depart && 'recommended',
  ].filter(Boolean);
  const status = deadlineStatus(trip, plan.deadline);
  return [
    `Leave ${fmtTimeOn(trip.depart, ref)}, arrive ${fmtTimeOn(trip.arrive, ref)}`,
    trip.complete ? `${fmtKm(trip.denseKm)} dense fog` : 'incomplete forecast',
    status,
    roles.length ? roles.join(', ') : null,
  ].filter(Boolean).join(', ');
}

/**
 * @param {{ strip: HTMLElement, range: HTMLInputElement, marks: HTMLElement, readout: HTMLElement,
 *           reset: HTMLButtonElement, onPick: (trip: object, opts: { animate: boolean }) => void }} parts
 */
export function createSimulator({ strip, range, marks, readout, reset, onPick }) {
  let plan = null;
  let bars = [];
  let pendingIndex = -1;
  let frame = 0;

  range.addEventListener('input', () => {
    pendingIndex = Number(range.value);
    if (frame) return;
    // One update per frame, however fast the thumb moves.
    frame = requestAnimationFrame(() => {
      frame = 0;
      const trip = plan?.candidates[pendingIndex];
      if (trip) onPick(trip, { animate: false });
    });
  });
  reset.addEventListener('click', () => {
    const target = plan && (recommendedTrip(plan) ?? tripAt(plan, plan.recommendations.earliestArrival) ?? plan.planned);
    if (target) onPick(target, { animate: true });
  });

  function buildBars() {
    const { candidates } = plan;
    const maxExposure = Math.max(1, ...candidates.map((c) => (c.complete ? c.exposure : 0)));
    const labelEvery = candidates.length > 26 ? 4 : 2;
    const best = recommendedTrip(plan)?.depart;
    bars = candidates.map((trip, i) => {
      const ratio = trip.complete ? trip.exposure / maxExposure : 1;
      const fill = el('span', { class: 'fill' });
      fill.style.setProperty('--h', `${Math.max(6, ratio * 100).toFixed(1)}%`);
      fill.style.setProperty('--c', `hsl(${Math.round(150 - 150 * ratio)} 80% 58%)`);
      fill.style.setProperty('--i', String(i));
      const late = plan.deadline && trip.meetsDeadline === false;
      const classes = [
        'bar',
        trip.depart === best && 'is-best',
        trip.depart === plan.planned.depart && 'is-planned',
        late && 'is-late',
        !trip.complete && 'is-unknown',
      ];
      const label = valueText(plan, trip);
      const bar = el('button', {
        type: 'button',
        class: classes.filter(Boolean).join(' '),
        title: label,
        'aria-label': label,
        'aria-pressed': 'false',
        onclick: () => onPick(trip, { animate: true }),
      }, el('span', { class: 'track' }, fill), el('span', { class: 't', text: i % labelEvery === 0 ? fmtClock(trip.depart) : '' }));
      return { bar, trip };
    });
    strip.replaceChildren(...bars.map(({ bar }) => bar));
  }

  function buildMarks() {
    const n = plan.candidates.length;
    const at = (ts) => plan.candidates.findIndex((c) => c.depart === ts);
    const r = plan.recommendations;
    const wanted = [
      { ts: plan.planned.depart, label: 'Plan', cls: 'is-plan' },
      { ts: recommendedTrip(plan)?.depart, label: plan.deadline ? 'Best on time' : 'Least fog', cls: 'is-best' },
      plan.deadline ? { ts: r.lowestExposure, label: 'Least fog', cls: 'is-least' } : null,
      plan.deadline && !r.withinDeadline ? { ts: r.earliestArrival, label: 'Earliest', cls: 'is-plan' } : null,
    ].filter((m) => m && m.ts != null && at(m.ts) >= 0);
    const merged = [];
    for (const m of wanted) {
      const same = merged.find((x) => x.ts === m.ts);
      if (same) same.label += ` · ${m.label}`;
      else merged.push({ ...m, index: at(m.ts) });
    }
    merged.sort((a, b) => a.index - b.index);
    let lastPos = -1;
    let lastRow = 1;
    marks.replaceChildren(...merged.map((m) => {
      const pos = n > 1 ? m.index / (n - 1) : 0.5;
      const row = lastPos >= 0 && pos - lastPos < MARK_CROWD && lastRow === 0 ? 1 : 0;
      lastPos = pos;
      lastRow = row;
      const mark = el('span', { class: `sim-mark ${m.cls}${row ? ' is-low' : ''}`, text: m.label });
      mark.style.setProperty('--p', String(pos));
      return mark;
    }));
    // Late starts get a red band on the track; on-time ones a green one.
    if (plan.deadline && n > 1) {
      const stops = plan.candidates.map((c, i) => {
        const color = c.meetsDeadline === false ? 'rgba(255, 90, 95, 0.55)' : 'rgba(61, 220, 151, 0.45)';
        const a = Math.max(0, ((i - 0.5) / (n - 1)) * 100);
        const b = Math.min(100, ((i + 0.5) / (n - 1)) * 100);
        return `${color} ${a.toFixed(2)}% ${b.toFixed(2)}%`;
      });
      range.style.setProperty('--track', `linear-gradient(90deg, ${stops.join(', ')})`);
    } else {
      range.style.removeProperty('--track');
    }
  }

  function renderReadout(trip) {
    const ref = plan.planned.depart;
    const status = deadlineStatus(trip, plan.deadline);
    const late = plan.deadline && trip.meetsDeadline === false;
    readout.replaceChildren(...[
      el('span', { class: 'selected-k', text: 'Selected' }),
      el('strong', { text: `Leave ${fmtWhen(trip.depart)}` }),
      el('span', { class: 'selected-arrow', 'aria-hidden': 'true', text: '→' }),
      el('strong', { text: `arrive ${fmtTimeOn(trip.arrive, ref)}` }),
      trip.complete
        ? [el('span', { class: 'pill is-dense', text: `${fmtKm(trip.denseKm)} dense` }), el('span', { class: 'pill', text: `${fmtKm(trip.allFogKm)} any fog` })]
        : el('span', { class: 'pill is-unknown', text: `No forecast for ${fmtKm(trip.unknownKm)}` }),
      el('span', { class: 'pill', text: `${fmtDuration(trip.durationMin)} drive` }),
      status ? el('span', { class: `pill ${late ? 'is-late' : 'is-ontime'}`, text: status }) : null,
    ].flat().filter(Boolean));
  }

  return {
    /** Builds everything for a new plan. */
    build(next, selected) {
      plan = next;
      const n = plan.candidates.length;
      const box = range.closest('.sim');
      if (!n) {
        bars = [];
        strip.replaceChildren(el('p', { class: 'hint', text: 'No departures to compare in this window.' }));
        if (box) box.hidden = true;
        readout.replaceChildren();
        return;
      }
      if (box) box.hidden = false;
      range.min = '0';
      range.max = String(Math.max(0, n - 1));
      range.step = '1';
      range.disabled = n < 2;
      buildBars();
      buildMarks();
      this.mark(selected);
      const current = bars.find(({ trip }) => trip.depart === selected?.depart);
      // Centre the chosen bar (offsets are measured from the strip, which is positioned in CSS).
      if (current) strip.scrollLeft = current.bar.offsetLeft + current.bar.offsetWidth / 2 - strip.clientWidth / 2;
    },
    /** Reflects a new selection without rebuilding anything. */
    mark(selected) {
      if (!plan || !selected) return;
      for (const { bar, trip } of bars) {
        const on = trip.depart === selected.depart;
        bar.classList.toggle('is-selected', on);
        bar.setAttribute('aria-pressed', String(on));
      }
      const index = plan.candidates.findIndex((c) => c.depart === selected.depart);
      if (index >= 0) {
        range.value = String(index);
        range.setAttribute('aria-valuetext', valueText(plan, selected));
      }
      const best = recommendedTrip(plan) ?? tripAt(plan, plan.recommendations.earliestArrival);
      reset.disabled = !best || best.depart === selected.depart;
      reset.textContent = !best || recommendedTrip(plan) ? 'Reset to recommended' : 'Back to earliest arrival';
      renderReadout(selected);
    },
    /** Keeps the slider's "current" bar in view while dragging. */
    reveal(selected) {
      const current = bars.find(({ trip }) => trip.depart === selected?.depart);
      if (!current) return;
      const left = current.bar.offsetLeft;
      const right = left + current.bar.offsetWidth;
      if (left < strip.scrollLeft || right > strip.scrollLeft + strip.clientWidth) {
        strip.scrollLeft = left + current.bar.offsetWidth / 2 - strip.clientWidth / 2;
      }
    },
  };
}
