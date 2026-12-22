'use strict';

const test = require('node:test');
const assert = require('node:assert');

const forge = require('@forge/api');
const { kvs } = require('@forge/kvs');
const core = require('../src/lib/core');
const { forgeDb } = require('../src/lib/forgedb');
const { copy } = require('../static/app/src/copy');
const { bump, stepper } = require('../static/app/src/stepper');
const { fakeJira, warehouse } = require('./helpers/fakes');

const MIN = 1 / 1440;
const keys = (w, prefix) => [...w.base.store.keys()].filter((k) => k.startsWith(prefix));
const ticket = (w, key = 'DOCK-1') => w.jira.issues.get(key);
const reading = (w, who = 'ana') => w.env(who);

async function history(w, name = 'Fernwick Candles') {
  for (let i = 0; i < 4; i += 1) {
    await w.log(name, 'creased', { howMany: 5 });
    w.days(7);
  }
}
// Told, quiet for ten days, and nobody has opened the page since.
async function quiet(w) {
  await history(w);
  const { id } = (await w.only())[0];
  await w.call('told', { shipperId: id });
  w.days(10);
  return id;
}

// 1
test('old records fold into days, 25 operations at most, and count the same', async () => {
  const w = warehouse();
  const sizes = [];
  const { transact } = w.base;
  w.base.transact = async (sets, deletes) => {
    sizes.push(sets.length + deletes.length);
    return transact(sets, deletes);
  };
  for (let i = 0; i < 60; i += 1) await w.log('Fernwick Candles', 'creased', { howMany: 2 });
  const was = (await w.only())[0];
  assert.equal(keys(w, 'ask:').length, 60);
  w.days(20 * MIN);
  await Promise.all([w.call('load'), w.call('load', {}, 'bo')]);
  await w.call('load');
  assert.equal(keys(w, 'ask:').length, 0);
  assert.ok(sizes.length >= 3 && sizes.every((n) => n <= 25));
  const is = (await w.only())[0];
  assert.deepEqual([is.count, is.month, is.weeks], [120, 120, was.weeks]);
  const sum = await w.base.get(keys(w, 'fold:')[0]);
  assert.deepEqual(sum.days, { '2026-12-01': 120 });
  assert.equal(sum.total, 120);
  // Days are dropped after 120; the all-time total is not.
  w.days(200);
  await w.log('Fernwick Candles', 'creased');
  w.days(20 * MIN);
  await w.call('load');
  assert.equal(Object.keys((await w.base.get(keys(w, 'fold:')[0])).days).length, 1);
  assert.equal((await w.only())[0].count, 121);
  assert.match(ticket(w).summary, /\(121\)$/);
});

test('before and after read the same from days as from records', async () => {
  const w = warehouse({ jira: null });
  await history(w);
  await w.call('load');
  assert.equal(keys(w, 'ask:').length, 0);
  const said = await w.call('told', { shipperId: (await w.only())[0].id });
  assert.equal(said.shipper.told.before, '5');
  w.days(1);
  await w.log('Fernwick Candles', 'creased', { howMany: 4 });
  w.days(13);
  assert.match((await w.only())[0].state.text, /Was 5 a week, now 2$/);
});

test('a record still listed after it was folded is not counted twice', async () => {
  const w = warehouse({ jira: null });
  const a = await w.log('Quillby Books', 'tape', { howMany: 3 });
  const key = keys(w, 'ask:')[0];
  const record = await w.base.get(key);
  w.days(20 * MIN);
  await w.call('load');
  await w.base.set(key, record);
  const all = await core.everything(reading(w));
  assert.equal(all.tally.get(a.itemId).count, 3);
});

test('a fold hold left behind is taken over, a fresh one is left alone', async () => {
  const w = warehouse({ jira: null });
  await w.log('Quillby Books');
  w.days(20 * MIN);
  await w.base.set('folding:DOCK', { at: w.clock.now });
  await w.call('load');
  assert.equal(keys(w, 'ask:').length, 1);
  w.days(5 * MIN);
  await w.call('load');
  assert.equal(keys(w, 'ask:').length, 0);
});

test('a read that hits the page cap fails loudly, never short', async () => {
  const { query } = kvs;
  kvs.query = () => {
    const q = {
      where: () => q,
      limit: () => q,
      cursor: () => q,
      getMany: async () => ({ results: [{ key: 'k', value: 1 }], nextCursor: 'more' }),
    };
    return q;
  };
  try {
    await assert.rejects(forgeDb().list('ask:'), /Too much to count/);
    assert.equal((await forgeDb().first('ask:', 300)).length, 3);
    await assert.rejects(core.everything({ db: forgeDb(), project: 'DOCK' }), /Too much/);
  } finally {
    kvs.query = query;
  }
});

// 2
test('undo does not close it again when another box came, or they were told again', async () => {
  const w = warehouse();
  await quiet(w);
  const a = await w.log('Fernwick Candles');
  assert.equal(a.reopened, true);
  await w.log('Fernwick Candles', 'edge', {}, 'bo');
  await w.call('undo', { itemId: a.itemId, askId: a.askId });
  assert.equal((await w.only())[0].state.code, 'back');

  const x = warehouse();
  const id = await quiet(x);
  const b = await x.log('Fernwick Candles');
  x.days(MIN);
  await x.call('told', { shipperId: id });
  x.days(MIN);
  await x.call('undo', { itemId: b.itemId, askId: b.askId });
  assert.equal((await x.only())[0].state.code, 'wait');
});

// 3
function fakeTimers() {
  let pending = null;
  return {
    setTimeout: (work, ms) => { pending = { work, ms }; return 1; },
    clearTimeout: () => { pending = null; },
    fire: () => { const p = pending; pending = null; return p?.work(); },
    get waiting() { return pending?.ms ?? null; },
  };
}

test('the stepper shows at once and sends one number after the taps stop', async () => {
  const timers = fakeTimers();
  const sent = [];
  const seen = [];
  const s = stepper({ start: 1, timers, show: (n) => seen.push(n), send: async (n) => sent.push(n) });
  s.step(1);
  s.step(1);
  s.step(1);
  assert.deepEqual(seen, [2, 3, 4]);
  assert.equal(timers.waiting, 600);
  await timers.fire();
  assert.deepEqual(sent, [4]);
});

test('undo drops what was not sent, locks the stepper, and gives it back if it fails', async () => {
  const timers = fakeTimers();
  const sent = [];
  const s = stepper({ start: 1, timers, show: () => {}, send: async (n) => sent.push(n) });
  s.step(1);
  s.stop();
  assert.equal(timers.waiting, null);
  s.step(1);
  assert.equal(timers.waiting, null);
  s.resume();
  await timers.fire();
  assert.deepEqual(sent, [2]);
});

test('quick-pick counts follow the stepper and undo', () => {
  const list = [{ id: 'a', month: 5 }];
  bump(list, 'a', 1);
  bump(list, 'a', 11);
  bump(list, 'a', -12);
  assert.equal(list[0].month, 5);
});

// 4
test('Stopped and started again are worked out without opening the page', async () => {
  const w = warehouse();
  await quiet(w);
  assert.equal((await w.log('Fernwick Candles')).reopened, true);

  const x = warehouse();
  const id = await quiet(x);
  assert.equal((await x.call('shipper', { shipperId: id })).shipper.state.text, 'Stopped');
});

test('the Rovo reads work out Stopped before answering', async () => {
  const w = warehouse();
  await quiet(w);
  const store = w.base.store;
  const real = { user: forge.default.asUser, ...kvs.storageApi };
  const { query } = kvs;
  forge.default.asUser = () => ({
    requestJira: async (path) => {
      const name = /permissions=([A-Z_]+)/.exec(path.value ?? path)[1];
      return { ok: true, json: async () => ({ permissions: { [name]: { havePermission: true } } }) };
    },
  });
  kvs.storageApi.get = async ({ key }) => structuredClone(store.get(key));
  kvs.storageApi.set = async ({ key, value }) => { store.set(key, structuredClone(value)); };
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
  const clock = Date.now;
  Date.now = () => w.clock.now;
  try {
    const app = require('../src/index');
    const asked = { projectKey: 'DOCK', shipper: 'Fernwick Candles' };
    assert.equal((await app.messageForShipper(asked)).state, 'Stopped');
    const list = await app.whoKeepsSendingBadLabels({ projectKey: 'DOCK' });
    assert.equal(list.shippers[0].state, 'Stopped');
  } finally {
    Date.now = clock;
    kvs.query = query;
    forge.default.asUser = real.user;
    Object.assign(kvs.storageApi, { get: real.get, set: real.set });
  }
});

// 5
test("a cause's before rate uses the shipper's window", async () => {
  const w = warehouse();
  await history(w);
  w.days(-2);
  await w.log('Fernwick Candles', 'edge', { howMany: 4 });
  w.days(2);
  await w.call('told', { shipperId: (await w.only())[0].id });
  const { told } = await w.base.get(keys(w, 'shipper:')[0]);
  assert.equal(told.causes.edge, 1);
  assert.equal(told.causes.creased + told.causes.edge, told.before);
});

// 6
test('nothing lately: no telling', async () => {
  const w = warehouse();
  await w.log('Otterline Outdoors');
  w.days(29);
  const [s] = await w.only();
  assert.equal(s.lately, false);
  await assert.rejects(w.call('told', { shipperId: s.id }), /Nothing lately\./);
});

// 7
test('someone who may only look makes no tickets and sees no error', async () => {
  const w = warehouse({ jira: fakeJira({ createStatus: 400 }) });
  const a = await w.log('Tinwhistle Toys');
  assert.equal(a.photoOk, false);
  assert.match(a.jiraProblem, /Ask whoever runs Jira/);
  w.jira.state.createStatus = 201;
  w.jira.state.permitted = false;
  w.days(5 * MIN);
  assert.equal((await w.call('load')).jiraProblem, null);
  assert.equal(w.jira.issues.size, 0);
});

test('saving minutes asks for edit permission, not create', async () => {
  const asked = [];
  const user = forge.default.asUser;
  const { set } = kvs.storageApi;
  forge.default.asUser = () => ({
    requestJira: async (path) => {
      const name = /permissions=([A-Z_]+)/.exec(path.value ?? path)[1];
      asked.push(name);
      return { ok: true, json: async () => ({ permissions: { [name]: { havePermission: true } } }) };
    },
  });
  kvs.storageApi.set = async () => {};
  try {
    const { handler } = require('../src/index');
    const said = await handler({
      call: { functionKey: 'minutes', payload: { minutes: 2 } },
      context: { accountId: 'u', extension: { project: { key: 'DOCK' } } },
    }, {});
    assert.equal(said.ok, true);
    assert.deepEqual([...new Set(asked)], ['EDIT_ISSUES']);
  } finally {
    forge.default.asUser = user;
    kvs.storageApi.set = set;
  }
});

// 8
test('copy writes from the click, and selects everything if it has to by hand', async () => {
  let wrote = null;
  const done = copy({ value: 'hi' }, {
    clipboard: { writeText: (t) => { wrote = t; return Promise.resolve(); } },
  });
  assert.equal(wrote, 'hi');
  assert.equal(await done, true);
  let range;
  await copy({ value: 'hello', focus() {}, setSelectionRange: (...r) => { range = r; } },
    { clipboard: null, doc: { execCommand: () => true } });
  assert.deepEqual(range, [0, 5]);
});

// 9
test('photo and undo wait for each other', async () => {
  const order = [];
  const s = stepper({ start: 1, show: () => {}, send: async () => {} });
  const slow = s.run(async () => {
    await new Promise((r) => setTimeout(r, 5));
    order.push('photo');
  });
  await Promise.all([slow, s.run(async () => order.push('undo'))]);
  assert.deepEqual(order, ['photo', 'undo']);
});

// 1, against the installed @forge/kvs builder
test('the Forge transaction carries the sum and the deletes together', async () => {
  const sent = [];
  const { transact } = kvs.storageApi;
  kvs.storageApi.transact = async (request) => { sent.push(request); };
  try {
    await forgeDb().transact([{ key: 'fold:D:a', value: { total: 2 } }], ['ask:D:a:1', 'ask:D:a:2']);
  } finally {
    kvs.storageApi.transact = transact;
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0].set[0].key, 'fold:D:a');
  assert.deepEqual(sent[0].delete.map((d) => d.key), ['ask:D:a:1', 'ask:D:a:2']);
});

// Found on a live service project: the person can log a box but can't edit the ticket.
test('a ticket this person can not edit says so, and the box still counts', async () => {
  const w = warehouse();
  await w.log('Fernwick Candles', 'creased');
  w.jira.state.refuseEdit = 400;
  const said = await w.log('Fernwick Candles', 'creased');
  assert.match(JSON.stringify(said), /Jira won't let you edit DOCK-1, so its number is behind/);
  assert.equal((await w.only())[0].count, 2);
  w.jira.state.refuseEdit = 0;
  await w.log('Fernwick Candles', 'creased');
  assert.match(ticket(w).summary, /\(3\)/);
});
