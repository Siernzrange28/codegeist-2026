'use strict';

// Resolver security, context-only projectKey, strict input/boolean/expectedCycle validation,
// external ticket non-adoption + JQL enforcement, create-screen checks, error sanitization,
// and consent error propagation tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { NeedsAuthenticationError } = require('@forge/api');

const { SCREEN, fakeJira, getEntityMap, reply, resolve, useJira } = require('./helpers/forge');

test('projectKey is always taken from trusted Forge page context, never browser payload', async () => {
  const calls = useJira(fakeJira({ projectKey: 'OPS' }));
  const res = await resolve(
    'flagBinEmpty',
    { projectKey: 'EVIL', binId: 'B-14-B1', lang: 'en', targetN16: 320, expectedCycle: 0 },
    { project: { key: 'OPS' } },
  );
  assert.equal(res.outcome, 'created');
  assert.equal(res.issueKey, 'OPS-1');
  assert.ok(calls.every((c) => !c.path.includes('EVIL')));
  const createCall = calls.find((c) => c.path === '/rest/api/3/issue');
  assert.equal(createCall.body.fields.project.key, 'OPS');
});

test('missing or malformed project context returns a clean InputError without calling Jira', async () => {
  const calls = useJira();
  const r1 = await resolve('getShelfState', {}, {});
  assert.match(r1.error, /Open Empty Shelf inside a Jira project/);
  const r2 = await resolve(
    'flagBinEmpty',
    { binId: 'B-14-B1', expectedCycle: 0 },
    { project: { key: 'bad key!' } },
  );
  assert.match(r2.error, /Open Empty Shelf inside a Jira project/);
  assert.equal(calls.length, 0);
});

test('negative input validation rejects unknown bins, bad outcomes, missing/bad expectedCycle, bad confirmedAttempt, and non-boolean ackUncertain', async () => {
  useJira();
  const badBin = await resolve('flagBinEmpty', { binId: 'NOPE-99', expectedCycle: 0 });
  assert.match(badBin.error, /Unknown bin/);

  for (const badCycle of [undefined, null, -1, 1.5, '0', NaN, {}]) {
    const rFlag = await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: badCycle });
    assert.match(rFlag.error, /expectedCycle must be a non-negative integer/, `flag expectedCycle=${String(badCycle)}`);
    const rRes = await resolve('resolveBinCount', {
      binId: 'B-14-B1',
      outcome: 'confirmed_zero',
      expectedCycle: badCycle,
    });
    assert.match(rRes.error, /expectedCycle must be a non-negative integer/, `resolve expectedCycle=${String(badCycle)}`);
  }

  for (const badAttempt of [-1, 1.5, '0', true]) {
    const res = await resolve('flagBinEmpty', {
      binId: 'B-14-B1',
      expectedCycle: 0,
      confirmedAttempt: badAttempt,
    });
    assert.match(res.error, /non-negative integer/);
  }

  const badOutcome = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'delete_all',
    expectedCycle: 0,
  });
  assert.match(badOutcome.error, /confirmed_zero.*restocked/);

  // Strong boolean checks: 'false' MUST NOT be coerced to true!
  for (const nonBool of ['false', 'true', 1, 0, null, {}]) {
    const res = await resolve('resolveBinCount', {
      binId: 'B-14-B1',
      outcome: 'confirmed_zero',
      expectedCycle: 0,
      ackUncertain: nonBool,
    });
    assert.match(res.error, /ackUncertain must be a boolean/, `ackUncertain=${JSON.stringify(nonBool)}`);
  }
});

test('stocked never-flagged bin rejects both confirmed_zero and restocked without incrementing cycle', async () => {
  const calls = useJira(fakeJira());
  const zeroRes = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'confirmed_zero',
    expectedCycle: 0,
  });
  assert.match(zeroRes.error, /Flag this bin empty first/);

  const restockRes = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'restocked',
    expectedCycle: 0,
  });
  assert.match(restockRes.error, /Only a flagged or verified-out bin can be restocked/);

  // Cycle remains 0 and no Jira writes or KVS entity writes occurred.
  assert.equal(getEntityMap('bin-state').size, 0);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);

  // A bin whose ticket Jira refused has nothing to close: a zero count is refused, putting it back is not.
  const refused = useJira(fakeJira({ createStatus: 400 }));
  const failedFlag = await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0 });
  assert.equal(failedFlag.outcome, 'failed');
  const blockedRes = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'confirmed_zero',
    expectedCycle: 0,
  });
  assert.match(blockedRes.error, /no synced Jira count request yet/i);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').cycle, 0);

  const sent = refused.filter((c) => c.method === 'POST').length;
  const putBack = await resolve('resolveBinCount', { binId: 'B-14-B1', outcome: 'restocked', expectedCycle: 0 });
  assert.equal(putBack.outcome, 'restocked');
  assert.equal(putBack.jiraSynced, false, 'never claims a Jira update');
  assert.match(putBack.warnings.join(' '), /nothing changed in Jira/);
  assert.equal(refused.filter((c) => c.method === 'POST').length, sent, 'no Jira write');
  const freed = putBack.shelf.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(freed.observedStatus, 'stocked');
  assert.equal(freed.recordedStock, 1);
  assert.equal(freed.cycle, 1);
  // The next flag works as if nothing had happened.
  useJira(fakeJira(), { keepStorage: true });
  assert.equal((await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 1 })).outcome, 'created');
});

test('create-screen validation reports missing issue types, missing fields, or unfilled required custom fields', async () => {
  // 1. Only Epic and Sub-task available -> refused cleanly
  let calls = useJira(
    fakeJira({
      types: [
        { id: '1', name: 'Epic', subtask: false, hierarchyLevel: 1 },
        { id: '2', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
      ],
    }),
  );
  let res = await resolve('flagBinEmpty', { binId: 'B-14-B1', lang: 'en', expectedCycle: 0 });
  assert.equal(res.outcome, 'failed');
  assert.match(res.error, /no standard Task, Bug, Defect or Story/);
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue').length, 0);

  // 2. Task has an unfilled required custom field, Bug is valid -> falls back to Bug
  const customFieldScreen = [
    ...SCREEN,
    { fieldId: 'customfield_10050', name: 'Store Cost Center', required: true, hasDefaultValue: false },
  ];
  calls = useJira(
    fakeJira({
      screens: {
        10001: customFieldScreen,
        10002: SCREEN,
      },
    }),
  );
  res = await resolve('flagBinEmpty', { binId: 'B-14-B1', lang: 'en', expectedCycle: 0 });
  assert.equal(res.outcome, 'created');
  assert.equal(calls.find((c) => c.path === '/rest/api/3/issue').body.fields.issuetype.id, '10002');

  // 3. All allowed types missing labels on create screen -> refused cleanly with explanation
  const noLabels = SCREEN.filter((f) => f.fieldId !== 'labels');
  useJira(fakeJira({ fields: noLabels }));
  res = await resolve('flagBinEmpty', { binId: 'B-14-B1', lang: 'en', expectedCycle: 0 });
  assert.equal(res.outcome, 'failed');
  assert.match(res.error, /not on the create screen: labels/);
});

test('createmeta accepts named non-subtask issue types when hierarchyLevel is omitted, while rejecting subtasks and non-zero levels', async () => {
  // Official Jira Cloud v3 createmeta example omits hierarchyLevel on standard Bug; nonstandard levels & subtasks stay rejected.
  const calls = useJira(
    fakeJira({
      types: [
        { id: '10', name: 'Task', subtask: false, hierarchyLevel: 1 }, // explicit non-zero level -> rejected
        { id: '11', name: 'Task', subtask: true }, // subtask without hierarchyLevel -> rejected
        { id: '12', name: 'Epic', subtask: false }, // non-allowed name without hierarchyLevel -> rejected
        { id: '13', name: 'Bug', subtask: false }, // omitted hierarchyLevel on eligible non-subtask -> accepted!
      ],
    }),
  );
  const res = await resolve('flagBinEmpty', { binId: 'B-14-B1', lang: 'en', expectedCycle: 0 });
  assert.equal(res.outcome, 'created');
  assert.equal(res.issueKey, 'OPS-1');
  assert.equal(calls.find((c) => c.path === '/rest/api/3/issue').body.fields.issuetype.id, '13');

  // If ONLY non-zero hierarchyLevel and subtasks exist, still refused cleanly.
  const calls2 = useJira(
    fakeJira({
      types: [
        { id: '20', name: 'Task', subtask: false, hierarchyLevel: 2 },
        { id: '21', name: 'Bug', subtask: true },
        { id: '22', name: 'Story', subtask: false, hierarchyLevel: -1 },
      ],
    }),
  );
  const refused = await resolve('flagBinEmpty', { binId: 'B-14-B1', lang: 'en', expectedCycle: 0 });
  assert.equal(refused.outcome, 'failed');
  assert.match(refused.error, /no standard Task, Bug, Defect or Story/);
  assert.equal(calls2.filter((c) => c.path === '/rest/api/3/issue').length, 0);
});

test('NeedsAuthenticationError propagates cleanly from every resolver so Forge can prompt consent', async () => {
  useJira(() => {
    throw new NeedsAuthenticationError('Consent needed');
  });
  await assert.rejects(() => resolve('getShelfState', {}), NeedsAuthenticationError);
  await assert.rejects(() => resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0 }), NeedsAuthenticationError);
  await assert.rejects(
    () => resolve('resolveBinCount', { binId: 'B-14-B1', outcome: 'restocked', expectedCycle: 0 }),
    NeedsAuthenticationError,
  );
});

test('fakeJira enforces project + multi-label JQL and unrelated Jira tickets are never adopted or modified', async () => {
  const jira = fakeJira({
    projectKey: 'OPS',
    existing: [
      // Unrelated ticket with ONLY bin label (no empty-shelf label)
      { id: '90001', key: 'OPS-91', labels: ['es-bin-b-14-b1'], statusName: 'To Do', statusCategory: 'new' },
      // External ticket with BOTH empty-shelf + bin label (not created by app!)
      {
        id: '90002',
        key: 'OPS-92',
        labels: ['empty-shelf', 'es-bin-b-14-b1'],
        statusName: 'In Progress',
        statusCategory: 'indeterminate',
      },
      // Ticket in another project with both labels
      {
        id: '90003',
        key: 'OTHER-93',
        projectKey: 'OTHER',
        projectId: '20002',
        labels: ['empty-shelf', 'es-bin-b-14-b1'],
        statusName: 'To Do',
        statusCategory: 'new',
      },
    ],
  });

  // Verify fakeJira JQL strictly enforces project + ALL labels + statusCategory != Done
  const jqlRes1 = await jira({
    path: '/rest/api/3/search/jql',
    method: 'POST',
    body: { jql: 'project = "OPS" AND labels = "empty-shelf" AND labels = "es-bin-b-14-b1" AND statusCategory != Done' },
  });
  const jqlBody1 = await jqlRes1.json();
  assert.deepEqual(
    jqlBody1.issues.map((i) => i.key),
    ['OPS-92'],
  );

  useJira(jira);

  // 1. getShelfState MUST NOT adopt OPS-91, OPS-92, or OTHER-93
  const hydrated = await resolve('getShelfState', {});
  const bin3Before = hydrated.bins.find((b) => b.binId === 'B-14-B1');
  assert.equal(bin3Before.observedStatus, 'stocked');
  assert.equal(bin3Before.jira, null);

  // 2. resolveBinCount without flag MUST refuse (never adopts OPS-91 or OPS-92!)
  const refuseZero = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'confirmed_zero',
    expectedCycle: 0,
  });
  assert.match(refuseZero.error, /Flag this bin empty first/);

  // 3. flagBinEmpty creates its OWN app-owned issue (OPS-1) instead of adopting OPS-91 / OPS-92
  const flagged = await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0, lang: 'en' });
  assert.equal(flagged.outcome, 'created');
  assert.equal(flagged.issueKey, 'OPS-1');

  // 4. resolveBinCount modifies ONLY OPS-1; OPS-91, OPS-92, OTHER-93 remain 100% untouched!
  const confirmed = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'confirmed_zero',
    expectedCycle: 0,
  });
  assert.equal(confirmed.outcome, 'confirmed_zero');
  assert.equal(confirmed.issueKey, 'OPS-1');

  for (const key of ['OPS-91', 'OPS-92', 'OTHER-93']) {
    assert.equal(jira.comments.get(key) ?? null, null, `${key} must have 0 comments`);
    assert.notEqual(jira.issues.get(key).fields.status.statusCategory.key, 'done', `${key} must not be closed`);
  }
});

test('never echoes raw Jira response bodies or raw internal JS error messages', async () => {
  // 1. Project lookup 500 body never echoed
  useJira(fakeJira({ projectStatus: 500 }));
  const projErr = await resolve('getShelfState', {});
  assert.match(projErr.error, /HTTP 500/);
  assert.ok(!JSON.stringify(projErr).includes('INTERNAL_PROJECT_BODY_500'));

  // 2. Create 400 body never echoed
  useJira(
    fakeJira({
      createStatus: 400,
      createBody: { errors: { labels: 'SUPER_SECRET_INTERNAL_STACK_400' } },
    }),
  );
  const createErr = await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0 });
  assert.equal(createErr.outcome, 'failed');
  assert.match(createErr.error, /HTTP 400/);
  assert.ok(!JSON.stringify(createErr).includes('SUPER_SECRET_INTERNAL_STACK_400'));

  // 3. Raw JS Error message on network failure never echoed
  const base = fakeJira();
  useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST') {
      throw new Error('ECONNREFUSED 10.42.0.9:8443 internal-host-secret');
    }
    return base(call);
  });
  const netErr = await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0 });
  assert.equal(netErr.outcome, 'uncertain');
  assert.ok(!JSON.stringify(netErr).includes('internal-host-secret'));
  assert.ok(!JSON.stringify(netErr).includes('10.42.0.9'));

  // 4. Comment / transition 403 bodies never echoed
  useJira(fakeJira({ commentStatus: 403 }));
  await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0 });
  const resErr = await resolve('resolveBinCount', {
    binId: 'B-14-B1',
    outcome: 'confirmed_zero',
    expectedCycle: 0,
  });
  assert.equal(resErr.outcome, 'pending_sync');
  assert.ok(!JSON.stringify(resErr).includes('INTERNAL_COMMENT_SECRET_BODY'));

  // 5. Nothing reached Jira, so that person's try must not lock the count for the next one.
  assert.match(resErr.error, /Nothing was saved/);
  assert.equal(resErr.pendingOutcome, null);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').data.resolution, null);
  assert.equal(getEntityMap('bin-state').get('bin:10001:B-14-B1').recordedStock, 1);
});
