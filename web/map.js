/**
 * Route map (Leaflet), each stretch coloured by the fog the chosen departure meets there.
 * The road is split into one line per checkpoint once per plan; picking another departure only
 * restyles those lines, so the map and its layers are never rebuilt while you browse start times.
 */
import { LEVELS, el, fmtEtaOn } from './dom.js?v=10';

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const UNKNOWN = Object.freeze({ label: 'No forecast', color: '#8a93a6', dashArray: '6 8' });
const HIGHLIGHT_COLOR = '#ffb224';

function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Leaflet treats tooltip strings as HTML, so tooltips are given text nodes instead. */
const tip = (text) => el('span', { text });
const isLevel = (v) => Number.isInteger(v) && v >= 0 && v < LEVELS.length;

/** Road geometry with each vertex's km, scaled to the checkpoints' distances. */
function measure(data) {
  const geom = data.route.geometry;
  const { points } = data;
  const cumulative = [0];
  for (let i = 1; i < geom.length; i += 1) cumulative.push(cumulative[i - 1] + haversineKm(geom[i - 1], geom[i]));
  // The road geometry and the sampled checkpoints measure distance slightly differently.
  const scale = (points[points.length - 1].km || 1) / (cumulative[cumulative.length - 1] || 1);
  return { geom, km: cumulative.map((c) => c * scale) };
}

/** One polyline's worth of vertices per checkpoint stretch (bridged so the line stays continuous). */
function splitByStretch(data, measured) {
  const { points } = data;
  const ends = points.map((p, i) => (i === points.length - 1 ? Infinity : (p.km + points[i + 1].km) / 2));
  const owner = [];
  let idx = 0;
  measured.km.forEach((km) => {
    while (km > ends[idx]) idx += 1;
    owner.push(idx);
  });
  const pieces = points.map(() => []);
  measured.geom.forEach((vertex, g) => {
    pieces[owner[g]].push(vertex);
    if (g + 1 < measured.geom.length && owner[g + 1] !== owner[g]) pieces[owner[g]].push(measured.geom[g + 1]);
  });
  return pieces;
}

function styleFor(level) {
  if (!isLevel(level)) return { color: UNKNOWN.color, dashArray: UNKNOWN.dashArray, opacity: 0.9, weight: 5 };
  return { color: LEVELS[level].color, dashArray: null, opacity: 0.95, weight: 6 };
}

/**
 * Creates the map inside `container`. Returns null (and explains why in the page)
 * if Leaflet failed to load, so the rest of the results still work.
 * @returns {{ show(data: object, trip: object): void, highlight(range: object|null): void } | null}
 */
export function createRouteMap(container) {
  const L = window.L;
  if (!L) {
    container.replaceChildren(el('p', { class: 'map-fallback', text: 'The map could not load. The fog chart still shows your drive.' }));
    return null;
  }
  const map = L.map(container, { scrollWheelZoom: false });
  L.tileLayer(TILE_URL, { maxZoom: 18, className: 'dark-tiles', attribution: TILE_ATTRIBUTION }).addTo(map);
  let current = null;
  let group = null;
  let lines = [];
  let measured = null;
  let glow = null;

  function build(data) {
    group?.remove();
    glow?.remove();
    glow = null;
    group = L.layerGroup();
    measured = measure(data);
    lines = splitByStretch(data, measured).map((coords) => {
      if (coords.length < 2) return null;
      return L.polyline(coords, { lineCap: 'round', ...styleFor(null) }).bindTooltip(tip('')).addTo(group);
    });
    const pin = (place, color, label) =>
      L.circleMarker([place.lat, place.lon], { radius: 7, color: '#05070b', weight: 2, fillColor: color, fillOpacity: 1 })
        .bindTooltip(tip(label))
        .addTo(group);
    pin(data.from, '#edeff3', `Start: ${data.from.name}`);
    pin(data.to, '#ffb224', `End: ${data.to.name}`);
    group.addTo(map);
    current = data;
    requestAnimationFrame(() => {
      map.invalidateSize();
      map.fitBounds(L.latLngBounds(data.route.geometry), { padding: [28, 28] });
    });
  }

  return {
    show(data, trip) {
      if (current !== data) build(data);
      const { points } = data;
      lines.forEach((line, i) => {
        if (!line) return;
        const level = trip.levels?.[i];
        line.setStyle(styleFor(level));
        const when = Number.isFinite(trip.offsets?.[i]) ? `, around ${fmtEtaOn(trip.depart + trip.offsets[i] * 60, trip.depart)}` : '';
        const what = isLevel(level) ? LEVELS[level].label : UNKNOWN.label;
        line.setTooltipContent(tip(`${what} near km ${Math.round(points[i].km)}${when}`));
      });
    },
    /** Lights up a km range of the road (a stretch from the fog timeline), or clears it with null. */
    highlight(range) {
      glow?.remove();
      glow = null;
      if (!range || !measured) return;
      const coords = measured.geom.filter((_, g) => measured.km[g] >= range.fromKm - 0.5 && measured.km[g] <= range.toKm + 0.5);
      if (coords.length < 2) return;
      glow = L.polyline(coords, { color: HIGHLIGHT_COLOR, weight: 14, opacity: 0.45, lineCap: 'round', interactive: false }).addTo(map);
      glow.bringToBack();
      const bounds = glow.getBounds();
      if (!map.getBounds().contains(bounds)) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 10 });
    },
  };
}
