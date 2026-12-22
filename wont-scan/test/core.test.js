'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { toText } = require('../src/lib/adf');
const { message, nameKey, nearName } = require('../src/lib/words');
const { fakeJira, warehouse } = require('./helpers/fakes');

const ticket = (w, key = 'DOCK-1') => w.jira.issues.get(key);
// Five boxes a week for four weeks.
async function history(w, name = 'Fernwick Candles') {
  for (let i = 0; i < 4; i += 1) {
    await w.log(name, 'creased', { howMany: 5 });
    w.days(7);
  }
}

test('two people logging the same shipper and cause at once make one ticket', async () => {
  const w = warehouse();
  await Promise.all([
    w.log('Fernwick Candles', 'creased', {}, 'ana'), w.log('fernwick candles, Inc.', 'creased', {}, 'bo'),
  ]);
  assert.equal(w.jira.issues.size, 1);
  const [s] = await w.only();
  assert.equal(s.count, 2);
  assert.match(ticket(w).summary, /: creased labels \(2\)$/);
});

test('a stack of 12 counts 12, also from the stepper', async () => {
  const w = warehouse();
  const a = await w.log('Quillby Books', 'tape', { howMany: 12 });
  assert.equal(a.month, 12);
  assert.equal(ticket(w).summary, 'Quillby Books: tape over labels (12)');
  const b = await w.call('howMany', { itemId: a.itemId, askId: a.askId, howMany: 3 });
  assert.equal(b.month, 3);
  assert.equal(ticket(w).summary, 'Quillby Books: tape over labels (3)');
  await assert.rejects(
    w.call('howMany', { itemId: a.itemId, askId: a.askId, howMany: 0 }), /1 to 200/);
  await assert.rejects(
    w.call('howMany', { itemId: a.itemId, askId: a.askId, howMany: 4 }, 'bo'), /Too late/);
});

test('each cause gets its own ticket and the shipper is counted once', async () => {
  const w = warehouse();
  await w.log('Marlowe Paper Goods', 'old');
  await w.log('MARLOWE PAPER GOODS LLC', 'edge');
  assert.equal(w.jira.issues.size, 2);
  const shippers = await w.only();
  assert.equal(shippers.length, 1);
  assert.equal(shippers[0].causes.length, 2);
});

test('Inc, LLC, Co, punctuation and case do not matter', () => {
  assert.equal(nameKey('Pell and Daughter Auto Parts, Inc.'), nameKey('pell & daughter auto parts'));
  assert.equal(nameKey('Brackish Bay Soap Co.'), nameKey('BRACKISH BAY SOAP L.L.C.'));
  assert.equal(nearName('Tinwhistle Toys', [{ name: 'Quillby Books' }]), null);
});

test('a near name asks and never merges on its own', async () => {
  const w = warehouse();
  await w.log('Fernwick Candles');
  for (const typo of ['Fernwik Candles', 'Fernwick', 'Fernwick Candle']) {
    const asked = await w.log(typo);
    assert.equal(asked.saved, false, typo);
    assert.equal(asked.maybe.name, 'Fernwick Candles');
  }
  assert.equal((await w.only())[0].count, 1);
  const { maybe } = await w.log('Fernwik Candles');
  const yes = await w.log('Fernwik Candles', 'creased', { shipperId: maybe.id });
  assert.equal(yes.shipper, 'Fernwick Candles');
  assert.equal(yes.month, 2);
  const no = await w.log('Fernwick', 'creased', { isNew: true });
  assert.equal(no.shipper, 'Fernwick');
  assert.equal((await w.only()).length, 2);
});

test('undo takes it back, only for who logged it, only just after', async () => {
  const w = warehouse({ jira: null });
  const a = await w.log('Otterline Outdoors', 'tape');
  const ids = { itemId: a.itemId, askId: a.askId };
  await assert.rejects(w.call('undo', ids, 'bo'), /Too late/);
  await w.call('undo', ids);
  assert.deepEqual(await w.only(), []);
  assert.equal([...w.base.store.keys()].filter((k) => !k.startsWith('settings')).length, 0);
  const b = await w.log('Otterline Outdoors');
  w.days(1);
  await assert.rejects(w.call('undo', { itemId: b.itemId, askId: b.askId }), /Too late/);
});

test('undo with a ticket puts its count back', async () => {
  const w = warehouse();
  await w.log('Otterline Outdoors', 'tape', { howMany: 2 });
  const b = await w.log('Otterline Outdoors', 'tape', { howMany: 5 });
  await w.call('undo', { itemId: b.itemId, askId: b.askId });
  assert.match(ticket(w).summary, /\(2\)$/);
});

test('told, then dropped: Stopped, and the ticket moves to done', async () => {
  const w = warehouse();
  await history(w);
  const said = await w.call('told', { shipperId: (await w.only())[0].id }, 'manager');
  assert.equal(said.shipper.told.before, '5');
  assert.match(said.shipper.state.text, /Give it a week/);
  assert.ok(w.jira.comments.some((c) => /We told Fernwick Candles/.test(c.text)));
  w.days(3);
  assert.equal((await w.only())[0].state.code, 'wait');
  assert.equal(ticket(w).status, 'new');
  w.days(5);
  assert.equal((await w.only())[0].state.text, 'Stopped');
  assert.equal(ticket(w).status, 'done');
  assert.match(toText(ticket(w).description), /Before: 5 a week. After: 0 a week/);
});

test('pressing I told them twice is one telling', async () => {
  const w = warehouse();
  await history(w);
  const { id } = (await w.only())[0];
  await Promise.all([w.call('told', { shipperId: id }), w.call('told', { shipperId: id }, 'bo')]);
  assert.equal(w.jira.comments.length, 1);
});

test("a note that didn't post is tried again the same day, and only once more", async () => {
  const w = warehouse();
  await history(w);
  const { id } = (await w.only())[0];
  w.jira.state.commentStatus = 503;
  const first = await w.call('told', { shipperId: id });
  assert.match(first.jiraProblem, /didn't post/);
  assert.equal(first.shipper.told.noteMissing, true);
  w.jira.state.commentStatus = null;
  w.days(1);
  await Promise.all([w.call('told', { shipperId: id }), w.call('told', { shipperId: id }, 'bo')]);
  assert.equal(w.jira.comments.length, 1);
  const again = await w.call('told', { shipperId: id });
  assert.equal(w.jira.comments.length, 1);
  assert.equal(again.shipper.told.noteMissing, false);
  assert.equal(again.shipper.told.before, first.shipper.told.before);
});

test('labels somebody put on the ticket by hand stay', async () => {
  const w = warehouse();
  await w.log('Fernwick Candles');
  ticket(w).labels.push('dock-2');
  await w.log('Fernwick Candles');
  assert.ok(ticket(w).labels.includes('dock-2'));
  assert.match(ticket(w).summary, /\(2\)$/);
  assert.match(toText(ticket(w).description), /This week: 2\./);
});

test('told and only partly better is not Stopped, and says was and now', async () => {
  const w = warehouse();
  await history(w);
  await w.call('told', { shipperId: (await w.only())[0].id });
  w.days(1);
  await w.log('Fernwick Candles', 'creased', { howMany: 4 });
  w.days(13);
  assert.match((await w.only())[0].state.text, /^Told Dec 29\. Was 5 a week, now 2$/);
});

test('more come in after Stopped: it reopens and says so, and undo closes it again', async () => {
  const w = warehouse();
  await history(w);
  await w.call('told', { shipperId: (await w.only())[0].id });
  w.days(10);
  await w.only();
  const back = await w.log('Fernwick Candles');
  assert.equal(back.reopened, true);
  assert.equal(ticket(w).status, 'new');
  assert.ok(w.jira.comments.some((c) => /Reopened/.test(c.text)));
  assert.match((await w.only())[0].state.text, /^It started again/);
  await w.call('undo', { itemId: back.itemId, askId: back.askId });
  assert.equal(ticket(w).status, 'done');
  assert.equal((await w.only())[0].state.text, 'Stopped');
  // Quiet again for a week after coming back: stopped again.
  await w.log('Fernwick Candles');
  w.days(8);
  assert.equal((await w.only())[0].state.text, 'Stopped');
  assert.equal(ticket(w).status, 'done');
});

test('the message has the right numbers, from the last 30 days only', async () => {
  const w = warehouse();
  await w.log('Pell and Daughter Auto Parts', 'smudged', { howMany: 9 });
  w.days(31);
  await w.log('Pell and Daughter Auto Parts', 'creased', { howMany: 4 });
  await w.log('Pell and Daughter Auto Parts', 'edge');
  const s = (await w.only())[0];
  assert.match(s.message, /^Hi Pell and Daughter Auto Parts team,/);
  assert.match(s.message, /fix 5 boxes of yours/);
  assert.match(s.message, /Creased: 4 boxes\. Stick the label on the flattest side and smooth/);
  assert.match(s.message, /Label on the edge: 1 box\./);
  assert.doesNotMatch(s.message, /Smudged|9 boxes|!|—/);
  assert.match(message('A', []), /No boxes of yours/);
  const text = toText(w.jira.issues.get('DOCK-2').description);
  assert.match(text, /4 boxes fixed by hand\. About 6 minutes lost/);
  assert.match(text, /Creased: 4 boxes/);
});

test('time lost follows the minutes somebody set', async () => {
  const w = warehouse();
  await w.log('Quillby Books', 'none', { howMany: 80 });
  assert.equal((await w.only())[0].time, '2 hours fixing');
  await w.call('minutes', { minutes: '3' });
  assert.equal((await w.only())[0].time, '4 hours fixing');
  await assert.rejects(w.call('minutes', { minutes: '0' }), /minutes/);
  w.jira.state.permitted = false;
  await assert.rejects(w.call('minutes', { minutes: '2' }), /permission/);
  assert.equal((await w.call('load')).mayEdit, false);
});

const jpeg = (bytes) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(bytes - 3)])
  .toString('base64');
const good = { type: 'image/jpeg', photo: jpeg(200 * 1024), thumb: jpeg(10 * 1024) };

test('a good photo is attached and a tiny copy is kept', async () => {
  const w = warehouse();
  const a = await w.log('Brackish Bay Soap', 'hazmat');
  await w.call('photo', { itemId: a.itemId, ...good });
  assert.equal(w.jira.attached[0].type, 'image/jpeg');
  assert.equal(w.jira.attached[0].size, 200 * 1024);
  assert.equal(w.jira.attached[0].headers['X-Atlassian-Token'], 'no-check');
  const s = await w.call('shipper', { shipperId: a.shipperId });
  assert.match(s.shipper.causes[0].photo, /^data:image\/jpeg;base64,\/9j\//);
});

test('bad photo type and size are refused', async () => {
  const w = warehouse();
  const a = await w.log('Brackish Bay Soap');
  const bad = (more) => w.call('photo', { itemId: a.itemId, ...good, ...more });
  await assert.rejects(bad({ type: 'image/png' }), /use/);
  await assert.rejects(bad({ photo: Buffer.from('<svg></svg>').toString('base64') }), /use/);
  await assert.rejects(bad({ photo: jpeg(300 * 1024 + 1) }), /too big/);
  await assert.rejects(bad({ thumb: jpeg(20 * 1024 + 1) }), /too big/);
  await assert.rejects(bad({ thumb: `${jpeg(60).slice(0, -4)}"><x` }), /use/);
  assert.equal(w.jira.attached.length, 0);
});

test("a photo Jira won't take: the count stands and it says so", async () => {
  const w = warehouse({ jira: fakeJira({ attachStatus: 413 }) });
  const a = await w.log('Brackish Bay Soap');
  await assert.rejects(w.call('photo', { itemId: a.itemId, ...good }),
    /The photo didn't save\. The count did\./);
  assert.equal((await w.only())[0].count, 1);
});

test('a Jira failure never loses a box, and the ticket is made later', async () => {
  const w = warehouse({ jira: fakeJira({ createStatus: 400 }) });
  const a = await w.log('Tinwhistle Toys', 'none');
  assert.match(a.jiraProblem, /Ask whoever runs Jira/);
  assert.equal(a.month, 1);
  w.jira.state.createStatus = 201;
  w.days(0.01);
  await w.only();
  assert.equal(w.jira.issues.size, 1);
});

test('a lost ticket key is found by label, not made twice', async () => {
  const w = warehouse();
  const a = await w.log('Tinwhistle Toys', 'none');
  const key = `item:DOCK:${a.itemId}`;
  await w.base.set(key, { ...(await w.base.get(key)), issueKey: null });
  await w.base.del(`issue:DOCK:${a.itemId}`);
  await w.log('Tinwhistle Toys', 'none');
  assert.equal(w.jira.issues.size, 1);
  assert.equal((await w.base.get(key)).issueKey, 'DOCK-1');
});

test('nothing sent to the screen says who logged it', async () => {
  const w = warehouse();
  const a = await w.log('Tinwhistle Toys', 'none', {}, 'account-123');
  const sent = JSON.stringify([
    await w.call('load', {}, 'other'), await w.call('shipper', { shipperId: a.shipperId }, 'other'),
  ]);
  assert.doesNotMatch(sent, /account-123/);
});

test('bad input is turned away', async () => {
  const w = warehouse();
  await assert.rejects(w.log('  !! '), /Who sent it/);
  await assert.rejects(w.log('x'.repeat(61)), /short/);
  await assert.rejects(w.log('Quillby Books', '__proto__'), /pictures/);
  await assert.rejects(w.call('shipper', { shipperId: '../x' }), /list/);
});
