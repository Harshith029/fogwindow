import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserError } from '../src/errors.mjs';
import { istMidnightTs } from '../src/time.mjs';
import { parsePlanQuery } from '../src/validate.mjs';

const NOW = istMidnightTs('2026-12-20') + 22 * 3600;
const TRIP = Object.freeze({ from: 'Delhi', to: 'Agra' });

test('arriveBy and buffer are optional and default to no deadline', () => {
  const q = parsePlanQuery(TRIP, NOW);
  assert.equal(q.arriveByMinutes, null);
  assert.equal(q.bufferMin, 0);
  const empty = parsePlanQuery({ ...TRIP, arriveBy: '', buffer: '' }, NOW);
  assert.equal(empty.arriveByMinutes, null);
  assert.equal(empty.bufferMin, 0);
});

test('arriveBy is an IST HH:MM time and buffer one of 0, 15, 30 or 60', () => {
  const q = parsePlanQuery({ ...TRIP, arriveBy: '15:00', buffer: '30' }, NOW);
  assert.equal(q.arriveByMinutes, 900);
  assert.equal(q.bufferMin, 30);
  for (const buffer of ['0', '15', '60']) {
    assert.equal(parsePlanQuery({ ...TRIP, arriveBy: '00:00', buffer }, NOW).bufferMin, Number(buffer));
  }
});

test('rejects a bad arriveBy or buffer with a friendly UserError', () => {
  const bad = [
    { arriveBy: '3pm' },
    { arriveBy: '24:00' },
    { arriveBy: '9:00' },
    { arriveBy: '15:60' },
    { buffer: '45' },
    { buffer: '-15' },
    { buffer: '15.0' },
    { buffer: '1e1' },
    { arriveBy: '15:00', buffer: 'lots' },
  ];
  for (const extra of bad) {
    assert.throws(() => parsePlanQuery({ ...TRIP, ...extra }, NOW), UserError, JSON.stringify(extra));
  }
});
