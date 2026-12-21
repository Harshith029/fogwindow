/**
 * FogWindow web app: the planner form, the request lifecycle and the result page.
 * Plain ES modules, no build step. API data only ever reaches the page as text.
 */
import { $, REPLAY_DATE, el, fmtDate, fmtShortDay, fmtTime, fmtTimeOn, istDate, prefersReducedMotion } from './dom.js?v=10';
import { LedSign, countUp, initReveals, initSpotlight, reveal, whenVisible } from './fx.js?v=10';
import { TRIP_STYLES, animateFogChart, drawFogChart, redrawFogChart, resetFogChartCache, stopFogChart } from './chart.js?v=10';
import { createRouteMap } from './map.js?v=10';
import { BUFFERS, MAX_FLEX_HOURS, normalizePlan, shareText, tripAt } from './model.js?v=10';
import { dayFor, linkProblem, openingDrive, parseStamp, planUrl, readFragment } from './link.js?v=10';
import { createSimulator } from './sim.js?v=10';
import {
  answerBlock, checksBlock, decisionBlock, legendKeys, markViewing, renderCompare, renderDriveHead, renderRobustness, renderTimeline, renderWhy,
  statsList, verdictModel,
} from './views.js?v=10';

const API_BASE = String(window.FOGWINDOW_API || '').replace(/\/$/, '');
/** Everything the form holds, at its starting value. An archived example restores all of it. */
const FORM_DEFAULTS = Object.freeze({
  day: 'tomorrow', leave: '05:00', flex: '6', mode: 'live', replayDate: REPLAY_DATE, arriveBy: '', buffer: '0',
});
const FORM_FIELDS = Object.freeze(['from', 'to', 'day', 'leave', 'flex', 'arriveBy', 'buffer', 'replayDate']);
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY_SECONDS = 86400;
const STEP_MS = 900;
const COPY_FEEDBACK_MS = 2200;
/** Browsers limit how often a page may rewrite its address, and a drag passes many starts. */
const URL_DELAY_MS = 250;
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
  // params belong to the plan on screen; last is the newest request, which retry repeats.
  plan: null, params: null, selected: null, highlight: null, map: null,
  request: null, requestId: 0, last: null, followUp: null, cancelChartIntro: null, urlTimer: 0,
};
const sim = createSimulator({
  strip: $('#strip'),
  range: $('#sim-range'),
  marks: $('#sim-marks'),
  key: $('#sim-key'),
  readout: $('#selected'),
  reset: $('#sim-reset'),
  onPick: (trip, { animate }) => select(trip, { animate }),
});

/** @param {{ label: string, run: () => void }|null} followUp What the button beside the message does. */
function setStatus(kind, message = '', followUp = null) {
  const box = $('#status');
  box.className = kind ? `status is-${kind}` : 'status';
  box.textContent = message;
  state.followUp = followUp;
  const button = $('#retry');
  button.hidden = !followUp;
  if (followUp) button.textContent = followUp.label;
}

const scrollTo = (target, block = 'start') => target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block });

// ---------- form ----------

function formParams() {
  const data = new FormData($('#plan-form'));
  const value = (key) => String(data.get(key) ?? '').trim();
  const params = new URLSearchParams();
  for (const key of ['from', 'to', 'day', 'leave', 'flex', 'mode']) params.set(key, value(key));
  if (params.get('mode') === 'replay') params.set('replayDate', value('replayDate') || REPLAY_DATE);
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

/** The replay choice names the morning it really replays, which a shared link can change. */
function describeReplay() {
  const night = parseStamp($('#replayDate').value) ?? parseStamp(REPLAY_DATE);
  const morning = $('#day').value === 'today' ? night : night + DAY_SECONDS;
  const label = $('#replay-name');
  label.firstChild.data = `Replay ${fmtShortDay(morning)} ${istDate(morning).slice(0, 4)}`;
  $('small', label).textContent = $('#replayDate').value === REPLAY_DATE ? 'A real foggy night' : 'Archived forecast';
}

/** The API takes any whole number of hours; the menu lists the usual ones and gains whatever a link asks for. */
function offerFlex(value) {
  const menu = $('#flex');
  if (!/^\d{1,2}$/.test(value ?? '') || Number(value) > MAX_FLEX_HOURS || [...menu.options].some((o) => o.value === value)) return;
  const label = Number(value) === 0 ? 'Not flexible' : `± ${Number(value)} ${Number(value) === 1 ? 'hour' : 'hours'}`;
  menu.prepend(el('option', { value, text: label }));
}

/** Copies the given fields into the form. A field that isn't given, or that its control can't hold, stays as it is. */
function fillForm(values) {
  offerFlex(values.get('flex'));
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
  describeReplay();
}

/** An archived example is one exact plan, so nothing left over from an earlier search may change it. */
function restoreExample({ from, to, leave, arriveBy = '', buffer = '0' }) {
  $('#arriveBy').value = '';
  $('#buffer').value = FORM_DEFAULTS.buffer;
  $('#more').open = Boolean(arriveBy);
  fillForm(new URLSearchParams({ ...FORM_DEFAULTS, mode: 'replay', from, to, leave, arriveBy, buffer }));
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

const retry = () => {
  if (state.last) runPlan(state.last.params, { wanted: state.last.wanted });
};

/** A failed request hides the previous answer, so it can't be read or shared as this one's. */
function showFailure(message) {
  cancelChart();
  window.clearTimeout(state.urlTimer);
  Object.assign(state, { plan: null, params: null, selected: null, highlight: null });
  markStale(false);
  $('#result-body').hidden = true;
  $('#result-error-text').textContent = message;
  $('#result-error').hidden = false;
  $('#results').hidden = false;
  setStatus('error', message, { label: 'Retry', run: retry });
  sign.show('TRY AGAIN', 'red');
}

/**
 * @param {URLSearchParams} params The request.
 * @param {{ wanted?: { drive: number|null, hasDrive: boolean }|null }} [opts] The start a shared link names.
 */
async function runPlan(params, { wanted = null } = {}) {
  state.request?.abort();
  const controller = new AbortController();
  const id = ++state.requestId;
  state.request = controller;
  state.last = { params, wanted };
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
    const { trip, shared } = openingDrive(plan, wanted);
    Object.assign(state, { plan, params, selected: trip, highlight: null });
    render();
    renderLinkNote(shared);
    syncUrl();
    scrollTo($('#results'));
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

// ---------- links ----------

const linkTo = (base) => planUrl(base, state.params, state.plan, state.selected);

/** Keeps the address bar on the plan and drive on screen, without adding history entries. */
function syncUrl(delay = 0) {
  window.clearTimeout(state.urlTimer);
  const write = () => {
    if (state.plan) history.replaceState(null, '', linkTo(location.pathname));
  };
  if (delay) state.urlTimer = window.setTimeout(write, delay);
  else write();
}

/** Says when a link opened on its own start rather than the recommended one, or lost it. */
function renderLinkNote(shared) {
  const box = $('#link-note');
  box.hidden = shared === 'none';
  const lead = state.plan.recommended;
  const best = lead ? ` The recommended start is ${fmtTimeOn(lead.depart, state.plan.planned.depart)}.` : '';
  if (shared === 'shown') box.textContent = `This link opens the ${fmtTimeOn(state.selected.depart, state.plan.planned.depart)} drive it was shared with.${best}`;
  if (shared === 'missing') box.textContent = `The start in this link isn't one this plan offers, because it has passed or falls outside the window.${best}`;
}

/** Plans the link this page was opened with, or says why it can't. */
function openLink() {
  const params = new URLSearchParams(location.search);
  if (!params.get('from') || !params.get('to')) return;
  const wanted = readFragment(location.hash);
  const now = Date.now() / 1000;
  const problem = linkProblem(params, wanted, now);
  if (problem) {
    for (const key of ['leave', 'arriveBy']) if (!TIME_PATTERN.test(params.get(key) ?? '')) params.delete(key);
    if (parseStamp(params.get('replayDate')) === null) params.delete('replayDate');
    if (problem.offerTomorrow) params.set('day', 'tomorrow');
    fillForm(params);
    setStatus('error', problem.message, problem.offerTomorrow ? { label: 'Plan it for tomorrow', run: () => runPlan(formParams()) } : null);
    scrollTo($('#status'), 'center');
    return;
  }
  // "Tomorrow" in a link sent yesterday is today, so its own date decides.
  if (params.get('mode') !== 'replay' && wanted.on) params.set('day', dayFor(wanted.on, now).day);
  fillForm(params);
  runPlan(formParams(), { wanted });
}

/** A link to another start of the plan already open, or a section link that replaced the plan's own. */
function followHash() {
  if (!state.plan) return;
  const wanted = readFragment(location.hash);
  if (wanted.hasDrive) {
    const trip = tripAt(state.plan, wanted.drive);
    if (trip) select(trip, { show: true });
    renderLinkNote(trip ? 'none' : 'missing');
  }
  syncUrl();
}

// ---------- verdict ----------

function savingLine({ km, what }) {
  const count = el('strong', { class: 'saving-km', text: '0' });
  countUp(count, km, (value) => Math.round(value).toLocaleString('en-IN'));
  return el('p', { class: 'saving' }, count, el('span', { text: `km less ${what} than your plan` }));
}

/** Opens the arrive-by field for someone the answer would make too late. */
function askDeadline() {
  $('#more').open = true;
  $('#arriveBy').focus({ preventScroll: true });
  scrollTo($('#more'), 'center');
}

function flashLabel(button, text) {
  const original = button.dataset.label ?? button.textContent;
  button.dataset.label = original;
  button.textContent = text;
  window.setTimeout(() => { button.textContent = original; }, COPY_FEEDBACK_MS);
}

// Built from the state, never read back from the address bar, so the text and its link always match.
const currentShareText = () => shareText(state.plan, state.selected, linkTo(`${location.origin}${location.pathname}`));

/** Families plan winter trips together, so the selected drive is one tap from WhatsApp. */
function shareRow() {
  const copy = el('button', { type: 'button', id: 'copy-plan', class: 'btn btn-ghost', text: 'Copy plan' });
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
  $('#share-note').textContent = `Shares the drive on view: ${fmtDate(t.depart)}, ${fmtTime(t.depart)} IST${state.plan.deadline ? ', with your deadline' : ''}.`;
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
    v.note ? el('p', { class: 'detail-note', text: v.note }) : null,
    v.gap ? el('p', { class: 'gap', text: v.gap }) : null,
    v.saving ? savingLine(v.saving) : null,
    checksBlock(v, showDrive),
    v.askDeadline ? el('p', { class: 'detail-note' }, 'Too late for you? ', el('button', { type: 'button', class: 'link-btn', id: 'ask-deadline', text: 'Set an arrive-by time', onclick: askDeadline })) : null);
  const deadline = plan.deadline
    ? el('span', { class: 'route-line', text: `Arrive by ${fmtTimeOn(plan.deadline.arriveByTs, plan.planned.depart)}${plan.deadline.bufferMin ? ` with a ${plan.deadline.bufferMin} min buffer` : ''}` })
    : null;
  box.replaceChildren(...[
    el('div', { class: 'verdict-top' }, sourceTag(plan),
      el('span', { class: 'route-line', text: `${plan.from.name} → ${plan.to.name} · ${Math.round(plan.route.distanceKm)} km` }), deadline),
    // Two starts worth weighing get equal space; otherwise the single answer leads as before.
    v.choice ? decisionBlock(v, showDrive) : el('div', { class: 'verdict-main' }, answerBlock(v), copy),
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

/** Everything that describes the drive on view. It all reads state.selected, so it can't disagree. */
function renderSelectionViews() {
  const { plan, selected } = state;
  markViewing($('#result-body'), selected);
  renderDriveHead($('#drive-title'), $('#drive-day'), plan, selected);
  renderTimelineNow();
  renderRobustness({ section: $('#robust'), when: $('#robust-when'), body: $('#robust-body') }, plan, selected);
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
  renderCompare($('#compare'), plan, showDrive);
  $('#back-to-cards').hidden = $('#compare').hidden;
  renderWhy($('#why'), plan);
  sim.build(plan, state.selected);
  renderSelectionViews();
  renderLegends();
  renderNotes(plan);
  renderMap();
  renderChart();
  reveal($('#results'));
  setStatus('done', verdict.announce ?? verdict.headline);
  sign.show(...verdict.sign);
}

/** Brings the selected-drive panel into view and puts the keyboard and screen reader there. */
function revealDrive() {
  $('#drive-title').focus({ preventScroll: true });
  scrollTo($('#drive'));
}

function backToCards() {
  const cards = $('#compare');
  ($('.option.is-viewing [data-view]', cards) ?? $('[data-view]', cards))?.focus({ preventScroll: true });
  scrollTo(cards);
}

/**
 * Puts another departure on view from data already loaded: no network, no rebuilt layers.
 * @param {object} trip
 * @param {{ animate?: boolean, show?: boolean }} [opts] show also scrolls to the details, even when
 *   this drive is already the one on view; dragging never does, so the page stays put.
 */
function select(trip, { animate = true, show = false } = {}) {
  if (!state.plan) return;
  if (trip.depart !== state.selected?.depart) {
    state.selected = trip;
    state.highlight = null;
    $('#link-note').hidden = true;
    sim.mark(trip);
    sim.reveal(trip);
    renderSelectionViews();
    cancelChart();
    if (animate) animateFogChart($('#chart'), state.plan, trip, { selectedOnly: true });
    else drawFogChart($('#chart'), state.plan, trip);
    state.map?.highlight(null);
    state.map?.show(state.plan, trip);
    syncUrl(animate ? 0 : URL_DELAY_MS);
  }
  if (show) revealDrive();
}

function showDrive(trip) {
  select(trip, { show: true });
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
      restoreExample(button.dataset);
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

  $('#day').addEventListener('change', describeReplay);
  $('#arriveBy').addEventListener('input', describeArriveBy);
  $('#buffer').addEventListener('change', describeArriveBy);
  $('#clear-arrive').addEventListener('click', () => {
    $('#arriveBy').value = '';
    $('#buffer').value = '0';
    describeArriveBy();
    $('#arriveBy').focus();
  });

  $('#retry').addEventListener('click', () => state.followUp?.run());
  $('#retry-results').addEventListener('click', retry);
  $('#back-to-cards').addEventListener('click', backToCards);
  window.addEventListener('hashchange', followHash);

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
  openLink();
}

init();
