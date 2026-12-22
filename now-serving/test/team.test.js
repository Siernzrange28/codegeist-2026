'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeJira, reply, resolve, useJira } = require('./helpers/forge');
const { team } = require('../src/lib/teamjira');
const { groupByHolder, rowSentences, headline } = require('../src/lib/team');
const { pretendPeople } = require('../static/app/src/pretend');

const user = (id, name) => ({ accountId: id, displayName: name, accountType: 'atlassian' });
const ALANA = user('a', 'Alana Grant');
const EMMA = user('e', 'Emma Hale');
const BEN = user('b', 'Ben Ortiz');
const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
const issue = (key, fields) => ({ key, fields: { summary: `Title ${key}`, ...fields } });

// Answers only what the team screen asks.
const jiraFor = ({ type = 'service_desk', found = {}, refuse = [], more = false, approvers = {} } = {}) => (call) => {
  assert.ok(call.method === 'GET' || call.path === '/rest/api/3/search/jql', 'read only');
  if (call.path === '/rest/api/3/project/OPS') return reply(200, { projectTypeKey: type });
  if (call.path.endsWith('/approval')) {
    const key = call.path.split('/').at(-2);
    if (approvers[key]) return reply(200, { values: [{ finalDecision: 'pending', approvers: approvers[key] }] });
    if (!(found.approvals ?? []).some((i) => i.key === key)) return reply(200, { values: [] });
    return reply(200, { values: [{ finalDecision: 'pending', createdDate: { iso8601: ago(500) },
      approvers: [{ approver: ALANA, approverDecision: 'pending' }] }] });
  }
  const jql = call.body.jql;
  const name = jql.includes('Approvals') ? 'approvals' : jql.includes('issueLinkType') ? 'blockers'
    : jql.startsWith('key in') ? 'linked' : jql.includes('Request Type') ? 'replies' : 'late';
  if (refuse.includes(name)) return reply(500, {});
  return reply(200, { issues: found[name] ?? [], ...(more && name === 'late' ? { nextPageToken: 't' } : {}) });
};

const FOUND = {
  approvals: [issue('OPS-1', { reporter: EMMA, created: ago(500) })],
  blockers: [issue('OPS-2', { assignee: ALANA, issuelinks: [
    { type: { name: 'Blocks', outward: 'blocks' }, outwardIssue: { key: 'OPS-3' } }] })],
  linked: [issue('OPS-3', { assignee: BEN, created: ago(9) })],
  replies: [issue('OPS-4', { reporter: BEN, created: ago(3), comment: { total: 1, comments: [
    { author: BEN, created: ago(3), body: 'PRIVATE WORDS', jsdPublic: true }] } })],
  late: [issue('OPS-5', { assignee: ALANA, reporter: EMMA, updated: ago(20) })],
};

test('team: groups by who has to act, unheld first, no private words, reads only', async () => {
  const calls = useJira(jiraFor({ found: FOUND }));
  const out = await resolve('team', { projectKey: 'OPS' });
  assert.equal(out.partial, false);
  assert.equal(out.capped, false);
  assert.equal(out.waiting, 2);
  assert.deepEqual(out.rows.map((r) => r.id), ['nobody', 'a']);
  assert.deepEqual(out.rows[1].items.map((i) => i.kind), ['approve', 'late', 'unblock']);
  assert.deepEqual(rowSentences(out.rows[1]), ['Alana Grant has 2 people waiting.',
    'The longest is Emma, 16 months, for a yes on Title OPS-1.']);
  assert.ok(!JSON.stringify(out).includes('PRIVATE'));
  assert.ok(calls.every((c) => c.method === 'GET' || c.path === '/rest/api/3/search/jql'));
});

test('team: a reply already given by staff clears the customer', async () => {
  const replies = [issue('OPS-4', { reporter: BEN, assignee: ALANA, created: ago(3), comment: { total: 2, comments: [
    { author: BEN, created: ago(3) }, { author: ALANA, created: ago(1) }] } })];
  useJira(jiraFor({ found: { replies } }));
  assert.equal((await resolve('team', { projectKey: 'OPS' })).waiting, 0);
});

// Seen in real Jira on Dec 22: pending() left out a request that had been waiting 18 months.
test('team: somebody else on the request asking again counts too', async () => {
  const CARA = { accountId: 'c', displayName: 'Cara Diaz', accountType: 'customer' };
  const replies = [issue('OPS-4', { reporter: BEN, assignee: ALANA, created: ago(9), comment: { total: 3, comments: [
    { author: BEN, created: ago(9) }, { author: ALANA, created: ago(5) }, { author: CARA, created: ago(2) }] } })];
  useJira(jiraFor({ found: { replies } }));
  const out = await resolve('team', { projectKey: 'OPS' });
  assert.equal(out.rows[0].items[0].waiter.name, 'Cara Diaz');
  assert.match(rowSentences(out.rows[0])[1], /2 days/);
});

test('team: nobody waited on a blocker before it was there', async () => {
  const blockers = [issue('OPS-2', { ...FOUND.blockers[0].fields, created: ago(4) })];
  useJira(jiraFor({ found: { blockers, linked: [issue('OPS-3', { assignee: BEN, created: ago(90) })] } }));
  const out = await resolve('team', { projectKey: 'OPS' });
  assert.match(rowSentences(out.rows[0])[1], /4 days/);
});

test('team: a pending yes that the approval search misses is still found', async () => {
  const replies = [issue('OPS-6', { reporter: EMMA, assignee: EMMA, created: ago(540) }),
    issue('OPS-7', { reporter: BEN, assignee: ALANA, created: ago(4), comment: { total: 1, comments: [
      { author: ALANA, created: ago(1) }] } })];
  useJira(jiraFor({ found: { replies }, approvers: {
    'OPS-6': [{ approver: ALANA, approverDecision: 'pending' }], 'OPS-7': [] } }));
  const out = await resolve('team', { projectKey: 'OPS' });
  assert.deepEqual(out.rows.map((r) => [r.id, r.items[0].kind, r.items[0].key]),
    [['nobody', 'approve', 'OPS-7'], ['a', 'approve', 'OPS-6']]);
});

test('team: a refused source keeps the rest and says so; more than 100 is capped', async () => {
  useJira(jiraFor({ found: FOUND, refuse: ['late', 'approvals'] }));
  const out = await resolve('team', { projectKey: 'OPS' });
  assert.equal(out.partial, true);
  assert.ok(out.rows.length);
  useJira(jiraFor({ found: { late: Array.from({ length: 100 }, (_, i) => issue(`OPS-${i}`,
    { assignee: ALANA, reporter: EMMA, updated: ago(20) })) }, more: true }));
  const big = await resolve('team', { projectKey: 'OPS' });
  assert.equal(big.capped, true);
  assert.equal(big.rows[0].items.length, 100);
});

test('team: not a service project skips requests; empty; bad key; everything refused', async () => {
  const calls = useJira(jiraFor({ type: 'software' }));
  const out = await resolve('team', { projectKey: 'OPS' });
  assert.deepEqual([out.rows, out.waiting, out.partial], [[], 0, false]);
  assert.ok(!calls.some((c) => /Approvals|Request Type/.test(c.body?.jql ?? '')));
  assert.equal(headline(0), 'Nobody is waiting on your team.');
  assert.ok((await resolve('team', { projectKey: 'O" OR 1' })).error);
  useJira(jiraFor({ refuse: ['late', 'approvals', 'blockers', 'replies'] }));
  assert.ok((await resolve('team', { projectKey: 'OPS' })).error);
});

test('team: a source that hangs is left out before the deadline', async () => {
  const base = jiraFor({ found: FOUND });
  useJira((call) => (call.body?.jql.includes('duedate') ? new Promise(() => {}) : base(call)));
  const out = await team({ projectKey: 'OPS' }, { deadline: 200 });
  assert.equal(out.partial, true);
  assert.ok(out.rows.length);
});

test('projects: recent first, no doubles, one refusal tolerated', async () => {
  useJira((call) => (call.path.endsWith('/recent') ? reply(200, [{ key: 'B', name: 'Bee' }])
    : reply(200, { isLast: true, values: [{ key: 'A', name: 'Ay' }, { key: 'B', name: 'Bee' }] })));
  assert.deepEqual((await resolve('projects')).projects.map((p) => p.key), ['B', 'A']);
  useJira((call) => (call.path.endsWith('/recent') ? reply(403, {}) : reply(200, { values: [] })));
  assert.deepEqual((await resolve('projects')).projects, []);
});

test('pretend team: three people holding things up and one item nobody has', async () => {
  const answer = pretendPeople();
  assert.equal((await answer('projects')).projects.length, 1);
  const out = await answer('team', { projectKey: 'NOW' });
  assert.equal(out.rows.length, 4);
  assert.equal(out.rows[0].id, 'nobody');
  assert.equal(out.waiting, 5);
  assert.equal(headline(out.waiting), '5 people are waiting on your team.');
  assert.equal(groupByHolder([]).waiting, 0);
});

test('pretend data: its own NOW- keys, and the team tab never names a ticket the people tab finishes', async () => {
  const answer = pretendPeople();
  const mine = (await answer('load')).people.flatMap((p) => p.items.map((i) => i.key));
  const team = await answer('team', { projectKey: 'NOW' });
  const teamKeys = JSON.stringify(team).match(/[A-Z]+-\d+/g);
  assert.ok([...mine, ...teamKeys].every((k) => k.startsWith('NOW-')));
  assert.equal((await answer('projects')).projects[0].key, 'NOW');
  const blocked = JSON.stringify(team).match(/"blockedKey":"([^"]+)"/g) ?? [];
  assert.ok(blocked.length > 0);
  for (const b of blocked) assert.equal(mine.includes(b.split('"')[3]), false, b);
});

test('pretend people: one row each, even when somebody waits on two things', async () => {
  const answer = pretendPeople();
  const names = async () => (await answer('load')).people.map((p) => `${p.name} ${p.items.length}`);
  assert.deepEqual(await names(), ['Rosa Lind 1', 'Owen Pike 1', 'Mai Tran 2', 'Dana Ruiz 1', 'Theo Marsh 1']);
  await answer('act', { action: 'reply', itemId: 'NOW-31' });
  assert.deepEqual(await names(), ['Rosa Lind 1', 'Owen Pike 1', 'Dana Ruiz 1', 'Mai Tran 1', 'Theo Marsh 1']);
  await answer('act', { action: 'undo', itemId: 'NOW-31' });
  assert.equal((await names())[2], 'Mai Tran 2');
});
