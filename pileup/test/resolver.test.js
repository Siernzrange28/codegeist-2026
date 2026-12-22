'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { app, fakeJira, reply, resolve, store, useJira } = require('./helpers/forge');
const { sendReply } = require('../src/lib/service');

const nowIso = (minsAgo = 0) => new Date(Date.now() - minsAgo * 60 * 1000).toISOString();

test('load returns project, tickets, piles, and sent; falls back when none in last 30 days', async () => {
  const jira = fakeJira({
    issues: [
      {
        key: 'OPS-1',
        summary: 'VPN will not connect',
        description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'VPN hangs at login' }] }] },
        reporter: { accountId: 'u1', displayName: 'Jordan Lee' },
        created: nowIso(40 * 24 * 60),
      },
      {
        key: 'OPS-2',
        summary: 'VPN connection failing',
        reporter: { accountId: 'u2', displayName: 'Sam Patel' },
        created: nowIso(40 * 24 * 60 + 30),
      },
      {
        key: 'OPS-3',
        summary: 'Cannot connect to VPN',
        reporter: { accountId: 'u3', displayName: 'Taylor Kim' },
        created: nowIso(40 * 24 * 60 + 60),
      },
    ],
  });
  useJira(jira);

  const res = await resolve('load');
  assert.equal(res.project.key, 'OPS');
  assert.equal(res.tickets.length, 3);
  assert.equal(res.piles.length, 1);
  assert.equal(res.tickets[0]._description, undefined);
  assert.equal(res.tickets.find((t) => t.key === 'OPS-1').person.first, 'Jordan');
  assert.equal(res.tickets.find((t) => t.key === 'OPS-1').snippet, 'VPN hangs at login');
  assert.deepEqual(res.sent, []);
});

test('send posts public service request comment, falls back to normal comment, substitutes {first}, and closes with resolution', async () => {
  const jira = fakeJira({
    nonServiceRequests: ['OPS-2'],
    issues: [
      {
        key: 'OPS-1',
        summary: 'VPN down',
        reporter: { accountId: 'u1', displayName: 'Jordan Lee' },
        created: nowIso(10),
        requireResolution: true,
      },
      {
        key: 'OPS-2',
        summary: 'VPN down',
        reporter: { accountId: 'u2', displayName: '' },
        created: nowIso(20),
      },
    ],
  });
  useJira(jira);

  const res = await resolve('send', {
    keys: ['OPS-1', 'OPS-2'],
    text: 'Hi {first}, we are fixing the VPN now.',
    close: true,
    pileTitle: 'VPN down',
    attempt: 'attempt-0001-abcd',
  });

  assert.equal(res.sent.done.length, 2);
  assert.deepEqual(res.sent.failed, []);
  assert.equal(res.sent.closing, true);
  assert.equal(res.sent.undoable, true);

  assert.equal(jira.comments.get('OPS-1')[0].public, true);
  assert.equal(jira.comments.get('OPS-1')[0].isServiceRequest, true);
  assert.equal(jira.commentTexts('OPS-1')[0], 'Hi Jordan, we are fixing the VPN now.');

  assert.equal(jira.comments.get('OPS-2')[0].isServiceRequest, false);
  assert.equal(jira.commentTexts('OPS-2')[0], 'Hi there, we are fixing the VPN now.');

  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(jira.issues.get('OPS-2').fields.status.statusCategory.key, 'done');
});

test('double send with the same attempt never sends twice', async () => {
  const jira = fakeJira({
    issues: [
      { key: 'OPS-1', summary: 'VPN down', created: nowIso(10) },
      { key: 'OPS-2', summary: 'VPN down', created: nowIso(15) },
    ],
  });
  useJira(jira);

  const payload = {
    keys: ['OPS-1', 'OPS-2'],
    text: 'We are looking into this.',
    close: false,
    pileTitle: 'VPN down',
    attempt: 'attempt-double-0001',
  };

  const first = await resolve('send', payload);
  const second = await resolve('send', payload);

  assert.deepEqual(first.sent.done, ['OPS-1', 'OPS-2']);
  assert.deepEqual(second.sent.done, ['OPS-1', 'OPS-2']);
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.comments.get('OPS-2').length, 1);
});

test('cut off half way then retried continues without duplicating landed comments', async () => {
  const jira = fakeJira({
    issues: [
      { key: 'OPS-1', summary: 'VPN down', reporter: { accountId: 'u1', displayName: 'Jordan Lee' }, created: nowIso(10) },
      { key: 'OPS-2', summary: 'VPN down', reporter: { accountId: 'u2', displayName: 'Sam Patel' }, created: nowIso(12) },
      { key: 'OPS-3', summary: 'VPN down', reporter: { accountId: 'u3', displayName: 'Taylor Kim' }, created: nowIso(14) },
    ],
  });
  useJira(jira);

  // Pretend OPS-1 finished, OPS-2 was cut off right after Jira accepted the comment, and OPS-3 never started.
  const startedAt = nowIso(1);
  jira.comments.set('OPS-1', [
    { id: 'c1', body: 'Hi Jordan, fixed soon.', author: { accountId: 'acc-agent-1' }, created: startedAt },
  ]);
  jira.comments.set('OPS-2', [
    { id: 'c2', body: 'Hi Sam, fixed soon.', author: { accountId: 'acc-agent-1' }, created: startedAt },
  ]);
  store.set('attempt:OPS:attempt-cutoff-0001', {
    id: 'attempt-cutoff-0001',
    projectKey: 'OPS',
    pileTitle: 'VPN down',
    text: 'Hi {first}, fixed soon.',
    close: false,
    byAccountId: 'acc-agent-1',
    byName: 'Alex Rivera',
    at: startedAt,
    keys: ['OPS-1', 'OPS-2', 'OPS-3'],
    completed: false,
    undone: false,
    items: {
      'OPS-1': { status: 'done', commentId: 'c1', first: 'Jordan', startedAt },
      'OPS-2': { status: 'sending', commentId: null, first: 'Sam', startedAt },
      'OPS-3': { status: 'pending', commentId: null, first: null, startedAt: null },
    },
  });

  const res = await resolve('send', {
    keys: ['OPS-1', 'OPS-2', 'OPS-3'],
    text: 'Hi {first}, fixed soon.',
    close: false,
    pileTitle: 'VPN down',
    attempt: 'attempt-cutoff-0001',
  });

  assert.deepEqual(res.sent.done, ['OPS-1', 'OPS-2', 'OPS-3']);
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.comments.get('OPS-2').length, 1, 'Must reconcile OPS-2 before sending again');
  assert.equal(jira.comments.get('OPS-3').length, 1);
});

test('time budget returns more:true and resumes remaining keys on retry', async () => {
  const issues = Array.from({ length: 7 }, (_, i) => ({
    key: `OPS-${i + 1}`,
    summary: 'VPN down',
    created: nowIso(i + 1),
  }));
  const jira = fakeJira({ issues });
  useJira(jira);

  let ticks = 0;
  const fakeNow = () => {
    ticks += 1;
    // Allow first batch of 5, exceed 18s budget before second batch check.
    return ticks <= 12 ? 1000 : 25000;
  };

  const first = await sendReply({
    projectKey: 'OPS',
    keys: issues.map((i) => i.key),
    text: 'Working on it.',
    close: false,
    pileTitle: 'VPN down',
    attempt: 'attempt-budget-0001',
    _budgetMs: 18000,
    _now: fakeNow,
  });

  assert.equal(first.more, true);
  assert.equal(first.sent.done.length, 5);

  const second = await sendReply({
    projectKey: 'OPS',
    keys: issues.map((i) => i.key),
    text: 'Working on it.',
    close: false,
    pileTitle: 'VPN down',
    attempt: 'attempt-budget-0001',
    _budgetMs: 18000,
    _now: () => 1000,
  });

  assert.equal(second.more, undefined);
  assert.equal(second.sent.done.length, 7);
});

test('one ticket refuses to close: reported in failed and its comment stays', async () => {
  const jira = fakeJira({
    closeRefusals: ['OPS-2'],
    issues: [
      { key: 'OPS-1', summary: 'VPN down', created: nowIso(10) },
      { key: 'OPS-2', summary: 'VPN down', created: nowIso(15) },
    ],
  });
  useJira(jira);

  const res = await resolve('send', {
    keys: ['OPS-1', 'OPS-2'],
    text: 'Fixed now.',
    close: true,
    pileTitle: 'VPN down',
    attempt: 'attempt-closefail-01',
  });

  assert.deepEqual(res.sent.done, ['OPS-1']);
  assert.equal(res.sent.failed.length, 1);
  assert.equal(res.sent.failed[0].key, 'OPS-2');
  assert.ok(!res.sent.failed[0].why.includes('INTERNAL_WORKFLOW_BLOCKED'));
  assert.equal(jira.comments.get('OPS-2').length, 1, 'Comment must stay when close fails');
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(jira.issues.get('OPS-2').fields.status.statusCategory.key, 'new');
});

test('undo deletes comments, reopens closed tickets, returns emailNote, and refuses non-owner non-admin', async () => {
  const jira = fakeJira({
    user: { accountId: 'acc-alice', displayName: 'Alice Agent' },
    admin: false,
    issues: [
      { key: 'OPS-1', summary: 'VPN down', created: nowIso(10) },
      { key: 'OPS-2', summary: 'VPN down', created: nowIso(12) },
    ],
  });
  useJira(jira);

  const sent = await resolve('send', {
    keys: ['OPS-1', 'OPS-2'],
    text: 'All fixed.',
    close: true,
    pileTitle: 'VPN down',
    attempt: 'attempt-undo-0001',
  });
  assert.equal(sent.sent.done.length, 2);

  // Switch caller to a different non-admin user: undo must be refused.
  jira.user = { accountId: 'acc-bob', displayName: 'Bob Other' };
  jira.admin = false;
  const refused = await resolve('undo', { id: 'attempt-undo-0001' });
  assert.ok(refused.error);
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // Project admin can undo.
  jira.admin = true;
  const undone = await resolve('undo', { id: 'attempt-undo-0001' });
  assert.equal(undone.emailNote, true);
  assert.deepEqual(undone.done, ['OPS-1', 'OPS-2']);
  assert.deepEqual(undone.failed, []);
  assert.equal(jira.comments.get('OPS-1').length, 0);
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'new');
});

test('validation rejects bad keys, >100 keys, empty text, and >3000 chars', async () => {
  useJira(fakeJira());
  assert.ok((await resolve('send', { keys: ['not-a-key'], text: 'hi', attempt: 'attempt-val-0001' })).error);
  const tooMany = Array.from({ length: 101 }, (_, i) => `OPS-${i + 1}`);
  assert.ok((await resolve('send', { keys: tooMany, text: 'hi', attempt: 'attempt-val-0002' })).error);
  assert.ok((await resolve('send', { keys: ['OPS-1'], text: '   ', attempt: 'attempt-val-0003' })).error);
  assert.ok((await resolve('send', { keys: ['OPS-1'], text: 'a'.repeat(3001), attempt: 'attempt-val-0004' })).error);
});

test('keepApart and putTogether persist across load calls', async () => {
  const jira = fakeJira({
    issues: [
      { key: 'OPS-1', summary: 'VPN down', created: nowIso(10) },
      { key: 'OPS-2', summary: 'VPN down', created: nowIso(11) },
      { key: 'OPS-3', summary: 'VPN down', created: nowIso(12) },
      { key: 'OPS-4', summary: 'VPN down', created: nowIso(13) },
      { key: 'OPS-9', summary: 'Door badge broken', created: nowIso(14) },
    ],
  });
  useJira(jira);

  await resolve('keepApart', { keys: ['OPS-1', 'OPS-2'] });
  await resolve('putTogether', { keys: ['OPS-1', 'OPS-9'] });
  const loaded = await resolve('load');
  const pileWith9 = loaded.piles.find((p) => p.keys.includes('OPS-9'));
  assert.ok(pileWith9 && pileWith9.keys.includes('OPS-1'));
  assert.ok(!pileWith9.keys.includes('OPS-2'));
});

test('findSameProblem rovo action is read-only and filters by requestKey', async () => {
  const jira = fakeJira({
    issues: [
      { key: 'OPS-1', summary: 'VPN down', created: nowIso(10) },
      { key: 'OPS-2', summary: 'VPN down', created: nowIso(11) },
      { key: 'OPS-3', summary: 'VPN down', created: nowIso(12) },
      { key: 'OPS-9', summary: 'New laptop please', created: nowIso(13) },
    ],
  });
  const calls = useJira(jira);

  const res = await app.findSameProblem({ projectKey: 'OPS', requestKey: 'OPS-1' });
  assert.equal(res.piles.length, 1);
  assert.ok(res.piles[0].keys.includes('OPS-1'));
  assert.ok(!res.piles[0].keys.includes('OPS-9'));
  assert.equal(
    calls.filter((c) => c.method !== 'GET' && c.path !== '/rest/api/3/search/jql').length,
    0,
    'Rovo action must be read-only',
  );
});

test('NeedsAuthenticationError propagates and raw API errors are sanitized', async () => {
  const consentErr = new Error('auth needed');
  consentErr.name = 'NEEDS_AUTHENTICATION_ERR';
  useJira(
    fakeJira({
      onRequest: () => {
        throw consentErr;
      },
    }),
  );
  await assert.rejects(() => resolve('load'), (err) => err.name === 'NEEDS_AUTHENTICATION_ERR');

  useJira(
    fakeJira({
      onRequest: (call) => {
        if (call.path.startsWith('/rest/api/3/project/')) {
          return reply(500, { errorMessages: ['SECRET_STACK_TRACE_XYZ'] });
        }
        return null;
      },
    }),
  );
  const res = await resolve('load');
  assert.ok(res.error);
  assert.ok(!res.error.includes('SECRET_STACK_TRACE_XYZ'));
});

const three = () =>
  [1, 2, 3].map((n) => ({
    key: `OPS-${n}`, summary: 'VPN down', reporter: { accountId: `u${n}`, displayName: `Pat ${n}` }, created: nowIso(10 + n),
  }));
const job = (extra = {}) => ({
  keys: ['OPS-1', 'OPS-2', 'OPS-3'], text: "Hi {first}, it's fixed.", close: false, pileTitle: 'VPN down',
  attempt: 'attempt-double-0001', ...extra,
});
const counts = (jira) => ['OPS-1', 'OPS-2', 'OPS-3'].map((k) => (jira.comments.get(k) ?? []).length);

test('two calls of the same send at the same second answer each ticket once', async () => {
  const jira = fakeJira({ issues: three() });
  useJira(jira);
  const both = await Promise.all([resolve('send', job()), resolve('send', job())]);
  assert.deepEqual(counts(jira), [1, 1, 1]);
  assert.equal(both.filter((r) => r.more).length, 1, 'the second one is told to look again');
});

test('two people answering the same pile with the same words answer each ticket once', async () => {
  const jira = fakeJira({ issues: three() });
  useJira(jira);
  await Promise.all([resolve('send', job()), resolve('send', job({ attempt: 'attempt-double-0002' }))]);
  assert.deepEqual(counts(jira), [1, 1, 1]);
  const data = await resolve('load');
  assert.equal(data.sent.length, 2, 'both sends stay in the list');
});

test("someone else's reply that never landed closes nothing", async () => {
  // The first sender claims the ticket, then Jira turns the comment down.
  const jira = fakeJira({
    issues: three(),
    onRequest: async (call) => {
      if (call.method !== 'POST' || !/\/comment$/.test(call.path)) return null;
      await new Promise((done) => setTimeout(done, 30));
      return { ok: false, status: 403, json: async () => ({ message: 'no' }), text: async () => '' };
    },
  });
  useJira(jira);
  const [, second] = await Promise.all([
    resolve('send', job({ close: true })),
    resolve('send', job({ close: true, attempt: 'attempt-double-0002' })),
  ]);
  assert.deepEqual(counts(jira), [0, 0, 0]);
  assert.equal(second.sent.failed.length, 3);
  assert.ok([...jira.issues.values()].every((i) => i.fields.status.statusCategory.key !== 'done'));
});

test('a reply that is on the ticket lets the second sender close it', async () => {
  const jira = fakeJira({ issues: three() });
  useJira(jira);
  await resolve('send', job());
  const second = await resolve('send', job({ close: true, attempt: 'attempt-double-0002' }));
  assert.deepEqual(counts(jira), [1, 1, 1]);
  assert.deepEqual(second.sent.failed, []);
  assert.ok([...jira.issues.values()].every((i) => i.fields.status.statusCategory.key === 'done'));
});

test('nothing more goes out after "take it back", even if the first tab carries on', async () => {
  const jira = fakeJira({ issues: three() });
  useJira(jira);
  store.set('attempt:OPS:attempt-double-0001', {
    id: 'attempt-double-0001', projectKey: 'OPS', pileTitle: 'VPN down', text: "Hi {first}, it's fixed.", close: false,
    byAccountId: 'acc-agent-1', at: nowIso(1), keys: ['OPS-1', 'OPS-2'], completed: false, undone: false,
    items: { 'OPS-1': { status: 'pending', commentId: null }, 'OPS-2': { status: 'pending', commentId: null } },
  });
  const back = await resolve('undo', { id: 'attempt-double-0001' });
  assert.equal(back.error, undefined);
  const again = await resolve('send', job({ keys: ['OPS-1', 'OPS-2'] }));
  assert.equal((jira.comments.get('OPS-1') ?? []).length, 0);
  assert.equal(again.more, undefined);
  assert.match(again.sent.failed[0].why, /before it went out/);
});

test('taking back a cut-off send removes the comment it had not recorded', async () => {
  const jira = fakeJira({ issues: three() });
  useJira(jira);
  await resolve('send', job({ keys: ['OPS-1'] }));
  const record = store.get('attempt:OPS:attempt-double-0001');
  record.completed = false;
  Object.assign(record.items['OPS-1'], { status: 'sending', commentId: null });
  const back = await resolve('undo', { id: 'attempt-double-0001' });
  assert.deepEqual(back.done, ['OPS-1']);
  assert.equal(jira.comments.get('OPS-1').length, 0);
});

test("taking back waits for a send that's still running", async () => {
  useJira(fakeJira({ issues: three() }));
  await resolve('send', job());
  store.set('busy:send:attempt-double-0001', { until: Date.now() + 30000 });
  const res = await resolve('undo', { id: 'attempt-double-0001' });
  assert.match(res.error, /still sending/);
});

test("tickets that can't be taken back don't hold up the ones behind them", async () => {
  const jira = fakeJira({
    issues: three(),
    onRequest: (call) => (call.method === 'DELETE' && /OPS-1\//.test(call.path)
      ? { ok: false, status: 403, json: async () => ({}), text: async () => '' } : null),
  });
  useJira(jira);
  await resolve('send', job());
  const first = await resolve('undo', { id: 'attempt-double-0001', skip: ['OPS-2', 'OPS-3'] });
  assert.deepEqual([first.done, first.failed.map((f) => f.key)], [[], ['OPS-1']]);
  const rest = await resolve('undo', { id: 'attempt-double-0001', skip: ['OPS-1'] });
  assert.deepEqual(rest.done.sort(), ['OPS-2', 'OPS-3']);
  assert.deepEqual(rest.failed, []);
});

test('Jira breaking after it took the comment is not a second comment', async () => {
  let jira;
  jira = fakeJira({
    issues: three(),
    onRequest: (call) => {
      const key = call.method === 'POST' && /request\/(OPS-1)\/comment$/.exec(call.path)?.[1];
      if (!key) return null;
      jira.comments.set(key, [{ id: '900', body: call.body.body, author: { accountId: 'acc-agent-1' }, created: new Date().toISOString() }]);
      return { ok: false, status: 504, json: async () => ({}), text: async () => '' };
    },
  });
  useJira(jira);
  const res = await resolve('send', job({ keys: ['OPS-1'] }));
  assert.deepEqual(res.sent.done, ['OPS-1']);
  assert.equal(jira.comments.get('OPS-1').length, 1);
});

test('a busy list never costs anyone their history', async () => {
  useJira(fakeJira({ issues: three() }));
  store.set('sent:OPS', [{ id: 'other', pileTitle: 'Email down', done: [], told: [], at: nowIso(5) }]);
  store.set('busy:list:OPS', { until: Date.now() + 60000 });
  const res = await resolve('send', job({ keys: ['OPS-1'] }));
  assert.equal(res.more, true, 'the tab comes back to finish the list');
  assert.deepEqual(store.get('sent:OPS').map((s) => s.id), ['other']);
  store.delete('busy:list:OPS');
  const again = await resolve('send', job({ keys: ['OPS-1'] }));
  assert.equal(again.more, undefined);
  assert.deepEqual(store.get('sent:OPS').map((s) => s.id), ['attempt-double-0001', 'other']);
});

test("a cut-off send that can't be checked is reported, never sent again", async () => {
  const jira = fakeJira({
    issues: three(),
    onRequest: (call) => (call.method === 'GET' && /\/comment\?/.test(call.path)
      ? { ok: false, status: 503, json: async () => ({}), text: async () => '' } : null),
  });
  useJira(jira);
  const startedAt = nowIso(1);
  store.set('attempt:OPS:attempt-double-0001', {
    id: 'attempt-double-0001', projectKey: 'OPS', pileTitle: 'VPN down', text: "Hi {first}, it's fixed.", close: false,
    byAccountId: 'acc-agent-1', byName: 'Alex Rivera', at: startedAt, keys: ['OPS-1'], completed: false, undone: false,
    items: { 'OPS-1': { status: 'sending', commentId: null, first: 'Pat', startedAt } },
  });
  const res = await resolve('send', job({ keys: ['OPS-1'] }));
  assert.equal((jira.comments.get('OPS-1') ?? []).length, 0);
  assert.equal(res.sent.failed.length, 1);
});

test('cut off right after closing: the retry sees it is closed and can still take it back', async () => {
  const jira = fakeJira({ issues: three() });
  useJira(jira);
  await resolve('send', job({ close: true }));
  const record = store.get('attempt:OPS:attempt-double-0001');
  Object.assign(record, { completed: false });
  Object.assign(record.items['OPS-2'], { status: 'sending', closed: false });
  const again = await resolve('send', job({ close: true }));
  assert.deepEqual(again.sent.failed, []);
  const back = await resolve('undo', { id: 'attempt-double-0001' });
  assert.deepEqual(back.done, ['OPS-1', 'OPS-2', 'OPS-3']);
  assert.equal(jira.issues.get('OPS-2').fields.status.name, 'Open');
});

test('closing never picks Cancel, and says so when that is the only way out', async () => {
  const cancel = { id: '41', name: 'Cancel', to: { name: 'Cancelled', statusCategory: { key: 'done' } } };
  const close = { id: '51', name: 'Close', to: { name: 'Closed', statusCategory: { key: 'done' } } };
  const issues = three();
  issues[0].transitions = [cancel, close];
  issues[1].transitions = [cancel];
  const jira = fakeJira({ issues });
  useJira(jira);
  const res = await resolve('send', job({ keys: ['OPS-1', 'OPS-2'], close: true }));
  assert.equal(jira.issues.get('OPS-1').fields.status.name, 'Closed');
  assert.equal(jira.issues.get('OPS-2').fields.status.name, 'Open');
  assert.deepEqual(res.sent.failed.map((f) => f.key), ['OPS-2']);
});

test("someone who got the words counts as answered even when their ticket wouldn't close", async () => {
  const jira = fakeJira({ issues: three(), closeRefusals: ['OPS-2'] });
  useJira(jira);
  await resolve('send', job({ close: true }));
  const data = await resolve('load');
  assert.ok(data.piles.every((p) => !p.keys.includes('OPS-2') || p.sentTo.includes('OPS-2')));
});

test('an undo that could not reopen a ticket can be tried again', async () => {
  let block = true;
  const jira = fakeJira({
    issues: three().map((i) => ({ ...i })),
    onRequest: (call) => (block && call.method === 'POST' && /OPS-1\/transitions/.test(call.path) && call.body.transition.id === '31'
      ? { ok: false, status: 409, json: async () => ({}), text: async () => '' } : null),
  });
  useJira(jira);
  await resolve('send', job({ close: true }));
  const first = await resolve('undo', { id: 'attempt-double-0001' });
  assert.deepEqual(first.failed.map((f) => f.key), ['OPS-1']);
  block = false;
  const second = await resolve('undo', { id: 'attempt-double-0001' });
  assert.deepEqual(second.done, ['OPS-1']);
  assert.equal(jira.issues.get('OPS-1').fields.status.name, 'Open');
});

test('a hundred tickets finish over several calls, once each, and stay under the storage limit', async () => {
  const issues = Array.from({ length: 100 }, (_, i) => ({
    key: `OPS-${i + 1}`, summary: 'VPN down', reporter: { accountId: `u${i}`, displayName: `Pat ${i}` }, created: nowIso(i),
  }));
  const jira = fakeJira({ issues });
  useJira(jira);
  const long = { keys: issues.map((i) => i.key), text: 'x'.repeat(3000), attempt: 'attempt-hundred-0001' };
  const res = await resolve('send', job(long));
  assert.equal(res.sent.done.length, 100);
  assert.ok([...jira.comments.values()].every((list) => list.length === 1));
  for (const [key, value] of store) assert.ok(JSON.stringify(value).length < 240000, key);
});

test('tickets from another project are refused', async () => {
  useJira(fakeJira({ issues: three() }));
  const res = await resolve('send', job({ keys: ['HR-1'] }));
  assert.match(res.error, /aren't in this project/);
});

test('taking it back opens tickets again even with no step straight back to Open', async () => {
  const issues = three();
  issues[0].transitions = [
    { id: '21', name: 'Resolve', to: { name: 'Completed', statusCategory: { key: 'done' } } },
    { id: '91', name: 'Close', to: { name: 'Closed', statusCategory: { key: 'done' } } },
    { id: '61', name: 'Back to work in progress', to: { name: 'Work in progress', statusCategory: { key: 'indeterminate' } } },
  ];
  const jira = fakeJira({ issues });
  useJira(jira);
  await resolve('send', job({ keys: ['OPS-1'], close: true }));
  const back = await resolve('undo', { id: 'attempt-double-0001' });
  assert.deepEqual([back.done, back.failed], [['OPS-1'], []]);
  assert.equal(jira.issues.get('OPS-1').fields.status.name, 'Work in progress');
});

test("someone else's reply shows only beside a ticket this person can open", async () => {
  useJira(fakeJira({ issues: three() }));
  const base = { text: 'x', at: nowIso(5), told: [], undoable: true };
  store.set('sent:OPS', [
    { ...base, id: 'theirs-hidden', byAccountId: 'acc-2', pileTitle: 'Payroll', done: ['OPS-90'] },
    { ...base, id: 'theirs-open', byAccountId: 'acc-2', pileTitle: 'VPN', done: ['OPS-1'] },
    { ...base, id: 'mine', byAccountId: 'acc-agent-1', pileTitle: 'Old', done: ['OPS-91'] },
  ]);
  const data = await resolve('load');
  assert.deepEqual(data.sent.map((s) => s.id), ['theirs-open', 'mine']);
});

test('piles are only sorted with tickets from this project', async () => {
  useJira(fakeJira({ issues: three() }));
  const res = await resolve('putTogether', { keys: ['OPS-1', 'HR-1'] });
  assert.match(res.error, /aren't in this project/);
});

test('nobody’s name is saved with a reply', async () => {
  useJira(fakeJira({ issues: three() }));
  await resolve('send', job({ close: true }));
  const saved = JSON.stringify([...store.values()]);
  assert.match(saved, /acc-agent-1/);
  assert.doesNotMatch(saved, /Alex|Rivera|"first"|byName/);
  for (const issue of three()) {
    const who = issue.fields?.reporter?.displayName;
    if (who) assert.ok(!saved.includes(who.split(' ')[0]), who);
  }
});
