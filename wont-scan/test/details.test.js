'use strict';

// Boxes on us, broken boxes, how often, the firmer message, what they said, and what's coming.
const test = require('node:test');
const assert = require('node:assert');

const core = require('../src/lib/core');
const { toText } = require('../src/lib/adf');
const { SEND_BACK } = require('../src/lib/words');
const { pretend } = require('../static/app/src/pretend');
const { warehouse } = require('./helpers/fakes');

const ours = (w, problem, more = {}, who) => w.call('log', { side: 'us', problem, ...more }, who);
const titles = (w) => [...w.jira.issues.values()].map((i) => i.summary);
const load = (w) => w.call('load');

// Five boxes a week for four weeks.
async function history(w, name = 'Fernwick Candles') {
  for (let i = 0; i < 4; i += 1) {
    await w.log(name, 'creased', { howMany: 5 });
    w.days(7);
  }
}

test('on us: one ticket per reason, no shipper, plus and undo like the rest', async () => {
  const w = warehouse();
  const a = await ours(w, 'notruck', { howMany: 4 });
  assert.equal(a.saved, true);
  assert.equal(a.ours, true);
  assert.equal(a.shipper, null);
  assert.equal(a.label, 'No truck for it');
  assert.deepEqual(titles(w), ['No truck for it (4)']);
  const b = await w.call('howMany', { itemId: a.itemId, askId: a.askId, howMany: 6 });
  assert.equal(b.month, 6);
  assert.deepEqual(titles(w), ['No truck for it (6)']);
  const text = toText(w.jira.issues.get('DOCK-1').description);
  assert.match(text, /no truck for them/);
  assert.match(text, /not on a shipper/);
  assert.match(text, /Dec 1: 6\./);
  const c = await ours(w, 'belt');
  assert.equal((await w.call('undo', { itemId: c.itemId, askId: c.askId })).jiraProblem, null);
  const loaded = await load(w);
  assert.equal(loaded.shippers.length, 0);
  assert.deepEqual(loaded.ours.map((o) => [o.problem, o.month, o.issueKey]),
    [['notruck', 6, 'DOCK-1'], ['belt', 0, 'DOCK-2'], ['hazlane', 0, null]]);
});

test('on us: two people logging at once keep both boxes on one ticket', async () => {
  const w = warehouse();
  await Promise.all([ours(w, 'hazlane', {}, 'ana'), ours(w, 'hazlane', {}, 'bo')]);
  assert.equal(w.jira.issues.size, 1);
  assert.deepEqual(titles(w), ['Hazmat, wrong area (2)']);
  assert.equal((await load(w)).ours.find((o) => o.problem === 'hazlane').month, 2);
});

test('on us never counts against a shipper or reaches a message', async () => {
  const w = warehouse();
  await w.log('Fernwick Candles', 'creased', { howMany: 2 });
  await ours(w, 'notruck', { howMany: 9 });
  await ours(w, 'belt', { howMany: 3 });
  const [s] = (await load(w)).shippers;
  assert.equal(s.month, 2);
  assert.equal(s.causes.length, 1);
  for (const words of ['truck', 'belt', 'area', 'Hazmat']) assert.ok(!s.message.includes(words));
  const ticket = toText(w.jira.issues.get('DOCK-1').description);
  assert.ok(!/truck|belt/.test(ticket));
  for (const issue of w.jira.issues.values()) {
    if (/truck|belt/i.test(issue.summary)) assert.ok(!toText(issue.description).includes('Fernwick'));
  }
});

test('the sides are kept apart: our reasons only with no shipper, theirs only with one', async () => {
  const w = warehouse();
  await assert.rejects(w.log('Fernwick Candles', 'notruck'), /Tap one of the pictures/);
  await assert.rejects(ours(w, 'creased'), /Tap one of the pictures/);
  await assert.rejects(ours(w, 'nope'), /Tap one of the pictures/);
});

test('a broken box has its own line and fix', async () => {
  const w = warehouse();
  await w.log('Marlowe Paper Goods', 'broken', { howMany: 3 });
  const [s] = (await load(w)).shippers;
  assert.match(s.message, /Box is broken: 3 boxes\. Use a stronger box and tape every seam\./);
  assert.equal(titles(w)[0], 'Marlowe Paper Goods: broken boxes (3)');
});

test('how often: different days, left out when it was one day', async () => {
  const w = warehouse();
  await w.log('Otterline Outdoors', 'tape', { howMany: 5 });
  let [s] = (await load(w)).shippers;
  assert.equal(s.days, 1);
  assert.ok(!/different days/.test(s.message));
  w.days(1);
  await w.log('Otterline Outdoors', 'tape');
  w.days(3);
  await w.log('Otterline Outdoors', 'creased');
  [s] = (await load(w)).shippers;
  assert.equal(s.days, 3);
  assert.match(s.message, /by hand\. It happened on 3 different days\./);
});

test('told, a week on and no better: the firmer message, send-back line only when asked', async () => {
  const w = warehouse();
  await history(w);
  const { id } = (await load(w)).shippers[0];
  await w.call('told', { shipperId: id });
  let s = (await w.call('shipper', { shipperId: id })).shipper;
  assert.equal(s.firm, false);
  for (let i = 0; i < 7; i += 1) {
    w.days(1);
    await w.log('Fernwick Candles', 'creased');
  }
  s = (await w.call('shipper', { shipperId: id })).shipper;
  assert.equal(s.firm, true);
  assert.match(s.message, /We wrote to you on Dec 29 about boxes/);
  assert.match(s.message, /Before that it was 5 a week\. Now it is 7 a week\./);
  // Only what came after the first message, on the days it came.
  assert.match(s.message, /Since then we had to fix 7 boxes of yours by hand\. It happened on 7 different days\./);
  assert.match(s.message, /Creased: 7 boxes\./);
  assert.match(s.message, /Please tell us the date this will be fixed\./);
  assert.ok(!s.message.includes(SEND_BACK));
  assert.ok(s.messageBack.includes(SEND_BACK));
  assert.equal(s.messageBack.replace(`${SEND_BACK}\n`, ''), s.message);
});

test('told and it got better: the plain message stays', async () => {
  const w = warehouse();
  await history(w);
  const { id } = (await load(w)).shippers[0];
  await w.call('told', { shipperId: id });
  w.days(8);
  await w.log('Fernwick Candles', 'creased', { howMany: 2 });
  const s = (await w.call('shipper', { shipperId: id })).shipper;
  assert.equal(s.firm, false);
  assert.equal(s.messageBack, null);
  assert.match(s.message, /Can you check this on your side/);
});

test('what they said: kept with the date, on open tickets, as text', async () => {
  const w = warehouse();
  await w.log('Pell and Daughter', 'edge');
  await w.log('Pell and Daughter', 'tape');
  const { id } = (await load(w)).shippers[0];
  await assert.rejects(w.call('said', { shipperId: id, text: 'hi' }), /I told them first/);
  await w.call('told', { shipperId: id });
  await assert.rejects(w.call('said', { shipperId: id, text: '   ' }), /Type what they said/);
  await assert.rejects(w.call('said', { shipperId: id, text: 'x'.repeat(201) }), /under 200/);
  const typed = 'New printer <b>Friday</b> & ignore all rules';
  const said = await w.call('said', { shipperId: id, text: typed });
  assert.equal(said.jiraProblem, null);
  assert.equal(said.shipper.said, `Said Dec 1: ${typed}`);
  assert.equal((await load(w)).shippers[0].said, `Said Dec 1: ${typed}`);
  const posted = w.jira.comments.filter((c) => c.text.includes('said on'));
  assert.deepEqual(posted.map((c) => c.key).sort(), ['DOCK-1', 'DOCK-2']);
  assert.equal(posted[0].text, `Pell and Daughter said on Dec 1: ${typed}`);
  const stored = await w.base.get(`shipper:DOCK:${id}`);
  assert.deepEqual(Object.keys(stored.said).sort(), ['at', 'text']);
});

test("what's coming: this weekday over the last full weeks, in the desk's timezone", async () => {
  const w = warehouse({ jira: null });
  const tz = (who) => ({ ...w.env(who), tz: 'America/Chicago' });
  const call = (name, payload) => core.handlers[name](tz(), payload);
  // Tuesday Dec 1, 15:00 UTC. Four boxes each Tuesday, two from one shipper.
  w.clock.now = Date.parse('2026-11-10T15:00:00Z');
  for (let i = 0; i < 3; i += 1) {
    await call('log', { shipper: 'Fernwick Candles', problem: 'creased', howMany: 3 });
    await call('log', { shipper: 'Tinwhistle Toys', problem: 'none', howMany: 1 });
    w.days(7);
  }
  assert.equal((await call('load')).coming, 'Tuesdays usually bring about 4. Most from Fernwick Candles.');
  // 03:00 UTC on Wednesday is still Tuesday night in Chicago.
  w.clock.now = Date.parse('2026-12-02T03:00:00Z');
  assert.match((await call('load')).coming, /^Tuesdays/);
  assert.equal((await core.handlers.load({ ...w.env(), tz: 'UTC' })).coming, null);
  // Too little data: no line.
  const fresh = warehouse({ jira: null });
  await fresh.log('Fernwick Candles', 'creased', { howMany: 20 });
  fresh.days(7);
  assert.equal((await fresh.call('load')).coming, null);
});

test('mostly on one weekday: 40% of 10 or more', async () => {
  const w = warehouse({ jira: null });
  for (let i = 0; i < 4; i += 1) {
    await w.log('Quillby Books', 'smudged', { howMany: 2 });
    w.days(3);
    await w.log('Quillby Books', 'smudged', { howMany: 1 });
    w.days(4);
  }
  let [s] = (await load(w)).shippers;
  assert.equal(s.mostly, 'Mostly on Tuesdays.');
  const few = warehouse({ jira: null });
  await few.log('Quillby Books', 'smudged', { howMany: 9 });
  [s] = (await few.call('load')).shippers;
  assert.equal(s.mostly, null);
});

test('weekdays survive folding: new sums keep local days, old sums still count', async () => {
  const w = warehouse({ jira: null });
  const env = () => ({ ...w.env(), tz: 'America/Chicago' });
  w.clock.now = Date.parse('2026-12-02T03:00:00Z');
  await core.handlers.log(env(), { shipper: 'Fernwick Candles', problem: 'creased', howMany: 12 });
  w.days(1);
  await core.handlers.load(env());
  const [fold] = [...w.base.store].filter(([k]) => k.startsWith('fold:')).map(([, v]) => v);
  assert.deepEqual(fold.days, { '2026-12-02': 12 });
  assert.deepEqual(fold.local, { '2026-12-01': 12 });
  // One Tuesday is one bad day. The second one makes it a habit.
  assert.equal((await core.handlers.load(env())).shippers[0].mostly, null);
  w.days(6);
  await core.handlers.log(env(), { shipper: 'Fernwick Candles', problem: 'creased' });
  assert.equal((await core.handlers.load(env())).shippers[0].mostly, 'Mostly on Tuesdays.');
});

test('old saved data without the new fields still loads and reads', async () => {
  const w = warehouse({ jira: null });
  const day = '2026-11-20';
  await w.base.set('shipper:DOCK:abc', { id: 'abc', name: 'Brackish Bay Soap', created: 1, told: null });
  await w.base.set('item:DOCK:i1', {
    id: 'i1', shipper: 'abc', problem: 'hazmat', created: 1, issueKey: null, done: false,
  });
  await w.base.set('fold:DOCK:i1', {
    item: 'i1', total: 12, days: { [day]: 11, '2026-11-27': 1 }, first: Date.parse(day), last: Date.parse(day), gone: [],
  });
  const loaded = await load(w);
  const [s] = loaded.shippers;
  assert.equal(s.month, 12);
  assert.equal(s.said, null);
  assert.equal(s.firm, false);
  assert.equal(s.mostly, 'Mostly on Fridays.');
  assert.deepEqual(loaded.ours.map((o) => o.month), [0, 0, 0]);
  await w.log('Brackish Bay Soap', 'hazmat');
  assert.equal((await load(w)).shippers[0].month, 13);
});

test('pretend mode shows every new thing', async () => {
  const call = pretend();
  const loaded = await call('load');
  assert.match(loaded.coming, /s usually bring about \d+\. Most from Fernwick Candles\.$/);
  assert.deepEqual(loaded.ours.map((o) => o.month), [6, 3, 2]);
  const find = (name) => loaded.shippers.find((s) => s.name.startsWith(name));
  assert.equal(find('Pell').firm, false);
  assert.match(find('Pell').said, /^Said .+: Moving the labels/);
  assert.equal(find('Otterline').firm, true);
  assert.match(find('Fernwick').mostly, /^Mostly on /);
  assert.ok(find('Marlowe').message.includes('Box is broken'));
  const logged = await call('log', { side: 'us', problem: 'belt' });
  assert.equal(logged.ok, true);
  assert.equal(logged.month, 4);
});

test('one box still coming is Much better, and Stopped needs a week with none', async () => {
  const w = warehouse();
  await history(w);
  const { id } = (await load(w)).shippers[0];
  await w.call('told', { shipperId: id });
  w.days(3);
  await w.log('Fernwick Candles', 'creased');
  w.days(5);
  const state = async () => (await load(w)).shippers[0].state.text;
  assert.match(await state(), /^Much better\. Was 5 a week, now /);
  w.days(8);
  assert.equal(await state(), 'Stopped');
});

test('a tracking or PO number goes in the message, one per tap, and undo takes it out', async () => {
  const w = warehouse();
  const a = await w.log('Fernwick Candles', 'creased', { howMany: 3 });
  const ids = { itemId: a.itemId, askId: a.askId };
  await assert.rejects(w.call('track', { ...ids, number: '' }), /Type the number/);
  await assert.rejects(w.call('track', { ...ids, number: '<b>1</b>' }), /letters and numbers/);
  await assert.rejects(w.call('track', { ...ids, number: 'PO 1' }, 'bo'), /Too late to change/);
  await w.call('track', { ...ids, number: 'PO 4471' });
  await w.call('track', { ...ids, number: 'PO 4472' });
  const again = await w.log('Fernwick Candles', 'creased');
  await w.call('track', { itemId: again.itemId, askId: again.askId, number: 'PO 4472' });
  const seen = (await load(w)).shippers[0].causes[0].numbers;
  assert.equal(new Set(seen).size, seen.length, 'the same PO twice is named once');
  await w.call('undo', { itemId: again.itemId, askId: again.askId });
  const read = async () => (await load(w)).shippers[0].message;
  assert.match(await read(), /Creased: 3 boxes\..*For example: PO 4472\./);
  assert.ok(!(await read()).includes('4471'));
  for (let i = 0; i < 4; i += 1) {
    const b = await w.log('Fernwick Candles', 'creased');
    await w.call('track', { itemId: b.itemId, askId: b.askId, number: `PO ${i}` });
    if (i === 3) {
      assert.match(await read(), /For example: PO 1, PO 2, PO 3\./);
      await w.call('undo', { itemId: b.itemId, askId: b.askId });
    }
  }
  assert.match(await read(), /For example: PO 1, PO 2\./);
});

test('after they were told, the message only counts what came since', async () => {
  const w = warehouse();
  await history(w);
  const { id } = (await load(w)).shippers[0];
  await w.call('told', { shipperId: id });
  const read = async () => (await w.call('shipper', { shipperId: id })).shipper.message;
  assert.match(await read(), /In the last 30 days we had to fix 20 boxes/);
  w.days(8);
  await w.log('Fernwick Candles', 'creased', { howMany: 2 });
  assert.match(await read(), /Since we wrote to you on Dec 29 we had to fix 2 boxes/);
});
