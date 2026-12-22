'use strict';

// The Inventory tab: counting, the read-only server answer, the pretend shelf and the screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const { createDocumentFromHtml } = require('./helpers/dom');
const { fakeJira, reply, resolve, useJira } = require('./helpers/forge');
const { DAY_MS, pretendHistory, summarize } = require('../src/lib/audit');
const { CLOSET_BINS } = require('../src/lib/closet');

const dist = join(__dirname, '../static/empty-shelf/dist');
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const js = readFileSync(join(dist, 'app.js'), 'utf8');
const settle = async () => {
  for (let i = 0; i < 40; i += 1) await new Promise((r) => setImmediate(r));
};

let skipped = 0;
class SkipDate extends Date {
  static now() {
    return Date.now() + skipped;
  }
}

function mount({ jira = true, invoke } = {}) {
  const doc = createDocumentFromHtml(html);
  const sandbox = { document: doc, console, setTimeout, clearTimeout, Date: SkipDate };
  if (jira) {
    sandbox.__bridge = {
      callBridge: async (method, payload) => {
        if (method !== 'invoke') return undefined;
        const own = await invoke?.(payload.functionKey);
        return own !== undefined ? own : resolve(payload.functionKey, payload.payload);
      },
    };
  }
  sandbox.window = sandbox.self = sandbox.globalThis = sandbox;
  vm.runInNewContext(js, sandbox);
  return doc;
}

const byId = (doc, id) => doc.getElementById(id);
const screen = (doc) => byId(doc, 'inventoryView').textContent;
const tapEmpty = (doc, binId) => {
  doc.querySelector(`button[data-tap-bin="${binId}"]`).click();
  skipped += 500;
  byId(doc, 'isoShelf').querySelector(`button[data-quick-empty-bin="${binId}"]`).click();
};

test('summarize: longest wait first, repeats need two inside 90 days, off-shelf bins kept', () => {
  const now = Date.parse('2026-12-22T12:00:00Z');
  const at = (days) => new Date(now - days * DAY_MS).toISOString();
  const out = summarize({
    now,
    bins: [{ binId: 'A-1', label: '10' }, { binId: 'A-2', label: '8' }],
    waiting: [{ binId: 'A-2', since: at(1) }, { binId: 'A-1', since: at(3) }],
    flags: [
      { binId: 'a-1', at: at(80) },
      { binId: 'a-1', at: at(2) },
      { binId: 'a-2', at: at(100) },
      { binId: 'a-2', at: at(1) },
      ...[50, 40, 30].map((d) => ({ binId: 'gone', at: at(d) })),
    ],
    outcomes: { 'A-1': { outcome: 'restocked', at: at(10) } },
  });
  assert.deepEqual(out.waiting.map((w) => w.binId), ['A-1', 'A-2']);
  assert.deepEqual(out.repeats.map((r) => [r.binId, r.count, r.onShelf, r.outcome]), [
    ['GONE', 3, false, null],
    ['A-1', 2, true, null],
  ]);
  assert.ok(pretendHistory(CLOSET_BINS, now).flags.length > 0);
});

test('empty project: nothing to count, nothing repeats, and only reads', async () => {
  const calls = useJira(fakeJira());
  const res = await resolve('getInventory');
  assert.deepEqual([res.waiting, res.repeats, res.capped, res.historyMissing], [[], [], false, false]);
  assert.ok(calls.every((c) => c.method === 'GET' || c.path === '/rest/api/3/search/jql'));
});

test('a waiting bin carries the reporter and says when Jira closed it without a count', async () => {
  const jira = fakeJira();
  useJira(jira);
  const filed = await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0, targetN16: 320 });
  const issue = jira.findIssue(filed.issueKey);
  issue.fields.reporter = { displayName: 'Alana Reyes' };
  let res = await resolve('getInventory');
  assert.equal(res.waiting.length, 1);
  assert.deepEqual(
    [res.waiting[0].by, res.waiting[0].ticket, res.waiting[0].ticketKey],
    ['Alana Reyes', 'open', filed.issueKey],
  );
  issue.fields.status = { name: 'Done', statusCategory: { key: 'done' } };
  res = await resolve('getInventory');
  assert.equal(res.waiting[0].ticket, 'closed');
});

test('a refused ticket or search shows what came back and says what is missing', async () => {
  const jira = fakeJira();
  useJira(jira);
  await resolve('flagBinEmpty', { binId: 'B-14-B1', expectedCycle: 0, targetN16: 320 });
  useJira((call) => (/\/issue\/|search/.test(call.path) ? reply(500, {}) : jira(call)), { keepStorage: true });
  const res = await resolve('getInventory');
  assert.equal(res.waiting[0].ticket, 'unread');
  assert.equal(res.ticketsMissing, true);
  assert.equal(res.historyMissing, true);
});

test('history pages through Jira, stops at 300, skips bins that already showed zero', async () => {
  const jira = fakeJira();
  let served = 0;
  useJira((call) => {
    if (!call.path.endsWith('/search/jql')) return jira(call);
    const issues = Array.from({ length: call.body.maxResults }, () => {
      served += 1;
      const zero = served <= 100;
      return {
        id: String(served),
        fields: {
          labels: ['empty-shelf', `es-bin-${zero ? 'zero' : 'old-1'}`],
          created: new Date(Date.now() - 1000).toISOString(),
          description: { content: [{ text: `The system says ${zero ? 0 : 2}.` }] },
        },
      };
    });
    return reply(200, { issues, nextPageToken: 'more', isLast: false });
  });
  const res = await resolve('getInventory');
  assert.equal(served, 300);
  assert.equal(res.capped, true);
  assert.deepEqual(res.repeats.map((r) => [r.binId, r.count, r.onShelf]), [['OLD-1', 200, false]]);
});

test('pretend shelf: past history, a live flag, Count goes to that request, Spanish reads right', () => {
  const doc = mount({ jira: false });
  assert.equal(byId(doc, 'inventoryView').hidden, true);
  byId(doc, 'tabInventory').click();
  assert.match(screen(doc), /Nothing to count\./);
  assert.match(screen(doc), /Reported empty 4 times since/);
  byId(doc, 'tabShelf').click();
  tapEmpty(doc, 'B-14-A1');
  byId(doc, 'tabInventory').click();
  assert.match(screen(doc), /1 bin needs a count\. It has waited less than an hour\./);
  assert.match(screen(doc), /Reported empty 5 times since .*Last time today\./);
  byId(doc, 'inventoryView').querySelector('button[data-count-bin="B-14-A1"]').click();
  assert.equal(byId(doc, 'shelfView').hidden, false);
  assert.equal(byId(doc, 'queueDetails').open, true);
  assert.ok(byId(doc, 'queueBody').querySelector('div[data-queue-bin="B-14-A1"]'));
  byId(doc, 'langEs').click();
  byId(doc, 'tabInventory').click();
  assert.match(screen(doc), /Falta contar 1 gaveta\./);
});

test('pretend IT closet reads items, not lengths', async () => {
  const doc = mount({ jira: false });
  byId(doc, 'closetBtn').disabled = false;
  byId(doc, 'closetBtn').click();
  await settle();
  byId(doc, 'tabInventory').click();
  assert.match(screen(doc), /Bin IT-01, Laptop/);
  assert.ok(!screen(doc).includes('"'));
});

test('Jira screen: empty project offers a labelled example; a failed read can be retried', async () => {
  useJira(fakeJira());
  let broken = true;
  const doc = mount({ invoke: (key) => (key === 'getInventory' && broken ? { error: 'Jira is busy.' } : undefined) });
  await settle();
  byId(doc, 'tabInventory').click();
  await settle();
  assert.match(screen(doc), /This list could not be read\./);
  broken = false;
  byId(doc, 'inventoryView').querySelector('button').click();
  await settle();
  assert.match(screen(doc), /Nothing to count\./);
  assert.ok(!screen(doc).includes('Reported empty '));
  byId(doc, 'inventoryView').querySelector('button[data-example="on"]').click();
  assert.match(screen(doc), /This is a pretend example\. None of it is in Jira\./);
  assert.match(screen(doc), /Reported empty 4 times/);
});
