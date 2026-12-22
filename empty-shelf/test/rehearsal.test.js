'use strict';

// Verifies the reproducible one-file offline standalone rehearsal artifact
// (rehearsal/empty-shelf-local-rehearsal.html):
//   - Self-contained inline CSS + actual UI JS with ZERO external loads or @forge/bridge
//   - Explicit local simulation (never lies about Jira sync even if __bridge exists or Refresh is tapped)
//   - Proves full walkthrough: 20" -> B-14-B1 empty -> next associate Spanish -> exclude B-14-B2 ->
//     no exact fit -> verify count (0) -> restock -> reset
const test = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const { createDocumentFromHtml } = require('./helpers/dom');

const rehearsalPath = join(__dirname, '../rehearsal/empty-shelf-local-rehearsal.html');

test('rehearsal artifact is a single self-contained offline HTML file with no external loads or Jira bridge', () => {
  assert.ok(existsSync(rehearsalPath), 'rehearsal/empty-shelf-local-rehearsal.html exists');
  const html = readFileSync(rehearsalPath, 'utf8');

  assert.match(html, /<style>[\s\S]*--tape:\s*#ffcb05[\s\S]*<\/style>/, 'the page style is inlined');
  assert.match(html, /<script>[\s\S]+<\/script>/, 'actual UI bundle is inlined');
  assert.ok(!/<link\b[^>]*rel=["']stylesheet["']/i.test(html), 'no external stylesheet links');
  assert.ok(!/<script\b[^>]*\bsrc=/i.test(html), 'no external script tags');
  assert.ok(!html.includes('./art/'), 'pictures and font are inlined');
  assert.ok(!/@forge\/bridge/i.test(html), 'zero @forge/bridge code bundled in rehearsal');
  assert.ok(!/\.innerHTML\b/.test(html), 'no innerHTML used');

  const urls = (html.match(/https?:\/\/[^\s'"<>)]+/gi) || []).filter(
    (u) => u !== 'http://www.w3.org/2000/svg',
  );
  assert.deepEqual(urls, [], 'zero external URLs in standalone rehearsal');
});

// The page's clock, moved past the double-tap guard.
let skipped = 0;
class SkipDate extends Date {
  static now() {
    return Date.now() + skipped;
  }
}

test('rehearsal artifact proves full 20-inch bilingual walkthrough, refresh honesty, and never lies about Jira', () => {
  const html = readFileSync(rehearsalPath, 'utf8');
  const scriptMatch = html.match(/<script>\s*([\s\S]*?)\s*<\/script>/);
  assert.ok(scriptMatch, 'inline script extracted');

  const doc = createDocumentFromHtml(html);
  // Even if a stray host __bridge exists on window, standalone rehearsal MUST stay offline and never call it!
  let bridgeCalled = false;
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
    __bridge: {
      callBridge: async () => {
        bridgeCalled = true;
        throw new Error('Standalone rehearsal must never call Jira bridge');
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.runInNewContext(scriptMatch[1], sandbox, { filename: 'rehearsal/empty-shelf-local-rehearsal.html' });

  // 1. Starts in English 20" run with explicit offline simulation banner & honest offline copy (never lies about Jira!)
  assert.equal(bridgeCalled, false);
  assert.equal(doc.getElementById('syncModePill').textContent, 'Offline local only');
  assert.equal(doc.getElementById('syncBanner').hidden, false);
  assert.match(doc.getElementById('syncBanner').textContent, /Offline local mode/i);
  assert.ok(!/Jira synced|Saved in/i.test(doc.body.textContent));
  assert.ok(!/sync one Jira count request/i.test(doc.getElementById('pageSub').textContent));
  assert.match(doc.getElementById('pageSub').textContent, /local count request/i);
  assert.ok(!/open one shared Jira count/i.test(doc.getElementById('queueBody').textContent));
  assert.match(doc.getElementById('queueBody').textContent, /local count request/i);
  assert.match(doc.getElementById('auditLog').textContent, /Local Session Event Log/);

  // Verify Spanish offline subtitle & empty queue copy are equally honest before any mutations
  doc.getElementById('langEs').click();
  assert.ok(!/sincroniza una .*solicitud de conteo en Jira/i.test(doc.getElementById('pageSub').textContent));
  assert.match(doc.getElementById('pageSub').textContent, /solicitud local de conteo/i);
  assert.ok(!/abrir una sola solicitud de conteo en Jira/i.test(doc.getElementById('queueBody').textContent));
  assert.match(doc.getElementById('queueBody').textContent, /solicitud local de conteo/i);
  assert.match(doc.getElementById('auditLog').textContent, /sesión local/i);
  doc.getElementById('langEn').click();

  assert.equal(doc.getElementById('reqInput').value, '20"');
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.match(doc.getElementById('assemblyStage').textContent, /\$11\.55/);

  // 2. Tap the 3-inch bin on the shelf, then "It's empty"
  const tapEmpty = (binId) => {
    doc.querySelector(`button[data-tap-bin="${binId}"]`).click();
    skipped += 500;
    return doc.getElementById('isoShelf').querySelector(`button[data-quick-empty-bin="${binId}"]`);
  };
  tapEmpty('B-14-B1').click();

  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.match(doc.getElementById('assemblyStage').textContent, /\$13\.85/);
  assert.match(doc.getElementById('assemblyStage').textContent, /\+\$2\.30/);
  assert.match(doc.getElementById('isoShelf').textContent, /System says 1/);

  // 3. Refresh button in standalone rehearsal preserves local exclusion and NEVER claims Jira synced
  doc.getElementById('refreshBtn').click();
  assert.equal(bridgeCalled, false);
  assert.equal(doc.getElementById('syncModePill').textContent, 'Offline local only');
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  assert.ok(!/Jira synced|Saved in/i.test(doc.body.textContent));

  // 4. Next Associate + Spanish toggle -> Associate #2, 3" stays excluded, Spanish copy active
  doc.getElementById('nextAssocBtn').click();
  doc.getElementById('langEs').click();
  assert.equal(doc.getElementById('assocPill').textContent, 'Asociado #2');
  assert.equal(doc.getElementById('reqInput').value, '20"');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Anaquel de prueba');
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');

  // 5. Exclude B-14-B2 (2-1/2") -> honest Sin ajuste exacto (19-7/8" & 20-1/8")
  tapEmpty('B-14-B2').click();
  assert.equal(doc.getElementById('fitStatusPill').textContent, 'Sin ajuste exacto');
  assert.match(doc.getElementById('assemblyStage').textContent, /19-7\/8"/);
  assert.match(doc.getElementById('assemblyStage').textContent, /20-1\/8"/);

  // 6. Verify count (0) on B-14-B1, restock B-14-B2 & B-14-B1 -> restores 12 + 4 + 3
  doc.querySelector('button[data-resolve-bin="B-14-B1"][data-resolve-outcome="confirmed_zero"]').click();
  assert.match(doc.getElementById('queueBody').textContent, /contada: 0/);
  doc.querySelector('button[data-resolve-bin="B-14-B2"][data-resolve-outcome="restocked"]').click();
  doc.querySelector('button[data-action="restock"][data-bin-id="B-14-B1"]').click();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');

  // 7. Reset View restores clean initial state while staying honestly offline
  doc.querySelector('button[data-action="empty"][data-bin-id="B-14-B1"]').click();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '6 + 6 + 4 + 2-1/2');
  doc.getElementById('resetBtn').click();
  assert.equal(doc.querySelector('.assembly-formula').textContent, '12 + 4 + 3');
  assert.equal(doc.getElementById('assocPill').textContent, 'Asociado #1');
  assert.equal(doc.getElementById('syncModePill').textContent, 'Anaquel de prueba');
  assert.equal(bridgeCalled, false);
});
