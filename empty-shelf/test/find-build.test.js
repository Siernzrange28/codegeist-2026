'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { app, fakeJira, resolve, useJira } = require('./helpers/forge');

const find = (payload) => app.findPipeBuild(payload);
const SIZES = { 12: 192, 6: 96, 4: 64, 3: 48, '2-1/2': 40, close: 18 };
const STOCK = { 12: 3, 6: 6, 4: 4, 3: 1, '2-1/2': 2, close: 5 };
const sum16 = (build) =>
  build.pull.reduce((total, label) => total + SIZES[label], 0) + (build.pull.length - 1) * 8;

test('the demo question: 20 inches with the 3 inch bin empty', async () => {
  const calls = useJira();
  const full = await find({ request: 'I need a 20-inch run.' });
  assert.deepEqual(full.build.pull, ['12', '4', '3']);
  const res = await find({ request: 'I need a 20-inch run.', emptyBins: '3' });
  assert.equal(res.status, 'exact');
  assert.deepEqual(res.build.pull, ['6', '6', '4', '2-1/2']);
  assert.equal(res.instead_of.price_difference, '+$2.30');
  assert.deepEqual(res.skipped_bins, ['3']);
  assert.equal(calls.length, 0);
});

test('every exact build adds up, stays within stock and skips empty bins', async () => {
  const labels = Object.keys(SIZES);
  let exact = 0;
  for (let n16 = 18; n16 <= 640; n16 += 7) {
    const skip = labels[n16 % labels.length];
    const res = await find({ request: `${Math.floor(n16 / 16)}-${n16 % 16 || 1}/16 inches`, emptyBins: skip });
    if (res.status !== 'exact') continue;
    exact += 1;
    const whole = Math.floor(n16 / 16) * 16 + (n16 % 16 || 1);
    assert.equal(sum16(res.build), whole);
    assert.ok(!res.build.pull.includes(skip));
    for (const label of labels) {
      assert.ok(res.build.pull.filter((p) => p === label).length <= STOCK[label]);
    }
  }
  assert.ok(exact > 5, `only ${exact} exact builds were checked`);
});

test('asks instead of guessing', async () => {
  assert.equal((await find({ request: '3 inch PVC pipe' })).status, 'other_pipe');
  assert.equal((await find({ request: 'hello' })).status, 'none');
  assert.equal((await find({ request: 'half inch pipe' })).status, 'need_length');
  assert.equal((await find({ request: '20 cm' })).status, 'metric');
  for (const request of ['3 inch PVC pipe', 'hello', 'half inch pipe', '20 cm']) {
    const res = await find({ request });
    assert.ok(res.ask);
    assert.equal(res.build, undefined);
  }
});

test('no exact fit is said plainly with the closest short and over', async () => {
  const res = await find({ request: '20 inches', emptyBins: '3, 2-1/2' });
  assert.equal(res.status, 'no_exact_fit');
  assert.ok(sum16(res.closest_short) < 320);
  assert.ok(sum16(res.closest_over) > 320);
});

test('bad input is a readable error', async () => {
  assert.match((await find({})).error, /what the customer said/);
  assert.match((await find({ request: 'x'.repeat(301) })).error, /under 300/);
  assert.match((await find({ request: '20 inches', emptyBins: '9' })).error, /Unknown bin "9"/);
  assert.equal((await find({ request: '20 inches', emptyBins: '3 inch bin' })).status, 'exact');
  assert.equal((await find({ request: '20 inches', emptyBins: 'none' })).skipped_bins.length, 0);
});

test('with a project it skips bins another associate flagged and writes nothing', async () => {
  const calls = useJira(fakeJira({ projectKey: 'OPS' }));
  await resolve(
    'flagBinEmpty',
    { binId: 'B-14-B1', lang: 'en', targetN16: 320, expectedCycle: 0 },
    { project: { key: 'OPS' } },
  );
  const before = calls.length;
  const res = await find({ request: '20 inches', context: { jira: { projectKey: 'OPS' } } });
  assert.deepEqual(res.already_flagged_in_jira, ['3']);
  assert.deepEqual(res.build.pull, ['6', '6', '4', '2-1/2']);
  const after = calls.slice(before);
  assert.ok(after.length > 0);
  assert.ok(after.every((c) => (c.method ?? 'GET') === 'GET' || c.path.includes('/search')), JSON.stringify(after));
});
