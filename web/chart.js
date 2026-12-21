/**
 * Time–space fog chart drawn as an LED dot matrix: distance runs across, time runs down.
 * Lit dots are forecast fog, grey rings are hours with no forecast; the lines are drives through it.
 */
import { IST_OFFSET_SECONDS, LEVELS, fmtClock, fmtShortDay, prefersReducedMotion } from './dom.js?v=10';

export const TRIP_STYLES = Object.freeze({
  planned: Object.freeze({ color: '#ff5a5f', dash: [6, 5], width: 2.25, glow: 0, label: 'Your planned drive' }),
  best: Object.freeze({ color: '#3ddc97', dash: [], width: 3, glow: 12, label: 'Recommended start' }),
  earliest: Object.freeze({ color: '#93a8ff', dash: [], width: 3, glow: 10, label: 'Earliest arrival' }),
  selected: Object.freeze({ color: '#ffb224', dash: [2, 5], width: 2.5, glow: 6, label: 'Selected departure' }),
});

const DOT_GAP = 7;
const DOT_RADIUS = 2.1;
const UNLIT_ALPHA = 0.07;
const UNKNOWN_RING = 'rgba(138, 147, 166, 0.55)';
const PAD = Object.freeze({ left: 56, right: 14, top: 12, bottom: 32 });
const AXIS_FONT = '500 11px "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const LABEL_GAP_PX = 14;
const MIN_ROW_GAP_PX = 22;
const KM_STEPS = Object.freeze([5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]);
const HOUR_STEPS = Object.freeze([1, 2, 3, 4, 6, 12, 24]);
const DRAW_MS = 1400;
const HOUR = 3600;
const TAU = Math.PI * 2;
const easeInOutCubic = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const isLevel = (v) => Number.isInteger(v) && v >= 0 && v < LEVELS.length;

let frame = 0;
let baseCache = { data: null, key: '', layer: null };

/** km where stretch i starts: half-way back to the previous checkpoint. */
const stretchStart = (points, i) => (i === 0 ? 0 : (points[i - 1].km + points[i].km) / 2);

function layout(canvas, data) {
  const width = Math.max(280, Math.round(canvas.parentElement.clientWidth));
  const height = Math.max(320, Math.min(560, Math.round(width * 0.8)));
  const trips = [data.planned, ...data.candidates];
  // Not clamped to the forecast grid: hours outside it are drawn as "no forecast".
  const t0 = Math.min(...trips.map((t) => t.depart)) - HOUR;
  const t1 = Math.max(...trips.map((t) => t.arrive)) + HOUR;
  if (!(t1 > t0)) return null;
  const kmMax = data.points[data.points.length - 1].km || 1;
  const plot = { x: PAD.left, y: PAD.top, w: width - PAD.left - PAD.right, h: height - PAD.top - PAD.bottom };
  return {
    width, height, t0, t1, kmMax, plot,
    dpr: Math.min(2, window.devicePixelRatio || 1),
    x: (km) => plot.x + (km / kmMax) * plot.w,
    y: (ts) => plot.y + ((ts - t0) / (t1 - t0)) * plot.h,
  };
}

/** One dot per 7 px cell, lit by the fog level of the stretch and hour it falls in. */
function drawDots(ctx, data, geo) {
  const { points, grid } = data;
  const { plot, kmMax, t0, t1 } = geo;
  const ends = points.map((p, i) => (i === points.length - 1 ? Infinity : (p.km + points[i + 1].km) / 2));
  const cols = Math.max(1, Math.floor(plot.w / DOT_GAP));
  const rows = Math.max(1, Math.floor(plot.h / DOT_GAP));
  const x0 = plot.x + (plot.w - (cols - 1) * DOT_GAP) / 2;
  const y0 = plot.y + (plot.h - (rows - 1) * DOT_GAP) / 2;
  const step = grid.step || HOUR;

  const stretchOfColumn = [];
  for (let c = 0, s = 0; c < cols; c += 1) {
    const km = ((x0 + c * DOT_GAP - plot.x) / plot.w) * kmMax;
    while (km > ends[s]) s += 1;
    stretchOfColumn.push(s);
  }

  // One path per brightness keeps this to a handful of fills instead of thousands.
  const lit = LEVELS.map(() => new Path2D());
  const unlit = new Path2D();
  const unknown = new Path2D();
  for (let r = 0; r < rows; r += 1) {
    const cy = y0 + r * DOT_GAP;
    const slot = Math.floor((t0 + ((cy - plot.y) / plot.h) * (t1 - t0) - grid.start) / step);
    const inGrid = slot >= 0 && slot < grid.hours;
    for (let c = 0; c < cols; c += 1) {
      const cx = x0 + c * DOT_GAP;
      const raw = inGrid ? grid.levels[stretchOfColumn[c]]?.[slot] : null;
      // Unknown stays unknown: a missing value is never drawn as clear.
      const path = !isLevel(raw) ? unknown : raw > 0 ? lit[raw] : unlit;
      path.moveTo(cx + DOT_RADIUS, cy);
      path.arc(cx, cy, DOT_RADIUS, 0, TAU);
    }
  }
  ctx.fillStyle = `rgba(237, 239, 243, ${UNLIT_ALPHA})`;
  ctx.fill(unlit);
  for (let level = 1; level < LEVELS.length; level += 1) {
    ctx.fillStyle = `rgba(237, 239, 243, ${LEVELS[level].dot})`;
    ctx.fill(lit[level]);
  }
  ctx.strokeStyle = UNKNOWN_RING;
  ctx.lineWidth = 0.9;
  ctx.stroke(unknown);
}

function hairline(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

/** The smallest step whose labels, measured in the axis font, keep a clear gap between them. */
function kmStepFor(ctx, kmMax, plotW) {
  const widest = ctx.measureText(`${Math.round(kmMax)} km`).width;
  return KM_STEPS.find((step) => (step / kmMax) * plotW >= widest + LABEL_GAP_PX) ?? KM_STEPS[KM_STEPS.length - 1];
}

function hourStepFor(spanSeconds, plotH) {
  return HOUR_STEPS.find((h) => ((h * HOUR) / spanSeconds) * plotH >= MIN_ROW_GAP_PX) ?? 24;
}

function drawAxes(ctx, geo) {
  const { plot, t0, t1, kmMax, x, y } = geo;
  ctx.font = AXIS_FONT;
  ctx.fillStyle = 'rgba(237, 239, 243, 0.5)';
  ctx.strokeStyle = 'rgba(237, 239, 243, 0.07)';
  ctx.lineWidth = 1;

  // Time ticks on whole IST hours, spaced so labels never touch; midnight shows the date instead.
  const everyHours = hourStepFor(t1 - t0, plot.h);
  const firstTick = Math.ceil((t0 + IST_OFFSET_SECONDS) / HOUR) * HOUR - IST_OFFSET_SECONDS;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let ts = firstTick; ts <= t1; ts += HOUR) {
    const istHour = ((ts + IST_OFFSET_SECONDS) / HOUR) % 24;
    if (istHour % everyHours !== 0) continue;
    const yy = Math.round(y(ts)) + 0.5;
    if (yy < plot.y + 4 || yy > plot.y + plot.h - 4) continue;
    hairline(ctx, plot.x, yy, plot.x + plot.w, yy);
    ctx.fillText(istHour === 0 ? fmtShortDay(ts) : fmtClock(ts), plot.x - 8, yy);
  }

  const kmStep = kmStepFor(ctx, kmMax, plot.w);
  ctx.textBaseline = 'top';
  let lastRight = -Infinity;
  for (let km = 0; km <= kmMax; km += kmStep) {
    const xx = Math.round(x(km)) + 0.5;
    hairline(ctx, xx, plot.y, xx, plot.y + plot.h);
    const label = `${km} km`;
    const w = ctx.measureText(label).width;
    const alignRight = xx + w / 2 > plot.x + plot.w;
    const left = alignRight ? xx - w : xx - w / 2;
    if (left < lastRight + 6) continue;
    ctx.textAlign = alignRight ? 'right' : 'center';
    ctx.fillText(label, xx, plot.y + plot.h + 10);
    lastRight = left + w;
  }
}

function drawNow(ctx, data, geo) {
  const { plot, t0, t1, y } = geo;
  if (!(data.now > t0 && data.now < t1)) return;
  const yy = Math.round(y(data.now)) + 0.5;
  ctx.save();
  ctx.strokeStyle = 'rgba(147, 168, 255, 0.8)';
  ctx.setLineDash([3, 4]);
  hairline(ctx, plot.x, yy, plot.x + plot.w, yy);
  ctx.restore();
  ctx.font = AXIS_FONT;
  ctx.fillStyle = '#93a8ff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'bottom';
  ctx.fillText(data.mode === 'replay' ? 'replay "now"' : 'now', plot.x + 6, yy - 4);
}

/** Dots, axes and the "now" line, cached offscreen so animation frames only redraw the drives. */
function baseLayer(data, geo) {
  const key = `${geo.width}x${geo.height}@${geo.dpr}`;
  if (baseCache.data === data && baseCache.key === key) return baseCache.layer;
  const layer = document.createElement('canvas');
  layer.width = Math.round(geo.width * geo.dpr);
  layer.height = Math.round(geo.height * geo.dpr);
  const ctx = layer.getContext('2d');
  ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
  drawDots(ctx, data, geo);
  drawAxes(ctx, geo);
  drawNow(ctx, data, geo);
  baseCache = { data, key, layer };
  return layer;
}

function tripVertices(trip, data, geo) {
  const vertices = data.points.map((_, i) => [
    geo.x(stretchStart(data.points, i)),
    geo.y(trip.depart + trip.offsets[i] * 60),
  ]);
  vertices.push([geo.x(geo.kmMax), geo.y(trip.arrive)]);
  return vertices;
}

/** Strokes the first `progress` (0..1) of a polyline and returns where the pen stopped. */
function strokePartial(ctx, vertices, progress) {
  const lengths = vertices.slice(1).map((v, i) => Math.hypot(v[0] - vertices[i][0], v[1] - vertices[i][1]));
  let remaining = lengths.reduce((sum, len) => sum + len, 0) * progress;
  let pen = vertices[0];
  ctx.beginPath();
  ctx.moveTo(pen[0], pen[1]);
  for (let i = 1; i < vertices.length && remaining > 0; i += 1) {
    const len = lengths[i - 1];
    const f = len <= remaining ? 1 : remaining / len;
    const [ax, ay] = vertices[i - 1];
    pen = [ax + (vertices[i][0] - ax) * f, ay + (vertices[i][1] - ay) * f];
    ctx.lineTo(pen[0], pen[1]);
    remaining -= len;
  }
  ctx.stroke();
  return pen;
}

function drawTrip(ctx, vertices, style, progress) {
  if (progress <= 0) return;
  ctx.save();
  ctx.strokeStyle = style.color;
  ctx.lineWidth = style.width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.setLineDash(style.dash);
  ctx.shadowColor = style.color;
  ctx.shadowBlur = style.glow;
  const pen = strokePartial(ctx, vertices, progress);
  if (progress < 1) {
    // A headlight at the front of the drive while it animates.
    ctx.setLineDash([]);
    ctx.shadowBlur = 16;
    ctx.fillStyle = style.color;
    ctx.beginPath();
    ctx.arc(pen[0], pen[1], 4, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** A stretch picked in the fog timeline: its km band, and a box where the drive crosses it. */
function drawHighlight(ctx, geo, h) {
  if (!h) return;
  const x1 = geo.x(h.fromKm);
  const x2 = geo.x(h.toKm);
  const y1 = geo.y(h.enter);
  const y2 = geo.y(h.exit);
  ctx.save();
  ctx.fillStyle = 'rgba(255, 178, 36, 0.08)';
  ctx.fillRect(x1, geo.plot.y, Math.max(2, x2 - x1), geo.plot.h);
  ctx.strokeStyle = 'rgba(255, 178, 36, 0.95)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 3]);
  ctx.strokeRect(x1, Math.min(y1, y2) - 5, Math.max(2, x2 - x1), Math.abs(y2 - y1) + 10);
  ctx.restore();
}

/**
 * Paints one frame. `progress` (0..1) is how much of each drive is drawn; with
 * `selectedOnly`, the planned and recommended drives are drawn in full and only the selection animates.
 */
function paint(canvas, data, selected, { progress = 1, selectedOnly = false, highlight = null } = {}) {
  const geo = layout(canvas, data);
  if (!geo) return;
  const pixelWidth = Math.round(geo.width * geo.dpr);
  const pixelHeight = Math.round(geo.height * geo.dpr);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    canvas.style.width = `${geo.width}px`;
    canvas.style.height = `${geo.height}px`;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, pixelWidth, pixelHeight);
  ctx.drawImage(baseLayer(data, geo), 0, 0);
  ctx.setTransform(geo.dpr, 0, 0, geo.dpr, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(geo.plot.x, geo.plot.y, geo.plot.w, geo.plot.h);
  ctx.clip();
  drawHighlight(ctx, geo, highlight);
  const mainProgress = selectedOnly ? 1 : progress;
  const recommended = data.recommended ?? data.best;
  drawTrip(ctx, tripVertices(data.planned, data, geo), TRIP_STYLES.planned, mainProgress);
  // When no start meets the deadline, the drive shown is the earliest arrival, not a recommendation.
  const leadStyle = recommended?.meetsDeadline === false ? TRIP_STYLES.earliest : TRIP_STYLES.best;
  if (recommended) drawTrip(ctx, tripVertices(recommended, data, geo), leadStyle, mainProgress);
  const isExtra = selected && selected.depart !== data.planned.depart && selected.depart !== recommended?.depart;
  if (isExtra) drawTrip(ctx, tripVertices(selected, data, geo), TRIP_STYLES.selected, progress);
  ctx.restore();
}

/** Stops the running drive animation, so an earlier plan can't keep painting over a newer one. */
export function stopFogChart() {
  cancelAnimationFrame(frame);
  frame = 0;
}

/** Draws the chart at once, ending any animation that is still running. */
export function drawFogChart(canvas, data, selected, opts = {}) {
  stopFogChart();
  paint(canvas, data, selected, opts);
}

/** Draws the drives in over time, like headlights moving through the fog. */
export function animateFogChart(canvas, data, selected, { selectedOnly = false, highlight = null } = {}) {
  stopFogChart();
  if (prefersReducedMotion()) {
    paint(canvas, data, selected, { highlight });
    return;
  }
  const started = performance.now();
  const tick = (now) => {
    const t = Math.min(1, (now - started) / DRAW_MS);
    paint(canvas, data, selected, { progress: easeInOutCubic(t), selectedOnly, highlight });
    frame = t < 1 ? requestAnimationFrame(tick) : 0;
  };
  frame = requestAnimationFrame(tick);
}

/** Redraws in full, unless an animation is running (it re-measures on every frame anyway). */
export function redrawFogChart(canvas, data, selected, highlight = null) {
  if (!frame) paint(canvas, data, selected, { highlight });
}

/** Drops the cached dot layer, e.g. once the web fonts for the axis labels arrive. */
export function resetFogChartCache() {
  baseCache = { data: null, key: '', layer: null };
}
