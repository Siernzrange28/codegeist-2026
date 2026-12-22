'use strict';

// Fix list B: "+1" on a row, answers that fit the kind, and no dead end outside Jira.
const test = require('node:test');
const assert = require('node:assert');

const { fakeLlm, shop } = require('./helpers/fakes');
const { fakePage } = require('./helpers/fakedom');

const only = async (s) => (await s.call('load', {})).items;
const settle = () => new Promise((r) => setTimeout(r, 30));

test('+1 counts one more ask on that exact item, keeps its kind, and asks no model', async () => {
  const llm = fakeLlm();
  const s = shop({ llm });
  const first = await s.log('gate lock', 'out');
  const asked = llm.prompts.length;
  const said = await s.call('again', { itemId: first.item.id }, 'bo');
  assert.equal(said.item.id, first.item.id);
  assert.equal(said.item.kind, 'out');
  assert.equal(said.item.count, 2);
  assert.equal(said.final, true);
  assert.equal(llm.prompts.length, asked, 'no model call');
  assert.equal((await only(s)).length, 1, 'no new item');
});

test('+1 from two people at once counts both', async () => {
  const s = shop();
  const first = await s.log('bath towels');
  await Promise.all([
    s.call('again', { itemId: first.item.id }, 'bo'),
    s.call('again', { itemId: first.item.id }, 'cy'),
  ]);
  assert.equal((await only(s))[0].count, 3);
  assert.equal(s.jira.issues.size, 1, 'still one ticket');
});

test('+1 tapped twice by one person within a second counts once', async () => {
  const s = shop({ jira: null });
  const first = await s.log('bath towels');
  const [a, b] = await Promise.all([
    s.call('again', { itemId: first.item.id }, 'bo'),
    s.call('again', { itemId: first.item.id }, 'bo'),
  ]);
  assert.equal(a.askId, b.askId);
  s.clock.now += 400;
  await s.call('again', { itemId: first.item.id }, 'bo');
  assert.equal((await only(s))[0].count, 2);
  s.clock.now += 1500;
  await s.call('again', { itemId: first.item.id }, 'bo');
  assert.equal((await only(s))[0].count, 3, 'a second later is another customer');
});

test('+1 can be undone like a typed ask', async () => {
  const s = shop({ jira: null });
  const first = await s.log('bath towels');
  const said = await s.call('again', { itemId: first.item.id }, 'bo');
  await s.call('undo', { askId: said.askId, itemId: first.item.id }, 'bo');
  assert.equal((await only(s))[0].count, 1);
});

test('+1 buttons are on both lists, big enough and named for a screen reader', () => {
  fakePage();
  const { cameBack } = require('../static/app/src/askview');
  const tapped = [];
  const box = cameBack([
    { id: 'a1', name: 'Gas lines', answer: 'Look here: aisle 12.', type: 'here', yours: 1, total: 4 },
    { id: 'b2', name: 'Shower door seal', answer: null, type: null, yours: 2, total: 9 },
  ], () => {}, (id) => tapped.push(id));
  const buttons = box.querySelectorAll('.again');
  assert.deepEqual(buttons.map((b) => b.getAttribute('aria-label')),
    ['One more person asked for Gas lines', 'One more person asked for Shower door seal']);
  assert.ok(buttons.every((b) => b.textContent === '+1'));
  buttons[1].click();
  assert.deepEqual(tapped, ['b2']);
});

test('the screen lets one tap through per item per second', () => {
  fakePage();
  const { oncePerSecond } = require('../static/app/src/askview');
  let now = 0;
  const fresh = oncePerSecond(() => now);
  assert.equal(fresh('a'), true);
  now = 300;
  assert.equal(fresh('a'), false);
  assert.equal(fresh('b'), true);
  now = 1200;
  assert.equal(fresh('a'), true);
});

test("\"No\" fits the kind: it's not here, or it's not coming back", async () => {
  const s = shop();
  const lost = await s.log('gas lines', 'find');
  const told = await s.call('decide', { itemId: lost.item.id, type: 'no', reason: 'we never had them' });
  assert.equal(told.item.answer, "It's not here: “we never had them”.");
  const out = await s.log('gate lock', 'out');
  const gone = await s.call('decide', { itemId: out.item.id, type: 'no', reason: 'discontinued' });
  assert.equal(gone.item.answer, "It's not coming back: “discontinued”.");
  const carry = await s.log('bath towels', 'carry');
  const no = await s.call('decide', { itemId: carry.item.id, type: 'no', reason: 'too many sizes' });
  assert.equal(no.item.answer, 'They said no: “too many sizes”.');
});

test('the answer buttons and the save button say the same thing', () => {
  fakePage();
  const { decideBox } = require('../static/app/src/listview');
  const labels = (kind) => {
    const box = decideBox({ kind, decision: null, answer: null }, () => {});
    const buttons = box.querySelectorAll('button');
    buttons.at(-1).click();
    return [buttons.at(-1).textContent, box.querySelector('.save').textContent];
  };
  assert.deepEqual(labels('find'), ["It's not here", "Say it's not here"]);
  assert.deepEqual(labels('out'), ['Not coming back', "Say it's not coming back"]);
  assert.deepEqual(labels('carry'), ['No', 'Say no']);
});

test('outside Jira the pretend store has no banner and no Leave', async () => {
  const { app } = fakePage('#ask');
  delete globalThis.__bridge;
  require('../static/app/src/app');
  await settle();
  assert.match(app.textContent, /Somebody asked/);
  assert.equal(app.querySelector('.banner'), null);
  assert.ok(!app.querySelectorAll('button').some((b) => b.textContent === 'Leave'));
});
