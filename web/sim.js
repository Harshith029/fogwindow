/**
 * Departure simulator: the LED bar strip and a range slider over the same start times, kept in
 * sync. Moving either only re-uses data already in memory; nothing here touches the network.
 */
import { el, fmtClock, fmtDuration, fmtKm, fmtTimeOn, fmtWhen } from './dom.js?v=10';
import { arrivalText, deadlineStatus, namedStarts, namesFor, recommendedTrip, stabilityFor } from './model.js?v=10';

/** Tags above the bars. "Least fog overall" has none: the key under the slider names it. */
const TAGS = Object.freeze({ plan: 'PLAN', best: 'BEST', early: 'EARLY', margin: 'MORE' });
/** PLAN and BEST can sit on neighbouring bars, so the other tags go a row up and no two touch. */
const HIGH_TAGS = new Set(['early', 'margin']);

/** Spoken value for the slider: "Leave 7:30 am, arrive 2:46 pm, 132 km dense fog". */
export function valueText(plan, trip) {
  const ref = plan.planned.depart;
  return [
    `Leave ${fmtTimeOn(trip.depart, ref)}, ${arrivalText(trip, ref)}`,
    trip.complete ? `${fmtKm(trip.denseKm)} dense fog` : 'incomplete forecast',
    deadlineStatus(trip, plan.deadline),
    ...namesFor(plan, trip).map((name) => name.spoken),
  ].filter(Boolean).join(', ');
}

/**
 * @param {{ strip: HTMLElement, range: HTMLInputElement, marks: HTMLElement, key: HTMLElement,
 *           readout: HTMLElement, reset: HTMLButtonElement,
 *           onPick: (trip: object, opts: { animate: boolean }) => void }} parts
 */
export function createSimulator({ strip, range, marks, key, readout, reset, onPick }) {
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
    if (!plan) return;
    onPick(plan.recommended ?? plan.planned, { animate: true });
    // The button is disabled once it has done its job, so hand the keyboard to the slider.
    range.focus({ preventScroll: true });
  });

  function barTags(trip) {
    const keys = namesFor(plan, trip).map((name) => name.key).filter((name) => TAGS[name]);
    return keys.map((name, i) => el('span', {
      class: `bar-tag is-${name}${i > 0 || HIGH_TAGS.has(name) ? ' is-high' : ''}`, 'aria-hidden': 'true', text: TAGS[name],
    }));
  }

  function buildBars() {
    const { candidates } = plan;
    const maxExposure = Math.max(1, ...candidates.map((c) => (c.complete ? c.exposure : 0)));
    const labelEvery = candidates.length > 26 ? 4 : 2;
    bars = candidates.map((trip, i) => {
      const ratio = trip.complete ? trip.exposure / maxExposure : 1;
      const fill = el('span', { class: 'fill' });
      fill.style.setProperty('--h', `${Math.max(6, ratio * 100).toFixed(1)}%`);
      fill.style.setProperty('--c', `hsl(${Math.round(150 - 150 * ratio)} 80% 58%)`);
      fill.style.setProperty('--i', String(i));
      const names = new Set(namesFor(plan, trip).map((name) => name.key));
      const classes = [
        'bar',
        names.has('best') && 'is-best',
        names.has('margin') && 'is-margin',
        names.has('plan') && 'is-planned',
        plan.deadline && trip.meetsDeadline === false && 'is-late',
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
      }, barTags(trip), el('span', { class: 'track' }, fill), el('span', { class: 't', text: i % labelEvery === 0 ? fmtClock(trip.depart) : '' }));
      return { bar, trip };
    });
    strip.replaceChildren(...bars.map(({ bar }) => bar));
  }

  /** Late starts get a red band on the track, on-time ones a green one. */
  function paintTrack() {
    const n = plan.candidates.length;
    if (!plan.deadline || n < 2) {
      range.style.removeProperty('--track');
      return;
    }
    const stops = plan.candidates.map((c, i) => {
      const color = c.meetsDeadline === false ? 'rgba(255, 90, 95, 0.55)' : c.meetsDeadline ? 'rgba(61, 220, 151, 0.45)' : 'rgba(138, 147, 166, 0.4)';
      const a = Math.max(0, ((i - 0.5) / (n - 1)) * 100);
      const b = Math.min(100, ((i + 0.5) / (n - 1)) * 100);
      return `${color} ${a.toFixed(2)}% ${b.toFixed(2)}%`;
    });
    range.style.setProperty('--track', `linear-gradient(90deg, ${stops.join(', ')})`);
  }

  /** Ticks on the rail, named with their times in a key that wraps, so labels can never collide. */
  function buildMarks() {
    const n = plan.candidates.length;
    const ref = plan.planned.depart;
    const groups = [];
    for (const start of namedStarts(plan)) {
      const index = plan.candidates.findIndex((c) => c.depart === start.ts);
      if (index < 0) continue;
      const same = groups.find((g) => g.ts === start.ts);
      if (same) Object.assign(same, { label: `${same.label}, ${start.label.toLowerCase()}`, key: start.key });
      else groups.push({ ...start, index });
    }
    marks.replaceChildren(...groups.map((g) => {
      const tick = el('span', { class: `sim-tick is-${g.key}` });
      tick.style.setProperty('--p', String(n > 1 ? g.index / (n - 1) : 0.5));
      return tick;
    }));
    const bands = plan.deadline
      ? [['band-ontime', 'Arrives on time'], ['band-late', 'Arrives late']]
        .filter(([cls]) => plan.candidates.some((c) => c.meetsDeadline === (cls === 'band-ontime')))
      : [];
    key.replaceChildren(
      ...groups.map((g) => el('li', {}, el('span', { class: `sim-dot is-${g.key}`, 'aria-hidden': 'true' }), el('span', {}, `${g.label} `, el('strong', { text: fmtTimeOn(g.ts, ref) })))),
      ...bands.map(([cls, label]) => el('li', {}, el('span', { class: `sim-band ${cls}`, 'aria-hidden': 'true' }), el('span', { text: label }))),
    );
    paintTrack();
  }

  function renderReadout(trip) {
    const status = deadlineStatus(trip, plan.deadline);
    const late = plan.deadline && trip.meetsDeadline === false;
    const checks = plan.deadline ? stabilityFor(plan, trip.depart) : null;
    readout.replaceChildren(...[
      el('span', { class: 'selected-k', text: 'Selected' }),
      el('strong', { text: `Leave ${fmtWhen(trip.depart)}` }),
      el('span', { class: 'selected-arrow', 'aria-hidden': 'true', text: '→' }),
      el('strong', { text: arrivalText(trip, trip.depart) }),
      trip.complete
        ? [el('span', { class: 'pill is-dense', text: `${fmtKm(trip.denseKm)} dense` }), el('span', { class: 'pill', text: `${fmtKm(trip.allFogKm)} any fog` })]
        : el('span', { class: 'pill is-unknown', text: `No forecast for ${fmtKm(trip.unknownKm)}` }),
      trip.complete ? el('span', { class: 'pill', text: `${fmtDuration(trip.durationMin)} drive` }) : null,
      status ? el('span', { class: `pill ${late ? 'is-late' : 'is-ontime'}`, text: status }) : null,
      checks && !checks.incomplete ? el('span', { class: 'pill', text: `${checks.meeting} of ${checks.tested} what-ifs on time` }) : null,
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
      reset.textContent = recommendedTrip(plan) || !plan.recommended ? 'Reset to recommended' : 'Back to earliest arrival';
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
      // A planned start that runs past the forecast has no column. The slider then waits at the
      // nearest one, and still says which drive is really on view.
      const away = (c) => Math.abs(c.depart - selected.depart);
      const nearest = plan.candidates.reduce((best, c, i, all) => (away(c) < away(all[best]) ? i : best), 0);
      range.value = String(nearest);
      range.setAttribute('aria-valuetext', valueText(plan, selected));
      reset.disabled = !plan.recommended || plan.recommended.depart === selected.depart;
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
