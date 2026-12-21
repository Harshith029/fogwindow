// "More time to spare": the least foggy start that holds the deadline in most what-ifs.
// Synthetic trips pin each rule; the recorded Delhi to Lucknow replay pins the real answer.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTrips, planDepartures } from '../src/fog.mjs';
import { MARGIN_RULE, moreMargin } from '../src/margin.mjs';
import { stabilityFor } from '../src/scenarios.mjs';
import { istClock } from '../src/time.mjs';
import { allFinite, at, scoreFixture } from './fixtures/support.mjs';

const HOUR = 3600;
const MIN = 60;
const LATEST = 15 * HOUR;
const PLANNED = 5 * HOUR;

/** A trip arriving slackMin before the deadline. */
const trip = (departH, slackMin, denseKm, over = {}) => ({
  depart: departH * HOUR,
  arrive: LATEST - slackMin * MIN,
  denseKm,
  exposure: denseKm * 3,
  complete: true,
  meetsDeadline: slackMin >= 0,
  slackMin,
  ...over,
});
const checks = (onTime, { tested = 7, complete = tested } = {}) => ({ tested, completeCount: complete, meetingDeadline: onTime });

function choose(rows, recommendedDepart = 7.5) {
  const candidates = rows.map(([t]) => t);
  const stability = Object.fromEntries(rows.map(([t, s]) => [String(t.depart), s]));
  return moreMargin({
    candidates,
    stability,
    recommended: candidates.find((c) => c.depart === recommendedDepart * HOUR) ?? null,
    plannedDepart: PLANNED,
  });
}

test('real replay: 7:30 is the least foggy on-time start, 7:00 the one with more margin', () => {
  const plan = scoreFixture();
  assert.equal(plan.recommendations.withinDeadline, at('07:30'));
  assert.equal(plan.recommendations.moreMargin, at('07:00'));
  assert.deepEqual(plan.margin, {
    status: 'found',
    depart: at('07:00'),
    extraMarginMin: 22,
    extraDenseKm: 20.3,
    onTime: 5,
    recommendedOnTime: 2,
    tested: 7,
    rule: MARGIN_RULE,
  });
});

test('real replay: every departure has its own scenario count', () => {
  const plan = scoreFixture();
  const counts = Object.fromEntries(
    ['05:00', '05:30', '06:00', '06:30', '07:00', '07:30', '10:30'].map((c) => [c, plan.stability[String(at(c))].meetingDeadline]),
  );
  assert.deepEqual(counts, { '05:00': 7, '05:30': 6, '06:00': 6, '06:30': 6, '07:00': 5, '07:30': 2, '10:30': 0 });
});

test('picks the least dense qualifying start, not the one with the most margin', () => {
  const result = choose([[trip(5, 90, 250), checks(7)], [trip(6.5, 40, 190), checks(6)], [trip(7, 36, 150), checks(5)], [trip(7.5, 14, 130), checks(2)]]);
  assert.equal(result.status, 'found');
  assert.equal(result.depart, 7 * HOUR);
  assert.equal(result.extraDenseKm, 20);
  assert.equal(result.extraMarginMin, 22);
});

test('ties on dense fog fall back to the one ranking used everywhere', () => {
  const a = trip(6, 60, 150, { exposure: 500 });
  const b = trip(6.5, 45, 150, { exposure: 460 });
  assert.equal(choose([[a, checks(6)], [b, checks(6)], [trip(7.5, 14, 130), checks(2)]]).depart, b.depart);
  const near = trip(5.5, 60, 150);
  const far = trip(6.5, 45, 150);
  assert.ok(compareTrips(near, far, PLANNED) < 0);
  assert.equal(choose([[far, checks(6)], [near, checks(6)], [trip(7.5, 14, 130), checks(2)]]).depart, near.depart);
});

test('four of seven is not enough, and neither is a tie with the recommendation', () => {
  assert.equal(choose([[trip(7, 36, 150), checks(4)], [trip(7.5, 14, 130), checks(2)]]).status, 'none');
  assert.equal(choose([[trip(7, 36, 150), checks(5)], [trip(7.5, 14, 130), checks(5)]]).status, 'none');
  assert.equal(choose([[trip(7, 36, 150), checks(6)], [trip(7.5, 14, 130), checks(5)]]).status, 'found');
});

test('the extra margin must be at least 10 minutes', () => {
  assert.equal(MARGIN_RULE.minExtraMin, 10);
  assert.equal(choose([[trip(7, 23, 150), checks(6)], [trip(7.5, 14, 130), checks(2)]]).status, 'none');
  assert.equal(choose([[trip(7, 24, 150), checks(6)], [trip(7.5, 14, 130), checks(2)]]).status, 'found');
});

test('a start that misses the deadline as forecast never qualifies', () => {
  const late = trip(8, -5, 90);
  assert.equal(choose([[late, checks(6)], [trip(7.5, 14, 130), checks(2)]]).status, 'none');
});

test('a recommendation that holds in every scenario needs no alternative', () => {
  const result = choose([[trip(6, 60, 150), checks(7)], [trip(7.5, 30, 130), checks(7)]]);
  assert.equal(result.status, 'already-robust');
  assert.equal(result.depart, null);
});

test('what-ifs the forecast does not cover are never counted as on time', () => {
  const half = checks(5, { complete: 5 });
  assert.equal(choose([[trip(7, 36, 150), half], [trip(7.5, 14, 130), checks(2)]]).status, 'incomplete');
  assert.equal(choose([[trip(7, 36, 150), checks(6)], [trip(7.5, 14, 130), checks(2, { complete: 4 })]]).status, 'incomplete');
  // A fully checked alternative is still offered when another start has gaps.
  assert.equal(choose([[trip(6, 60, 180), checks(6)], [trip(7, 36, 150), half], [trip(7.5, 14, 130), checks(2)]]).depart, 6 * HOUR);
});

test('an impossible deadline has no on-time start to improve on', () => {
  const result = choose([[trip(5, -30, 250), checks(0)]], 99);
  assert.equal(result.status, 'no-on-time-start');
  assert.equal(result.depart, null);
});

test('without a deadline there is no margin block at all', () => {
  const plan = scoreFixture({ arriveByMinutes: null, bufferMin: 0 });
  assert.equal(plan.margin, null);
  assert.equal(plan.recommendations.moreMargin, null);
  assert.ok(Object.values(plan.stability).every((s) => s.meetingDeadline === null));
});

test('the buffer counts: a 30 min buffer on 15:00 behaves like a 14:30 deadline', () => {
  const buffered = scoreFixture({ arriveByMinutes: 15 * 60, bufferMin: 30 });
  const earlier = scoreFixture({ arriveByMinutes: 14 * 60 + 30, bufferMin: 0 });
  assert.deepEqual(buffered.recommendations, earlier.recommendations);
  assert.deepEqual(buffered.margin, earlier.margin);
  assert.deepEqual(buffered.stability, earlier.stability);
});

test('every supported buffer and a range of deadlines keep the rule', () => {
  let found = 0;
  for (const bufferMin of [0, 15, 30, 60]) {
    for (let arriveBy = 9 * 60; arriveBy <= 17 * 60; arriveBy += 15) {
      const plan = scoreFixture({ arriveByMinutes: arriveBy, bufferMin });
      const where = `arriveBy ${arriveBy} buffer ${bufferMin}`;
      const { withinDeadline, moreMargin: alt } = plan.recommendations;
      assert.ok(allFinite(plan), where);
      if (alt === null) {
        assert.notEqual(plan.margin.status, 'found', where);
        continue;
      }
      found += 1;
      const get = (ts) => plan.candidates.find((c) => c.depart === ts);
      assert.equal(plan.margin.status, 'found', where);
      assert.notEqual(alt, withinDeadline, where);
      assert.ok(get(alt).meetsDeadline, where);
      assert.ok(get(alt).slackMin - get(withinDeadline).slackMin >= MARGIN_RULE.minExtraMin, where);
      assert.ok(plan.stability[alt].meetingDeadline >= MARGIN_RULE.minOnTime, where);
      assert.ok(plan.stability[alt].meetingDeadline > plan.stability[withinDeadline].meetingDeadline, where);
    }
  }
  assert.ok(found > 10, `the rule fired ${found} times`);
});

test('all clear and all dense: nothing to trade, so no invented alternative', () => {
  for (const level of [0, 3]) {
    const row = Array.from({ length: 48 }, () => level);
    const base = { grid: { start: 0, step: HOUR, levels: [row, row] }, stretches: [60, 60], baseSpeedKmh: 60 };
    const latestArrival = 20 * HOUR;
    const plan = planDepartures({ ...base, plannedTs: 8 * HOUR, flexHours: 4, nowTs: 0, latestArrival });
    const stability = stabilityFor(plan.candidates.map((c) => c.depart), { ...base, pointKm: [0, 120], latestArrival });
    const result = moreMargin({ candidates: plan.candidates, stability, recommended: plan.withinDeadline, plannedDepart: 8 * HOUR });
    assert.equal(plan.withinDeadline.depart, 8 * HOUR, `level ${level}`);
    assert.equal(result.status, 'already-robust', `level ${level}`);
  }
});

test('a single departure has nothing to compare with', () => {
  assert.equal(choose([[trip(7.5, 14, 130), checks(2)]]).status, 'none');
});

test('a start on the previous night keeps its real date', () => {
  const plan = scoreFixture({ arriveByMinutes: 9 * 60 + 40, bufferMin: 0 });
  // 23:00 on the 29th is the only start that reaches Lucknow by 09:40 on the 30th.
  assert.equal(istClock(plan.recommendations.withinDeadline), '23:00');
  assert.equal(plan.recommendations.withinDeadline, at('05:00') - 6 * HOUR);
  assert.equal(plan.recommendations.moreMargin, null);
  assert.equal(plan.margin.status, 'none');
});
