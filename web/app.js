/**
 * FogWindow web app: the planner form, the verdict and the result views.
 * Plain ES modules, no build step. API data only ever reaches the page as text.
 */
import {
  $, LEVELS, REPLAY_DATE, clockParts, el, fmtClock, fmtDay, fmtDuration, fmtKm, fmtTime, fmtWhen, prefersReducedMotion,
} from './dom.js';
import { LedSign, countUp, initReveals, initSpotlight, reveal, whenVisible } from './fx.js';
import { TRIP_STYLES, animateFogChart, drawFogChart, redrawFogChart, resetFogChartCache } from './chart.js';
import { createRouteMap } from './map.js';

const API_BASE = String(window.FOGWINDOW_API || '').replace(/\/$/, '');
const FORM_FIELDS = Object.freeze(['from', 'to', 'day', 'leave', 'flex']);
const STEP_MS = 900;
const COPY_FEEDBACK_MS = 2200;
const PRESETS = Object.freeze([
  ['Delhi', 'Lucknow'], ['Noida', 'Gurugram'], ['Delhi', 'Agra'], ['Delhi', 'Chandigarh'],
  ['Delhi', 'Jaipur'], ['Amritsar', 'Delhi'], ['Kanpur', 'Varanasi'], ['Patna', 'Varanasi'],
]);
const IDLE_SIGN = Object.freeze(['FOG AHEAD', 'VISIBILITY 50M', 'DRIVE SLOW', 'LEAVE SMARTER']);
// These mirror what the API really does for each request, in order.
const LOADING_STEPS = Object.freeze([
  { sign: 'FINDING ROAD', text: 'Finding your road on OpenStreetMap' },
  { sign: 'READING FOG', text: 'Reading the hourly fog forecast at each checkpoint' },
  { sign: 'TESTING TIMES', text: 'Driving every start time in your window' },
]);

/** An error whose message is safe and useful to show as-is. */
class PlanError extends Error {}

const sign = new LedSign($('#sign-text'));
const state = { data: null, selected: null, map: null, request: null, bars: [], cancelChartIntro: null };

function setStatus(kind, message = '') {
  const box = $('#status');
  box.className = kind ? `status is-${kind}` : 'status';
  box.textContent = message;
}

// ---------- form ----------

function formParams() {
  const data = new FormData($('#plan-form'));
  const params = new URLSearchParams();
  for (const key of [...FORM_FIELDS, 'mode']) params.set(key, String(data.get(key) ?? '').trim());
  if (params.get('mode') === 'replay') params.set('replayDate', REPLAY_DATE);
  return params;
}

/**
 * Copies the given fields into the form. A field that isn't given, or that its control can't hold
 * (a hand-edited link with flex=3 has no matching option), keeps its current value.
 */
function fillForm(values) {
  for (const key of FORM_FIELDS) {
    const value = values.get(key);
    if (!value) continue;
    const control = $(`#${key}`);
    const previous = control.value;
    control.value = value;
    if (control.value !== value) control.value = previous;
  }
  const mode = values.get('mode');
  if (mode === 'live' || mode === 'replay') $(`input[name="mode"][value="${mode}"]`).checked = true;
}

/** Shows what the server is doing while it works (the steps are real, the pacing is approximate). */
function playLoadingSteps() {
  let step = 0;
  const show = () => {
    setStatus('loading', `${LOADING_STEPS[step].text}…`);
    sign.show(LOADING_STEPS[step].sign);
  };
  sign.stop();
  show();
  const timer = window.setInterval(() => {
    if (step >= LOADING_STEPS.length - 1) return;
    step += 1;
    show();
  }, STEP_MS);
  return () => window.clearInterval(timer);
}

async function fetchPlan(params, signal) {
  const res = await fetch(`${API_BASE}/api/plan?${params}`, { headers: { accept: 'application/json' }, signal });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.ok) {
    throw new PlanError(body?.error || `Something went wrong (${res.status}). Please try again.`);
  }
  return body.data;
}

async function runPlan(params) {
  state.request?.abort();
  const controller = new AbortController();
  state.request = controller;
  const button = $('#go');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const stopSteps = playLoadingSteps();
  try {
    const data = await fetchPlan(params, controller.signal);
    state.data = data;
    state.selected = data.best ?? data.planned;
    history.replaceState(null, '', `${location.pathname}?${params}`);
    render();
    $('#results').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  } catch (err) {
    // A newer request replaced this one. Reading the body can fail for that reason with a
    // different error, so check the signal too, or a stale failure would show as an error.
    if (err?.name === 'AbortError' || controller.signal.aborted) return;
    setStatus('error', err instanceof PlanError ? err.message : 'Could not reach FogWindow. Check your connection and try again.');
    sign.show('TRY AGAIN', 'red');
  } finally {
    stopSteps();
    // A newer request owns the button if this one was replaced.
    if (state.request === controller) {
      state.request = null;
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

// ---------- verdict ----------

const onRoad = (t) => fmtDuration((t.arrive - t.depart) / 60);

function tripStats(t) {
  return [
    { label: 'Dense fog', value: fmtKm(t.denseKm), good: t.denseKm < 1 },
    { label: 'Any fog', value: fmtKm(t.fogKm), good: t.fogKm < 3 },
    { label: 'On the road', value: onRoad(t) },
    { label: 'You arrive', value: fmtTime(t.arrive), note: fmtDay(t.arrive) },
  ];
}

function compareStats(p, b) {
  return [
    { label: 'Dense fog', value: fmtKm(b.denseKm), was: fmtKm(p.denseKm), good: b.denseKm < p.denseKm },
    { label: 'Any fog', value: fmtKm(b.fogKm), was: fmtKm(p.fogKm), good: b.fogKm < p.fogKm },
    { label: 'On the road', value: onRoad(b), was: onRoad(p), good: b.arrive - b.depart < p.arrive - p.depart },
    { label: 'You arrive', value: fmtTime(b.arrive), note: fmtDay(b.arrive), was: fmtTime(p.arrive) },
  ];
}

function noForecastVerdict() {
  return {
    tone: 'none', label: 'No forecast yet', at: null, sign: ['NO FORECAST', 'amber'],
    headline: 'The forecast does not reach that far yet.',
    detail: 'Forecasts cover about the next two days. Try an earlier departure.',
    stats: [], saving: null,
  };
}

function clearVerdict(d) {
  const { planned: p, best: b } = d;
  const lighterLater = b.depart !== p.depart && b.exposure < p.exposure;
  return {
    tone: 'clear', label: 'Your start looks clear', at: p.depart, sign: ['ROAD CLEAR', 'green'],
    headline: `Your ${fmtTime(p.depart)} departure looks clear.`,
    detail: lighterLater
      ? `No dense or moderate fog is forecast on your ${fmtKm(d.route.distanceKm)} drive, only patches of light mist. If you can, leaving at ${fmtTime(b.depart)} avoids even that.`
      : `No dense fog is forecast on your ${fmtKm(d.route.distanceKm)} drive. You should arrive around ${fmtWhen(p.arrive)}.`,
    stats: tripStats(p), saving: null,
  };
}

function alreadyBestVerdict(d) {
  const p = d.planned;
  return {
    tone: 'warn', label: 'Already your best start', at: p.depart, sign: ['DRIVE SLOW', 'amber'],
    headline: `${fmtTime(p.depart)} is already your best option.`,
    detail: `Expect about ${fmtKm(p.fogKm)} in fog, ${fmtKm(p.denseKm)} of it dense. Shifting by up to ${d.flexHours} hours doesn't help, so drive slowly with low beams on.`,
    stats: tripStats(p), saving: null,
  };
}

function shiftVerdict(d) {
  const { planned: p, best: b } = d;
  const shift = b.depart > p.depart
    ? `${fmtDuration((b.depart - p.depart) / 60)} later`
    : `${fmtDuration((p.depart - b.depart) / 60)} earlier`;
  const delta = (b.arrive - p.arrive) / 60;
  const arrival = Math.abs(delta) < 5
    ? 'about when you planned to'
    : `${fmtDuration(delta)} ${delta > 0 ? 'later' : 'earlier'} than planned`;
  const { clock, period } = clockParts(b.depart);
  let saving = null;
  if (p.denseKm - b.denseKm >= 1) saving = { km: p.denseKm - b.denseKm, what: 'dense fog' };
  else if (p.fogKm - b.fogKm >= 1) saving = { km: p.fogKm - b.fogKm, what: 'fog' };
  return {
    tone: 'go', label: 'Leave at', at: b.depart, sign: [`LEAVE ${clock} ${period}`, 'green'],
    headline: `Leave at ${fmtTime(b.depart)} instead of ${fmtTime(p.depart)}.`,
    detail: `Setting off ${shift} cuts dense fog on your route from ${fmtKm(p.denseKm)} to ${fmtKm(b.denseKm)}, and all fog from ${fmtKm(p.fogKm)} to ${fmtKm(b.fogKm)}. You arrive ${fmtWhen(b.arrive)}, ${arrival}.`,
    stats: compareStats(p, b),
    saving,
  };
}

function verdictModel(d) {
  const p = d.planned;
  if (!d.best) return noForecastVerdict();
  if (p.unknownKm === 0 && p.denseKm < 1 && p.fogKm < 3) return clearVerdict(d);
  if (d.best.depart === p.depart) return alreadyBestVerdict(d);
  return shiftVerdict(d);
}

function answerBlock(v) {
  const label = el('p', { class: 'answer-label', text: v.label });
  if (v.at == null) return el('div', { class: 'answer' }, label, el('p', { class: 'answer-time', text: '--:--' }));
  const { clock, period } = clockParts(v.at);
  return el('div', { class: 'answer' },
    label,
    el('p', { class: 'answer-time' }, el('span', { text: clock }), el('span', { class: 'answer-period', text: period })),
    el('p', { class: 'answer-day', text: fmtDay(v.at) }));
}

function savingLine({ km, what }) {
  const count = el('strong', { class: 'saving-km', text: '0' });
  countUp(count, km, (value) => Math.round(value).toLocaleString('en-IN'));
  return el('p', { class: 'saving' }, count, el('span', { text: `km less ${what} on your drive` }));
}

function statsList(stats) {
  return el('dl', { class: 'stats' }, stats.map((s) => el('div', { class: 'stat' },
    el('dt', { text: s.label }),
    el('dd', {},
      el('span', { class: s.good ? 'stat-value is-good' : 'stat-value', text: s.value }),
      s.note ? el('span', { class: 'stat-note', text: s.note }) : null,
      s.was ? el('span', { class: 'stat-was' }, 'Your plan: ', el('s', { text: s.was })) : null))));
}

function flashLabel(button, text) {
  const original = button.dataset.label ?? button.textContent;
  button.dataset.label = original;
  button.textContent = text;
  window.setTimeout(() => { button.textContent = original; }, COPY_FEEDBACK_MS);
}

/** Families plan winter trips together, so the plan is one tap from WhatsApp. */
function shareRow(summary) {
  const url = location.href;
  const copy = el('button', { type: 'button', class: 'btn btn-ghost', text: 'Copy link' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(url);
      flashLabel(copy, 'Link copied');
    } catch {
      flashLabel(copy, 'Copy blocked: use the address bar');
    }
  });
  const whatsapp = el('a', {
    class: 'btn btn-wa',
    href: `https://wa.me/?text=${encodeURIComponent(`${summary} Checked with FogWindow: ${url}`)}`,
    target: '_blank',
    rel: 'noopener noreferrer',
    text: 'Share on WhatsApp',
  });
  return el('div', { class: 'share' }, whatsapp, copy);
}

function renderVerdict(d, v) {
  const box = $('#verdict');
  box.dataset.tone = v.tone;
  const tag = d.mode === 'replay'
    ? el('span', { class: 'tag is-replay', text: `Replay · archived forecast, ${fmtDay(d.now)}` })
    : el('span', { class: 'tag is-live', text: 'Live forecast' });
  const copy = el('div', { class: 'verdict-copy' },
    el('h2', { class: 'headline', id: 'verdict-title', text: v.headline }),
    el('p', { class: 'detail', text: v.detail }),
    v.saving ? savingLine(v.saving) : null);
  const parts = [
    el('div', { class: 'verdict-top' }, tag, el('span', { class: 'route-line', text: `${d.from.name} → ${d.to.name} · ${fmtKm(d.route.distanceKm)}` })),
    el('div', { class: 'verdict-main' }, answerBlock(v), copy),
    v.stats.length ? statsList(v.stats) : null,
    shareRow(`${d.from.name} → ${d.to.name}: ${v.headline}`),
  ];
  box.replaceChildren(...parts.filter(Boolean));
}

// ---------- departures, chart, map ----------

function markSelected() {
  for (const { bar, trip } of state.bars) {
    const on = trip.depart === state.selected?.depart;
    bar.classList.toggle('is-selected', on);
    bar.setAttribute('aria-pressed', String(on));
  }
}

/** Builds the LED columns once per plan; selection later only toggles classes, so focus stays put. */
function buildStrip(d) {
  const strip = $('#strip');
  if (!d.candidates.length) {
    state.bars = [];
    strip.replaceChildren(el('p', { class: 'hint', text: 'No departures to compare in this window.' }));
    return;
  }
  const maxExposure = Math.max(1, ...d.candidates.map((c) => c.exposure));
  const labelEvery = d.candidates.length > 26 ? 4 : 2;
  state.bars = d.candidates.map((trip, i) => {
    const ratio = trip.exposure / maxExposure;
    const fill = el('span', { class: 'fill' });
    fill.style.setProperty('--h', `${Math.max(6, ratio * 100).toFixed(1)}%`);
    fill.style.setProperty('--c', `hsl(${Math.round(150 - 150 * ratio)} 80% 58%)`);
    fill.style.setProperty('--i', String(i));
    const label = `Leave ${fmtWhen(trip.depart)}: ${fmtKm(trip.fogKm)} in fog, ${fmtKm(trip.denseKm)} dense`;
    const classes = ['bar', trip.depart === d.best?.depart && 'is-best', trip.depart === d.planned.depart && 'is-planned'];
    const bar = el('button', {
      type: 'button',
      class: classes.filter(Boolean).join(' '),
      title: label,
      'aria-label': label,
      'aria-pressed': 'false',
      onclick: () => select(trip),
    }, el('span', { class: 'track' }, fill), el('span', { class: 't', text: i % labelEvery === 0 ? fmtClock(trip.depart) : '' }));
    return { bar, trip };
  });
  strip.replaceChildren(...state.bars.map(({ bar }) => bar));
  markSelected();
  const current = state.bars.find(({ trip }) => trip.depart === state.selected?.depart);
  // Centre the chosen bar (offsets are measured from the strip, which is positioned in CSS).
  if (current) strip.scrollLeft = current.bar.offsetLeft + current.bar.offsetWidth / 2 - strip.clientWidth / 2;
}

function renderSelected() {
  const t = state.selected;
  if (!t) {
    $('#selected').replaceChildren();
    return;
  }
  $('#selected').replaceChildren(
    el('span', { class: 'selected-k', text: 'Selected' }),
    el('strong', { text: `Leave ${fmtWhen(t.depart)}` }),
    el('span', { class: 'selected-arrow', 'aria-hidden': 'true', text: '→' }),
    el('strong', { text: `arrive ${fmtTime(t.arrive)}` }),
    el('span', { class: 'pill', text: `${fmtKm(t.fogKm)} in fog` }),
    el('span', { class: 'pill is-dense', text: `${fmtKm(t.denseKm)} dense` }),
  );
}

function renderLegend() {
  const fog = LEVELS.slice(1).map((level) => {
    const dot = el('span', { class: 'legend-dot', 'aria-hidden': 'true' });
    dot.style.setProperty('--a', String(level.dot));
    return el('span', { class: 'key' }, dot, `${level.label} (${level.range})`);
  });
  const lines = Object.values(TRIP_STYLES).map((style) => {
    const line = el('span', { class: style.dash.length ? 'legend-line is-dashed' : 'legend-line', 'aria-hidden': 'true' });
    line.style.setProperty('--c', style.color);
    return el('span', { class: 'key' }, line, style.label);
  });
  $('#legend').replaceChildren(...fog, ...lines);
}

function renderNotes(d) {
  const items = d.notes.map((note) => el('li', { text: note }));
  items.push(el('li', {
    text: d.route.source === 'osrm'
      ? `Route from OpenStreetMap roads (about ${fmtDuration(d.route.baseDurationMin)} without fog). Fog checked every ${Math.round(d.route.distanceKm / Math.max(1, d.points.length - 1))} km.`
      : 'Route is a straight-line estimate because the road router was unavailable.',
  }));
  $('#notes').replaceChildren(...items);
}

/** Draws the fog dots now and plays the drives in when the chart scrolls into view. */
function renderChart() {
  const canvas = $('#chart');
  state.cancelChartIntro?.();
  state.cancelChartIntro = null;
  if (prefersReducedMotion()) {
    drawFogChart(canvas, state.data, state.selected);
    return;
  }
  drawFogChart(canvas, state.data, state.selected, 0);
  state.cancelChartIntro = whenVisible(canvas, () => {
    state.cancelChartIntro = null;
    animateFogChart(canvas, state.data, state.selected);
  });
}

function renderMap() {
  state.map ??= createRouteMap($('#map'));
  state.map?.show(state.data, state.selected);
}

function render() {
  const d = state.data;
  const verdict = verdictModel(d);
  $('#results').hidden = false;
  renderVerdict(d, verdict);
  buildStrip(d);
  renderSelected();
  renderLegend();
  renderNotes(d);
  renderMap();
  renderChart();
  reveal($('#results'));
  setStatus('done', verdict.headline);
  sign.show(...verdict.sign);
}

function select(trip) {
  if (trip.depart === state.selected?.depart) return;
  state.selected = trip;
  markSelected();
  renderSelected();
  state.cancelChartIntro?.();
  state.cancelChartIntro = null;
  animateFogChart($('#chart'), state.data, trip, { selectedOnly: true });
  state.map?.show(state.data, trip);
}

// ---------- wiring ----------

function watchChartWidth() {
  const box = $('#chart').parentElement;
  let width = 0;
  let timer = 0;
  new ResizeObserver(([entry]) => {
    const next = Math.round(entry.contentRect.width);
    if (!next || next === width) return;
    width = next;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (state.data) redrawFogChart($('#chart'), state.data, state.selected);
    }, 120);
  }).observe(box);
}

function wireControls() {
  $('#presets').replaceChildren(...PRESETS.map(([from, to]) => el('button', {
    type: 'button',
    class: 'chip',
    text: `${from} → ${to}`,
    onclick: () => {
      fillForm(new URLSearchParams({ from, to }));
      runPlan(formParams());
    },
  })));

  for (const button of document.querySelectorAll('[data-replay]')) {
    button.addEventListener('click', () => {
      const { from, to, leave } = button.dataset;
      fillForm(new URLSearchParams({ from, to, leave, day: 'tomorrow', flex: '6', mode: 'replay' }));
      runPlan(formParams());
    });
  }

  const swap = $('#swap');
  swap.addEventListener('click', () => {
    const from = $('#from');
    const to = $('#to');
    [from.value, to.value] = [to.value, from.value];
    swap.classList.toggle('is-spun');
  });

  $('#plan-form').addEventListener('submit', (event) => {
    event.preventDefault();
    runPlan(formParams());
  });
}

function init() {
  initReveals();
  initSpotlight();
  sign.cycle(IDLE_SIGN);
  wireControls();
  watchChartWidth();
  // Axis labels use Geist Mono; redraw once it has loaded.
  document.fonts?.ready.then(() => {
    resetFogChartCache();
    if (state.data) redrawFogChart($('#chart'), state.data, state.selected);
  });

  const params = new URLSearchParams(location.search);
  if (params.get('from') && params.get('to')) {
    fillForm(params);
    runPlan(formParams());
  }
}

init();
