'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { fakeJira, reply, resolve, store, useJira } = require('./helpers/forge');
const h = require('../src/lib/history');
const { pretendTickets } = require('../static/app/src/pretend');

const ago = (mins) => new Date(Date.now() - mins * 60000).toISOString();
const DAY = 1440;
const rec = (pileTitle, mins, done, extra = {}) => ({
  id: `${pileTitle}-${mins}`, pileTitle, at: ago(mins), done, told: done, closing: false, ...extra,
});

test('an answer and its fix are one outage; undone sends do not count', () => {
  const outages = h.buildOutages([
    rec('VPN down', 100, ['OPS-1', 'OPS-2']),
    rec('VPN error 809', 10, ['OPS-2', 'OPS-3'], { closing: true }),
    rec('Email down', 50, ['OPS-9'], { undone: true }),
  ]);
  assert.equal(outages.length, 1);
  assert.equal(outages[0].keys.size, 3);
  assert.notEqual(outages[0].fixedAt, null);
});

test('a same-day answer to newer tickets is the same outage; after a fix it is a new one', () => {
  assert.equal(h.buildOutages([rec('VPN down', 100, ['A-1']), rec('vpn down??', 80, ['A-2'])]).length, 1);
  assert.equal(h.buildOutages([
    rec('VPN down', 100, ['A-1'], { closing: true }), rec('VPN down', 80, ['A-2']),
  ]).length, 2);
});

test('different problems stay apart', () => {
  assert.ok(h.sameProblem("Can't get on the VPN", 'VPN keeps failing'));
  for (const [a, b] of [
    ['VPN down', 'Email down'], ['VPN down', 'VPN is slow'], ['VPN down', 'VPN password reset'],
    ['Printer on floor 3 jams', 'Printer on floor 5 jams'], ['VPN error 809', 'VPN error 691'],
    ["It's broken", "It's broken"], ['Untitled pile', 'Untitled pile'],
  ]) assert.equal(h.sameProblem(a, b), false, `${a} / ${b}`);
});

test('repeats come first, lines are plain, unknown times are left out', () => {
  const problems = h.buildHistory([
    rec('Email down', 5 * DAY, ['E-1', 'E-2', 'E-3', 'E-4', 'E-5']),
    rec('VPN down', 30 * DAY, ['V-1']),
    rec('VPN down', 2 * DAY, ['V-2', 'V-3']),
    rec('Old thing', 200 * DAY, ['X-1']),
  ], new Map([['V-2', ago(2 * DAY + 14)], ['V-1', ago(1)], ['E-1', ago(1)]]));
  assert.deepEqual(problems.map((p) => p.title), ['VPN down', 'Email down']);
  assert.match(h.line(problems[0]), /^VPN down\. Twice since \w+\. 3 people\. Last time, the first answer took 14 minutes\. Not marked fixed yet\.$/);
  assert.doesNotMatch(h.line(problems[1]), /took/);
  assert.match(h.headline(problems), /^“VPN down” has happened twice since/);
  assert.equal(h.headline([problems[1]]), 'Nothing has broken twice.');
});

test('one person with three tickets is one person, across outages too', () => {
  const who = new Map([['V-1', 'pat'], ['V-2', 'pat'], ['V-3', 'pat'], ['V-4', 'sam']]);
  const [problem] = h.buildHistory([
    rec('VPN down', 30 * DAY, ['V-1', 'V-2']), rec('VPN down', 2 * DAY, ['V-3', 'V-4']),
  ], new Map([['V-1', ago(1)], ['V-3', ago(1)]]), who);
  assert.deepEqual(problem.outages.map((o) => o.people), [1, 2]);
  assert.equal(problem.people, 2);
});

test('fixed means every ticket closed', () => {
  const partly = rec('VPN down', 20, ['V-1'], { closing: true, failed: [{ key: 'V-2', why: 'no' }], left: 1 });
  const seen = new Map([['V-1', ago(1)]]);
  const [half] = h.buildHistory([partly], seen);
  assert.equal(half.outages[0].fixed, false);
  assert.match(h.line(half), /Not marked fixed yet: 2 tickets didn't close\.$/);
  const rest = rec('VPN down', 5, ['V-1', 'V-2', 'V-3'], { closing: true, failed: [], left: 0 });
  const [whole] = h.buildHistory([partly, rest], seen);
  assert.equal(whole.times, 1);
  assert.equal(whole.outages[0].fixed, true);
  const late = rec('VPN down', 2, ['V-1', 'V-4'], { closing: true, failed: [{ key: 'V-5', why: 'no' }], left: 0 });
  const [again] = h.buildHistory([partly, rest, late], seen);
  assert.equal(again.outages[0].fixed, false, 'one more that would not close');
});

test('waiting counts only people nobody has answered', () => {
  const tickets = ['1', '2', '3'].map((k) => ({ key: k, person: { id: k === '3' ? '1' : k } }));
  assert.deepEqual(h.waiting([{ title: 'VPN', keys: ['1', '2', '3'], sentTo: ['1'] }], tickets),
    [{ title: 'VPN', people: 1, more: true }]);
});

const searchFake = (answer) => fakeJira({
  onRequest: async (call) => (call.path === '/rest/api/3/search/jql' ? answer(call.body) : null),
});
const found = (body, gone = []) => {
  const keys = [...body.jql.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (keys.some((k) => gone.includes(k))) return reply(400, { errorMessages: ['no such key'] });
  return reply(200, { issues: keys.map((key) => ({ key, fields: { created: ago(60) } })), isLast: true });
};

test('history: empty storage asks Jira for no tickets', async () => {
  const calls = useJira(fakeJira());
  const res = await resolve('history');
  assert.deepEqual(res, { problems: [], any: false, missed: false, capped: false });
  assert.equal(calls.length, 0);
});

test('history: batches, asks only for when and who, survives a deleted key, writes nothing', async () => {
  const keys = Array.from({ length: 150 }, (_, i) => `OPS-${i + 1}`);
  const calls = useJira(searchFake((body) => found(body, ['OPS-7'])));
  store.set('sent:OPS', [rec('VPN down', 20, keys)]);
  const res = await resolve('history');
  assert.equal(res.missed, false);
  assert.equal(res.problems[0].people, 150);
  assert.equal(Math.round(res.problems[0].outages[0].answerMs / 60000), 40);
  assert.ok(calls.every((c) => c.path === '/rest/api/3/search/jql' && c.body.fields.join() === 'created,reporter,issuetype'));
  assert.equal(store.size, 1);
});

test("history: titles from tickets this person can't open stay out", async () => {
  useJira(searchFake((body) => reply(200, {
    issues: [...body.jql.matchAll(/"(OPS-1)"/g)].map(() => ({ key: 'OPS-1', fields: { created: ago(60) } })), isLast: true,
  })));
  store.set('sent:OPS', [rec('Payroll leak', 30, ['OPS-9']), rec('VPN down', 20, ['OPS-1'])]);
  const res = await resolve('history');
  assert.deepEqual(res.problems.map((p) => p.title), ['VPN down']);
});

test('history: a refused search shows nothing it cannot check, and says so', async () => {
  useJira(searchFake(() => reply(500, {})));
  store.set('sent:OPS', [rec('VPN down', 20, ['OPS-1', 'OPS-2'])]);
  const res = await resolve('history');
  assert.equal(res.missed, true);
  assert.deepEqual(res.problems, []);
});

test('pretend: earlier outages are there and a send shows up', async () => {
  const answer = pretendTickets();
  const first = await answer('history');
  assert.match(h.headline(first.problems), /VPN” has happened twice/);
  const desk = await answer('load');
  assert.match(h.waitingLine(h.waiting(desk.piles, desk.tickets)[0]), /^7 people reported/);
  const vpn = desk.piles[0];
  await answer('send', { attempt: 'a1', pileTitle: vpn.title, keys: vpn.keys, text: 'x', close: false });
  const after = await answer('history');
  assert.match(h.headline(after.problems), /3 times/);
});
