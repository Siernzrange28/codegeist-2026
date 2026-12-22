'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeJira, resolve, useJira } = require('./helpers/forge');
const { buildNotMeAdf, extractText } = require('../src/lib/adf');
const { byWaiter, groupByHolder } = require('../src/lib/team');
const { optionalWho } = require('../src/lib/validate');
const { capLabel, tallyDays } = require('../static/app/src/tally');
const { isJiraContext } = require('../static/app/src/bridge');

const DAY = 864e5;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const entry = (key, waiter, days, kind = 'reply') => ({
  key, kind, title: `Title ${key}`, since: ago(days),
  actor: { id: 'a', name: 'Alana Grant' }, waiter: { id: waiter, name: waiter, first: waiter },
});

test('one row per waiting person: their longest wait, then the rest', () => {
  const { rows, waiting } = groupByHolder([
    entry('OPS-1', 'emma', 3), entry('OPS-2', 'emma', 30), entry('OPS-3', 'emma', 9), entry('OPS-4', 'ben', 5),
  ]);
  assert.equal(waiting, 2);
  assert.equal(rows[0].waiting, 2);
  const people = byWaiter(rows[0].items);
  assert.deepEqual(people.map((p) => p.id), ['emma', 'ben']);
  assert.equal(people[0].first.key, 'OPS-2');
  assert.deepEqual(people[0].rest.map((i) => i.key), ['OPS-3', 'OPS-1']);
  assert.deepEqual(people[1].rest, []);
});

test('the tally says when it stopped counting', () => {
  const now = Date.now();
  assert.deepEqual(tallyDays(ago(12), now), { days: 12, capped: false });
  assert.equal(capLabel(ago(20.5), now), null);
  assert.equal(capLabel(ago(400), now), '20+ days');
  assert.equal(tallyDays(ago(400), now).days, 20);
});

test('a faked bridge with no Jira module is not Jira', () => {
  assert.equal(isJiraContext(true, {}), false);
  assert.equal(isJiraContext(false, { moduleKey: 'now-serving' }), false);
  assert.equal(isJiraContext(true, { moduleKey: 'now-serving' }), true);
});

test('"Who should have it?" is one plain line of at most 80 characters', () => {
  assert.equal(optionalWho(undefined), '');
  assert.equal(optionalWho('  Dana\n in   payroll '), 'Dana in payroll');
  assert.equal(optionalWho('x'.repeat(200)).length, 80);
  const words = extractText(buildNotMeAdf([], '<b>Dana</b> [link](http://x)'));
  assert.match(words, /Who should have it: <b>Dana<\/b> \[link\]\(http:\/\/x\)$/);
  assert.doesNotMatch(JSON.stringify(buildNotMeAdf([], '')), /Who should/);
});

const ME = { accountId: 'acc-me', displayName: 'Sam Owner', accountType: 'atlassian', timeZone: 'America/Chicago' };
const PAT = { accountId: 'acc-p1', displayName: 'Pat One', accountType: 'atlassian' };
const fake = () => createFakeJira({
  me: ME,
  issues: [{ key: 'WHO-1', fields: { summary: 'Laptop', assignee: ME, reporter: PAT,
    status: { name: 'To Do', statusCategory: { key: 'new' } } } }],
  commentsByKey: { 'WHO-1': [] },
});
const notMine = (text) => resolve('act', { itemId: 'reply:WHO-1:x', key: 'WHO-1', kind: 'reply', action: 'notme', text });

test('"Not mine" carries who should have it into the note, and works with nothing typed', async () => {
  let jira = fake();
  useJira(jira);
  assert.equal((await notMine('Dana in payroll')).ok, true);
  assert.match(extractText(jira.comments.get('WHO-1')[0].body), /Who should have it: Dana in payroll/);

  jira = fake();
  useJira(jira);
  assert.equal((await notMine()).ok, true);
  assert.doesNotMatch(extractText(jira.comments.get('WHO-1')[0].body), /Who should/);
});
