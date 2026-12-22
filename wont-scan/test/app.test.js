'use strict';

// The resolver, the Rovo actions and the pretend warehouse.
const test = require('node:test');
const assert = require('node:assert');

const forge = require('@forge/api');
const { kvs } = require('@forge/kvs');
const { fakeJira } = require('./helpers/fakes');
const { pretend } = require('../static/app/src/pretend');

const store = new Map();
kvs.storageApi.get = async ({ key }) => structuredClone(store.get(key));
kvs.storageApi.set = async ({ key, value, options }) => {
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error('exists');
  store.set(key, structuredClone(value));
};
kvs.storageApi.delete = async ({ key }) => { store.delete(key); };
kvs.query = () => {
  let prefix = '';
  const q = {
    where: (_, clause) => { prefix = clause.values[0]; return q; },
    limit: () => q,
    cursor: () => q,
    getMany: async () => ({
      results: [...store].filter(([k]) => k.startsWith(prefix))
        .map(([key, value]) => ({ key, value: structuredClone(value) })),
    }),
  };
  return q;
};

const jira = fakeJira();
forge.default.asUser = jira.api.asUser;
const app = require('../src/index');

const context = { accountId: 'u1', extension: { project: { key: 'DOCK' } } };
const invoke = (functionKey, payload = {}, ctx = context) =>
  app.handler({ call: { functionKey, payload }, context: ctx }, {});

test('resolver and actions share one count', async () => {
  const first = await invoke('log', { shipper: 'Fernwick Candles', problem: 'creased' });
  assert.equal(first.ok, true);
  const logged = await app.logBadLabel(
    { projectKey: 'dock', shipper: 'fernwick candles', problem: 'Creased', howMany: 2 });
  assert.equal(logged.this_month, 3);
  assert.equal(logged.ticket, 'DOCK-1');
  const who = await app.whoKeepsSendingBadLabels({ projectKey: 'DOCK' });
  assert.equal(who.shippers[0].boxes, 3);
  assert.equal(who.shippers[0].causes[0].ticket, 'DOCK-1');
  const said = await app.messageForShipper({ projectKey: 'DOCK', shipper: 'Fernwick Candles, Inc' });
  assert.match(said.message, /fix 3 boxes/);
  assert.equal(said.total_last_30_days, 3);
});

test('an agent cannot merge a near name by itself', async () => {
  const near = await app.logBadLabel(
    { projectKey: 'DOCK', shipper: 'Fernwik Candles', problem: 'tape' });
  assert.equal(near.saved, false);
  assert.equal(near.same_as, 'Fernwick Candles');
  const bad = await app.logBadLabel({ projectKey: 'DOCK', shipper: 'A', problem: 'ripped' });
  assert.match(bad.error, /Which problem/);
});

test('Rovo who also gives days, what they said and on us, which never blames a shipper', async () => {
  const logged = await invoke('log', { side: 'us', problem: 'notruck', howMany: 2 });
  assert.equal(logged.ok, true);
  assert.equal(logged.ours, true);
  const who = await app.whoKeepsSendingBadLabels({ projectKey: 'DOCK' });
  assert.deepEqual(who.on_us.map((o) => [o.reason, o.boxes_last_30_days]),
    [['No truck for it', 2], ['Wrong belt', 0], ['Hazmat, wrong area', 0]]);
  assert.ok(who.on_us[0].ticket);
  assert.ok(who.shippers.every((s) => s.different_days_last_30 >= 1 && 'they_said' in s));
  assert.ok(who.shippers.every((s) => !/truck/i.test(JSON.stringify(s))));
  const said = await invoke('said', { shipperId: 'nope', text: 'x' });
  assert.equal(said.ok, false);
});

test('no permission gives a plain message', async () => {
  jira.state.permitted = false;
  const said = await invoke('log', { shipper: 'Quillby Books', problem: 'edge' });
  assert.equal(said.ok, false);
  assert.match(said.message, /You don't have access/);
  assert.match((await invoke('load')).message, /You don't have access/);
  const act = await app.messageForShipper({ projectKey: 'DOCK', shipper: 'Fernwick Candles' });
  assert.match(act.error, /You don't have access/);
  jira.state.permitted = true;
});

test('no project and bad keys are turned away', async () => {
  assert.equal((await invoke('load', {}, { extension: {} })).ok, false);
  assert.ok((await app.whoKeepsSendingBadLabels({ projectKey: 'A" OR 1' })).error);
});

test('pretend warehouse loads with no Jira', async () => {
  const before = jira.issues.size;
  const call = pretend();
  const start = await call('load');
  assert.equal(start.ok, true);
  assert.equal(start.shippers.length, 7);
  const [first] = start.shippers;
  assert.equal(first.name, 'Fernwick Candles');
  assert.equal(first.causes[0].problem, 'creased');
  assert.equal(first.causes[0].month, 23);
  assert.equal(first.state.text, 'Nobody told them yet');
  const state = (name) => start.shippers.find((s) => s.name.startsWith(name)).state.text;
  assert.match(state('Pell'), /Was 9 a week, now 2$/);
  assert.equal(state('Quillby'), 'Stopped');
  const logged = await call('log', { shipper: 'Fernwick Candles', problem: 'creased' });
  assert.equal(logged.month, 24);
  assert.equal(jira.issues.size, before);
});
