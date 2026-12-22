'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DAY, HOUR, LAST, MIN_PAST, say, standing, usual } = require('../src/lib/usual');

describe('usual()', () => {
  it('returns enough: false when fewer than 5 valid durations exist', () => {
    assert.deepEqual(usual([]), { n: 0, enough: false });
    assert.deepEqual(usual([HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR]), { n: 4, enough: false });
  });

  it('filters out zero, negative, NaN, and Infinity values before counting', () => {
    const result = usual([0, -100, Number.NaN, Number.POSITIVE_INFINITY, HOUR, 2 * HOUR]);
    assert.deepEqual(result, { n: 2, enough: false });
  });

  it('computes 50th and 80th percentiles on sorted durations for 5..20 items', () => {
    const input = [5, 1, 4, 2, 3].map((h) => h * HOUR);
    const result = usual(input);
    assert.equal(result.enough, true);
    assert.equal(result.n, 5);
    assert.equal(result.half, 3 * HOUR);
    assert.equal(result.most, 4 * HOUR);
    assert.deepEqual(
      result.took,
      [1, 2, 3, 4, 5].map((h) => h * HOUR),
    );
  });

  it('keeps only the first LAST (20) valid entries before sorting', () => {
    const first20 = Array.from({ length: LAST }, (_, i) => (i + 1) * HOUR);
    const extraOld = [100 * DAY, 200 * DAY, 300 * DAY];
    const result = usual([...first20, ...extraOld]);
    assert.equal(result.n, LAST);
    assert.equal(result.half, 10 * HOUR);
    assert.equal(result.most, 16 * HOUR);
    assert.equal(result.took[result.took.length - 1], 20 * HOUR);
  });
});

describe('say()', () => {
  it('formats minutes, hours, days, and months with proper singular/plural', () => {
    assert.equal(say(0), '1 minute');
    assert.equal(say(30_000), '1 minute');
    assert.equal(say(60_000), '1 minute');
    assert.equal(say(2 * 60_000), '2 minutes');
    assert.equal(say(59 * 60_000), '59 minutes');
    assert.equal(say(HOUR), '1 hour');
    assert.equal(say(2 * HOUR), '2 hours');
    assert.equal(say(35 * HOUR), '35 hours');
    assert.equal(say(36 * HOUR), '2 days');
    assert.equal(say(59 * DAY), '59 days');
    assert.equal(say(60 * DAY), '2 months');
    assert.equal(say(90 * DAY), '3 months');
  });

  it('does not format 59m 40s as 60 minutes', () => {
    const { howLong } = require('../static/app/src/words');
    assert.equal(say(59 * 60_000 + 40_000), '1 hour');
    assert.equal(howLong(59 * 60_000 + 40_000), '1 hour');
  });
});

describe('standing()', () => {
  it('returns null line and over when past does not have enough samples', () => {
    const past = usual([HOUR, 2 * HOUR]);
    assert.deepEqual(standing(5 * HOUR, past), { late: false, over: null, line: null });
  });

  it('reports on-time line when elapsed <= most', () => {
    const past = usual(Array.from({ length: 10 }, (_, i) => (i + 1) * HOUR));
    const atMost = standing(past.most, past);
    assert.equal(atMost.late, false);
    assert.equal(atMost.over, 0.7);
    assert.equal(atMost.line, 'Half of the last 10 like it were done in 5 hours, most in 8 hours.');
  });

  it('reports late line when elapsed > most', () => {
    const past = usual(Array.from({ length: 10 }, (_, i) => (i + 1) * HOUR));
    const slow = standing(9 * HOUR + 1, past);
    assert.equal(slow.late, true);
    assert.equal(slow.over, 0.9);
    assert.equal(slow.line, 'This one is slow: 9 of the last 10 were done by now.');
  });

  it('exports expected constants', () => {
    assert.equal(MIN_PAST, 5);
    assert.equal(LAST, 20);
  });
});

it('June 10 to December 21 the next year is 18 months, not 19', () => {
  assert.equal(say(new Date('2026-12-21') - new Date('2025-06-10')), '18 months');
});
