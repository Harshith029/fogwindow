// The dev server with no network: the real handler and engine, but every upstream answer comes from
// the recorded Delhi to Lucknow night in backend/test/fixtures. Used by scripts/browser-flows.cjs.
// Usage: PORT=8799 node scripts/offline-server.mjs
//
// Delhi to Lucknow on the replay date is the recorded road and forecast, so its numbers are the real
// ones. Any other trip borrows that night's fog along a straight line: fine for testing the page,
// but not weather, so never quote those numbers. Two made-up towns exercise the forecast gaps:
//   Gapville   no forecast from early afternoon on      Blankton   no forecast at all
import { fixture, forecastAnswer, hourlyFor, jsonResponse, HOUR } from '../backend/test/fixtures/support.mjs';

const DAY = 24 * HOUR;
/** Hours into the forecast (UTC) from which Gapville's is missing: 1 pm in India on the second day. */
const GAP_FROM_HOUR = 31.5;
const TOWNS = Object.freeze({
  delhi: [28.65195, 77.23149, 'Delhi'], lucknow: [26.83928, 80.92313, 'Uttar Pradesh'],
  noida: [28.58, 77.33, 'Uttar Pradesh'], gurugram: [28.46, 77.03, 'Haryana'], agra: [27.18, 78.02, 'Uttar Pradesh'],
  chandigarh: [30.74, 76.79, 'Chandigarh'], jaipur: [26.92, 75.79, 'Rajasthan'], amritsar: [31.63, 74.87, 'Punjab'],
  kanpur: [26.46, 80.35, 'Uttar Pradesh'], varanasi: [25.32, 83.01, 'Uttar Pradesh'], patna: [25.59, 85.14, 'Bihar'],
  gapville: [27.9, 79.1, 'Test'], blankton: [27.5, 79.6, 'Test'],
});

const near = ([lat, lon], [aLat, aLon]) => Math.abs(lat - aLat) < 0.02 && Math.abs(lon - aLon) < 0.02;
const townAt = (point) => Object.keys(TOWNS).find((name) => near(point, TOWNS[name]));

function geocode(url) {
  const name = url.searchParams.get('name').toLowerCase();
  const town = TOWNS[name];
  if (!town) return jsonResponse({ results: [] });
  const label = name[0].toUpperCase() + name.slice(1);
  return jsonResponse({ results: [{ name: label, admin1: town[2], latitude: town[0], longitude: town[1], country_code: 'IN' }] });
}

function route(url) {
  const [a, b] = url.pathname.split('/').pop().split(';').map((pair) => pair.split(',').map(Number).reverse());
  if (townAt(a) === 'delhi' && townAt(b) === 'lucknow') {
    return jsonResponse({ code: 'Ok', routes: [{
      distance: fixture.route.distanceKm * 1000,
      duration: fixture.route.durationSec,
      geometry: { coordinates: fixture.route.geometry.map(([lat, lon]) => [lon, lat]) },
    }] });
  }
  const km = Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 98);
  const steps = 60;
  const coordinates = Array.from({ length: steps + 1 }, (_, i) => [a[1] + ((b[1] - a[1]) * i) / steps, a[0] + ((b[0] - a[0]) * i) / steps]);
  return jsonResponse({ code: 'Ok', routes: [{ distance: km * 1000, duration: (km / 70) * HOUR, geometry: { coordinates } }] });
}

function forecast(url) {
  const lats = url.searchParams.get('latitude').split(',').map(Number);
  const lons = url.searchParams.get('longitude').split(',').map(Number);
  const replayDate = url.searchParams.get('start_date');
  const start = replayDate ? Date.parse(`${replayDate}T00:00:00Z`) / 1000 : Math.floor(Date.now() / 1000 / DAY) * DAY;
  const town = townAt([lats[lats.length - 1], lons[lons.length - 1]]);
  if (start === fixture.grid.start && town === 'lucknow') return jsonResponse(forecastAnswer(fixture.grid, lats.length));
  const rows = fixture.grid.levels;
  const known = (hour) => town !== 'blankton' && !(town === 'gapville' && hour >= GAP_FROM_HOUR);
  const keep = (values) => values.map((v, hour) => (known(hour) ? v : null));
  return jsonResponse(lats.map((_, i) => {
    const row = Math.round((i / Math.max(1, lats.length - 1)) * (rows.length - 1));
    return hourlyFor({ start, levels: keep(rows[row]), visibility: keep(fixture.grid.visibility[row]) });
  }));
}

globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname.startsWith('geocoding-api')) return geocode(url);
  if (url.hostname.includes('project-osrm')) return route(url);
  return forecast(url);
};

process.env.PORT ??= '8799';
await import('./dev-server.mjs');
