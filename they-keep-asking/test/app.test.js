'use strict';

// The resolver, the Rovo actions and the pretend store.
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
require.cache[require.resolve('@forge/llm')] = {
  id: require.resolve('@forge/llm'), loaded: true,
  exports: { list: async () => ({ models: [] }), chat: async () => ({}) },
};
const app = require('../src/index');

const context = { accountId: 'u1', extension: { project: { key: 'SHOP' } } };
const invoke = (functionKey, payload = {}, ctx = context) =>
  app.handler({ call: { functionKey, payload }, context: ctx }, {});

test('resolver and actions share one count', async () => {
  const first = await invoke('ask', { text: 'bath towels', kind: 'carry' });
  assert.equal(first.ok, true);
  await invoke('think', { askId: first.askId, itemId: first.item.id });
  const logged = await app.logAsk({ projectKey: 'shop', what: 'bath towels', kind: 'carry' });
  assert.equal(logged.times_in_all, 2);
  assert.equal(logged.ticket, 'SHOP-1');
  await app.logAsk({ projectKey: 'SHOP', what: 'bath towels', kind: 'carry' }, { principal: { accountId: 'u7' } });
  const mine = await invoke('load', {}, { ...context, accountId: 'u7' });
  assert.equal(mine.mine[0].yours, 1);
  const list = await app.whatDoTheyAskFor({ projectKey: 'SHOP' });
  assert.equal(list.items[0].times, 3);
  const decided = await app.whatWasDecided({ projectKey: 'SHOP', words: 'bath towels' });
  assert.equal(decided.matches[0].answer, 'No answer yet.');
});

test('bad input and no project are turned away', async () => {
  assert.equal((await invoke('ask', { text: 'x', kind: 'carry' })).ok, false);
  assert.equal((await invoke('ask', { text: 'towels', kind: 'other' })).ok, false);
  assert.equal((await invoke('item', { itemId: '../etc' })).ok, false);
  assert.equal((await invoke('load', {}, { extension: {} })).ok, false);
  assert.ok((await app.whatDoTheyAskFor({ projectKey: 'A" OR 1' })).error);
});

test('pretend store: the judge types it their way and it lands on the right item', async () => {
  const call = pretend();
  const start = await call('load');
  assert.equal(start.items.length, 12);
  assert.equal(start.items[0].name, 'Shower door seal');
  assert.equal(start.items[0].count, 14);
  assert.deepEqual(start.mine.filter((m) => m.answer).map((m) => m.type), ['yes', 'here', 'no']);
  const said = await call('ask', { text: 'clear strip for shower door', kind: 'carry' });
  assert.equal(said.matched, true);
  assert.equal(said.item.name, 'Shower door seal');
  assert.match(said.item.answer, /They said yes/);
  assert.equal(said.item.count, 15);
  for (const [text, kind, name] of [
    ['where are your gas lines', 'find', 'Gas lines'],
    ['half inch copper couplings', 'find', '1/2 inch copper couplings'],
    ['1 x 1 x 3/4 tee', 'carry', '1 x 1 x 3/4 tee'],
  ]) {
    assert.equal((await call('ask', { text, kind })).item.name, name, text);
  }
});

test("Jira being down is not called missing access", async () => {
  const usual = forge.default.asUser;
  forge.default.asUser = () => ({ requestJira: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  try {
    const said = await invoke('ask', { text: 'bath towels', kind: 'carry' });
    assert.match(said.message, /Jira didn't answer/);
  } finally {
    forge.default.asUser = usual;
  }
});
