/** Route map (Leaflet), each stretch coloured by the fog the chosen departure meets there. */
import { LEVELS, el, fmtTime } from './dom.js';

const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

function haversineKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Leaflet treats tooltip strings as HTML, so tooltips are given text nodes instead. */
const tip = (text) => el('span', { text });

/** Splits the road geometry into runs of equal fog level and draws each run in its colour. */
function routeLayer(L, data, trip) {
  const geom = data.route.geometry;
  const { points } = data;
  const cumulative = [0];
  for (let i = 1; i < geom.length; i += 1) cumulative.push(cumulative[i - 1] + haversineKm(geom[i - 1], geom[i]));
  // The road geometry and the sampled checkpoints measure distance slightly differently.
  const scale = (points[points.length - 1].km || 1) / (cumulative[cumulative.length - 1] || 1);
  const ends = points.map((p, i) => (i === points.length - 1 ? Infinity : (p.km + points[i + 1].km) / 2));
  const levelAt = (idx) => trip.levels[idx] ?? 0;

  const group = L.layerGroup();
  const addRun = (coords, idx) => {
    const level = levelAt(idx);
    const when = fmtTime(trip.depart + trip.offsets[idx] * 60);
    L.polyline(coords, { color: LEVELS[level].color, weight: 6, opacity: 0.95, lineCap: 'round' })
      .bindTooltip(tip(`${LEVELS[level].label} near km ${Math.round(points[idx].km)}, around ${when}`))
      .addTo(group);
  };
  let idx = 0;
  let run = [geom[0]];
  let runIdx = 0;
  for (let g = 1; g < geom.length; g += 1) {
    while (cumulative[g] * scale > ends[idx]) idx += 1;
    run.push(geom[g]);
    if (levelAt(idx) !== levelAt(runIdx) || g === geom.length - 1) {
      addRun(run, runIdx);
      run = [geom[g]];
      runIdx = idx;
    }
  }
  const pin = (place, color, label) =>
    L.circleMarker([place.lat, place.lon], { radius: 7, color: '#05070b', weight: 2, fillColor: color, fillOpacity: 1 })
      .bindTooltip(tip(label))
      .addTo(group);
  pin(data.from, '#edeff3', `Start: ${data.from.name}`);
  pin(data.to, '#ffb224', `End: ${data.to.name}`);
  return group;
}

/**
 * Creates the map inside `container`. Returns null (and explains why in the page)
 * if Leaflet failed to load, so the rest of the results still work.
 * @returns {{ show(data: object, trip: object): void } | null}
 */
export function createRouteMap(container) {
  const L = window.L;
  if (!L) {
    container.replaceChildren(el('p', { class: 'map-fallback', text: 'The map could not load. The fog chart still shows your drive.' }));
    return null;
  }
  const map = L.map(container, { scrollWheelZoom: false });
  L.tileLayer(TILE_URL, { maxZoom: 18, className: 'dark-tiles', attribution: TILE_ATTRIBUTION }).addTo(map);
  let layer = null;
  let framed = null;

  return {
    show(data, trip) {
      layer?.remove();
      layer = routeLayer(L, data, trip).addTo(map);
      requestAnimationFrame(() => {
        map.invalidateSize();
        // Only re-frame for a new route, so picking another departure doesn't move the map.
        if (framed !== data) {
          map.fitBounds(L.latLngBounds(data.route.geometry), { padding: [28, 28] });
          framed = data;
        }
      });
    },
  };
}
