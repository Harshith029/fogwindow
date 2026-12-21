// How an estimated arrival is shown: rounded up to the minute, so the clock on the page
// can never contradict the exact on-time test the planner makes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withDeadline } from '../src/fog.mjs';
import { etaMinute, istClock, istClockOn } from '../src/time.mjs';
import { at } from './fixtures/support.mjs';

test('an arrival rounds up to the next minute, and a whole minute stays put', () => {
  const deadline = at('14:45');
  const shown = (offset) => istClock(etaMinute(deadline + offset));
  assert.equal(shown(-1), '14:45');
  assert.equal(shown(0), '14:45');
  assert.equal(shown(1), '14:46');
  assert.equal(shown(29), '14:46');
  assert.equal(shown(59), '14:46');
  assert.equal(shown(60), '14:46');
  assert.equal(shown(61), '14:47');
});

test('the shown arrival, the margin and the on-time verdict always agree', () => {
  const deadline = at('14:45');
  for (let offset = -200; offset <= 200; offset += 1) {
    const trip = withDeadline({ arrive: deadline + offset, complete: true }, deadline);
    const shown = etaMinute(trip.arrive);
    assert.equal(trip.meetsDeadline, shown <= deadline, `offset ${offset}`);
    assert.equal(trip.slackMin, (deadline - shown) / 60, `offset ${offset}`);
  }
});

test('rounding up across midnight moves to the next day', () => {
  const midnight = at('00:00');
  assert.equal(istClock(etaMinute(midnight - 30)), '00:00');
  assert.equal(istClockOn(etaMinute(midnight - 30), midnight - 3600), '00:00 on 2025-12-30');
  assert.equal(istClockOn(midnight - 3600, at('05:00')), '23:00 on 2025-12-29');
  assert.equal(istClockOn(at('13:34'), at('05:00')), '13:34');
});
