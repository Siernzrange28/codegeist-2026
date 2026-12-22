'use strict';

const assert = require('node:assert/strict');
const { afterEach, beforeEach, test } = require('node:test');

const bridge = require('../static/app/src/bridge');
const { listen, read, tell } = require('../static/app/src/live');

const old = bridge.realtime;
let sent;
let hear;
beforeEach(() => {
  sent = [];
  bridge.realtime = () => ({
    publish: async (...all) => { sent.push(all); },
    subscribe: async (channel, on, options) => { hear = { channel, on, options }; },
  });
});
afterEach(() => { bridge.realtime = old; });

test('a nudge stays inside the project and carries no ticket text', async () => {
  await tell('sent', { who: 'Dana', keys: ['OPS-1'] });
  const [channel, said, options] = sent[0];
  assert.deepEqual(options, { contextOverrides: ['project'] });
  assert.deepEqual(Object.keys(said).sort(), ['from', 'keys', 'kind', 'who']);
  await listen(() => {});
  assert.equal(hear.channel, channel);
  assert.deepEqual(hear.options, options);
});

test('the page never answers its own nudge', async () => {
  const heard = [];
  await listen((said) => heard.push(said));
  await tell('sent', { keys: ['OPS-1'] });
  hear.on(sent[0][1]);
  assert.equal(heard.length, 0);
  hear.on({ kind: 'sent', from: 'someone', who: 'Dana', keys: ['OPS-1'] });
  assert.equal(heard[0].who, 'Dana');
});

test('junk from another page is dropped or trimmed', () => {
  assert.equal(read('{not json'), null);
  assert.equal(read(null), null);
  assert.equal(read({ from: 'x' }), null);
  const said = read(JSON.stringify({ kind: 'sent', from: 'x', who: 'D'.repeat(500), keys: ['OPS-1', 7] }));
  assert.equal(said.who.length, 60);
  assert.deepEqual(said.keys, ['OPS-1']);
  assert.equal(read({ kind: 'sent', from: 'x', who: '  ' }).who, 'Somebody');
});

test('a page without live updates keeps working', async () => {
  bridge.realtime = () => null;
  await tell('sent');
  await listen(() => {});
  bridge.realtime = () => ({
    publish: async () => { throw new Error('limit'); },
    subscribe: async () => { throw new Error('no'); },
  });
  await tell('sent');
  await listen(() => {});
});
