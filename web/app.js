/**
 * FogWindow web app: the planner form, the request lifecycle and the result page.
 * Plain ES modules, no build step. API data only ever reaches the page as text.
 */
import { $, REPLAY_DATE, el, fmtDate, fmtTime, fmtTimeOn, prefersReducedMotion } from './dom.js?v=6';
import { LedSign, countUp, initReveals, initSpotlight, reveal, whenVisible } from './fx.js?v=6';
import { TRIP_STYLES, animateFogChart, drawFogChart, redrawFogChart, resetFogChartCache, stopFogChart } from './chart.js?v=6';
import { createRouteMap } from './map.js?v=6';
import { BUFFERS, normalizePlan, shareText } from './model.js?v=6';
import { createSimulator } from './sim.js?v=6';
import {
  answerBlock, legendKeys, renderCompare, renderRobustness, renderTimeline, renderWhy, statsList, verdictModel,
} from './views.js?v=6';

const API_BASE = String(window.FOGWINDOW_API || '').replace(/\/$/, '');
const FORM_FIELDS = Object.freeze(['from', 'to', 'day', 'leave', 'flex', 'arriveBy', 'buffer']);
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const STEP_MS = 900;
const COPY_FEEDBACK_MS = 2200;
const PRESETS = Object.freeze([
  ['Delhi', 'Lucknow'], ['Noida', 'Gurugram'], ['Delhi', 'Agra'], ['Delhi', 'Chandigarh'],
  ['Delhi', 'Jaipur'], ['Amritsar', 'Delhi'], ['Kanpur', 'Varanasi'], ['Patna', 'Varanasi'],
]);
// Idle messages only: nothing here may read like a weather reading.
const IDLE_SIGN = Object.freeze(['CHECK THE FOG', 'LEAVE SMARTER', 'DRIVE SLOW']);
// These mirror what the API really does for each request, in order.
const LOADING_STEPS = Object.freeze([
  { sign: 'FINDING ROAD', text: 'Finding your road on OpenStreetMap' },
  { sign: 'READING FOG', text: 'Reading the hourly fog forecast at each checkpoint' },
  { sign: 'TESTING TIMES', text: 'Driving every start time in your window' },
]);

/** An error whose message is safe and useful to show as-is. */
class PlanError extends Error {}

const sign = new LedSign($('#sign-text'));
const state = {
  plan: null, selected: null, highlight: null, map: null,
  request: null, requestId: 0, lastParams: null, cancelChartIntro: null,
};
const sim = createSimulator({
  strip: $('#strip'),
  range: $('#sim-range'),
  marks: $('#sim-marks'),
  readout: $('#selected'),
  reset: $('#sim-reset'),
  onPick: (trip, { animate }) => select(trip, { animate }),
});

function setStatus(kind, message = '', retry = false) {
  const box = $('#status');
  box.className = kind ? `status is-${kind}` : 'status';
  box.textContent = message;
  $('#retry').hidden = !retry;
}

// ---------- form ----------

function formParams() {
  const data = new FormData($('#plan-form'));
  const value = (key) => String(data.get(key) ?? '').trim();
  const params = new URLSearchParams();
  for (const key of ['from', 'to', 'day', 'leave', 'flex', 'mode']) params.set(key, value(key));
  if (params.get('mode') === 'replay') params.set('replayDate', REPLAY_DATE);
  // Only sent when set, so anyone who never opens "More options" gets exactly the old plan.
  const arriveBy = value('arriveBy');
  if (TIME_PATTERN.test(arriveBy)) {
    params.set('arriveBy', arriveBy);
    const buffer = Number(value('buffer'));
    if (BUFFERS.includes(buffer) && buffer > 0) params.set('buffer', String(buffer));
  }
  return params;
}

function describeArriveBy() {
  const value = $('#arriveBy').value;
  const buffer = Number($('#buffer').value);
  $('#more small').textContent = TIME_PATTERN.test(value)
    ? `Arrive by ${value} IST${buffer ? `, ${buffer} min buffer` : ''}`
    : 'Arrive by a set time';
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
  if (TIME_PATTERN.test(values.get('arriveBy') ?? '')) $('#more').open = true;
  describeArriveBy();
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
  if (!res.ok || !body?.ok || !body.data?.planned) {
    throw new PlanError(body?.error || `Something went wrong (${res.status}). Please try again.`);
  }
  return body.data;
}

// ---------- request lifecycle ----------

function cancelChart() {
  state.cancelChartIntro?.();
  state.cancelChartIntro = null;
  stopFogChart();
}

/** While a new plan loads, the old one stays visible but dimmed and unusable, sharing included. */
function markStale(stale) {
  const body = $('#result-body');
  body.inert = stale;
  body.classList.toggle('is-stale', stale);
  $('#results').setAttribute('aria-busy', String(stale));
}

/** A failed request hides the previous answer, so it can't be read or shared as this one's. */
function showFailure(message) {
  cancelChart();
  state.plan = null;
  state.selected = null;
  state.highlight = null;
  markStale(false);
  $('#result-body').hidden = true;
  $('#result-error-text').textContent = message;
  $('#result-error').hidden = false;
  $('#results').hidden = false;
  setStatus('error', message, true);
  sign.show('TRY AGAIN', 'red');
}

async function runPlan(params) {
  state.request?.abort();
  const controller = new AbortController();
  const id = ++state.requestId;
  state.request = controller;
  state.lastParams = params;
  const button = $('#go');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  if (state.plan) markStale(true);
  const stopSteps = playLoadingSteps();
  try {
    const data = await fetchPlan(params, controller.signal);
    // The latest request wins: anything that finishes after a newer one started is dropped.
    if (id !== state.requestId) return;
    const plan = normalizePlan(data, { arriveBy: params.get('arriveBy'), buffer: params.get('buffer') });
    state.plan = plan;
    state.selected = plan.recommended ?? plan.planned;
    state.highlight = null;
    history.replaceState(null, '', `${location.pathname}?${params}`);
    render();
    $('#results').scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  } catch (err) {
    if (id !== state.requestId || err?.name === 'AbortError' || controller.signal.aborted) return;
    showFailure(err instanceof PlanError ? err.message : 'Could not reach FogWindow. Check your connection and try again.');
  } finally {
    stopSteps();
    // A newer request owns the button if this one was replaced.
    if (id === state.requestId) {
      state.request = null;
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

// ---------- verdict ----------

function savingLine({ km, what }) {
  const count = el('strong', { class: 'saving-km', text: '0' });
  countUp(count, km, (value) => Math.round(value).toLocaleString('en-IN'));
  return el('p', { class: 'saving' }, count, el('span', { text: `km less ${what} than your plan` }));
}

function flashLabel(button, text) {
  const original = button.dataset.label ?? button.textContent;
  button.dataset.label = original;
  button.textContent = text;
  window.setTimeout(() => { button.textContent = original; }, COPY_FEEDBACK_MS);
}

const currentShareText = () => shareText(state.plan, state.selected, location.href);

/** Families plan winter trips together, so the selected drive is one tap from WhatsApp. */
function shareRow() {
  const copy = el('button', { type: 'button', class: 'btn btn-ghost', text: 'Copy plan' });
  copy.addEventListener('click', async () => {
    if (!state.plan) return;
    try {
      await navigator.clipboard.writeText(currentShareText());
      flashLabel(copy, 'Plan copied');
    } catch {
      flashLabel(copy, 'Copy blocked: use the address bar');
    }
  });
  const whatsapp = el('a', { id: 'share-wa', class: 'btn btn-wa', target: '_blank', rel: 'noopener noreferrer', text: 'Share on WhatsApp' });
  return el('div', { class: 'share' }, whatsapp, copy, el('p', { id: 'share-note', class: 'share-note' }));
}

function updateShare() {
  const link = $('#share-wa');
  if (!link || !state.plan || !state.selected) return;
  link.href = `https://wa.me/?text=${encodeURIComponent(currentShareText())}`;
  const t = state.selected;
  $('#share-note').textContent = `Shares the selected start: ${fmtDate(t.depart)}, ${fmtTime(t.depart)} IST${state.plan.deadline ? ', with your deadline' : ''}.`;
}

function sourceTag(plan) {
  if (plan.mode === 'replay') {
    return el('span', { class: 'tag is-replay', text: `Replay · archived forecast, ${fmtDate(plan.now)}` });
  }
  const f = plan.forecast;
  const fresh = Number.isFinite(f?.fetchedAt) ? ` · fetched ${fmtTimeOn(f.fetchedAt, plan.now)}${f.cached ? ' (cached)' : ''}` : '';
  return el('span', { class: 'tag is-live', text: `Live forecast${fresh}` });
}

function renderVerdict(plan, v) {
  const box = $('#verdict');
  box.dataset.tone = v.tone;
  const copy = el('div', { class: 'verdict-copy' },
    el('h2', { class: 'headline', id: 'verdict-title', text: v.headline }),
    el('p', { class: 'detail', text: v.detail }),
    v.gap ? el('p', { class: 'gap', text: v.gap }) : null,
    v.saving ? savingLine(v.saving) : null);
  const deadline = plan.deadline
    ? el('span', { class: 'route-line', text: `Arrive by ${fmtTimeOn(plan.deadline.arriveByTs, plan.planned.depart)}${plan.deadline.bufferMin ? ` with a ${plan.deadline.bufferMin} min buffer` : ''}` })
    : null;
  box.replaceChildren(...[
    el('div', { class: 'verdict-top' }, sourceTag(plan),
      el('span', { class: 'route-line', text: `${plan.from.name} → ${plan.to.name} · ${Math.round(plan.route.distanceKm)} km` }), deadline),
    el('div', { class: 'verdict-main' }, answerBlock(v), copy),
    v.stats.length ? statsList(v.stats) : null,
    shareRow(),
  ].filter(Boolean));
}

// ---------- selection-driven views ----------

function renderTimelineNow() {
  renderTimeline($('#timeline'), state.selected, {
    total: state.plan.totalKm,
    highlighted: state.highlight,
    onPick: (stretch) => {
      state.highlight = stretch;
      renderTimelineNow();
      state.map?.highlight(stretch);
      cancelChart();
      drawFogChart($('#chart'), state.plan, state.selected, { highlight: stretch });
    },
  });
}

function renderSelectionViews() {
  renderTimelineNow();
  renderRobustness($('#robust'), $('#robust-body'), state.plan, state.selected);
  updateShare();
}

function renderLegends() {
  const lines = Object.values(TRIP_STYLES).map((style) => {
    const line = el('span', { class: style.dash.length ? 'legend-line is-dashed' : 'legend-line', 'aria-hidden': 'true' });
    line.style.setProperty('--c', style.color);
    return el('span', { class: 'key' }, line, style.label);
  });
  $('#legend').replaceChildren(...legendKeys('chart'), ...lines);
  $('#map-legend').replaceChildren(...legendKeys('map'));
}

function renderNotes(plan) {
  const items = (plan.notes ?? []).map((note) => el('li', { text: note }));
  items.push(el('li', {
    text: plan.route.source === 'osrm'
      ? `Route from OpenStreetMap roads (about ${Math.round(plan.route.baseDurationMin / 60 * 10) / 10} h without fog). Fog checked every ${Math.round(plan.route.distanceKm / Math.max(1, plan.points.length - 1))} km.`
      : 'Route is a straight-line estimate because the road router was unavailable.',
  }));
  $('#notes').replaceChildren(...items);
}

/** Draws the fog dots now and plays the drives in when the chart scrolls into view. */
function renderChart() {
  const canvas = $('#chart');
  cancelChart();
  if (prefersReducedMotion()) {
    drawFogChart(canvas, state.plan, state.selected);
    return;
  }
  drawFogChart(canvas, state.plan, state.selected, { progress: 0 });
  const plan = state.plan;
  state.cancelChartIntro = whenVisible(canvas, () => {
    state.cancelChartIntro = null;
    if (state.plan === plan) animateFogChart(canvas, plan, state.selected);
  });
}

function renderMap() {
  state.map ??= createRouteMap($('#map'));
  state.map?.show(state.plan, state.selected);
  state.map?.highlight(null);
}

function render() {
  const plan = state.plan;
  const verdict = verdictModel(plan);
  $('#result-error').hidden = true;
  const body = $('#result-body');
  body.hidden = false;
  markStale(false);
  $('#results').hidden = false;
  renderVerdict(plan, verdict);
  renderCompare($('#compare'), plan, (trip) => select(trip, { animate: true }));
  renderWhy($('#why'), plan);
  sim.build(plan, state.selected);
  renderSelectionViews();
  renderLegends();
  renderNotes(plan);
  renderMap();
  renderChart();
  reveal($('#results'));
  setStatus('done', verdict.headline);
  sign.show(...verdict.sign);
}

/** Shows another departure from data already loaded: no network, no rebuilt layers. */
function select(trip, { animate = true } = {}) {
  if (!state.plan || trip.depart === state.selected?.depart) return;
  state.selected = trip;
  state.highlight = null;
  sim.mark(trip);
  sim.reveal(trip);
  renderSelectionViews();
  cancelChart();
  if (animate) animateFogChart($('#chart'), state.plan, trip, { selectedOnly: true });
  else drawFogChart($('#chart'), state.plan, trip);
  state.map?.highlight(null);
  state.map?.show(state.plan, trip);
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
      if (state.plan) redrawFogChart($('#chart'), state.plan, state.selected, state.highlight);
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

  $('#arriveBy').addEventListener('input', describeArriveBy);
  $('#buffer').addEventListener('change', describeArriveBy);
  $('#clear-arrive').addEventListener('click', () => {
    $('#arriveBy').value = '';
    $('#buffer').value = '0';
    describeArriveBy();
    $('#arriveBy').focus();
  });

  const retry = () => {
    if (state.lastParams) runPlan(state.lastParams);
  };
  $('#retry').addEventListener('click', retry);
  $('#retry-results').addEventListener('click', retry);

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
    if (state.plan) redrawFogChart($('#chart'), state.plan, state.selected, state.highlight);
  });

  const params = new URLSearchParams(location.search);
  if (params.get('from') && params.get('to')) {
    fillForm(params);
    runPlan(formParams());
  }
}

init();
