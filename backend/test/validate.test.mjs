import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserError } from '../src/errors.mjs';
import { istMidnightTs } from '../src/time.mjs';
import { DEFAULT_REPLAY_DATE, parsePlanQuery } from '../src/validate.mjs';

const NOW = istMidnightTs('2026-12-20') + 22 * 3600;

test('applies sensible defaults', () => {
  const q = parsePlanQuery({ from: 'Delhi', to: 'Lucknow' }, NOW);
  assert.equal(q.leaveMinutes, 5 * 60);
  assert.equal(q.dayOffset, 1);
  assert.equal(q.flexHours, 6);
  assert.equal(q.mode, 'live');
  assert.equal(q.replayDate, null);
});

test('accepts a replay of a past foggy night', () => {
  const q = parsePlanQuery({ from: 'Delhi', to: 'Agra', mode: 'replay' }, NOW);
  assert.equal(q.replayDate, DEFAULT_REPLAY_DATE);
});

test('rejects bad input with a friendly UserError', () => {
  const bad = [
    { from: 'Delhi', to: 'delhi' },
    { from: '', to: 'Agra' },
    { from: '<script>', to: 'Agra' },
    { from: 'Delhi', to: 'Agra', leave: '25:00' },
    { from: 'Delhi', to: 'Agra', day: 'yesterday' },
    { from: 'Delhi', to: 'Agra', day: 'toString' },
    { from: 'Delhi', to: 'Agra', flex: '13' },
    { from: 'Delhi', to: 'Agra', flex: '2.5' },
    { from: 'Delhi', to: 'Agra', mode: 'future' },
    { from: 'Delhi', to: 'Agra', mode: 'replay', replayDate: '2026-12-19' },
    { from: 'Delhi', to: 'Agra', mode: 'replay', replayDate: '2025-02-30' },
  ];
  for (const query of bad) {
    assert.throws(() => parsePlanQuery(query, NOW), UserError, JSON.stringify(query));
  }
});
