// Run a real plan locally (live Open-Meteo + OSRM, no AWS needed).
// Usage: node scripts/local-plan.mjs Delhi Lucknow [live|replay] [HH:MM]
import { planTrip } from '../backend/src/plan.mjs';

const [from = 'Delhi', to = 'Lucknow', mode = 'live', leave = '05:00'] = process.argv.slice(2);
const fmt = (ts) =>
  new Date(ts * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

const started = Date.now();
const d = await planTrip({ from, to, mode, leave, day: 'tomorrow', flex: '6' });
const summary = (t) =>
  t && `${fmt(t.depart)} -> ${fmt(t.arrive)} | fog ${t.fogKm} km | dense ${t.denseKm} km | exposure ${t.exposure}`;

console.log(`${d.from.name} -> ${d.to.name} | ${d.route.distanceKm} km via ${d.route.source} | ${d.points.length} points | mode ${d.mode}`);
console.log('planned :', summary(d.planned));
console.log('best    :', summary(d.best));
console.log('options :', d.candidates.length, '| notes:', d.notes.join(' ') || '-', `| ${Date.now() - started} ms`);
