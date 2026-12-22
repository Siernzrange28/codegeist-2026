'use strict';

// Fix list B: the empty count list names the real button, the Spanish matches the English,
// and the main screen says which pipe it is, only on the pipe demo shelf.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const { createDocumentFromHtml } = require('./helpers/dom');
const { fakeJira, resolve, useJira } = require('./helpers/forge');
const { I18N } = require('../static/empty-shelf/src/app');

const distDir = join(__dirname, '../static/empty-shelf/dist');
const settle = async (turns = 20) => {
  for (let i = 0; i < turns; i += 1) await new Promise((r) => setImmediate(r));
};

function mount({ withBridge = true } = {}) {
  const doc = createDocumentFromHtml(readFileSync(join(distDir, 'index.html'), 'utf8'));
  const __bridge = withBridge
    ? {
        callBridge: async (method, payload) => {
          if (method === 'invoke') return resolve(payload.functionKey, payload.payload, { project: { key: 'OPS' } });
          if (method === 'getContext') return { extension: { project: { key: 'OPS' } } };
          return undefined;
        },
      }
    : undefined;
  const sandbox = { document: doc, console, setTimeout, clearTimeout, Promise, URL, URLSearchParams, Map, Set,
    Date, Math, JSON, Object, Array, Number, String, Boolean, RegExp, Error, __bridge };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(join(distDir, 'app.js'), 'utf8'), sandbox);
  return doc;
}

test('the empty count list tells you to tap the button that is really there', () => {
  for (const lang of ['en', 'es']) {
    const t = I18N[lang];
    for (const line of [t.queueEmptyJira, t.queueEmptyOffline]) {
      assert.ok(line.includes(`"${t.itsEmpty}"`), `${lang}: ${line}`);
      assert.ok(!line.includes(`"${t.btnBinEmpty}"`), `${lang}: ${line}`);
    }
  }
});

test('Spanish pretend mode says what the English says, in plain words', () => {
  const es = I18N.es;
  assert.equal(es.syncOffline, 'Anaquel de prueba');
  assert.equal(es.offlineBanner, 'Anaquel de prueba. Existencias y precios inventados. Nada va a Jira.');
  const words = Object.values(es).filter((v) => typeof v === 'string').join('\n');
  assert.doesNotMatch(words, /sin conexión|sintétic[oa] B-14|—/);
  assert.doesNotMatch(es.sessionInitOffline + es.sessionInitJira('OPS'), /sintético|Forge/);
});

test('"How long?" says 1/2" black pipe on the pipe demo shelf, in both languages', async () => {
  const doc = mount({ withBridge: false });
  await settle();
  const kind = doc.getElementById('pipeKind');
  assert.equal(kind.hidden, false);
  assert.equal(kind.textContent, '1/2" black pipe');
  doc.getElementById('langEs').click();
  assert.equal(kind.textContent, 'Tubo negro de 1/2"');
});

test('the closet and somebody\'s own bins do not say black pipe', async () => {
  useJira(fakeJira({ projectKey: 'OPS' }));
  const doc = mount();
  await settle();
  assert.equal(doc.getElementById('pipeKind').hidden, false);
  doc.getElementById('closetBtn').click();
  await settle();
  assert.equal(doc.getElementById('pipeKind').hidden, true, 'closet');
  doc.getElementById('shelfReset').click();
  await settle();
  doc.getElementById('shelfInput').value = '10, 3, 4.10, A-01\n5, 2, 2.50, A-02';
  doc.getElementById('shelfSave').click();
  await settle();
  assert.equal(doc.getElementById('shelfMsg').textContent, 'Saved. The shelf now has your 2 bins.');
  assert.equal(doc.getElementById('pipeKind').hidden, true, 'own bins');
});
