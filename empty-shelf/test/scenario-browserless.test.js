'use strict';

// Realistic end-to-end browserless user scenarios executing the REAL packaged Custom UI
// (static/empty-shelf/dist/index.html + static/empty-shelf/dist/app.js) in:
//   1. Jira-bridged mode (English default + Spanish toggle, B-14-B1 then B-14-B2, verified zero + restock)
//   2. Uncertain create & checkbox-gated retry
//   3. Offline standalone mode
//   4. Persisted 400 exclusion across browser reload + safe retry
//   5. Failed 403 transition pending_sync honesty (never claims synced, no duplicate comment)
//   6. Stale cycle handling across concurrent associates
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const { kvs } = require('@forge/kvs');
const { createDocumentFromHtml } = require('./helpers/dom');
const { fakeJira, reply, resolve, useJira } = require('./helpers/forge');
const { UNCERTAIN_SETTLE_MS } = require('../src/lib/reservations');

const distDir = join(__dirname, '../static/empty-shelf/dist');
const distHtml = readFileSync(join(distDir, 'index.html'), 'utf8');
const distJs = readFileSync(join(distDir, 'app.js'), 'utf8');

const flush = () => new Promise((r) => setImmediate(r));
const settle = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) await flush();
};

function mountPackagedUi({ withBridge = true, projectKey = 'OPS', getProjectKey, invokeOverride } = {}) {
  const doc = createDocumentFromHtml(distHtml);
  const navigated = [];
  const bridge = withBridge
    ? {
        callBridge: async (method, payload) => {
          const activeProjectKey = typeof getProjectKey === 'function' ? getProjectKey() : projectKey;
          if (method === 'invoke') {
            if (typeof invokeOverride === 'function') {
              const custom = await invokeOverride(payload.functionKey, payload.payload, activeProjectKey);
              if (custom !== undefined) return custom;
            }
            return resolve(payload.functionKey, payload.payload, { project: { key: activeProjectKey } });
          }
          if (method === 'navigate') {
            navigated.push(payload);
            return undefined;
          }
          if (method === 'getContext') {
            return { extension: { project: { key: activeProjectKey } } };
          }
          throw new Error(`Unsupported bridge method: ${method}`);
        },
      }
    : undefined;

  const sandbox = {
    document: doc,
    console,
    setTimeout,
    clearTimeout,
    Promise,
    URL,
    URLSearchParams,
    Map,
    Set,
    Date: SkipDate,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    __bridge: bridge,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(distJs, sandbox, { filename: 'static/empty-shelf/dist/app.js' });
  return { doc, navigated };
}

// The page's clock, so a check can wait out the double-tap guard without really waiting.
let skipped = 0;
class SkipDate extends Date {
  static now() {
    return Date.now() + skipped;
  }
}

// The shelf asks once: the first tap on a bin offers "It's empty", only the second files it.
function tapEmpty(doc, binId) {
  const answer = () => doc.getElementById('isoShelf').querySelector(`button[data-quick-empty-bin="${binId}"]`);
  assert.equal(answer(), null, 'nothing to confirm before the bin is tapped');
  doc.querySelector(`button[data-tap-bin="${binId}"]`).click();
  assert.ok(answer(), `${binId} asks before it files anything`);
  skipped += 500;
  return answer();
}

test('E2E Jira-bridged bilingual demo (English default + Spanish toggle): B-14-B1 -> reroute -> refresh -> B-14-B2 no exact fit -> verified zero -> restock', async () => {
  const jira = fakeJira({ projectKey: 'OPS' });
  const calls = useJira(jira);

  // Associate #1 opens Empty Shelf in English default (20" run)
  const assoc1 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  assert.equal(assoc1.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
  assert.equal(assoc1.doc.getElementById('reqInput').value, '20"');
  assert.equal(assoc1.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.match(assoc1.doc.getElementById('assemblyStage').textContent, /\$11\.55/);

  // Associate #1 taps "Bin empty" on 3" bin (B-14-B1, recordedStock = 1)
  const btnEmpty3 = assoc1.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]');
  assert.ok(btnEmpty3);
  btnEmpty3.click();
  await settle();

  // Immediately rerouted to 6 + 6 + 4 + 2-1/2 ($13.85, +$2.30), 1 real Jira issue OPS-1 created, recorded stock stays 1
  assert.equal(assoc1.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.match(assoc1.doc.querySelector('.price-impact-badge').textContent, /Was \$11\.55, \+\$2\.30/);
  assert.match(assoc1.doc.getElementById('syncBanner').textContent, /OPS-1/);
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length, 1);

  const issueBtn = assoc1.doc.querySelector('button[data-issue-key="OPS-1"]');
  assert.ok(issueBtn, 'OPS-1 button rendered in queue');
  issueBtn.click();
  await settle();
  assert.equal(assoc1.navigated[0]?.url, '/browse/OPS-1');

  // Double-tap on 3" bin creates NO duplicate Jira issue
  assoc1.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length, 1);

  // Associate #2 opens a brand-new page session and toggles to Spanish (ES)
  const assoc2 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  assoc2.doc.getElementById('langEs').click();
  assert.equal(assoc2.doc.getElementById('reqInput').value, '20"');
  assert.equal(assoc2.doc.getElementById('syncModePill').textContent, 'Guardado en OPS');

  // Shared Jira + Forge state automatically excludes 3" bin and shows OPS-1 + rerouted build
  assert.equal(assoc2.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.ok(assoc2.doc.querySelector('button[data-issue-key="OPS-1"]'));
  assert.match(assoc2.doc.getElementById('openReqPill').textContent, /1 solicitud de conteo abierta/);

  // Toggle back to English and click Next Associate
  assoc2.doc.getElementById('langEn').click();
  assoc2.doc.getElementById('nextAssocBtn').click();
  await settle();
  assert.equal(assoc2.doc.getElementById('assocPill').textContent, 'Associate #2');
  assert.match(assoc2.doc.getElementById('sessionMsg').textContent, /3"/);

  // Associate #2 flags 2-1/2" bin (B-14-B2) empty -> OPS-2 created, honest No exact fit (19-7/8" & 20-1/8")
  assoc2.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  await settle();
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length, 2);
  assert.equal(assoc2.doc.getElementById('fitStatusPill').textContent, 'No exact fit');
  assert.match(assoc2.doc.getElementById('assemblyStage').textContent, /19-7\/8"1\/8" short/);
  assert.match(assoc2.doc.getElementById('assemblyStage').textContent, /20-1\/8"1\/8" over/);

  // Associate #2 verifies physical count = 0 on B-14-B1 -> updates synthetic stock to 0, comments & closes OPS-1
  assoc2.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]').click();
  await settle();
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // Associate #2 restocks B-14-B2 and B-14-B1 -> OPS-2 closed, original 12 + 4 + 3 restored
  assoc2.doc.querySelector('button[data-resolve-bin="B-14-B2"][data-resolve-outcome="restocked"]').click();
  await settle();
  assoc2.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle();
  assert.equal(jira.issues.get('OPS-2').fields.status.statusCategory.key, 'done');
  assert.equal(assoc2.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
});

test('E2E UI never conceals uncertain creates, enforces settling window, blocks unsafe local resolve, and gates retry behind attempt/cycle checkbox', async (t) => {
  const base = fakeJira({ projectKey: 'OPS' });
  let failCreate = true;
  useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST' && failCreate) {
      return reply(503, { error: 'service unavailable' });
    }
    return base(call);
  });

  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();

  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(doc.getElementById('syncBanner').hidden, false);
  assert.match(doc.getElementById('syncBanner').textContent, /may or may not have been created/i);
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  // During settling window: NO override checkbox yet, NO unsafe local resolve buttons!
  assert.equal(doc.querySelector('button[data-confirm-retry-btn="B-14-B1"]'), null);
  assert.equal(doc.querySelector('button[data-resolve-bin="B-14-B1"]'), null);
  assert.ok(doc.querySelector('button[data-check-uncertain-bin="B-14-B1"]'));

  // Advance mock clock past server-side settling window and refresh -> cycle/attempt-bound checkbox appears
  const afterSettle = Date.now() + UNCERTAIN_SETTLE_MS + 1000;
  t.mock.method(Date, 'now', () => afterSettle);
  doc.getElementById('refreshBtn').click();
  await settle();

  const retryBtnBefore = doc.querySelector('button[data-confirm-retry-btn="B-14-B1"]');
  assert.ok(retryBtnBefore);
  assert.equal(retryBtnBefore.disabled, true);
  assert.equal(doc.querySelector('button[data-resolve-bin="B-14-B1"]'), null, 'no local resolve bypass on uncertain create');
  assert.match(
    doc.getElementById('queueBody').textContent,
    /hidden issue or a delay in Jira search can make a manual retry create a duplicate/i,
  );
  assert.match(doc.getElementById('queueBody').textContent, /No automatic retry will run/i);

  // Verify Spanish duplicate-risk warning also renders next to retry confirmation
  doc.getElementById('langEs').click();
  assert.match(
    doc.getElementById('queueBody').textContent,
    /ticket oculto o un retraso en la búsqueda de Jira puede hacer que un reintento manual cree un duplicado/i,
  );
  assert.match(doc.getElementById('queueBody').textContent, /No habrá reintento automático/i);
  doc.getElementById('langEn').click();

  const chk = doc.querySelector('input[data-confirm-retry-bin="B-14-B1"]');
  assert.ok(chk);
  assert.equal(chk.dataset.confirmRetryAttempt, '0');
  assert.equal(chk.dataset.confirmRetryCycle, '0');
  chk.click();
  const retryBtnAfter = doc.querySelector('button[data-confirm-retry-btn="B-14-B1"]');
  assert.equal(retryBtnAfter.disabled, false);

  failCreate = false;
  retryBtnAfter.click();
  await settle();
  assert.ok(doc.querySelector('button[data-issue-key="OPS-1"]'));
  assert.equal(doc.getElementById('syncModePill').textContent, 'Saved in OPS');
});

test('E2E offline standalone scenario defaults to English, toggles Spanish, banners offline mode, and runs full solver loop', async () => {
  const { doc } = mountPackagedUi({ withBridge: false });
  await settle();

  assert.equal(doc.getElementById('syncModePill').textContent, 'Offline local only');
  assert.equal(doc.getElementById('syncBanner').hidden, false);
  assert.match(doc.getElementById('syncBanner').textContent, /Offline local mode/);
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');

  // Toggle to Spanish and flag 2-1/2" empty -> honest Sin ajuste exacto
  doc.getElementById('langEs').click();
  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  assert.equal(doc.getElementById('fitStatusPill').textContent, 'Sin ajuste exacto');

  doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]').click();
  doc.querySelector('button[data-resolve-bin="B-14-B2"][data-resolve-outcome="restocked"]').click();
  doc.querySelector('button[data-action="restock"][data-bin-id="B-14-B1"]').click();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
});

test('E2E deterministic 400 rejection persists exclusion across full page reload, hides raw Jira body, and retries cleanly', async () => {
  const base = fakeJira({ projectKey: 'OPS' });
  let rejectCreate = true;
  const calls = useJira((call) => {
    if (call.path === '/rest/api/3/issue' && call.method === 'POST' && rejectCreate) {
      return reply(400, { errors: { labels: 'SECRET_RAW_JIRA_400_BODY' } });
    }
    return base(call);
  });

  const firstView = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  // Isometric SVG click never fires Jira writes
  const isoBin = firstView.doc.querySelector('.iso-bin');
  assert.ok(isoBin);
  isoBin.click();
  await settle();
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length, 0);

  // Ambiguous dimensions input refuses to guess
  const input = firstView.doc.getElementById('reqInput');
  input.value = '20 inches or 24 inches';
  input.dispatchEvent('input');
  assert.equal(firstView.doc.getElementById('fitStatusPill').textContent, 'Clarify dimensions');

  // Restore 20" request and trigger deterministic 400
  input.value = 'I need a 20-inch run.';
  input.dispatchEvent('input');
  firstView.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();

  assert.equal(firstView.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.match(firstView.doc.getElementById('syncBanner').textContent, /NOT synced/i);
  assert.ok(!firstView.doc.body.textContent.includes('SECRET_RAW_JIRA_400_BODY'));
  // Confirm zero must NOT be offered without a ticket; putting the bin back is, since Jira refused to open one
  assert.equal(firstView.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]'), null);
  assert.ok(firstView.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]'));

  // Simulate full browser reload -> bin MUST STILL be excluded & retryable!
  const reloaded = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  assert.equal(reloaded.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(reloaded.doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(reloaded.doc.getElementById('binsGrid').textContent, /Local only · not synced/);
  const retrySyncBtn = reloaded.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]');
  assert.ok(retrySyncBtn, 'Retry Jira sync button survives page reload');

  // Jira recovers -> retry succeeds cleanly
  rejectCreate = false;
  retrySyncBtn.click();
  await settle();
  assert.ok(reloaded.doc.querySelector('button[data-issue-key="OPS-1"]'));
  assert.equal(reloaded.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
});

test('E2E failed 403 transition shows honest Pending Jira sync (never claims updated) and retries without duplicate comments', async () => {
  let failTrans = true;
  const jira = fakeJira({ projectKey: 'OPS' });
  useJira((call) => {
    if (
      /^\/rest\/api\/3\/issue\/[\w-]+\/transitions$/.test(call.path) &&
      call.method === 'POST' &&
      failTrans
    ) {
      return reply(403, { errorMessages: ['FORBIDDEN_TRANSITION_SECRET'] });
    }
    return jira(call);
  });

  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.ok(doc.querySelector('button[data-issue-key="OPS-1"]'));

  // Attempt Confirm Count (0) while transition returns 403 -> must stay pending, pin confirmed_zero, and never claim updated!
  doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]').click();
  await settle();
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(doc.getElementById('syncBanner').textContent, /403|pending/i);
  assert.ok(!/updated in Jira/i.test(doc.getElementById('syncBanner').textContent));
  assert.ok(!doc.body.textContent.includes('FORBIDDEN_TRANSITION_SECRET'));
  assert.match(doc.getElementById('queueBody').textContent, /Pending Jira sync/);
  assert.match(doc.getElementById('queueBody').textContent, /will not duplicate/i);
  assert.match(doc.getElementById('queueBody').textContent, /pinned/i);
  assert.equal(
    doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]'),
    null,
    'conflicting restocked button must be hidden while confirmed_zero is pinned',
  );
  assert.equal(jira.comments.get('OPS-1').length, 1);

  // Transition permission restored -> retry completes cleanly with still only 1 comment
  failTrans = false;
  doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]').click();
  await settle();
  assert.equal(jira.comments.get('OPS-1').length, 1);
  assert.equal(jira.issues.get('OPS-1').fields.status.statusCategory.key, 'done');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Saved in OPS');
});

test('E2E stale cycle in second session refreshes honestly instead of overwriting cycle 1', async () => {
  const jira = fakeJira({ projectKey: 'OPS' });
  useJira(jira);

  const assoc1 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  const assoc2 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  // Assoc 1 flags B-14-B1 and restocks it -> server moves to cycle 1
  assoc1.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assoc1.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle();

  // Assoc 2 still had cycle 0 in memory and clicks Bin empty -> gets stale_state, refreshes cleanly, no new ticket yet!
  assoc2.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.match(assoc2.doc.getElementById('syncBanner').textContent, /different count cycle/i);
  assert.equal(assoc2.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.equal(jira.issues.size, 1);
});

test('E2E regression (4): project lookup 500 or KVS outage before storage keeps bin locally excluded and warns not shared yet', async (t) => {
  // Case A: project lookup 500 returns non-thrown { error } without outcome
  const jira = fakeJira({ projectKey: 'OPS' });
  let failProject = false;
  useJira((call) => {
    if (failProject && call.path.startsWith('/rest/api/3/project/')) {
      return reply(500, { errorMessages: ['INTERNAL_PROJECT_500_SECRET'] });
    }
    return jira(call);
  });

  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  failProject = true;
  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();

  // Observed empty bin MUST stay locally excluded from customer suggestions (6 + 6 + 4 + 2-1/2, NOT 12 + 4 + 3)!
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(doc.getElementById('syncBanner').textContent, /not synced or shared yet/i);
  assert.match(doc.getElementById('binsGrid').textContent, /Local only · not shared yet/);
  assert.equal(doc.querySelector('button[data-resolve-bin="B-14-B1"]'), null);
  assert.ok(!doc.body.textContent.includes('INTERNAL_PROJECT_500_SECRET'));

  // Case B: KVS failure before storage on a second bin (B-14-B2) ALSO keeps it locally excluded and warns not shared yet
  failProject = false;
  t.mock.method(kvs.storageApi, 'setEntity', async () => {
    throw new Error('KVS_PRE_STORAGE_OUTAGE');
  });
  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  await settle();
  assert.equal(doc.getElementById('fitStatusPill').textContent, 'No exact fit', 'B-14-B2 must stay locally excluded');
  assert.match(doc.getElementById('syncBanner').textContent, /not synced or shared yet/i);
  assert.ok(!doc.body.textContent.includes('KVS_PRE_STORAGE_OUTAGE'));

  // Once KVS recovers, retry sync succeeds cleanly for B-14-B1
  t.mock.restoreAll();
  doc.querySelector('button[data-retry-sync-bin="B-14-B1"]').click();
  await settle();
  assert.ok(doc.querySelector('button[data-issue-key="OPS-1"]'));
});

test('E2E shelf: two taps on a bin file one count, reroute the build, and one tap files nothing', async () => {
  const calls = useJira(fakeJira({ projectKey: 'OPS' }));
  const creates = () => calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length;
  const { doc, navigated } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  const cell = (binId) => doc.getElementById('isoShelf').querySelector(`[data-shelf-bin="${binId}"]`);

  // The bins to take from are marked, with how many to take.
  assert.match(cell('B-14-B1').className, /is-take/);
  assert.match(cell('B-14-B1').textContent, /3"Take 1/);
  assert.match(cell('B-14-A2').className, /is-idle/);

  // One tap asks, a second tap on the bin takes it back. Neither files anything.
  assert.equal(tapEmpty(doc, 'B-14-B1').textContent, 'It’s empty');
  doc.querySelector('button[data-tap-bin="B-14-B1"]').click();
  assert.equal(doc.getElementById('isoShelf').querySelector('button[data-quick-empty-bin="B-14-B1"]'), null);
  await settle();
  assert.equal(creates(), 0);

  // A quick double tap lands on the answer before anyone could read it, so it does not count.
  const fast = tapEmpty(doc, 'B-14-B1');
  skipped -= 400;
  fast.click();
  for (let i = 0; i < 6; i++) {
    skipped += 120;
    fast.click();
  }
  await settle();
  assert.equal(creates(), 0, 'a burst of taps files nothing');
  doc.querySelector('button[data-tap-bin="B-14-B1"]').click();

  tapEmpty(doc, 'B-14-B1').click();
  await settle();
  assert.equal(creates(), 1);
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.match(doc.getElementById('assemblyStage').textContent, /\+\$2\.30/);
  assert.match(cell('B-14-B1').className, /is-empty/);
  assert.match(cell('B-14-B1').textContent, /Empty.*System says 1.*OPS-1/);
  assert.match(cell('B-14-A2').textContent, /Take 2/);
  const ticket = () => cell('B-14-B1').querySelector('button[data-shelf-issue="OPS-1"]');
  ticket().click();
  await settle();
  assert.equal(navigated.length, 0, 'a tap left over from filing does not leave the page');
  skipped += 500;
  ticket().click();
  await settle();
  assert.equal(navigated.length, 1, 'the ticket on the bin opens in Jira');

  doc.getElementById('langEs').click();
  assert.match(cell('B-14-B1').textContent, /Vacía.*Sistema dice 1/);
  doc.getElementById('nextAssocBtn').click();
  await settle();
  assert.equal(doc.getElementById('assocPill').textContent, 'Asociado #2');
  const yes = tapEmpty(doc, 'B-14-B2');
  assert.equal(yes.textContent, 'Está vacía');
  yes.click();
  await settle();
  assert.equal(doc.getElementById('fitStatusPill').textContent, 'Sin ajuste exacto');

  // The closest lengths are buttons: picking one shows its build.
  const near = doc.getElementById('assemblyStage').querySelector('button[data-nearest="318"]');
  assert.match(near.textContent, /19-7\/8"/);
  near.click();
  assert.equal(doc.getElementById('reqInput').value, '19-7/8"');
  assert.ok(doc.querySelector('.assembly-formula'));
});

test('E2E minus and plus move the length by whole inches', async () => {
  useJira(fakeJira({ projectKey: 'OPS' }));
  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  const input = doc.getElementById('reqInput');
  doc.getElementById('stepUp').click();
  assert.equal(input.value, '21"');
  input.value = '7-1/2';
  input.dispatchEvent('input');
  doc.getElementById('stepUp').click();
  assert.equal(input.value, '8"');
  input.value = 'necesito siete y media pulgadas';
  input.dispatchEvent('input');
  doc.getElementById('stepDown').click();
  assert.equal(input.value, '7"');
  input.value = '1';
  input.dispatchEvent('input');
  doc.getElementById('stepDown').click();
  assert.equal(input.value, '1"');
});

test('E2E regression (3): UI refresh after final save failure shows Sync warning (never Jira synced)', async (t) => {
  const jira = fakeJira({ projectKey: 'OPS' });
  useJira(jira);
  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();

  const origTransact = kvs.storageApi.transact;
  let count = 0;
  t.mock.method(kvs.storageApi, 'transact', async (req) => {
    count += 1;
    if (count === 3) throw new Error('FINAL_SAVE_FAIL');
    return origTransact(req);
  });
  doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]').click();
  await settle();
  t.mock.restoreAll();

  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.ok(!/Saved in|Jira synced/i.test(doc.getElementById('syncModePill').textContent));
});

test('E2E local notSharedYet B-14-B1 after project 500 survives Refresh, Next Associate, Reset View, and flagging B-14-B2 with warning, Retry sync, and no false shared claims', async () => {
  const jira = fakeJira({ projectKey: 'OPS' });
  let failProject = false;
  useJira((call) => {
    if (failProject && call.path.startsWith('/rest/api/3/project/')) {
      return reply(500, { errorMessages: ['PROJECT_500_ERR'] });
    }
    return jira(call);
  });

  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  // Trigger project lookup 500 on B-14-B1 -> local-only exclusion
  failProject = true;
  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');

  // Server recovers and returns a good snapshot where B-14-B1 is still stocked on cycle 0
  failProject = false;

  // 1) Refresh MUST keep B-14-B1 excluded, keep warning banner & Retry Jira sync, and never claim Jira synced
  doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.equal(doc.getElementById('syncBanner').hidden, false);
  assert.match(doc.getElementById('syncBanner').textContent, /B-14-B1/);
  assert.match(doc.getElementById('syncBanner').textContent, /not synced or shared/i);
  assert.ok(doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // 2) Next Associate MUST keep B-14-B1 excluded and MUST NOT falsely claim it came from shared shelf state
  doc.getElementById('nextAssocBtn').click();
  await settle();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(doc.getElementById('assocPill').textContent, 'Associate #2');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.ok(!/resumed shared shelf state/i.test(doc.getElementById('sessionMsg').textContent));
  assert.match(doc.getElementById('sessionMsg').textContent, /local-only|locally only/i);
  assert.ok(doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // 3) Reset View MUST keep B-14-B1 excluded, warning visible, and Retry Jira sync available
  doc.getElementById('resetBtn').click();
  await settle();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(doc.getElementById('syncBanner').textContent, /B-14-B1/);
  assert.ok(doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // 4) Successfully flagging B-14-B2 MUST NOT re-enable B-14-B1 (both excluded -> honest No exact fit)
  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  await settle();
  assert.ok(doc.querySelector('button[data-issue-key="OPS-1"]'), 'B-14-B2 created OPS-1');
  assert.equal(doc.getElementById('fitStatusPill').textContent, 'No exact fit', 'B-14-B1 + B-14-B2 both excluded');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(doc.getElementById('syncBanner').textContent, /OPS-1/);
  assert.match(doc.getElementById('syncBanner').textContent, /B-14-B1/);
  assert.ok(doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // Retrying Jira sync on B-14-B1 now succeeds cleanly and transitions to Jira synced
  doc.querySelector('button[data-retry-sync-bin="B-14-B1"]').click();
  await settle();
  assert.ok(doc.querySelector('button[data-issue-key="OPS-2"]'));
  assert.equal(doc.getElementById('syncModePill').textContent, 'Saved in OPS');
  assert.equal(doc.getElementById('fitStatusPill').textContent, 'No exact fit');
});

test('E2E local notSharedYet after KVS fault or bridge throw survives snapshots, clears on authoritative server observation or verified new cycle, and never leaks across projects', async (t) => {
  const jiraOps = fakeJira({ projectKey: 'OPS' });
  const jiraOther = fakeJira({ projectKey: 'OTHER' });
  useJira((call) => {
    if (call.path.includes('/OTHER') || String(call.body?.jql || '').includes('"OTHER"') || call.body?.fields?.project?.key === 'OTHER') {
      return jiraOther(call);
    }
    return jiraOps(call);
  });

  // --- Sub-case A: Initial KVS write fault -> survives Refresh/Next/Reset/B2, then clears when another session authoritatively files B-14-B1 ---
  const sessionA = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  const sessionB = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  t.mock.method(kvs.storageApi, 'setEntity', async () => {
    throw new Error('KVS_INIT_WRITE_FAIL');
  });
  sessionA.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  t.mock.restoreAll();

  assert.equal(sessionA.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(sessionA.doc.getElementById('syncModePill').textContent, 'Check OPS');

  // All 4 actions keep B-14-B1 excluded while server still reports stocked cycle 0
  sessionA.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(sessionA.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  sessionA.doc.getElementById('nextAssocBtn').click();
  await settle();
  assert.equal(sessionA.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  sessionA.doc.getElementById('resetBtn').click();
  await settle();
  assert.equal(sessionA.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  sessionA.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  await settle();
  assert.equal(sessionA.doc.getElementById('fitStatusPill').textContent, 'No exact fit');
  assert.ok(sessionA.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // Session B authoritatively files B-14-B1 -> Session A refreshes and adopts authoritative ticket cleanly
  sessionB.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  sessionA.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(sessionA.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
  assert.equal(sessionA.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'), null);
  assert.ok(sessionA.doc.querySelector('button[data-issue-key="OPS-2"]'));

  // Restock both so OPS moves to cycle 1 cleanly
  sessionB.doc.getElementById('refreshBtn').click();
  await settle();
  sessionB.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle();
  sessionB.doc.querySelector('button[data-resolve-bin="B-14-B2"][data-resolve-outcome="restocked"]').click();
  await settle();

  // --- Sub-case B: Thrown bridge error on cycle 1 -> clears when another session completes cycle 1 -> cycle 2 ---
  let throwNextFlag = false;
  let activeProj = 'OPS';
  const sessionC = mountPackagedUi({
    withBridge: true,
    getProjectKey: () => activeProj,
    invokeOverride: async (fnKey) => {
      if (fnKey === 'flagBinEmpty' && throwNextFlag) {
        throwNextFlag = false;
        throw new Error('BRIDGE_TRANSIENT_FAILURE');
      }
      return undefined;
    },
  });
  await settle();
  assert.equal(sessionC.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  throwNextFlag = true;
  sessionC.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(sessionC.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(sessionC.doc.getElementById('syncModePill').textContent, 'Check OPS');

  // Another session flags and restocks B-14-B1 (advancing server from cycle 1 to cycle 2)
  sessionB.doc.getElementById('refreshBtn').click();
  await settle();
  sessionB.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  sessionB.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle();

  // Session C refreshes -> verified new cycle (2 !== 1) clears stale local exclusion cleanly!
  sessionC.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(sessionC.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.equal(sessionC.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
  assert.equal(sessionC.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'), null);
  assert.equal(sessionC.doc.getElementById('syncBanner').hidden, true);

  // --- Sub-case C: Project context switch (OPS -> OTHER) MUST NOT leak local exclusion ---
  throwNextFlag = true;
  sessionC.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(sessionC.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(sessionC.doc.getElementById('syncModePill').textContent, 'Check OPS');

  activeProj = 'OTHER';
  sessionC.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(sessionC.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.equal(sessionC.doc.getElementById('syncModePill').textContent, 'Saved in OTHER');
  assert.equal(sessionC.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'), null);
  assert.equal(sessionC.doc.getElementById('syncBanner').hidden, true);
});

test('E2E initial real Jira load failure suppresses default-stock recommendations until load succeeds (both error response and bridge throw)', async () => {
  const jira = fakeJira({ projectKey: 'OPS' });
  let failInit = true;
  useJira((call) => {
    if (failInit && call.path.startsWith('/rest/api/3/project/')) {
      return reply(500, { errorMessages: ['INIT_PROJECT_500'] });
    }
    return jira(call);
  });

  // 1) Initial load returns resolver { error } -> suppress default 12 + 4 + 3 recommendation!
  const view1 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  assert.equal(view1.doc.querySelector('.assembly-formula'), null, 'default-stock recommendation must be suppressed');
  assert.equal(view1.doc.getElementById('fitStatusPill').textContent, 'Shelf unverified');
  assert.equal(view1.doc.getElementById('shelfSummaryPill').textContent, 'Unverified in Jira');
  assert.equal(view1.doc.getElementById('syncModePill').textContent, 'Check JIRA');
  assert.equal(view1.doc.getElementById('syncBanner').hidden, false);
  assert.equal(view1.doc.querySelector('button[data-quick-empty-bin]'), null);
  const binBtn = view1.doc.querySelector('button[data-bin-id="B-14-B1"]');
  assert.ok(binBtn && binBtn.disabled === true, 'bin buttons disabled while shelf unverified');
  const retryLoadBtn = view1.doc.querySelector('button[data-retry-initial-load="true"]');
  assert.ok(retryLoadBtn, 'Retry Jira load button shown');

  // Toggle Spanish while unverified -> still suppressed in Spanish
  view1.doc.getElementById('langEs').click();
  assert.equal(view1.doc.querySelector('.assembly-formula'), null);
  assert.equal(view1.doc.getElementById('fitStatusPill').textContent, 'Anaquel sin verificar');
  view1.doc.getElementById('langEn').click();

  // Another associate flags B-14-B1 empty on the real server while view1 was unverified
  failInit = false;
  const view2 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  view2.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();

  // view1 retries initial Jira load -> now gets authoritative rerouted state (6 + 6 + 4 + 2-1/2), never stale 12 + 4 + 3
  view1.doc.querySelector('button[data-retry-initial-load="true"]').click();
  await settle();
  assert.equal(view1.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(view1.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
  assert.ok(view1.doc.querySelector('button[data-issue-key="OPS-1"]'));

  // 2) Initial load throws bridge error -> also suppresses default-stock recommendation
  let throwInit = true;
  const view3 = mountPackagedUi({
    withBridge: true,
    projectKey: 'OPS',
    invokeOverride: async (fnKey) => {
      if (fnKey === 'getShelfState' && throwInit) {
        throwInit = false;
        throw new Error('BRIDGE_DOWN_ON_INIT');
      }
      return undefined;
    },
  });
  await settle();
  assert.equal(view3.doc.querySelector('.assembly-formula'), null);
  assert.equal(view3.doc.getElementById('fitStatusPill').textContent, 'Shelf unverified');
  view3.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(view3.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(view3.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
});

test('E2E regression: overlapping B2 success, Refresh/Next/Reset, stale cycle advance, and stale pre-mutation Refresh while B1 flag is pending', async () => {
  // --- Case 1: B1 flag delayed -> returns 500; while pending, B2 flag succeeds -> B1 must stay excluded (No exact fit) ---
  const jira1 = fakeJira({ projectKey: 'OPS' });
  let releaseB1Lookup;
  let holdFirstB1ProjectLookup = false;
  useJira(async (call) => {
    if (holdFirstB1ProjectLookup && call.path.startsWith('/rest/api/3/project/')) {
      holdFirstB1ProjectLookup = false;
      await new Promise((r) => {
        releaseB1Lookup = r;
      });
      return reply(500, { errorMessages: ['DELAYED_B1_PROJECT_500'] });
    }
    return jira1(call);
  });

  const v1 = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();
  assert.equal(v1.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  // Tap empty B1 (in flight, waiting on releaseB1Lookup)
  holdFirstB1ProjectLookup = true;
  v1.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(typeof releaseB1Lookup, 'function', 'B1 project lookup is paused in flight');
  assert.equal(v1.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');

  // While B1 is STILL pending, tap empty B2 which succeeds and applies res.shelf
  v1.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  await settle();
  assert.ok(v1.doc.querySelector('button[data-issue-key="OPS-1"]'), 'B2 created OPS-1');
  assert.equal(v1.doc.getElementById('fitStatusPill').textContent, 'No exact fit', 'pending B1 stays excluded during B2 snapshot');

  // Release B1 -> returns 500; MUST re-find CURRENT B1 bin and keep BOTH B1 and B2 excluded!
  releaseB1Lookup();
  await settle();
  assert.equal(v1.doc.getElementById('fitStatusPill').textContent, 'No exact fit', 'B1 must NOT revert to 12+4+3 or stocked after 500');
  assert.equal(v1.doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(v1.doc.getElementById('syncBanner').textContent, /not synced or shared yet/i);
  assert.ok(v1.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // --- Case 2: B1 flag delayed -> bridge throws; while pending, Refresh + Next Associate + Reset View run ---
  const jira2 = fakeJira({ projectKey: 'OPS' });
  useJira(jira2);
  let releaseB1Throw;
  let holdB1Throw = false;
  const v2 = mountPackagedUi({
    withBridge: true,
    projectKey: 'OPS',
    invokeOverride: async (fnKey, payload) => {
      if (fnKey === 'flagBinEmpty' && payload?.binId === 'B-14-B1' && holdB1Throw) {
        holdB1Throw = false;
        await new Promise((r) => {
          releaseB1Throw = r;
        });
        throw new Error('DELAYED_BRIDGE_THROW');
      }
      return undefined;
    },
  });
  await settle();
  assert.equal(v2.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  holdB1Throw = true;
  v2.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(typeof releaseB1Throw, 'function');

  // While B1 is pending, tap Refresh, Next Associate, and Reset View
  v2.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(v2.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  v2.doc.getElementById('nextAssocBtn').click();
  await settle();
  assert.equal(v2.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.ok(!/resumed shared shelf state/i.test(v2.doc.getElementById('sessionMsg').textContent));
  v2.doc.getElementById('resetBtn').click();
  await settle();
  assert.equal(v2.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');

  // Release B1 bridge throw -> B1 MUST stay excluded on CURRENT bin (NOT 12 + 4 + 3)!
  releaseB1Throw();
  await settle();
  assert.equal(v2.doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.equal(v2.doc.getElementById('syncModePill').textContent, 'Check OPS');
  assert.match(v2.doc.getElementById('syncBanner').textContent, /not synced or shared yet/i);
  assert.ok(v2.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'));

  // --- Case 3: Delayed B1 cycle-0 failure arriving AFTER another session advanced B1 to cycle 1 + Refresh ---
  const jira3 = fakeJira({ projectKey: 'OPS' });
  useJira(jira3);
  let releaseStaleB1;
  let holdStaleB1 = false;
  const v3a = mountPackagedUi({
    withBridge: true,
    projectKey: 'OPS',
    invokeOverride: async (fnKey, payload) => {
      if (fnKey === 'flagBinEmpty' && payload?.binId === 'B-14-B1' && holdStaleB1) {
        holdStaleB1 = false;
        await new Promise((r) => {
          releaseStaleB1 = r;
        });
        return { error: 'Delayed 500 on cycle 0' };
      }
      return undefined;
    },
  });
  const v3b = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  holdStaleB1 = true;
  v3a.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  assert.equal(typeof releaseStaleB1, 'function');

  // Another session flags AND restocks B1 -> server advances to cycle 1 (stocked)
  v3b.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle();
  v3b.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle();

  // v3a refreshes -> picks up verified cycle 1 stocked state
  v3a.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(v3a.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  // Now delayed cycle-0 failure returns -> MUST NOT clobber cycle-1 stocked bin or add stale notSharedYet!
  releaseStaleB1();
  await settle();
  assert.equal(v3a.doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.equal(v3a.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
  assert.equal(v3a.doc.querySelector('button[data-retry-sync-bin="B-14-B1"]'), null);

  // --- Case 4: Stale delayed Refresh started BEFORE B2 flag must NOT overwrite B2's OPS-1 snapshot ---
  const jira4 = fakeJira({ projectKey: 'OPS' });
  useJira(jira4);
  let releaseOldRefresh;
  let holdNextRefresh = false;
  const v4 = mountPackagedUi({
    withBridge: true,
    projectKey: 'OPS',
    invokeOverride: async (fnKey) => {
      if (fnKey === 'getShelfState' && holdNextRefresh) {
        holdNextRefresh = false;
        const staleSnapshot = await resolve('getShelfState', {}, { project: { key: 'OPS' } });
        await new Promise((r) => {
          releaseOldRefresh = r;
        });
        return staleSnapshot;
      }
      return undefined;
    },
  });
  await settle();

  holdNextRefresh = true;
  v4.doc.getElementById('refreshBtn').click();
  await settle();
  assert.equal(typeof releaseOldRefresh, 'function');

  // Flag B2 while old Refresh is paused
  v4.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B2"]').click();
  await settle();
  assert.ok(v4.doc.querySelector('button[data-issue-key="OPS-1"]'));

  // Release old Refresh carrying pre-B2 stocked snapshot -> MUST be ignored, OPS-1 stays!
  releaseOldRefresh();
  await settle();
  assert.ok(v4.doc.querySelector('button[data-issue-key="OPS-1"]'), 'stale pre-mutation Refresh must not clobber OPS-1');
  assert.equal(v4.doc.getElementById('syncModePill').textContent, 'Saved in OPS');
});

test('E2E demo shelf edits drive the build, send no ticket for demo sizes, and keep stock text honest', async () => {
  const jira = fakeJira({ projectKey: 'OPS' });
  const calls = useJira(jira);
  const creates = () => calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST');
  const { doc } = mountPackagedUi({ withBridge: true, projectKey: 'OPS' });
  await settle();

  const type = (text) => {
    doc.getElementById('reqInput').value = text;
    doc.getElementById('reqInput').dispatchEvent('input');
  };
  const add = (text) => {
    doc.getElementById('addInput').value = text;
    doc.getElementById('addForm').dispatchEvent('submit');
  };
  const formula = () => doc.querySelector('.assembly-formula')?.textContent ?? null;

  type('20 in run for 3/4 pipe');
  assert.equal(formula(), null);
  assert.equal(doc.getElementById('isoShelf').querySelector('.is-take'), null);
  assert.match(doc.getElementById('assemblyStage').textContent, /only holds 1\/2" pipe/);

  type('20 inches or 24 inches');
  assert.equal(formula(), null);
  doc.querySelector('button[data-choose="384"]').click();
  assert.equal(doc.getElementById('reqInput').value, '24"');

  type('about 20 inches');
  assert.match(doc.getElementById('reqRead').textContent, /built for exactly 20"/);

  add('19-1/2');
  add('nope');
  assert.equal(doc.getElementById('addError').hidden, false);
  add('20');
  assert.equal(formula(), '20');
  tapEmpty(doc, 'DEMO-320').click();
  await settle();
  assert.equal(formula(), '12 + 4 + 3');
  assert.match(doc.getElementById('deltaBox').textContent, /no count request/);
  assert.equal(creates().length, 0, 'demo sizes never reach Jira');

  const stock = doc.querySelector('input[data-stock-bin="B-14-B1"]');
  stock.value = '0';
  stock.dispatchEvent('change');
  assert.equal(formula(), '6 + 6 + 4 + 2-1/2');
  doc.getElementById('resetBtn').click();
  await settle();
  assert.equal(formula(), '12 + 4 + 3');

  tapEmpty(doc, 'B-14-B1').click();
  await settle();
  assert.equal(creates().length, 1);
  assert.match(doc.getElementById('deltaBox').textContent, /still says 1 until someone counts it/);
  assert.match(doc.getElementById('deltaBox').textContent, /OPS-1/);
  assert.equal(doc.querySelector('input[data-stock-bin="B-14-B1"]').disabled, true);
  assert.equal(doc.querySelector('button[data-remove-bin="B-14-B1"]'), null);
});

test('E2E own shelf in Jira mode: paste, save, reload, flag, refused drop, back to demo', async () => {
  const calls = useJira(fakeJira({ projectKey: 'OPS' }));
  const first = mountPackagedUi();
  await settle();
  const $ = (ui, id) => ui.doc.getElementById(id);
  const paste = async (ui, text) => {
    $(ui, 'shelfInput').value = text;
    $(ui, 'shelfSave').click();
    await settle(20);
  };

  await paste(first, 'abc, 1, 1\n5, 1, 1');
  assert.match($(first, 'shelfMsg').textContent, /Nothing was saved\. Line 1: the length could not be read/);
  assert.equal($(first, 'shelfInput').value, 'abc, 1, 1\n5, 1, 1');

  await paste(first, '10, 3, 4.10, A-01\n5, 2, 2.50, A-02\n6, 4, 3, A-03');
  assert.equal($(first, 'shelfMsg').textContent, 'Saved. The shelf now has your 3 bins.');
  assert.equal($(first, 'opsHeading').textContent, 'Your shelf');
  assert.equal($(first, 'addForm').hidden, true);
  assert.doesNotMatch($(first, 'demoNote').textContent + $(first, 'closingSub').textContent, /demo|synthetic/i);

  // A reload, or a second person, gets the saved bins with the box filled in.
  const second = mountPackagedUi();
  await settle(20);
  assert.match($(second, 'shelfInput').value, /^10, 3, 4\.10, A-01\n/);
  $(second, 'reqInput').value = '15-1/2 inches';
  $(second, 'reqInput').dispatchEvent('input');
  assert.equal(second.doc.querySelector('.assembly-formula').textContent, '10 + 5');
  second.doc.querySelector('button[data-action="empty"][data-bin-id="A-02"]').click();
  await settle(20);
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length, 1);
  assert.match($(second, 'syncBanner').textContent, /Ticket OPS-1 opened/);

  await paste(second, '10, 3, 4.10, A-01\n6, 4, 3, A-03');
  assert.match($(second, 'shelfMsg').textContent, /Bin A-02 has an open or unfinished count request/);

  // The other screen cannot reset the open bin away either.
  $(first, 'shelfReset').click();
  await settle(20);
  assert.match($(first, 'shelfMsg').textContent, /A-02/);

  const open = second.doc.querySelector('button[data-resolve-bin="A-02"][data-resolve-outcome="restocked"]');
  open.click();
  await settle(20);
  $(second, 'shelfReset').click();
  await settle(20);
  assert.equal($(second, 'shelfMsg').textContent, 'The demo shelf is back.');
  assert.equal($(second, 'opsHeading').textContent, 'Demo shelf');
  assert.ok(second.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]'));
  assert.equal($(second, 'shelfInput').value, '');
});

const PIPE_WORDS = /pipe|nipple|coupling|inch|joint|\$|1\/2|tubo|niple|cople|pulgada/i;

test('closet: the page swaps over, says what is wrong in one line, and swaps back', async () => {
  const calls = useJira(fakeJira({ projectKey: 'OPS' }));
  const ui = mountPackagedUi();
  await settle();
  const $ = (id) => ui.doc.getElementById(id);
  assert.equal($('dial').hidden, false);
  // Pipe history from before must not show up in the closet's log.
  ui.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle(20);
  ui.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle(20);
  assert.match($('auditLog').textContent, /3"/);
  assert.equal($('closetTop').textContent, 'See an IT closet');
  $('closetBtn').click();
  await settle(20);
  assert.equal($('closetTop').textContent, 'Back to the pipe shelf');
  assert.equal($('shelfMsg').textContent, 'The IT closet is on for this project.');
  assert.equal($('reqLabel').textContent, 'IT closet');
  for (const id of ['dial', 'breakdownDetails', 'shelfInput', 'exampleChips', 'assumptionsBox', 'closetBtn']) {
    assert.equal($(id).hidden, true, id);
  }
  assert.equal(ui.doc.querySelector('.assembly-formula'), null);
  ui.doc.querySelector('button[data-tap-bin="IT-02"]').click();
  await settle(20);
  ui.doc.querySelector('button[data-action="empty"][data-bin-id="IT-02"]').click();
  await settle(20);
  assert.equal(calls.filter((c) => c.path === '/rest/api/3/issue' && c.method === 'POST').length, 2);
  assert.equal(ui.doc.querySelector('.closet-line').textContent, 'Dock. The system says 1. The shelf says 0.');
  $('nextAssocBtn').click();
  await settle(20);
  assert.match($('sessionMsg').textContent, /\(Dock\) skipped/);
  assert.doesNotMatch($('sessionMsg').textContent + ui.doc.querySelector('.replay-note').textContent, /"/);
  for (const lang of ['langEn', 'langEs']) {
    $(lang).click();
    await settle();
    for (const id of ['assemblyStage', 'isoShelf', 'queueBody', 'binsGrid', 'demoNote', 'opsHeading', 'sessionMsg', 'auditLog', 'syncBanner']) {
      assert.doesNotMatch($(id).textContent, PIPE_WORDS, `${lang} ${id}`);
    }
  }
  $('langEn').click();
  ui.doc.querySelector('button[data-resolve-bin="IT-02"][data-resolve-outcome="confirmed_zero"]').click();
  await settle(20);
  assert.equal(ui.doc.querySelector('.closet-line').textContent, 'Dock. Counted: 0. The system now says 0.');
  $('shelfReset').click();
  await settle(20);
  assert.equal($('dial').hidden, false);
  assert.equal($('shelfInput').hidden, false);
  assert.match(ui.doc.querySelector('.assembly-formula').textContent, /12 \+ 4 \+ 3/);
  assert.equal($('closetBtn').hidden, false);
  // The switch at the top does the same thing, both ways.
  $('closetTop').click();
  await settle(20);
  assert.equal($('reqLabel').textContent, 'IT closet');
  $('closetTop').click();
  await settle(20);
  assert.equal($('dial').hidden, false);
  // In Jira it can't walk away from a real count request.
  ui.doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  await settle(20);
  $('closetTop').click();
  await settle(20);
  assert.equal($('dial').hidden, false);
  assert.match($('shelfMsg').textContent, /B-14-B1/);
  ui.doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="restocked"]').click();
  await settle(20);
  $('shelfInput').value = '10, 3, 4.10, A-01\n5, 2, 2.50, A-02';
  $('shelfSave').click();
  await settle(20);
  assert.equal($('closetBtn').hidden, true);
  assert.equal($('closetTop').hidden, true);
});
