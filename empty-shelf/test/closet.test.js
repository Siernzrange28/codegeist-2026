'use strict';

// The IT closet: things without a length go through the same tap, ticket and count, and no pipe words leak in.
const test = require('node:test');
const assert = require('node:assert/strict');

const { app, fakeJira, resolve, useJira } = require('./helpers/forge');

const PIPE_WORDS = /pipe|nipple|coupling|inch|joint|\$|1\/2|tubo|niple|cople|pulgada/i;
const state = () => resolve('getShelfState');
const load = async () => resolve('loadCloset', { expectedVersion: (await state()).shelfVersion });
const creates = (calls) => calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST');
const flag = async (binId) => {
  const found = (await state()).bins.find((b) => b.binId === binId);
  return resolve('flagBinEmpty', { binId, lang: 'en', expectedCycle: found.cycle, rev: found.rev, targetN16: 320 });
};

test('closet: one ticket per empty bin, with the item name and no pipe words', async () => {
  const calls = useJira();
  const res = await load();
  assert.equal(res.saved, true);
  assert.deepEqual(res.shelf.bins.map((b) => [b.label, b.recordedStock]), [
    ['Laptop', 3], ['Dock', 1], ['Charger', 3], ['Mouse', 5], ['Headset', 2], ['Cable', 6],
  ]);
  assert.equal((await flag('IT-02')).outcome, 'created');
  await flag('IT-02');
  assert.equal(creates(calls).length, 1);
  const { fields } = creates(calls)[0].body;
  assert.equal(fields.summary, 'Count bin IT-02: dock');
  const words = JSON.stringify(fields.description);
  assert.match(words, /The system says 1\./);
  assert.match(words, /Demo closet: the stock is made up/);
  assert.doesNotMatch(words, PIPE_WORDS);
});

test('closet: an open count blocks the way back, and a count of 0 changes the stock', async () => {
  useJira();
  await load();
  await flag('IT-02');
  const held = await resolve('resetShelf', { expectedVersion: (await state()).shelfVersion });
  assert.equal(held.code, 'held');
  const dock = (await state()).bins.find((b) => b.binId === 'IT-02');
  assert.equal(dock.observedStatus, 'empty_unverified');
  assert.equal(dock.recordedStock, 1);
  const done = await resolve('resolveBinCount', {
    binId: 'IT-02', outcome: 'confirmed_zero', lang: 'en', expectedCycle: dock.cycle, rev: dock.rev,
  });
  assert.equal(done.outcome, 'confirmed_zero');
  assert.equal((await state()).bins.find((b) => b.binId === 'IT-02').recordedStock, 0);
  assert.equal((await resolve('resetShelf', { expectedVersion: (await state()).shelfVersion })).saved, true);
  assert.equal((await state()).bins[0].binId.startsWith('B-14'), true);
});

test('closet: Rovo and MCP never invent a pipe build from it', async () => {
  useJira();
  await load();
  await flag('IT-02');
  const answer = await app.findPipeBuild({ request: 'I need a 20 inch run', projectKey: 'OPS' });
  assert.equal(answer.status, 'no_pipe_here');
  assert.equal(answer.build, undefined);
  assert.deepEqual(answer.items.find((i) => i.item === 'Dock'), {
    item: 'Dock', bin: 'IT-02', system_says: 1, marked_empty: true,
  });
});

test('closet: only a project admin can switch it on', async () => {
  useJira(fakeJira({ admin: false }));
  const res = await load();
  assert.notEqual(res.saved, true);
  assert.equal((await state()).loaded, false);
});

test('closet: a Jira admin can switch it on without being in the project admins', async () => {
  useJira(fakeJira({ admin: 'jira' }));
  assert.equal((await load()).saved, true);
  assert.equal((await state()).loaded, true);
});

test('closet: a project with its own saved bins keeps them, the closet is refused', async () => {
  useJira();
  const own = await resolve('saveShelf', { text: '10, 3, 4.10, A-01\n5, 2, 2.50, A-02', expectedVersion: (await state()).shelfVersion });
  assert.equal(own.saved, true);
  const res = await load();
  assert.equal(res.code, 'not_demo');
  assert.match(res.error, /own saved bins/);
  assert.deepEqual((await state()).bins.map((b) => b.binId), ['A-01', 'A-02']);
});
