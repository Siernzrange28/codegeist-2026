'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { canLeave, choice, insideJira, readsAs } = require('../static/app/src/screens');
const { pretendTickets } = require('../static/app/src/pretend');
const { applyPutTogether, pileTickets } = require('../src/lib/pile');
const h = require('../src/lib/history');

test('the page stays put while a reply goes out or is taken back', () => {
  for (const phase of ['hold', 'sending', 'undoing']) assert.equal(canLeave(phase), false, phase);
  for (const phase of ['write', 'sent', 'stuck']) assert.equal(canLeave(phase), true, phase);
});

test('a faked bridge with no Jira module is not Jira', () => {
  assert.equal(insideJira(true, {}), false);
  assert.equal(insideJira(false, { moduleKey: 'pileup-page' }), false);
  assert.equal(insideJira(true, { moduleKey: 'pileup-page' }), true);
  assert.equal(insideJira(true, null), false);
});

test('the first person\'s version is one short line, only when {first} is there', () => {
  assert.equal(readsAs('Hi team, all good.', 'Marta'), null);
  assert.equal(readsAs('Hi {first}, fixed.', 'Marta'), 'Marta will read: “Hi Marta, fixed.”');
  assert.equal(readsAs('Hi {first}.', ''), 'They will read: “Hi there.”');
  const long = readsAs(`Hi {first}, ${'we are on it '.repeat(20)}`, 'Marta');
  assert.ok(long.length < 130, long);
  assert.match(long, /\.\.\.”$/);
});

test('pretend keys and names are its own', async () => {
  const desk = await pretendTickets()('load');
  assert.ok(desk.tickets.every((t) => /^PILE-\d+$/.test(t.key)));
  const taken = ['Rosa Lind', 'Owen Pike', 'Mai Tran', 'Theo Marsh', 'Inez Cole', 'Hugo Baird', 'Lena Fox'];
  assert.ok(desk.tickets.every((t) => !taken.includes(t.person.name)));
});

test('pretend: a reply taken back stops counting, and its people wait again', async () => {
  const answer = pretendTickets();
  const desk = await answer('load');
  const vpn = desk.piles[0];
  await answer('send', { attempt: 'a1', pileTitle: vpn.title, keys: vpn.keys.slice(0, 6), text: 'x', close: false });
  await answer('undo', { id: 'a1' });
  const after = await answer('history');
  assert.match(h.headline(after.problems), /twice/);
  const now = await answer('load');
  assert.match(h.waitingLine(h.waiting(now.piles, now.tickets)[0]), /^7 people reported/);
});

// The words say three tickets. The number on a pile counts people, so one person filing twice
// makes a pile of three tickets that shows 2.
test('three tickets pile up, two only when someone puts them together', () => {
  const t = (key, who, summary) => ({ key, summary, person: { id: who }, created: new Date().toISOString() });
  const three = [t('A-1', 'pat', 'Order a second monitor'), t('A-2', 'pat', 'Second monitor order'),
    t('A-3', 'sam', 'Order second monitor please')];
  const [pile] = pileTickets(three);
  assert.equal(pile.keys.length, 3);
  assert.equal(new Set(three.map((x) => x.person.id)).size, 2);
  assert.equal(pileTickets(three.slice(0, 2)).length, 0);
  assert.equal(pileTickets(three.slice(0, 2), applyPutTogether({}, ['A-1', 'A-2'])).length, 1);
});

test('an ordinary order is not something that keeps breaking', async () => {
  const at = new Date(Date.now() - 600000).toISOString();
  const rec = (pileTitle, done) => ({ id: pileTitle, pileTitle, at, done, told: done, closing: false });
  const created = new Map(['M-1', 'M-2', 'V-1', 'V-2'].map((k) => [k, at]));
  const problems = h.buildHistory([rec('Please order a second monitor', ['M-1', 'M-2']), rec('VPN down', ['V-1', 'V-2'])],
    created, new Map(), Date.now(), new Set(['M-1', 'M-2', 'V-2']));
  assert.deepEqual(problems.map((p) => p.title), ['VPN down']);
});

test('history reads the ticket type and marks service requests', async () => {
  const { reply, resolve, store, useJira, fakeJira } = require('./helpers/forge');
  const at = new Date(Date.now() - 600000).toISOString();
  useJira(fakeJira({ onRequest: async (call) => (call.path === '/rest/api/3/search/jql' ? reply(200, { isLast: true, issues: [
    { key: 'OPS-1', fields: { created: at, issuetype: { name: '[System] Service request' } } },
    { key: 'OPS-2', fields: { created: at, issuetype: { name: 'Service Request' } } },
    { key: 'OPS-3', fields: { created: at, issuetype: { name: '[System] Incident' } } },
  ] }) : null) }));
  const rec = (pileTitle, done) => ({ id: pileTitle, pileTitle, at, done, told: done, closing: false });
  store.set('sent:OPS', [rec('Second monitor', ['OPS-1', 'OPS-2']), rec('Email down', ['OPS-3'])]);
  const res = await resolve('history');
  assert.deepEqual(res.problems.map((p) => p.title), ['Email down']);
});

test('a refresh keeps "It\'s fixed" picked, but not on another pile', () => {
  const now = { chose: true, pile: { keys: ['A-1', 'A-2'] }, mode: 'fixed', text: 'Fixed.', touched: false };
  assert.deepEqual(choice(now, { keys: ['A-2', 'A-3'] }), {
    chose: true, mode: 'fixed', text: 'Fixed.', touched: false,
  });
  assert.equal(choice(now, { keys: ['B-1'] }), null);
  assert.equal(choice(now, null), null);
  assert.equal(choice({ ...now, chose: false }, { keys: ['A-1'] }), null);
});

test('pretend desk: seven in the VPN pile, and one more it only suggests', async () => {
  const { pretendTickets } = require('../static/app/src/pretend');
  const { piles, tickets } = await pretendTickets()('load');
  const vpn = piles.find((p) => p.keys.length === 7);
  const maybe = vpn.maybe.map((k) => tickets.find((t) => t.key === k).summary);
  assert.deepEqual(maybe, ['Clock-in page is white. VPN?']);
});
