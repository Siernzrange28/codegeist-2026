'use strict';

// Concurrency, atomic per-bin CAS write ordering, ownership proof (moved/renamed/hidden/unrelated),
// pending-sync partial failure recovery without duplicate comments, reload persistence on 400/500,
// storage failure transparency, and verified resolution lifecycle tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { NeedsAuthenticationError } = require('@forge/api');
const { kvs } = require('@forge/kvs');

const { fakeJira, getEntityMap, reply, resolve, store, useJira } = require('./helpers/forge');
const { IDLE_OWNER, RUN_OVER_MS, UNCERTAIN_SETTLE_MS, newAttemptToken } = require('../src/lib/reservations');

const issuePosts = (calls) => calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST');
const commentPosts = (calls) =>
  calls.filter((c) => /^\/rest\/api\/3\/issue\/[\w-]+\/comment$/.test(c.path) && c.method === 'POST');
const transitionPosts = (calls) =>
  calls.filter((c) => /^\/rest\/api\/3\/issue\/[\w-]+\/transitions$/.test(c.path) && c.method === 'POST');

const flag3 = (opts = {}) =>
  resolve('flagBinEmpty', { binId: 'B-14-B1', lang: 'es', targetN16: 320, expectedCycle: 0, ...opts });
const flag3En = (opts = {}) =>
  resolve('flagBinEmpty', { binId: '3', lang: 'en', targetN16: 320, expectedCycle: 0, ...opts });
const hydrate = () => resolve('getShelfState', {});
const resolve3 = (outcome, opts = {}) =>
  resolve('resolveBinCount', { binId: 'B-14-B1', outcome, lang: 'en', expectedCycle: 0, ...opts });

const brokenCreate = (createFn, opts = {}) => {
  const jira = fakeJira(opts);
  return (call) => (call.path === '/rest/api/3/issue' && call.method === 'POST' ? createFn(call) : jira(call));
};

const later = (t, minutes) => {
  const then = Date.now() + minutes * 60 * 1000;
  t.mock.method(Date, 'now', () => then);
  return then;
};

const laterMs = (t, ms) => {
  const then = Date.now() + ms;
  t.mock.method(Date, 'now', () => then);
  return then;
};

test('simultaneous Spanish and English associates create exactly one Jira count request', async () => {
  const calls = useJira(fakeJira({ searchLag: true }));
  const results = await Promise.all([flag3(), flag3En(), flag3()]);
  assert.equal(issuePosts(calls).length, 1);
  const created = results.filter((r) => r.outcome === 'created');
  assert.equal(created.length, 1);
  assert.equal(created[0].issueKey, 'OPS-1');

  const shelf = await hydrate();
  const bin3 = shelf.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(bin3.observedStatus, 'empty_unverified');
  assert.equal(bin3.recordedStock, 1);
  assert.equal(bin3.jira.issueKey, 'OPS-1');
});

test('a quick cross-shift retry returns the stored Jira key even while Jira search lags', async () => {
  const calls = useJira(fakeJira({ searchLag: true }));
  const first = await flag3();
  assert.equal(first.outcome, 'created');
  assert.equal(first.issueKey, 'OPS-1');

  const second = await flag3En();
  assert.equal(second.outcome, 'already_open');
  assert.equal(second.issueKey, 'OPS-1');
  assert.equal(issuePosts(calls).length, 1);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').data.filing.issueKey, 'OPS-1');
});

test('a stored key is returned only to a user who can view the issue and never leaks on error or audit', async () => {
  const jira = fakeJira({ searchLag: true });
  useJira(jira);
  await flag3();

  const auditData = store.get('shelf:10001:audit');
  assert.ok(!JSON.stringify(auditData).includes('OPS-1'));

  for (const status of [403, 404]) {
    const calls = useJira(fakeJira({ searchLag: true, issueStatus: status }), { keepStorage: true });
    const res = await flag3En();
    assert.equal(res.outcome, 'already_open');
    assert.equal(res.issueKey, null);
    assert.equal(res.issueVisible, false);
    assert.ok(!JSON.stringify(res).includes('OPS-1'), `status ${status} must not leak key`);
    assert.equal(issuePosts(calls).length, 0);

    const shelf = await hydrate();
    assert.equal(shelf.jiraSyncOk, false, `status ${status} hidden issue must not claim jiraSyncOk`);
    const bin3 = shelf.bins.find((b) => b.binId === 'B-14-B1');
    assert.equal(bin3.observedStatus, 'empty_unverified');
    assert.equal(bin3.jira.syncState, 'filed_hidden');
    assert.equal(bin3.jira.issueKey, null);
    assert.ok(!JSON.stringify(shelf).includes('OPS-1'));
  }

  for (const status of [429, 500, 503]) {
    const calls = useJira(fakeJira({ searchLag: true, issueStatus: status }), { keepStorage: true });
    const res = await flag3En();
    assert.equal(res.outcome, 'already_open');
    assert.equal(res.issueKey, null);
    assert.match(res.warning, new RegExp(`HTTP ${status}`));
    assert.ok(!JSON.stringify(res).includes('OPS-1'), `status ${status} must not echo key`);
    assert.ok(!JSON.stringify(res).includes('INTERNAL_LOOKUP_SECRET'));
    assert.equal(issuePosts(calls).length, 0);
  }
});

test('moved, relabeled, or renamed Jira issues fail ownership check, are never modified, and never trigger external adoption', async () => {
  const jira = fakeJira({
    existing: [
      { id: '88888', key: 'OPS-88', labels: ['empty-shelf', 'es-bin-b-14-b1'], statusName: 'To Do' },
    ],
  });
  useJira(jira);
  const created = await flag3();
  assert.equal(created.issueKey, 'OPS-1');

  // Case A: Move OPS-1 to another project (MOVED-9, project.id = 20002)
  const ops1 = jira.issues.get('OPS-1');
  const origProject = structuredClone(ops1.fields.project);
  ops1.key = 'MOVED-9';
  ops1.fields.project = { id: '20002', key: 'MOVED' };

  const shelfMoved = await hydrate();
  assert.equal(shelfMoved.jiraSyncOk, false);
  const binMoved = shelfMoved.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(binMoved.jira.syncState, 'ownership_mismatch');
  assert.equal(binMoved.jira.issueKey, null);

  const callsMoved = useJira(jira, { keepStorage: true });
  const resMoved = await resolve3('confirmed_zero');
  assert.equal(resMoved.outcome, 'pending_sync');
  assert.equal(resMoved.jiraSynced, false);
  assert.equal(commentPosts(callsMoved).length, 0);
  assert.equal(transitionPosts(callsMoved).length, 0);
  assert.equal(jira.comments.get('OPS-88') ?? null, null, 'external matching ticket untouched');

  // Case B: Restore project, strip app label from OPS-1 -> still fails ownership check
  ops1.key = 'OPS-1';
  ops1.fields.project = origProject;
  ops1.fields.labels = ops1.fields.labels.filter((l) => l !== 'empty-shelf');

  const callsStripped = useJira(jira, { keepStorage: true });
  const resStripped = await resolve3('restocked');
  assert.equal(resStripped.outcome, 'pending_sync');
  assert.equal(resStripped.jiraSynced, false);
  assert.equal(commentPosts(callsStripped).length, 0);
  assert.equal(transitionPosts(callsStripped).length, 0);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 0);
  assert.equal(jira.comments.get('OPS-88') ?? null, null);
});

test('two concurrent confirmed_zero calls post exactly one comment and one transition', async () => {
  const jira = fakeJira();
  useJira(jira);
  await flag3();

  // Pause comment POST to force genuine overlap between two concurrent confirmations.
  const commentGate = Promise.withResolvers();
  const commentStarted = Promise.withResolvers();
  let commentCount = 0;

  const calls = useJira(
    (call) => {
      if (/^\/rest\/api\/3\/issue\/[\w-]+\/comment$/.test(call.path) && call.method === 'POST') {
        commentCount += 1;
        if (commentCount === 1) {
          commentStarted.resolve();
          return commentGate.promise.then(() => jira(call));
        }
      }
      return jira(call);
    },
    { keepStorage: true },
  );

  const first = resolve3('confirmed_zero');
  await commentStarted.promise;
  const second = await resolve3('confirmed_zero');
  commentGate.resolve();
  const firstResult = await first;

  assert.equal(firstResult.outcome, 'confirmed_zero');
  assert.equal(firstResult.jiraSynced, true);
  assert.equal(second.outcome, 'in_progress');
  assert.equal(second.jiraSynced, false);
  assert.equal(commentPosts(calls).length, 1);
  assert.equal(transitionPosts(calls).length, 1);
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // Also test Promise.all simultaneous race on restock!
  const calls2 = useJira(jira, { keepStorage: true });
  const [r1, r2] = await Promise.all([resolve3('restocked'), resolve3('restocked')]);
  const winners = [r1, r2].filter((r) => r.outcome === 'restocked');
  assert.equal(winners.length, 1);
  assert.equal(commentPosts(calls2).length, 1);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 1);
});

test('flag/resolve collision: restock during in-flight create is blocked, and late flag cannot overwrite cycle 1 back to 0', async (t) => {
  const jira = fakeJira();
  const createStarted = Promise.withResolvers();
  const createFinish = Promise.withResolvers();

  useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST') {
      createStarted.resolve();
      return createFinish.promise.then(() => jira(call));
    }
    return jira(call);
  });

  // 1. Start in-flight create on cycle 0
  const inFlightFlag = flag3();
  await createStarted.promise;

  // 2. Concurrent restock during in-flight create MUST be blocked (even with ackUncertain: true!)
  const blockedRestock = await resolve3('restocked', { ackUncertain: true });
  assert.equal(blockedRestock.outcome, 'blocked_in_flight');
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 0);

  // 3. After RUN_OVER_MS elapses, ackUncertain alone STILL cannot resolve without a verified Jira ticket!
  later(t, 6);
  const blockedNoTicket = await resolve3('restocked', { ackUncertain: true });
  assert.equal(blockedNoTicket.outcome, 'blocked_uncertain');
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 0);

  // 4. Once another operator explicitly confirms retry to establish OPS-1 and restocks moving cycle to 1,
  //    when the late zombie cycle-0 create finishes, it CANNOT overwrite cycle 1 back to cycle 0!
  let postNum = 0;
  useJira(
    (call) => {
      if (call.path === '/rest/api/3/issue' && call.method === 'POST') {
        postNum += 1;
        return jira(call);
      }
      return jira(call);
    },
    { keepStorage: true },
  );
  const retryCreate = await flag3({ confirmedAttempt: 0 });
  assert.equal(retryCreate.outcome, 'created');
  assert.equal(postNum, 1);

  const verifiedRestock = await resolve3('restocked');
  assert.equal(verifiedRestock.outcome, 'restocked');
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 1);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').observedStatus, 'stocked');

  createFinish.resolve();
  const lateFlag = await inFlightFlag;
  assert.equal(lateFlag.outcome, 'stale_state');
  const recAfter = getEntityMap('bin-state').get('bin:10001:B-14-B1');
  assert.equal(recAfter.cycle, 1, 'late cycle-0 flag must never regress cycle 1 back to 0');
  assert.equal(recAfter.observedStatus, 'stocked', 'late cycle-0 flag must not clobber restocked cycle 1');
});

test('stale expectedCycle after next cycle is rejected cleanly without mutating state', async () => {
  const jira = fakeJira();
  useJira(jira);

  // Cycle 0: flag -> restock -> advances to cycle 1
  await flag3({ expectedCycle: 0 });
  const restocked = await resolve3('restocked', { expectedCycle: 0 });
  assert.equal(restocked.outcome, 'restocked');
  assert.equal(restocked.shelf.bins.find((b) => b.binId === 'B-14-B1').cycle, 1);

  const calls = useJira(jira, { keepStorage: true });
  const staleFlag = await flag3({ expectedCycle: 0 });
  assert.equal(staleFlag.outcome, 'stale_state');
  const staleResolve = await resolve3('confirmed_zero', { expectedCycle: 0 });
  assert.equal(staleResolve.outcome, 'stale_state');
  assert.equal(issuePosts(calls).length, 0);
  assert.equal(commentPosts(calls).length, 0);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 1);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').observedStatus, 'stocked');
});

test('failed 403 transition keeps resolution pending, retry does not duplicate comment, and never claims synced until proven', async () => {
  const jira = fakeJira({ transitionStatus: 403 });
  const calls = useJira(jira);

  await flag3();
  assert.equal(issuePosts(calls).length, 1);

  // 1. First confirm_zero: comment succeeds (201), transition fails (403) -> MUST stay pending!
  const firstTry = await resolve3('confirmed_zero');
  assert.equal(firstTry.outcome, 'pending_sync');
  assert.equal(firstTry.jiraCommented, true);
  assert.equal(firstTry.jiraTransitioned, false);
  assert.equal(firstTry.jiraSynced, false);
  assert.equal(jira.comments.get('OPS-1').length, 1);
  const binPending = firstTry.shelf.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(binPending.observedStatus, 'empty_unverified', 'must NOT falsely mark verified_out');
  assert.equal(binPending.recordedStock, 1, 'must NOT falsely write stock to 0');
  assert.equal(binPending.jira.syncState, 'pending_sync');
  assert.equal(firstTry.shelf.jiraSyncOk, false);

  // 2. Retry while 403 STILL fails: MUST NOT duplicate comment, MUST NOT claim success!
  const secondTry = await resolve3('confirmed_zero');
  assert.equal(secondTry.outcome, 'pending_sync');
  assert.equal(secondTry.jiraSynced, false);
  assert.equal(jira.comments.get('OPS-1').length, 1, 'retry must NOT post duplicate comment');
  assert.equal(secondTry.shelf.bins.find((b) => b.binId === 'B-14-B1').observedStatus, 'empty_unverified');

  // 3. Transition succeeds on 3rd try (or closed in Jira): still only 1 comment total, now completes!
  const workingJira = fakeJira();
  workingJira.issues.set('OPS-1', jira.issues.get('OPS-1'));
  workingJira.comments.set('OPS-1', jira.comments.get('OPS-1'));
  useJira(workingJira, { keepStorage: true });

  const thirdTry = await resolve3('confirmed_zero');
  assert.equal(thirdTry.outcome, 'confirmed_zero');
  assert.equal(thirdTry.jiraCommented, true);
  assert.equal(thirdTry.jiraTransitioned, true);
  assert.equal(thirdTry.jiraSynced, true);
  assert.equal(workingJira.comments.get('OPS-1').length, 1, 'still exactly 1 comment total');
  assert.equal(workingJira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(thirdTry.shelf.bins.find((b) => b.binId === 'B-14-B1').observedStatus, 'verified_out');
  assert.equal(thirdTry.shelf.bins.find((b) => b.binId === 'B-14-B1').recordedStock, 0);
});

test('hidden Jira issue on restock keeps bin pending, never advances cycle, never leaks key, and retries cleanly once visible', async () => {
  const jira = fakeJira();
  useJira(jira);
  await flag3();

  // Restricted user gets 403 on GET issue
  jira.issues.get('OPS-1').hiddenStatus = 403;
  const hiddenTry = await resolve3('restocked');
  assert.equal(hiddenTry.outcome, 'pending_sync');
  assert.equal(hiddenTry.jiraSynced, false);
  assert.equal(hiddenTry.issueKey, null);
  assert.equal(hiddenTry.issueVisible, false);
  assert.ok(!JSON.stringify(hiddenTry).includes('OPS-1'), 'hidden restock must not leak key');
  const recHidden = getEntityMap('bin-state').get('bin:10001:B-14-B1');
  assert.equal(recHidden.observedStatus, 'empty_unverified', 'must stay excluded locally');
  assert.equal(recHidden.cycle, 0, 'must NOT advance cycle on hidden restock');

  // Retry while still hidden still returns pending_sync (never falsely claims success!)
  const hiddenRetry = await resolve3('restocked');
  assert.equal(hiddenRetry.outcome, 'pending_sync');
  assert.equal(hiddenRetry.jiraSynced, false);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 0);

  // Authorized user with visibility retries restock -> succeeds, posts 1 comment, closes OPS-1, advances cycle to 1
  jira.issues.get('OPS-1').hiddenStatus = null;
  const visibleRestock = await resolve3('restocked');
  assert.equal(visibleRestock.outcome, 'restocked');
  assert.equal(visibleRestock.jiraSynced, true);
  assert.equal(visibleRestock.issueKey, 'OPS-1');
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 1);
});

test('empty observation persists across refresh after create 400 and search 500, and allows safe retry', async () => {
  // 1. Create 400 -> empty_unverified persisted BEFORE Jira call and survives reload!
  useJira(fakeJira({ createStatus: 400 }));
  const rejected = await flag3();
  assert.equal(rejected.outcome, 'failed');
  assert.match(rejected.error, /HTTP 400/);

  // Simulated reload (getShelfState) keeps bin excluded and marks syncState: 'failed'
  const reloaded = await hydrate();
  assert.equal(reloaded.jiraSyncOk, false);
  const binAfterReload = reloaded.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(binAfterReload.observedStatus, 'empty_unverified');
  assert.equal(binAfterReload.recordedStock, 1);
  assert.equal(binAfterReload.jira.syncState, 'failed');

  // Safe retry after reload creates OPS-1 cleanly
  useJira(fakeJira(), { keepStorage: true });
  const retried = await flag3();
  assert.equal(retried.outcome, 'created');
  assert.equal(retried.issueKey, 'OPS-1');

  // 2. Uncertain create followed by search 500 -> empty observation still survives reload!
  useJira(brokenCreate(() => reply(503, { error: 'INTERNAL_503' })));
  const unc = await flag3();
  assert.equal(unc.outcome, 'uncertain');
  useJira(fakeJira({ searchStatus: 500 }), { keepStorage: true });
  const retryDuring500 = await flag3({ confirmedAttempt: 0 });
  assert.equal(retryDuring500.outcome, 'uncertain');
  assert.ok(!JSON.stringify(retryDuring500).includes('INTERNAL_SEARCH_BODY_500'));

  const reloadAfter500 = await hydrate();
  const bin500 = reloadAfter500.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(bin500.observedStatus, 'empty_unverified');
  assert.equal(bin500.jira.syncState, 'uncertain');
});

test('uncertain create enforces settling period, reconciles ONLY own attemptToken via JQL + fresh GET, and gates retry behind explicit confirmation', async (t) => {
  let calls = useJira(
    brokenCreate(() => {
      throw new Error('socket hang up');
    }),
  );
  const lost = await flag3();
  assert.equal(lost.outcome, 'uncertain');
  assert.equal(lost.retryAllowed, false, 'server-side settling period blocks immediate override');
  assert.equal(lost.unresolvedAttempt, undefined);
  assert.ok(Date.parse(lost.retryAt) >= Date.now() + UNCERTAIN_SETTLE_MS - 1000);
  assert.equal(issuePosts(calls).length, 1);

  const attemptToken = getEntityMap('bin-state').get('bin:10001:B-14-B1').data.createAttempt.attemptToken;
  assert.match(attemptToken, /^[a-f0-9]{16}$/);

  // Unrelated ticket with both empty-shelf + bin label (WITHOUT attemptToken) is NOT adopted!
  calls = useJira(
    fakeJira({
      existing: [{ id: '77771', key: 'OPS-77', labels: ['empty-shelf', 'es-bin-b-14-b1'] }],
    }),
    { keepStorage: true },
  );
  const stillUncertain = await flag3En();
  assert.equal(stillUncertain.outcome, 'uncertain');
  assert.equal(issuePosts(calls).length, 0);

  // When OUR OWN ticket with attemptToken becomes indexed in search, it reconciles with 0 new POSTs!
  calls = useJira(
    fakeJira({
      existing: [
        { id: '77771', key: 'OPS-77', labels: ['empty-shelf', 'es-bin-b-14-b1'] },
        {
          id: '77772',
          key: 'OPS-7',
          labels: ['empty-shelf', 'es-bin-b-14-b1', `es-req-${attemptToken}`],
        },
      ],
    }),
    { keepStorage: true },
  );
  later(t, 10);
  const recovered = await flag3En();
  assert.equal(recovered.outcome, 'already_open');
  assert.equal(recovered.issueKey, 'OPS-7');
  assert.equal(issuePosts(calls).length, 0);
});

test('explicit human confirmation after settling period retries once and blocks premature or stale confirmations', async (t) => {
  let calls = useJira(brokenCreate(() => reply(502, { error: 'bad gateway' })));
  const first = await flag3();
  assert.equal(first.outcome, 'uncertain');
  assert.equal(first.retryAllowed, false);
  assert.equal(issuePosts(calls).length, 1);

  // Immediate confirmation before settling window elapses MUST be blocked (0 new POSTs)
  const premature = await flag3({ confirmedAttempt: 0 });
  assert.equal(premature.outcome, 'uncertain');
  assert.equal(premature.retryAllowed, false);
  assert.equal(issuePosts(calls).length, 1);

  // After settling period elapses, explicit confirmation retries attempt 0 -> attempt 1
  laterMs(t, UNCERTAIN_SETTLE_MS + 1000);
  const second = await flag3({ confirmedAttempt: 0 });
  assert.equal(second.outcome, 'uncertain');
  assert.equal(second.retryAllowed, false);
  assert.equal(second.activeAttempt, 1);
  assert.equal(issuePosts(calls).length, 2);

  // After settling period for attempt 1, stale confirmation of attempt 0 cannot override attempt 1
  laterMs(t, UNCERTAIN_SETTLE_MS + 1000);
  const stale = await flag3({ confirmedAttempt: 0 });
  assert.equal(stale.outcome, 'uncertain');
  assert.equal(stale.retryAllowed, true);
  assert.equal(stale.unresolvedAttempt, 1);
  assert.equal(issuePosts(calls).length, 2);

  // Confirming attempt 1 when Jira is healthy succeeds once even under parallel clicks
  calls = useJira(fakeJira({ searchLag: true }), { keepStorage: true });
  const results = await Promise.all([flag3({ confirmedAttempt: 1 }), flag3En({ confirmedAttempt: 1 })]);
  assert.equal(issuePosts(calls).length, 1);
  assert.equal(results.filter((r) => r.outcome === 'created').length, 1);

  // A still-running pending attempt cannot be overridden until RUN_OVER_MS passes
  useJira(fakeJira());
  const now = Date.now();
  getEntityMap('bin-state').set('bin:10001:B-14-B1', {
    version: 1,
    cycle: 0,
    observedStatus: 'empty_unverified',
    recordedStock: 1,
    pendingOwner: 'other-owner',
    data: {
      lastOpId: 'op-1',
      flaggedAt: new Date(now).toISOString(),
      flaggedLang: 'en',
      createAttempt: {
        attempt: 0,
        cycle: 0,
        state: 'pending',
        attemptToken: newAttemptToken(),
        owner: 'other-owner',
        at: now,
      },
      priorAttempts: [],
      filing: null,
      createError: null,
      resolution: null,
      lastResolution: null,
    },
  });
  const blocked = await flag3({ confirmedAttempt: 0 });
  assert.equal(blocked.outcome, 'uncertain');
  assert.equal(blocked.retryAllowed, false);
  assert.equal(blocked.unresolvedAttempt, undefined);
  assert.equal(Date.parse(blocked.retryAt), now + RUN_OVER_MS);

  later(t, 6);
  const ready = await flag3();
  assert.equal(ready.retryAllowed, true);
  assert.equal(ready.unresolvedAttempt, 0);
});

test('a recovered key survives a stale uncertain write from the first dropped create', async () => {
  const started = Promise.withResolvers();
  const firstReply = Promise.withResolvers();
  const jira = fakeJira();
  let createdInJira = null;
  let postCount = 0;

  const calls = useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST') {
      postCount += 1;
      if (postCount === 1) {
        const res = jira(call);
        createdInJira = jira.issues.get('OPS-1');
        started.resolve();
        return firstReply.promise.then(() => res);
      }
      return jira(call);
    }
    return jira(call);
  });

  const first = flag3();
  await started.promise;
  assert.ok(createdInJira);
  const recovered = await flag3En();
  assert.equal(recovered.outcome, 'already_open');
  assert.equal(recovered.issueKey, 'OPS-1');

  firstReply.reject(new Error('response dropped'));
  const lost = await first;
  assert.equal(lost.outcome, 'already_open');
  assert.equal(lost.issueKey, 'OPS-1');

  const retry = await flag3({ confirmedAttempt: 0 });
  assert.equal(retry.outcome, 'already_open');
  assert.equal(retry.issueKey, 'OPS-1');
  assert.equal(issuePosts(calls).length, 1);
});

test('NeedsAuthenticationError on create reverts tentative flag and leaves clean state with non-empty IDLE_OWNER', async () => {
  useJira(
    brokenCreate(() => {
      throw new NeedsAuthenticationError('Authentication Required');
    }),
  );
  await assert.rejects(flag3, NeedsAuthenticationError);
  const rec = getEntityMap('bin-state').get('bin:10001:B-14-B1');
  assert.equal(rec.observedStatus, 'stocked');
  assert.equal(rec.pendingOwner, IDLE_OWNER);
  assert.equal(rec.data.createAttempt, null);
});

test('storage errors are handled safely and transparently without leaking raw errors or duplicating writes', async (t) => {
  // 1. KVS outage before Jira create -> returns sanitized StorageError, 0 Jira POSTs
  const calls1 = useJira(fakeJira());
  const origSetEntity = kvs.storageApi.setEntity;
  t.mock.method(kvs.storageApi, 'setEntity', async () => {
    throw new Error('KVS_INTERNAL_SECRET_OUTAGE_503');
  });
  const failedStorage = await flag3();
  assert.match(failedStorage.error, /Forge storage/);
  assert.ok(!JSON.stringify(failedStorage).includes('KVS_INTERNAL_SECRET_OUTAGE_503'));
  assert.equal(issuePosts(calls1).length, 0);
  t.mock.restoreAll();

  // 2. KVS reply lost AFTER setEntity committed -> recognized via lastOpId, succeeds cleanly!
  const calls2 = useJira(fakeJira());
  t.mock.method(kvs.storageApi, 'setEntity', async (args) => {
    await origSetEntity(args);
    throw new Error('kvs reply lost');
  });
  const recoveredReply = await flag3();
  assert.equal(recoveredReply.outcome, 'created');
  assert.equal(recoveredReply.issueKey, 'OPS-1');
  assert.equal(issuePosts(calls2).length, 1);
  t.mock.restoreAll();

  // 3. KVS outage on final resolveBinCount commit -> returns pending_sync with jiraSynced: false
  const jira3 = fakeJira();
  useJira(jira3);
  await flag3();
  const origTransact = kvs.storageApi.transact;
  let transactCount = 0;
  t.mock.method(kvs.storageApi, 'transact', async (req) => {
    transactCount += 1;
    // 1st transact = claim lock, 2nd = checkpoint commentPosted, 3rd = final commit -> fail 3rd!
    if (transactCount === 3) {
      throw new Error('KVS_FINAL_COMMIT_CRASH');
    }
    return origTransact(req);
  });
  const failedCommit = await resolve3('confirmed_zero');
  assert.equal(failedCommit.outcome, 'pending_sync');
  assert.equal(failedCommit.jiraSynced, false);
  assert.match(failedCommit.error, /Forge storage/);
  assert.ok(!JSON.stringify(failedCommit).includes('KVS_FINAL_COMMIT_CRASH'));
  t.mock.restoreAll();

  // 4. KVS read outage during getShelfState -> returns sanitized error (never silently claims stocked!)
  t.mock.method(kvs.storageApi, 'getEntity', async () => {
    throw new Error('KVS_READ_SECRET_ERROR');
  });
  const readErr = await hydrate();
  assert.match(readErr.error, /Forge storage/);
  assert.ok(!JSON.stringify(readErr).includes('KVS_READ_SECRET_ERROR'));
});

test('verified resolution updates synthetic stock only on confirmation, comments & transitions Jira, and starts clean next cycle after restock', async () => {
  const jira = fakeJira();
  const calls = useJira(jira);

  // 1. Flag empty -> creates OPS-1, recordedStock remains 1
  const flagged = await flag3();
  assert.equal(flagged.outcome, 'created');
  assert.equal(flagged.issueKey, 'OPS-1');
  assert.equal(flagged.shelf.bins.find((b) => b.binId === 'B-14-B1').recordedStock, 1);

  // 2. Confirm count = 0 -> updates synthetic recordedStock to 0, posts ADF comment & transitions OPS-1 to Done
  const confirmed = await resolve3('confirmed_zero');
  assert.equal(confirmed.outcome, 'confirmed_zero');
  assert.equal(confirmed.issueKey, 'OPS-1');
  assert.equal(confirmed.jiraCommented, true);
  assert.equal(confirmed.jiraTransitioned, true);
  assert.equal(confirmed.jiraSynced, true);
  assert.equal(confirmed.warnings.length, 0);
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(confirmed.shelf.bins.find((b) => b.binId === 'B-14-B1').recordedStock, 0);
  assert.equal(confirmed.shelf.bins.find((b) => b.binId === 'B-14-B1').observedStatus, 'verified_out');

  // 3. Re-confirming is idempotent (no duplicate comment!)
  const repeat = await resolve3('confirmed_zero');
  assert.equal(repeat.outcome, 'already_resolved');
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // 4. Restocking restores synthetic stock, posts restock note without false transition warning, increments cycle
  const restocked = await resolve3('restocked');
  assert.equal(restocked.outcome, 'restocked');
  assert.equal(restocked.jiraCommented, true);
  assert.equal(restocked.jiraTransitioned, true);
  assert.equal(restocked.jiraSynced, true);
  assert.equal(restocked.warnings.length, 0);
  const bin3Restocked = restocked.shelf.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(bin3Restocked.observedStatus, 'stocked');
  assert.equal(bin3Restocked.recordedStock, 1);
  assert.equal(bin3Restocked.cycle, 1);

  // 5. Future shift flags bin empty again on cycle 1 -> cleanly creates OPS-2
  const nextShift = await flag3En({ expectedCycle: 1 });
  assert.equal(nextShift.outcome, 'created');
  assert.equal(nextShift.issueKey, 'OPS-2');
  assert.equal(issuePosts(calls).length, 2);
});

test('resolution handles missing Done transition as pending_sync and NEVER resolves uncertain create locally even with ackUncertain: true', async (t) => {
  // Missing Done transition keeps bin pending (never falsely marks verified_out!)
  const jiraNoDone = fakeJira({
    transitions: [{ id: '21', name: 'In Progress', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }],
  });
  useJira(jiraNoDone);
  await flag3();
  const partial = await resolve3('confirmed_zero');
  assert.equal(partial.outcome, 'pending_sync');
  assert.equal(partial.jiraCommented, true);
  assert.equal(partial.jiraTransitioned, false);
  assert.equal(partial.jiraSynced, false);
  assert.match(partial.warnings[0], /No "Done" transition/);
  assert.equal(partial.shelf.bins.find((b) => b.binId === 'B-14-B1').observedStatus, 'empty_unverified');

  // Uncertain create refuses resolution BOTH without ack AND with ackUncertain: true (even after settling!)
  useJira(
    brokenCreate(() => {
      throw new Error('timeout');
    }),
  );
  await flag3();
  useJira(fakeJira(), { keepStorage: true });
  later(t, 10);

  const blocked = await resolve3('confirmed_zero');
  assert.equal(blocked.outcome, 'blocked_uncertain');

  const stringFalse = await resolve3('confirmed_zero', { ackUncertain: 'false' });
  assert.match(stringFalse.error, /ackUncertain must be a boolean/);

  const ackedZero = await resolve3('confirmed_zero', { ackUncertain: true });
  assert.equal(ackedZero.outcome, 'blocked_uncertain', 'ackUncertain alone must NEVER resolve without a ticket');
  assert.equal(ackedZero.jiraSynced, false);
  assert.equal(ackedZero.shelf.jiraSyncOk, false);
  const binStillExcluded = ackedZero.shelf.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(binStillExcluded.observedStatus, 'empty_unverified');
  assert.equal(binStillExcluded.recordedStock, 1);

  const ackedRestock = await resolve3('restocked', { ackUncertain: true });
  assert.equal(ackedRestock.outcome, 'blocked_uncertain', 'ackUncertain alone must NEVER restock without a ticket');
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 0);
});

test('concurrent confirmed_zero vs restocked in same cycle is strictly serialized without double writes', async () => {
  const jira = fakeJira();
  useJira(jira);
  await flag3();

  const calls = useJira(jira, { keepStorage: true });
  const [zeroRes, restockRes] = await Promise.all([resolve3('confirmed_zero'), resolve3('restocked')]);
  const completed = [zeroRes, restockRes].filter((r) => r.outcome === 'confirmed_zero' || r.outcome === 'restocked');
  const deferred = [zeroRes, restockRes].filter((r) => r.outcome === 'in_progress' || r.outcome === 'stale_state');
  assert.equal(completed.length, 1);
  assert.equal(deferred.length, 1);
  assert.equal(commentPosts(calls).length, 1);
  assert.equal(transitionPosts(calls).length, 1);
});

test('lost comment POST + ackUncertain: true never claims resolved with 0 comments, enforces settling, and verifies via GET /comment', async (t) => {
  const jira = fakeJira();
  let failComment = true;
  const calls = useJira((call) => {
    if (/^\/rest\/api\/3\/issue\/[\w-]+\/comment$/.test(call.path) && call.method === 'POST' && failComment) {
      throw new Error('comment socket timeout');
    }
    return jira(call);
  });

  await flag3();
  const first = await resolve3('confirmed_zero');
  assert.equal(first.outcome, 'pending_sync');
  assert.equal(first.jiraCommented, false);
  assert.equal(first.jiraTransitioned, false, 'must NOT close ticket when comment failed/uncertain');
  assert.equal(first.jiraSynced, false);
  assert.equal(first.shelf.jiraSyncOk, false);
  assert.equal(first.shelf.bins.find((b) => b.binId === 'B-14-B1').observedStatus, 'empty_unverified');
  assert.equal(first.shelf.bins.find((b) => b.binId === 'B-14-B1').recordedStock, 1);
  assert.equal(jira.comments.get('OPS-1') ?? null, null);

  // Immediately retrying with ackUncertain: true during settling period MUST be blocked (0 new POSTs, 0 comments!)
  const duringSettle = await resolve3('confirmed_zero', { ackUncertain: true });
  assert.equal(duringSettle.outcome, 'blocked_uncertain');
  assert.equal(duringSettle.retryAllowed, false);
  assert.equal(duringSettle.jiraSynced, false);
  assert.equal(commentPosts(calls).length, 1);
  assert.equal(duringSettle.shelf.bins.find((b) => b.binId === 'B-14-B1').recordedStock, 1);

  // After settling period, retrying without ackUncertain checks GET /comment (finds 0) and blocks repost
  laterMs(t, UNCERTAIN_SETTLE_MS + 1000);
  const unacked = await resolve3('confirmed_zero');
  assert.equal(unacked.outcome, 'blocked_uncertain');
  assert.equal(unacked.retryAllowed, true);
  assert.equal(commentPosts(calls).length, 1);

  // After settling period with ackUncertain: true while POST STILL fails -> STILL unresolved with 0 comments!
  const ackWhileStillBroken = await resolve3('confirmed_zero', { ackUncertain: true });
  assert.equal(ackWhileStillBroken.outcome, 'pending_sync');
  assert.equal(ackWhileStillBroken.jiraCommented, false);
  assert.equal(ackWhileStillBroken.jiraSynced, false);
  assert.equal(ackWhileStillBroken.shelf.jiraSyncOk, false);
  assert.equal(ackWhileStillBroken.shelf.bins.find((b) => b.binId === 'B-14-B1').recordedStock, 1);
  assert.equal(ackWhileStillBroken.shelf.bins.find((b) => b.binId === 'B-14-B1').observedStatus, 'empty_unverified');

  // Once settled and Jira comment POST succeeds -> posts real comment, transitions to Done, completes truthfully!
  laterMs(t, UNCERTAIN_SETTLE_MS + 1000);
  failComment = false;
  const recovered = await resolve3('confirmed_zero', { ackUncertain: true });
  assert.equal(recovered.outcome, 'confirmed_zero');
  assert.equal(recovered.jiraCommented, true);
  assert.equal(recovered.jiraTransitioned, true);
  assert.equal(recovered.jiraSynced, true);
  assert.equal(recovered.shelf.jiraSyncOk, true);
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
});

test('landed-but-dropped comment POST is positively verified via GET /comment on retry with zero duplicate comments', async () => {
  const jira = fakeJira();
  let dropAfterLanding = true;
  const calls = useJira((call) => {
    if (/^\/rest\/api\/3\/issue\/[\w-]+\/comment$/.test(call.path) && call.method === 'POST' && dropAfterLanding) {
      jira(call); // comment actually landed on Jira!
      dropAfterLanding = false;
      return reply(503, { errorMessages: ['gateway timeout after write'] });
    }
    return jira(call);
  });

  await flag3();
  const first = await resolve3('confirmed_zero');
  assert.equal(first.outcome, 'pending_sync');
  assert.equal(first.jiraCommented, false);
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // Even immediately on retry (without ackUncertain!), GET /comment finds our exact es-res-<token> comment,
  // skips reposting, transitions to Done, and completes with 1 comment total!
  const retried = await resolve3('confirmed_zero');
  assert.equal(retried.outcome, 'confirmed_zero');
  assert.equal(retried.jiraCommented, true);
  assert.equal(retried.jiraTransitioned, true);
  assert.equal(retried.jiraSynced, true);
  assert.equal(commentPosts(calls).length, 1, 'no duplicate comment POST sent');
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
});

test('regression (1): landed POST returning 503 with searchLag=true blocks immediate confirmedAttempt:0 duplicate and recovers once indexed', async (t) => {
  const jira = fakeJira({ searchLag: true });
  let simulate503AfterLanding = true;
  const calls = useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST' && simulate503AfterLanding) {
      jira(call); // Issue OPS-1 landed in Jira, not yet indexed because searchLag=true
      simulate503AfterLanding = false;
      return reply(503, { errorMessages: ['upstream 503 after write'] });
    }
    return jira(call);
  });

  const first = await flag3();
  assert.equal(first.outcome, 'uncertain');
  assert.equal(first.retryAllowed, false);
  assert.equal(jira.issues.size, 1);

  // Immediate flagBinEmpty({ confirmedAttempt: 0 }) while searchLag=true MUST NOT create a duplicate!
  const immediateConfirm = await flag3({ confirmedAttempt: 0 });
  assert.equal(immediateConfirm.outcome, 'uncertain');
  assert.equal(immediateConfirm.retryAllowed, false);
  assert.equal(issuePosts(calls).length, 1, 'must NOT create duplicate during settling window');
  assert.equal(jira.issues.size, 1);

  // Even before settling window ends, once OPS-1 finishes indexing, check recovers OPS-1 cleanly with 0 new POSTs!
  jira.issues.get('OPS-1').indexed = true;
  const recovered = await flag3En();
  assert.equal(recovered.outcome, 'already_open');
  assert.equal(recovered.issueKey, 'OPS-1');
  assert.equal(issuePosts(calls).length, 1);
  assert.equal(jira.issues.size, 1);

  // Also test multi-retry identity preservation: Attempt 0 landed (503, unindexed) -> settle ->
  // Attempt 1 fails with deterministic 400 -> Attempt 0's token is NOT silently lost and recovers once indexed!
  const jira2 = fakeJira({ searchLag: true });
  let mode = 'land_503';
  const calls2 = useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST') {
      if (mode === 'land_503') {
        jira2(call); // OPS-1 landed, unindexed
        mode = 'reject_400';
        return reply(503, { errorMessages: ['503'] });
      }
      if (mode === 'reject_400') {
        return reply(400, { errorMessages: ['screen temporarily invalid'] });
      }
    }
    return jira2(call);
  });

  const a0 = await flag3();
  assert.equal(a0.outcome, 'uncertain');
  laterMs(t, UNCERTAIN_SETTLE_MS + 1000);
  const a1 = await flag3({ confirmedAttempt: 0 });
  assert.equal(a1.outcome, 'uncertain', 'must preserve prior uncertain attempt identity on 400 retry failure');
  assert.equal(issuePosts(calls2).length, 2);

  // Now Attempt 0's OPS-1 becomes indexed -> reconciliation STILL checks priorAttempts and recovers OPS-1!
  jira2.issues.get('OPS-1').indexed = true;
  const recoveredPrior = await flag3En();
  assert.equal(recoveredPrior.outcome, 'already_open');
  assert.equal(recoveredPrior.issueKey, 'OPS-1');
  assert.equal(issuePosts(calls2).length, 2, 'zero new POSTs after recovering earlier attempt');
});

test('regression (1): fail closed on unreadable, malformed, paginated, inconsistent 200 searches and hidden 403/404 candidates', async (t) => {
  const setupUncertainAfterSettle = async () => {
    useJira(brokenCreate(() => reply(503, { error: '503' })));
    await flag3();
    laterMs(t, UNCERTAIN_SETTLE_MS + 1000);
    return getEntityMap('bin-state').get('bin:10001:B-14-B1').data.createAttempt.attemptToken;
  };

  const badSearchCases = [
    {
      name: 'unreadable 200 JSON',
      searchReply: () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token < in JSON');
        },
        text: async () => '<html>bad</html>',
      }),
    },
    {
      name: 'malformed 200 missing issues array',
      searchReply: () => reply(200, { notIssues: [] }),
    },
    {
      name: '200 response with errorMessages',
      searchReply: () => reply(200, { issues: [], errorMessages: ['JQL parse warning'] }),
    },
    {
      name: '200 response with non-empty warningMessages',
      searchReply: () => reply(200, { issues: [], isLast: true, warningMessages: ['partial data'] }),
    },
    {
      name: '200 response with malformed non-array warningMessages',
      searchReply: () => reply(200, { issues: [], isLast: true, warningMessages: 'partial data' }),
    },
    {
      name: 'paginated 200 with isLast: false',
      searchReply: () => reply(200, { issues: [], isLast: false }),
    },
    {
      name: 'paginated 200 with nextPageToken',
      searchReply: () => reply(200, { issues: [], nextPageToken: 'page-2-token' }),
    },
    {
      name: 'truncated 200 with total > issues.length',
      searchReply: () => reply(200, { issues: [], total: 1 }),
    },
    {
      name: 'inconsistent 200 candidate missing attempt label',
      searchReply: () =>
        reply(200, {
          issues: [
            {
              id: '50099',
              key: 'OPS-99',
              fields: { project: { id: '10001', key: 'OPS' }, labels: ['empty-shelf', 'es-bin-b-14-b1'] },
            },
          ],
          total: 1,
          isLast: true,
        }),
    },
    {
      name: 'malformed 200 candidate with invalid id/key',
      searchReply: () => reply(200, { issues: [{ id: 'bad-id', key: 'not a key' }], total: 1, isLast: true }),
    },
  ];

  for (const tc of badSearchCases) {
    await setupUncertainAfterSettle();
    const base = fakeJira();
    const calls = useJira(
      (call) => (call.path === '/rest/api/3/search/jql' ? tc.searchReply() : base(call)),
      { keepStorage: true },
    );
    const res = await flag3({ confirmedAttempt: 0 });
    assert.equal(res.outcome, 'uncertain', `${tc.name}: must fail closed`);
    assert.equal(res.retryAllowed, false, `${tc.name}: must block override on untrusted search`);
    assert.equal(issuePosts(calls).length, 0, `${tc.name}: 0 new POSTs`);
  }

  // Candidate found in search but fresh GET returns 403 or 404 -> fail closed, 0 new POSTs, never leak key!
  for (const hiddenStatus of [403, 404]) {
    const token = await setupUncertainAfterSettle();
    const base = fakeJira({ issueStatus: hiddenStatus });
    const calls = useJira(
      (call) => {
        if (call.path === '/rest/api/3/search/jql') {
          return reply(200, {
            issues: [
              {
                id: '55555',
                key: 'OPS-555',
                fields: {
                  project: { id: '10001', key: 'OPS' },
                  labels: ['empty-shelf', 'es-bin-b-14-b1', `es-req-${token}`],
                },
              },
            ],
            total: 1,
            isLast: true,
          });
        }
        return base(call);
      },
      { keepStorage: true },
    );
    const res = await flag3({ confirmedAttempt: 0 });
    assert.equal(res.outcome, 'uncertain', `hidden candidate ${hiddenStatus} must fail closed`);
    assert.equal(res.retryAllowed, false);
    assert.equal(issuePosts(calls).length, 0);
    assert.ok(!JSON.stringify(res).includes('OPS-555'), `hidden candidate ${hiddenStatus} key must not leak`);
  }
});

test('regression (2): transition 403 then confirmed_zero -> restocked -> confirmed_zero pins outcome and posts exactly 1 comment', async () => {
  const jira = fakeJira({ transitionStatus: 403 });
  const calls = useJira(jira);
  await flag3();

  // 1. confirmed_zero posts comment #1, transition 403 -> pins confirmed_zero
  const r1 = await resolve3('confirmed_zero');
  assert.equal(r1.outcome, 'pending_sync');
  assert.equal(r1.pendingOutcome, 'confirmed_zero');
  assert.equal(commentPosts(calls).length, 1);

  // 2. Switching to restocked while confirmed_zero is pending MUST be rejected with 0 Jira writes!
  const r2 = await resolve3('restocked');
  assert.equal(r2.outcome, 'pending_sync');
  assert.equal(r2.pendingOutcome, 'confirmed_zero');
  assert.equal(r2.jiraSynced, false);
  assert.match(r2.error, /pinned/i);
  assert.equal(commentPosts(calls).length, 1, 'switching outcome must NOT post a second comment');

  // 3. Resuming confirmed_zero reuses commentPosted: true -> still 1 comment!
  const r3 = await resolve3('confirmed_zero');
  assert.equal(r3.outcome, 'pending_sync');
  assert.equal(commentPosts(calls).length, 1, 'resuming pinned confirmed_zero must NOT post a third comment');

  // 4. Once transition succeeds, resuming confirmed_zero completes cleanly with 1 comment total!
  const fixedJira = fakeJira();
  fixedJira.issues.set('OPS-1', jira.issues.get('OPS-1'));
  fixedJira.comments.set('OPS-1', jira.comments.get('OPS-1'));
  const calls2 = useJira(fixedJira, { keepStorage: true });

  const r4 = await resolve3('confirmed_zero');
  assert.equal(r4.outcome, 'confirmed_zero');
  assert.equal(r4.jiraSynced, true);
  assert.equal(commentPosts(calls2).length, 0, 'zero extra comments on final recovery');
  assert.equal(fixedJira.comments.get('OPS-1').length, 1);
});

test('regression (3): save failure after transition never reports synced on refresh while resolving/hidden/indeterminate or stored jiraSynced:false', async (t) => {
  const jira = fakeJira();
  useJira(jira);
  await flag3();

  const origTransact = kvs.storageApi.transact;
  let transactCount = 0;
  t.mock.method(kvs.storageApi, 'transact', async (req) => {
    transactCount += 1;
    // 1st = claim lock, 2nd = checkpoint commentPosted, 3rd = final commit AFTER Jira transitioned to Done -> throw!
    if (transactCount === 3) {
      throw new Error('KVS_FINAL_COMMIT_TIMEOUT');
    }
    return origTransact(req);
  });

  const failedSave = await resolve3('confirmed_zero');
  assert.equal(failedSave.outcome, 'pending_sync');
  assert.equal(failedSave.jiraSynced, false);
  assert.ok(failedSave.retryAt, 'must return honest lock timeout');
  assert.match(failedSave.error, /5-minute|timeout/i);
  assert.equal(failedSave.shelf.jiraSyncOk, false, 'refresh right after final save failure MUST NOT report synced');
  t.mock.restoreAll();

  // Independent refresh while resolving MUST report jiraSyncOk: false and explain timeout/recovery
  const refreshWhileResolving = await hydrate();
  assert.equal(refreshWhileResolving.jiraSyncOk, false);
  const binResolving = refreshWhileResolving.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(binResolving.jira.syncState, 'resolving');
  assert.ok(binResolving.jira.pendingResolution.retryAt);
  assert.match(binResolving.jira.pendingResolution.error, /5-minute|retry/i);

  // After RUN_OVER_MS expires, refresh reports pending_sync (still jiraSyncOk: false),
  // and retrying confirmed_zero completes with 0 duplicate comments and 0 duplicate transitions!
  later(t, 6);
  const refreshAfterTimeout = await hydrate();
  assert.equal(refreshAfterTimeout.jiraSyncOk, false);
  assert.equal(refreshAfterTimeout.bins.find((b) => b.binId === 'B-14-B1').jira.syncState, 'pending_sync');

  const callsRecovery = useJira(jira, { keepStorage: true });
  const recovered = await resolve3('confirmed_zero');
  assert.equal(recovered.outcome, 'confirmed_zero');
  assert.equal(recovered.jiraSynced, true);
  assert.equal(recovered.shelf.jiraSyncOk, true);
  assert.equal(commentPosts(callsRecovery).length, 0, '0 duplicate comments');
  assert.equal(transitionPosts(callsRecovery).length, 0, '0 duplicate transitions');
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // Stored legacy/corrupted lastResolution.jiraSynced: false MUST force jiraSyncOk: false on refresh!
  const rec = getEntityMap('bin-state').get('bin:10001:B-14-B1');
  rec.data.lastResolution.jiraSynced = false;
  const refreshUnsynced = await hydrate();
  assert.equal(refreshUnsynced.jiraSyncOk, false, 'stored lastResolution.jiraSynced:false must never report synced');

  // Pending save failure (transact throws inside keepPending after 403 transition) MUST also report jiraSyncOk: false on refresh!
  const jiraPendingFail = fakeJira({ transitionStatus: 403 });
  useJira(jiraPendingFail);
  await flag3();
  let pendingTxCount = 0;
  t.mock.method(kvs.storageApi, 'transact', async (req) => {
    pendingTxCount += 1;
    // 1st = claim lock, 2nd = checkpoint commentPosted, 3rd = keepPending save -> throw!
    if (pendingTxCount === 3) {
      throw new Error('KVS_PENDING_SAVE_FAIL');
    }
    return origTransact(req);
  });
  const pendingSaveFail = await resolve3('confirmed_zero');
  assert.equal(pendingSaveFail.outcome, 'pending_sync');
  assert.equal(pendingSaveFail.jiraSynced, false);
  assert.ok(pendingSaveFail.retryAt);
  assert.equal(pendingSaveFail.shelf.jiraSyncOk, false);
  t.mock.restoreAll();

  const refreshPendingFail = await hydrate();
  assert.equal(refreshPendingFail.jiraSyncOk, false, 'refresh after pending-save failure must not report synced');
  assert.equal(refreshPendingFail.bins.find((b) => b.binId === 'B-14-B1').jira.syncState, 'resolving');

  // Indeterminate state (non-idle pendingOwner without active filing/attempt) MUST also report jiraSyncOk: false!
  useJira(fakeJira());
  getEntityMap('bin-state').set('bin:10001:B-14-B1', {
    version: 1,
    cycle: 0,
    observedStatus: 'empty_unverified',
    recordedStock: 1,
    pendingOwner: 'orphaned-lock-owner',
    data: {
      lastOpId: 'op-x',
      flaggedAt: new Date().toISOString(),
      flaggedLang: 'en',
      createAttempt: null,
      priorAttempts: [],
      filing: null,
      createError: null,
      resolution: null,
      lastResolution: null,
    },
  });
  const refreshIndeterminate = await hydrate();
  assert.equal(refreshIndeterminate.jiraSyncOk, false);
  assert.equal(refreshIndeterminate.bins.find((b) => b.binId === 'B-14-B1').jira.syncState, 'indeterminate');
});

test('marker recovery blocks nonempty warningMessages after landed 503 + 72s settle while preserving empty warningMessages and plain empty page', async (t) => {
  // 1. Landed create returning 503 -> advance 72s -> marker lookup returns 200 with warningMessages:['partial data']
  const jira = fakeJira({ searchLag: true });
  let land503 = true;
  let searchMode = 'warn_partial';
  const calls = useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST' && land503) {
      jira(call); // Issue OPS-1 actually created!
      land503 = false;
      return reply(503, { errorMessages: ['upstream 503'] });
    }
    if (call.path === '/rest/api/3/search/jql' && searchMode === 'warn_partial') {
      return reply(200, { issues: [], isLast: true, warningMessages: ['partial data'] });
    }
    return jira(call);
  });

  const first = await flag3();
  assert.equal(first.outcome, 'uncertain');
  assert.equal(issuePosts(calls).length, 1);

  laterMs(t, 72 * 1000);
  const blocked = await flag3({ confirmedAttempt: 0 });
  assert.equal(blocked.outcome, 'uncertain');
  assert.equal(blocked.retryAllowed, false);
  assert.equal(issuePosts(calls).length, 1, 'must NOT send second POST on nonempty warningMessages');
  assert.ok(!JSON.stringify(blocked).includes('partial data'));

  // 2. Legitimate empty warningMessages: [] AND plain { issues: [] } (no nextPageToken/isLast) remain allowed
  for (const okEmptyPage of [
    { issues: [], isLast: true, warningMessages: [] },
    { issues: [] },
  ]) {
    useJira(brokenCreate(() => reply(503, { error: '503' })));
    await flag3();
    laterMs(t, 72 * 1000);
    const base = fakeJira();
    const retryCalls = useJira(
      (call) => (call.path === '/rest/api/3/search/jql' ? reply(200, okEmptyPage) : base(call)),
      { keepStorage: true },
    );
    const retried = await flag3({ confirmedAttempt: 0 });
    assert.equal(retried.outcome, 'created');
    assert.equal(issuePosts(retryCalls).length, 1);
  }
});

test('two people at once never cost the shelf a line of its history', async () => {
  const { appendAudit, readAudit } = require('../src/lib/reservations');
  await Promise.all(['a', 'b', 'c', 'd'].map((kind) => appendAudit('9001', { kind })));
  assert.deepEqual((await readAudit('9001')).map((e) => e.kind).sort(), ['a', 'b', 'c', 'd']);
});

test('a history that cannot be read is not written over', async (t) => {
  const { appendAudit, auditKeyFor } = require('../src/lib/reservations');
  await appendAudit('9002', { kind: 'first' });
  const get = kvs.storageApi.get;
  t.after(() => { kvs.storageApi.get = get; });
  kvs.storageApi.get = async (args) => {
    if (args.key === auditKeyFor('9002')) throw new Error('storage down');
    return get(args);
  };
  await assert.rejects(appendAudit('9002', { kind: 'second' }));
  kvs.storageApi.get = get;
  assert.deepEqual(store.get(auditKeyFor('9002')).events.map((e) => e.kind), ['first']);
});
