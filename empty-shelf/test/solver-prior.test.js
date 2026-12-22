'use strict';

// Full prior word-to-pipe + empty-shelf-demo test suite + 313-point stock-cap sweep +
// ambiguous dimension guards + offline/CSP/copy hygiene checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const {
  CLOSE16,
  DEFAULT_SIZES,
  EXAMPLES,
  buildText,
  createInitialState,
  evaluateState,
  fmt16,
  fmtSignedUsd,
  fmtUsd,
  getOpenCountRequests,
  hasAmbiguousDimensions,
  markBinEmpty,
  mathText,
  parseCustomerRequest,
  parseLength,
  parseSizes,
  replayAsNextAssociate,
  resetState,
  resolveCountConfirmZero,
  restockBin,
  solve,
  switchLanguage,
} = require('../src/lib/solver');

const len = (s) => {
  const p = parseLength(s);
  return p ? p.n16 : null;
};
const reqLen = (s) => {
  const p = parseCustomerRequest(s);
  return p ? p.n16 : null;
};
const labels = (b) => b.pieces.map((p) => p.label).join(' + ');

test('part 1: original word-to-pipe parser and solver suite preserved 100%', () => {
  assert.equal(fmt16(320), '20');
  assert.equal(fmt16(72), '4-1/2');
  assert.equal(fmt16(18), '1-1/8');
  assert.equal(fmt16(8), '1/2');
  assert.equal(fmt16(326), '20-3/8');
  assert.equal(fmt16(1), '1/16');

  for (const [text, want] of [
    ['20', 320], [' 20 ', 320], ['20"', 320], ['20 in', 320], ['20 inches', 320], ['20.5', 328], ['20 1/2', 328],
    ['20-1/2', 328], ['20½', 328], ['20 and a half', 328], ['twenty and a half inches', 328], ['twenty', 320],
    ['twenty four', 384], ['20 3/8', 326], ['1/2', 8], ['.5', 8], ['three quarters', 12], ['20 and three quarters', 332],
    ['a quarter', 4], ['5 eighths', 10], ['4-1/2', 72], ["1' 8\"", 320], ['1 ft 8 in', 320], ['2 feet', 384],
    ['1 foot 8 1/2 inches', 328], ['3/16', 3], ['11/2', 88],
    ['twenty and five sixteenths', 325], ['twenty and three sixteenths', 323], ['twenty and three quarters', 332],
    ['twenty and three eighths', 326], ['twenty and one half', 328], ['thirty and one quarter', 484],
    ['forty and seven eighths', 654], ['1/2 ft 3 in', 144], ['1 1/2 ft 3 inches', 336], ['1/2 ft 6 in', 192],
    ['one and a half feet six inches', 384], ['1/2 ft', 96], ['half a foot', 96], ['1 1/2 ft', 288],
    ['one and a half feet', 288], ['two halves', 16], ['two quarters', 8], ['four quarters', 16], ['two eighths', 4],
    ['four eighths', 8], ['six eighths', 12], ['eight eighths', 16], ['twenty point five', 328],
    ['one hundred inches', 1600], ['2 quarters of an inch', 8], ['one hundred and five', 1680],
    ['one hundred and a half', 1608], ['a hundred', 1600], ['one hundred twenty', 1920], ['point five', 8],
    ['twenty-four and a half', 392], ['20 and 1/2', 328], ['half', 8], ['three and a half inches', 56],
    ['2 feet 3/4 inch', 396], ['2ft 3in', 432], ['5 ft, 8 in', 1088], ['6-foot-2', 1184], ['12-inches', 192],
    ['1 & 1/2', 24], ['a foot', 192], ['an inch', 16], ['1 ft 8', 320], ['1 ft 8 1/2', 328], ['1/2in', 8],
    ['a foot and an inch', 208], ['half an inch', 8], ['a quarter of an inch', 4],
  ]) {
    assert.equal(len(text), want, `parseLength(${JSON.stringify(text)})`);
  }

  for (const unclear of [
    'twenty three quarters', '20 half', 'twenty one half', '1.5 1/2', '5 ft ft', '3 in 4',
    'one foot and a half', 'one foot and three quarters', 'two feet and a half', '1 ft and 1/2', '2 feet 3/4',
    'a foot and a half', '1.5 hundred inches', 'one and a half hundred inches', '20 inches - 1/2 inch',
    'one inch - a half inch', '20 -1/2', '20 - 1/2', '20 plus 1/2', '20 minus a half',
  ]) {
    assert.equal(len(unclear), null, `refuses ${JSON.stringify(unclear)}`);
  }

  for (const bad of ['', '   ', 'abc', '20 1/0', 'close', '0', '-5', '20 21', '1/2/3']) {
    assert.equal(len(bad), null, `rejects ${JSON.stringify(bad)}`);
  }

  assert.equal(parseLength('20.3').rounded, true);
  assert.equal(parseLength('20.5').rounded, false);
  assert.equal(len('20.3'), 325);
  assert.deepEqual({ ...CLOSE16 }, { '1/8': 12, '1/4': 14, '3/8': 16, '1/2': 18, '3/4': 22, '1': 24, '1-1/4': 26, '1-1/2': 28, '2': 32 });

  const shelf = parseSizes(DEFAULT_SIZES, CLOSE16['1/2']);
  assert.equal(shelf.length, 12);
  assert.equal(shelf.map((s) => s.label).join(','), '12,10,8,6,5,4-1/2,4,3-1/2,3,2-1/2,1-1/2,close');
  assert.equal(shelf.at(-1).n16, 18);

  const r20 = solve(320, shelf, 8, 6);
  assert.equal(labels(r20.exact[0]), '12 + 4 + 3');
  assert.equal(r20.exact[0].joints, 2);
  assert.equal(mathText(r20.exact[0], 8), '12 + 4 + 3 = 19, plus 2 × 1/2 = 20 in');
  assert.ok(r20.exact.every((b) => b.pieces.length >= 3));
  const three = r20.exact.filter((b) => b.pieces.length === 3).map(labels);
  assert.deepEqual([...three], [
    '12 + 4 + 3', '10 + 6 + 3', '10 + 5 + 4', '8 + 6 + 5',
    '12 + 4-1/2 + 2-1/2', '8 + 8 + 3', '12 + 3-1/2 + 3-1/2', '10 + 4-1/2 + 4-1/2',
  ]);
  for (const b of r20.exact) {
    const sum = b.pieces.reduce((a, p) => a + p.n16, 0) + b.joints * 8;
    assert.equal(sum, 320);
    assert.equal(b.total, 320);
    for (let i = 1; i < b.pieces.length; i += 1) assert.ok(b.pieces[i - 1].n16 >= b.pieces[i].n16);
  }
  assert.equal(new Set(r20.exact.map(labels)).size, r20.exact.length);

  let brute = 0;
  for (let a = 0; a < shelf.length; a += 1) {
    for (let b = a; b < shelf.length; b += 1) {
      for (let c = b; c < shelf.length; c += 1) {
        if (shelf[a].n16 + shelf[b].n16 + shelf[c].n16 + 16 === 320) brute += 1;
      }
    }
  }
  assert.equal(three.length, brute);

  const r12 = solve(192, shelf, 8, 6);
  assert.equal(labels(r12.exact[0]), '12');
  assert.equal(mathText(r12.exact[0], 8), '12 in. One piece, no coupling.');
  const rClose = solve(18 + 8 + 192, shelf, 8, 6);
  assert.equal(labels(rClose.exact[0]), '12 + close');
  assert.equal(mathText(rClose.exact[0], 8), '12 + 1-1/8 = 13-1/8, plus 1 × 1/2 = 13-5/8 in');
  assert.equal(parseSizes('close, 12', CLOSE16['3/4'])[1].n16, 22);

  const small = parseSizes('12, 10', 18);
  const miss = solve(320, small, 8, 6);
  assert.equal(miss.exact.length, 0);
  assert.equal(labels(miss.under), '12');
  assert.equal(labels(miss.over), '10 + 10');
  assert.equal(miss.over.total, 328);

  assert.equal(labels(solve(320, shelf, 0, 6).exact[0]), '12 + 8');
  assert.equal(labels(solve(320, shelf, 16, 6).exact[0]), '10 + 5 + 3');
  assert.equal(parseSizes('12; 12, 4 1/2\n junk, CLOSE', 18).map((s) => s.label).join(','), '12,4-1/2,close');
  assert.equal(buildText(r20.exact[0]), '12 + 4 + 3');
  assert.ok(solve(16 * 74, shelf, 8, 6).exact.every((b) => b.pieces.length <= 6));
  assert.equal(solve(0, shelf, 8, 6).exact.length, 0);
});

test('part 2: bilingual EN/ES parsing, ambiguous dimension guards, reroute, no-exact-fit & resolution', () => {
  for (const [esText, enText, want16] of [
    ['Necesito llegar a veinte pulgadas.', 'I need a 20-inch run.', 320],
    ['Necesito llegar a veinte pulgadas por favor', 'I need a 20 inch run please', 320],
    ['Necesito un niple de 20 pulgadas', 'I need a 20 inch nipple', 320],
    ['Ocupo un tramo de veinte pulgadas', 'Looking for a 20-inch pipe run please', 320],
    ['Necesito siete y media pulgadas.', 'I need a 7-1/2 inch run.', 120],
    ['Siete pulgadas y media', 'seven and a half inches', 120],
    ['Necesito siete pulgadas.', 'I need a 7-inch run.', 112],
    ['Necesito 13-5/8 pulgadas.', 'I need a 13-5/8 inch run.', 218],
    ['Veinte pulgadas y cuarto', '20-1/4 inches', 324],
    ['Treinta y cinco pulgadas', 'thirty five inches', 560],
    ['Veinte punto cinco pulgadas', 'twenty point five inches', 328],
    ['Un pie y ocho pulgadas', '1 foot 8 inches', 320],
  ]) {
    assert.equal(reqLen(esText), want16, `ES: ${esText}`);
    assert.equal(reqLen(enText), want16, `EN: ${enText}`);
  }

  for (const ex of EXAMPLES) {
    assert.equal(parseCustomerRequest(ex.es).n16, parseCustomerRequest(ex.en).n16, ex.id);
  }

  for (const bad of ['', 'hola', 'necesito tubo', '20 menos 1/2', '20 por 2', '20 - 1/2 pulgadas']) {
    assert.equal(reqLen(bad), null, `rejects ${JSON.stringify(bad)}`);
  }
  assert.equal(reqLen('un pie y medio'), 288, 'half a foot, as in one and a half feet');

  // A stated 1/2" pipe size is not a second length; two different lengths still are.
  for (const [text, want16] of [
    ['20 inches, 1/2 inch pipe', 320],
    ['20 pulgadas, tubo de 1/2', 320],
    ['20 inches of 1/2 pipe', 320],
    ['20 pulgadas de tubo de 1/2', 320],
    ['1/2 pipe 20 inches', 320],
    ['tubo de 1/2 de 20 pulgadas', 320],
    ['2 feet of 1/2 inch pipe', 384],
  ]) {
    assert.equal(hasAmbiguousDimensions(text), false, `not ambiguous: ${text}`);
    assert.equal(reqLen(text), want16, text);
  }
  for (const ambig of ['20 inches, 1/2 inch', '20 pulgadas, 1/2 pulgada']) {
    assert.equal(hasAmbiguousDimensions(ambig), true, `ambiguous: ${ambig}`);
    assert.equal(reqLen(ambig), null, `refuses ambiguous: ${ambig}`);
  }

  const roundedReq = parseCustomerRequest('20.03"');
  assert.ok(roundedReq && roundedReq.n16 === 320 && roundedReq.rounded === true);

  const st = createInitialState();
  assert.equal(st.lang, 'en');
  assert.equal(st.requestText, 'I need a 20-inch run.');
  const ev0 = evaluateState(st);
  assert.equal(buildText(ev0.current.best), '12 + 4 + 3');
  assert.equal(ev0.current.priceCents, 1155);
  assert.equal(fmtUsd(ev0.current.priceCents), '$11.55');

  switchLanguage(st, 'es');
  assert.equal(st.requestText, 'Necesito llegar a veinte pulgadas.');
  assert.equal(buildText(evaluateState(st).current.best), '12 + 4 + 3');
  switchLanguage(st, 'en');
  assert.equal(buildText(evaluateState(st).current.best), '12 + 4 + 3');

  const bin3 = st.bins.find((b) => b.label === '3');
  assert.equal(bin3.recordedStock, 1);
  const f1 = markBinEmpty(st, '3');
  assert.equal(f1.createdRequest, true);
  assert.equal(bin3.recordedStock, 1);

  const ev1 = evaluateState(st);
  assert.equal(buildText(ev1.current.best), '6 + 6 + 4 + 2-1/2');
  assert.equal(ev1.current.priceCents, 1385);
  assert.equal(fmtSignedUsd(ev1.delta.priceDiffCents), '+$2.30');

  assert.equal(markBinEmpty(st, '3').createdRequest, false);
  assert.equal(getOpenCountRequests(st).length, 1);

  const evReplay = replayAsNextAssociate(st);
  assert.equal(buildText(evReplay.current.best), '6 + 6 + 4 + 2-1/2');

  markBinEmpty(st, '2-1/2');
  const evNone = evaluateState(st);
  assert.equal(evNone.current.best, null);
  assert.equal(evNone.current.under.total, 318);
  assert.equal(evNone.current.over.total, 322);

  for (const secondEmpty of ['4', '6']) {
    const probe = createInitialState();
    markBinEmpty(probe, '3');
    markBinEmpty(probe, secondEmpty);
    assert.equal(evaluateState(probe).current.best, null);
  }

  assert.equal(resolveCountConfirmZero(st, 'CR-01'), true);
  assert.equal(bin3.recordedStock, 0);
  assert.equal(resolveCountConfirmZero(st, 'CR-01'), false);

  assert.equal(restockBin(st, '2-1/2'), true);
  assert.equal(restockBin(st, '3'), true);
  assert.equal(buildText(evaluateState(st).current.best), '12 + 4 + 3');

  markBinEmpty(st, '3');
  resetState(st);
  assert.equal(buildText(evaluateState(st).current.best), '12 + 4 + 3');
});

test('part 3: 313-point stock-cap invariant sweep across 1" to 40" in 1/8" steps', () => {
  function assertWithinStockCaps(build, bins, ctx) {
    if (!build) return;
    const counts = {};
    for (const p of build.pieces) counts[p.label] = (counts[p.label] || 0) + 1;
    for (const [label, usedQty] of Object.entries(counts)) {
      const bin = bins.find((b) => b.label === label);
      assert.ok(bin, `${ctx}: bin ${label} exists`);
      assert.ok(usedQty <= bin.recordedStock, `${ctx}: used ${usedQty} of ${label}" > stock ${bin.recordedStock}`);
    }
  }

  const probe = createInitialState();
  probe.requestText = '13"';
  assert.equal(buildText(evaluateState(probe).current.best), '4 + 4 + 4');

  probe.requestText = '6-1/2"';
  const ev65 = evaluateState(probe);
  if (ev65.current.best) assert.notEqual(buildText(ev65.current.best), '3 + 3');

  probe.requestText = '14-1/2"';
  const ev145 = evaluateState(probe);
  if (ev145.current.best) assert.notEqual(buildText(ev145.current.best), '4 + 3 + 3 + 3');

  let sweepCount = 0;
  for (let n16 = 16; n16 <= 40 * 16; n16 += 2) {
    probe.requestText = `${fmt16(n16)}"`;
    const ev = evaluateState(probe);
    assert.equal(ev.parsed.n16, n16);
    for (const b of ev.current.solve.exact) assertWithinStockCaps(b, probe.bins, `sweep ${fmt16(n16)}" exact`);
    assertWithinStockCaps(ev.current.under, probe.bins, `sweep ${fmt16(n16)}" under`);
    assertWithinStockCaps(ev.current.over, probe.bins, `sweep ${fmt16(n16)}" over`);
    assertWithinStockCaps(ev.baseline.best, probe.bins, `sweep ${fmt16(n16)}" baseline`);
    sweepCount += 1;
  }
  assert.equal(sweepCount, 313);
});

test('part 4: static offline, security, CSP and copy hygiene on Custom UI sources', () => {
  const root = join(__dirname, '..');
  const html = readFileSync(join(root, 'static/empty-shelf/src/index.html'), 'utf8');
  const css = readFileSync(join(root, 'static/empty-shelf/src/styles.css'), 'utf8');
  const appJs = readFileSync(join(root, 'static/empty-shelf/src/app.js'), 'utf8');
  const views = ['bin-view.js', 'run-view.js'].map((f) => readFileSync(join(root, 'static/empty-shelf/src', f), 'utf8')).join('\n');
  const combined = `${html}\n${css}\n${appJs}\n${views}`;

  const urls = (combined.match(/https?:\/\/[^\s'"<>)]+/gi) || []).filter(
    (u) => u !== 'http://www.w3.org/2000/svg',
  );
  assert.deepEqual(urls, [], 'zero external URLs in UI sources');
  assert.ok(!/\.innerHTML\b/.test(combined), 'no innerHTML used');
  assert.ok(!/<style\b/i.test(html), 'no inline <style> in index.html');
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), 'no inline <script> in index.html');
  assert.ok(css.includes('prefers-reduced-motion'), 'respects prefers-reduced-motion');
  assert.ok(/\.item-table\s+td\.num[^{]*\{[^}]*white-space:\s*nowrap/.test(css));
  assert.ok(!/Which question do customers ask/i.test(combined), 'no irrelevant footer question');
  assert.ok(!/Qué pregunta le hacen los clientes/i.test(combined), 'no irrelevant Spanish footer question');
  assert.ok(!/astm/i.test(combined), 'no unsupported ASTM claims in UI');
  assert.ok(!/home\s*depot/i.test(combined), 'zero employer branding');
  assert.ok(!/casillero/i.test(combined), 'uses natural Spanish "gaveta"');
  assert.ok(!/Disponibilidad vista/i.test(combined), 'uses natural Spanish "En anaquel"');
  assert.ok(!/made-up/i.test(combined), 'uses plain English "assembled"');

  const tapFn = appJs.match(/          tap: \(\) => \{[\s\S]*?\n          \},/);
  assert.ok(tapFn, 'the first tap on a bin found');
  assert.ok(!/handleFlagEmpty|handleResolve|markBinEmpty|restockBin/.test(tapFn[0]), 'one tap never changes stock');
});
