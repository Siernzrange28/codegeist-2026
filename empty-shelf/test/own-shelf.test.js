'use strict';

// A project's own shelf: paste, save, use everywhere, and never lose an open count request.
const test = require('node:test');
const assert = require('node:assert/strict');
const { kvs } = require('@forge/kvs');

const { app, fakeJira, resolve, useJira } = require('./helpers/forge');
const { parseShelfText, formatShelfText } = require('../src/lib/shelf');
const { SYNTHETIC_CATALOG } = require('../src/lib/solver');

const FOUR = 'length, stock, price, bin\n10, 3, 4.10, A-01\n7-1/2 | 4 | $3.20 | A-02\n5\t2\t2.50\nclose, 5, 1.50, A-04';
const NAMES = ['A-01', 'A-02', 'L-5', 'A-04'];
const DEMO = SYNTHETIC_CATALOG.map((b) => b.binId);

const state = () => resolve('getShelfState');
const save = async (text, expectedVersion) =>
  resolve('saveShelf', { text, expectedVersion: expectedVersion ?? (await state()).shelfVersion });
const reset = async () => resolve('resetShelf', { expectedVersion: (await state()).shelfVersion });
const bin = (shelf, id) => shelf.bins.find((b) => b.binId === id);
const flag = async (binId, extra = {}) => {
  const found = bin(await state(), binId);
  return resolve('flagBinEmpty', {
    binId,
    lang: 'en',
    expectedCycle: found.cycle,
    ...(found.rev ? { rev: found.rev } : {}),
    ...extra,
  });
};
const creates = (calls) => calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST');

test('line 1: a pasted shelf is used by the page, the Rovo tool and the count request, for everyone', async () => {
  const calls = useJira();
  const res = await save(FOUR);
  assert.equal(res.saved, true);
  assert.equal(res.shelf.loaded, true);

  // A later reload, and a second person, read the same project storage.
  const again = await state();
  assert.deepEqual(again.bins.map((b) => b.binId), NAMES);
  assert.deepEqual(again.bins.map((b) => [b.label, b.recordedStock, b.priceCents]), [
    ['10', 3, 410], ['7-1/2', 4, 320], ['5', 2, 250], ['close', 5, 150],
  ]);

  const found = await app.findPipeBuild({ request: 'I need a 15-1/2 inch run', projectKey: 'OPS' });
  assert.equal(found.demo_data, false);
  assert.deepEqual(found.build.pull, ['10', '5']);
  assert.deepEqual(found.build.from_bins, ['A-01', 'L-5']);
  assert.equal(found.build.price, '$8.00');
  const skipped = await app.findPipeBuild({ request: '15-1/2 inches', projectKey: 'OPS', emptyBins: 'A-01' });
  assert.deepEqual(skipped.skipped_bins, ['10']);
  const unknown = await app.findPipeBuild({ request: '15-1/2 inches', projectKey: 'OPS', emptyBins: '3' });
  assert.match(unknown.error, /Bins on this shelf: 10, 7-1\/2, 5, close/);

  const flagged = await flag('A-01', { targetN16: 248 });
  assert.equal(flagged.outcome, 'created');
  const body = JSON.stringify(creates(calls)[0].body);
  assert.match(body, /Count bin A-01: 10\\" nipple/);
  assert.match(body, /The system says 3\./);
  assert.doesNotMatch(body, /synthetic|B-14|demo/i);
});

test('line 2: flagging a pasted bin twice keeps one request, and both resolutions work', async () => {
  const calls = useJira();
  await save(FOUR);
  const first = await flag('L-5');
  const second = await flag('L-5');
  assert.equal(second.outcome, 'already_open');
  assert.equal(second.issueKey, first.issueKey);
  assert.equal(creates(calls).length, 1);

  const fixed = bin(await state(), 'L-5');
  const done = await resolve('resolveBinCount', {
    binId: 'L-5', rev: fixed.rev, outcome: 'restocked', expectedCycle: fixed.cycle,
  });
  assert.equal(done.outcome, 'restocked');
  assert.equal(bin(done.shelf, 'L-5').recordedStock, 2);
});

test('line 3: a bin with an open request cannot be dropped, rewritten or reset away', async () => {
  useJira();
  await save(FOUR);
  await flag('A-02');
  for (const text of [
    '10, 3, 4.10, A-01\n5, 2, 2.50',
    FOUR.replace('7-1/2 | 4', '7-1/2 | 9'),
    FOUR.replace('$3.20', '$3.25'),
    FOUR.replace('7-1/2 |', '8 |'),
  ]) {
    const res = await save(text);
    assert.equal(res.code, 'held', text);
    assert.deepEqual(res.heldBins, ['A-02']);
    assert.match(res.error, /A-02/);
  }
  const back = await reset();
  assert.deepEqual(back.heldBins, ['A-02']);
  assert.deepEqual((await state()).bins.map((b) => b.binId), NAMES);

  // Keeping its line as it is lets the rest of the shelf change, and the request stays.
  const kept = await save('7-1/2, 4, 3.20, A-02\n9, 1, 1, C-1');
  assert.equal(kept.saved, true);
  assert.equal(bin(kept.shelf, 'A-02').observedStatus, 'empty_unverified');
  assert.ok(bin(kept.shelf, 'A-02').jira.issueKey);
});

test('line 3: an open demo request blocks a load, and an uncertain create blocks it too', async () => {
  useJira();
  await flag('B-14-B1');
  assert.deepEqual((await save(FOUR)).heldBins, ['B-14-B1']);
  assert.equal((await state()).loaded, false);

  useJira(fakeJira({ createStatus: 503 }));
  await save(FOUR);
  assert.equal((await flag('A-04')).outcome, 'uncertain');
  assert.deepEqual((await save('10, 3, 4.10, A-01\n5, 2, 2.50')).heldBins, ['A-04']);
});

test('line 4: bad lines are named by number and nothing is saved', async () => {
  useJira();
  const res = await save('10, 3, 4.10, A-01\n\nabc, 3, 1\n5, 21, 1\n6, 1, 1000\n8, 1\n9, 1, 1, bad name\n10, 1, 1\n11, 1, 1, A-01');
  assert.match(res.error, /^Nothing was saved\./);
  assert.deepEqual(res.lineErrors.map((e) => [e.line, e.code]), [
    [3, 'length'], [4, 'stock'], [5, 'price'], [6, 'fields'], [7, 'name'], [8, 'dupLength'], [9, 'dupName'],
  ]);
  assert.match(res.error, /Line 3: the length could not be read\./);
  assert.equal((await state()).shelfVersion, 0);
  assert.equal((await state()).loaded, false);

  const code = (text) => parseShelfText(text).errors?.[0].code;
  assert.equal(code('10, 1, 1'), 'count');
  assert.equal(code(Array.from({ length: 13 }, (_, i) => `${i + 2}, 1, 1`).join('\n')), 'count');
  assert.equal(code('10.3, 1, 1\n5, 1, 1'), 'sixteenth');
  assert.equal(code('close, 1, 1\n1-1/8, 1, 1'), 'dupLength');
  assert.equal(code('10, -1, 1\n5, 1, 1'), 'stock');
  assert.equal(code('10, 1, -1\n5, 1, 1'), 'price');
  assert.equal(code('10, 1, 1, 5\n5, 1, 1'), 'nameIsLength');
  assert.equal(code('10, 1, 1, <b>\n5, 1, 1'), 'name');
  const limits = parseShelfText('10, 0, 0, A\n599-15/16, 20, 999.99').bins;
  assert.deepEqual(limits.map((b) => [b.binId, b.priceCents]), [['A', 0], ['L-599-15-16', 99999]]);
  assert.deepEqual(parseShelfText(formatShelfText(limits)).bins, limits);
});

test('line 5: back to the demo shelf restores the six bins, and old records never leak by name', async () => {
  useJira();
  // A store may reuse a demo bin name, and its own names across two shelves.
  await save('10, 9, 4.10, B-14-B1\n5, 2, 2.50, A-9');
  assert.equal(bin(await state(), 'B-14-B1').recordedStock, 9);
  await flag('A-9');
  let found = bin(await state(), 'A-9');
  await resolve('resolveBinCount', { binId: 'A-9', rev: found.rev, outcome: 'confirmed_zero', expectedCycle: 0 });
  assert.equal(bin(await state(), 'A-9').observedStatus, 'verified_out');

  await save('10, 9, 4.10, B-14-B1\n6, 7, 2.50, A-9');
  found = bin(await state(), 'A-9');
  assert.deepEqual([found.observedStatus, found.recordedStock, found.cycle], ['stocked', 7, 0]);

  const back = await reset();
  assert.equal(back.saved, true);
  assert.equal(back.shelf.loaded, false);
  assert.deepEqual(back.shelf.bins.map((b) => b.binId), DEMO);
  assert.deepEqual(back.shelf.bins.map((b) => b.recordedStock), SYNTHETIC_CATALOG.map((b) => b.recordedStock));
  assert.ok(back.shelf.bins.every((b) => b.observedStatus === 'stocked' && !b.jira));
  assert.equal((await flag('B-14-B1')).outcome, 'created');
});

test('line 7: only a project administrator can load or reset a shelf', async () => {
  for (const options of [{ admin: false }, { permissionStatus: 500 }]) {
    useJira(fakeJira(options));
    const res = await resolve('saveShelf', { text: FOUR, expectedVersion: 0 });
    assert.match(res.error, /Nothing was saved/);
    assert.match((await resolve('resetShelf', { expectedVersion: 0 })).error, /Nothing was saved/);
    assert.equal((await state()).loaded, false);
  }
  // The browser cannot name another project.
  const calls = useJira();
  await resolve('saveShelf', { text: FOUR, expectedVersion: 0, projectKey: 'EVIL' });
  assert.ok(calls.every((c) => !c.path.includes('EVIL')));
});

test('two savers: the second is refused, whether it starts late or collides', async () => {
  useJira();
  await save(FOUR, 0);
  const late = await save('8, 1, 1\n9, 1, 1', 0);
  assert.equal(late.code, 'moved');
  assert.deepEqual(late.shelf.bins.map((b) => b.binId), NAMES);

  useJira();
  const [a, b] = await Promise.all([save(FOUR, 0), save('8, 1, 1\n9, 1, 1', 0)]);
  assert.equal([a, b].filter((r) => r.saved).length, 1);
  assert.equal([a, b].filter((r) => r.code === 'moved').length, 1);
  assert.equal((await state()).shelfVersion, 1);
});

// Holds the first matching storage call until the other writer has finished.
const interleave = async (method, matches, other) => {
  const real = kvs.storageApi[method];
  kvs.storageApi[method] = async (request) => {
    if (!matches(request)) return real(request);
    kvs.storageApi[method] = real;
    await other();
    return real(request);
  };
  return () => {
    kvs.storageApi[method] = real;
  };
};

test('save versus flag: a tap that lands during a save wins and the save changes nothing', async () => {
  useJira();
  await save(FOUR);
  const version = (await state()).shelfVersion;
  let tapped;
  const restore = await interleave('transact', (r) => r.set?.some((s) => s.key.startsWith('catalog:')), async () => {
    tapped = await flag('A-01');
  });
  const res = await resolve('saveShelf', { text: '8, 1, 1\n9, 1, 1', expectedVersion: version });
  restore();
  assert.equal(tapped.outcome, 'created');
  assert.equal(res.code, 'moved');
  const after = await state();
  assert.deepEqual(after.bins.map((b) => b.binId), NAMES);
  assert.equal(bin(after, 'A-01').observedStatus, 'empty_unverified');
});

test('save versus flag: a save that lands during a tap wins and no request is filed', async () => {
  const calls = useJira();
  // The tap has read the old shelf; the save lands before it reads or before it writes the bin.
  for (const method of ['getEntity', 'setEntity']) {
    await reset();
    await save(FOUR);
    const old = bin(await state(), 'A-01');
    let saved;
    let tapping = false;
    const restore = await interleave(
      method,
      (r) => tapping && r.key.includes(':A-01') && (method === 'getEntity' || r.value.pendingOwner !== 'IDLE'),
      async () => {
        saved = await save('8, 1, 1\n9, 1, 1');
      },
    );
    tapping = true;
    const res = await resolve('flagBinEmpty', { binId: 'A-01', rev: old.rev, expectedCycle: 0 });
    restore();
    assert.equal(saved.saved, true, method);
    assert.equal(res.outcome, 'stale_state', method);
  }
  assert.equal(creates(calls).length, 0);
});

test('a tap from a screen showing an older shelf files nothing', async () => {
  const calls = useJira();
  await save(FOUR);
  const old = bin(await state(), 'A-01');
  await save(FOUR.replace('10, 3', '10, 8'));
  for (const payload of [
    { binId: 'A-01', rev: old.rev },
    { binId: 'A-01' },
    { binId: 'B-14-B1' },
  ]) {
    const res = await resolve('flagBinEmpty', { ...payload, expectedCycle: 0 });
    assert.equal(res.outcome, 'stale_state', JSON.stringify(payload));
    assert.equal(res.shelf.loaded, true);
  }
  assert.equal(creates(calls).length, 0);
});
