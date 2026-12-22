'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseRequest } = require('../src/lib/request');
const { createInitialState, evaluateState, fmt16 } = require('../src/lib/solver');
const shelf = require('../src/lib/shelf');

const inches = (r) => (r.n16 === null ? null : r.n16 / 16);

test('the three sentences that used to fail', () => {
  const heater = parseRequest('I need to get from the wall to the water heater, about 31 inches');
  assert.deepEqual([heater.status, inches(heater), heater.approx], ['ok', 31, true]);
  const spanish = parseRequest('necesito tubo de quince pulgadas y media');
  assert.deepEqual([spanish.status, inches(spanish)], ['ok', 15.5]);
  const otherPipe = parseRequest('20 in run for 3/4 pipe');
  assert.deepEqual([otherPipe.status, otherPipe.pipe16, otherPipe.n16], ['other_pipe', 12, null]);
});

test('one length in ordinary EN/ES sentences', () => {
  for (const [text, want] of [
    ['2 ft 7 in', 31],
    ['2 pies 7 pulgadas', 31],
    ['It is roughly 2 feet and 7 inches from the valve', 31],
    ["The gap is 2' 7\"", 31],
    ['como 18 pulgadas', 18],
    ['más o menos dos pies y siete pulgadas', 31],
    ['Ocupo algo de unas treinta y una pulgadas', 31],
    ['Necesito llegar del calentador a la pared, son veintiocho pulgadas y cuarto', 28.25],
    ['del cuarto al calentador son 30 pulgadas', 30],
    ['quince y media', 15.5],
    ['15 inches and a half', 15.5],
    ['fifteen and three quarter inches', 15.75],
    ['three and five eighths inches', 3.625],
    ['veinte pulgadas y tres octavos', 20.375],
    ['un pie y tres cuartos de pulgada', null],
    ['half an inch', 0.5],
    ['media pulgada', 0.5],
    ['a foot', 12],
    ['dos pies', 24],
    ['I have a 40 gallon heater and need 31 inches', 31],
    ['I need one 20 inch run, please', 20],
    ['2 pieces of 20 inches', 20],
    ['Once I measure it: 12 inches', 12],
    ['necesito once pulgadas', 11],
    ['15,5 pulgadas', 15.5],
    ['Can you make me a 13-5/8" piece? Thanks', 13.625],
    ['one hundred and five inches', 105],
    ['I need a 30 inch run of half inch pipe', 30],
    ['1/2 pipe 20 inches', 20],
    ['I need two 12 inch nipples', 12],
    ['the 1st run is 20 inches', 20],
    ['20 pulgadas y media pulgada de tubo', 20],
    ['20 pulgadas en tubo de media', 20],
    // mixed language
    ['necesito about 31 inches por favor', 31],
    ['I need quince pulgadas y media', 15.5],
    ['quiero 2 feet y 7 pulgadas', 31],
  ]) {
    const r = parseRequest(text);
    if (want === null) assert.notEqual(r.status, 'ok', text);
    else assert.deepEqual([r.status, inches(r)], ['ok', want], text);
  }
});

test('a pipe size other than 1/2 inch never gets a build', () => {
  for (const [text, pipe] of [
    ['I need 31 inches of 3/4 pipe', 12],
    ['necesito 20 pulgadas en tubo de tres cuartos', 12],
    ['un tubo de 2 pulgadas', 32],
    ['1 inch pipe, 31 inches long', 16],
    ['tubería de 3/8, dos pies', 6],
    ['3/4 nipple 12 inches', 12],
  ]) {
    const r = parseRequest(text);
    assert.deepEqual([r.status, r.pipe16, r.n16], ['other_pipe', pipe, null], text);
    const state = createInitialState();
    state.requestText = text;
    assert.equal(evaluateState(state).current, null, text);
  }
});

test('two different run lengths are offered, never picked', () => {
  for (const [text, want] of [
    ['20 inches or 24 inches', [20, 24]],
    ['necesito 20 o 24 pulgadas', [20, 24]],
    ['20-22 inches', [20, 22]],
    ['between 2 ft and 31 inches', [24, 31]],
    ['un tramo de 15 pulgadas y otro de dos pies', [15, 24]],
  ]) {
    const r = parseRequest(text);
    assert.equal(r.status, 'choose', text);
    assert.deepEqual(r.options.map((o) => o.n16 / 16), want, text);
  }
  assert.equal(parseRequest('31 inches, yes 31 inches').status, 'ok');
});

test('nonsense, negative, zero, huge and unclear input gets no build', () => {
  for (const [text, status] of [
    ['', 'none'],
    ['   ', 'none'],
    ['hola', 'none'],
    ['purple monkey dishwasher', 'none'],
    ['necesito tubo', 'none'],
    ['I need one', 'none'],
    ['!!!???', 'none'],
    ['1/2 pipe', 'need_length'],
    ['-5 inches', 'invalid'],
    ['minus five inches', 'invalid'],
    ['menos 5 pulgadas', 'invalid'],
    ['20 - 1/2', 'invalid'],
    ['20 por 2', 'invalid'],
    ['twenty three quarters', 'invalid'],
    ['20 half', 'invalid'],
    ['1/0 inch', 'invalid'],
    ['0 inches', 'range'],
    ['cero pulgadas', 'range'],
    ['10000 inches', 'range'],
    ['9999999999999999999999 feet', 'range'],
    ['one hundred feet', 'range'],
    ['50 cm', 'metric'],
    ['2 metros', 'metric'],
  ]) {
    const r = parseRequest(text);
    assert.deepEqual([r.status, r.n16], [status, null], JSON.stringify(text));
  }
  assert.equal(parseRequest(null).status, 'none');
  assert.doesNotThrow(() => parseRequest('9 '.repeat(5000)));
});

// Independent reference: enumerate how many of each size, not paths through the solver.
function bruteForce(bins, target) {
  const sizes = bins.filter((b) => b.observedStatus === 'stocked' && b.recordedStock > 0);
  const exact = [];
  let under = null;
  let over = null;
  const counts = [];
  (function walk(i, pieces, length) {
    if (i === sizes.length) {
      if (!pieces) return;
      const total = length + (pieces - 1) * 8;
      if (total === target) {
        exact.push(sizes.flatMap((s, k) => Array(counts[k]).fill(s.label)).sort().join('+'));
      } else if (total < target) under = under === null ? total : Math.max(under, total);
      else over = over === null ? total : Math.min(over, total);
      return;
    }
    for (let c = 0; c <= Math.min(sizes[i].recordedStock, 6 - pieces); c += 1) {
      counts[i] = c;
      walk(i + 1, pieces + c, length + c * sizes[i].n16);
    }
  })(0, 0, 0);
  return { exact: exact.sort(), under, over };
}

test('solver matches brute force on randomly edited shelves', () => {
  let seed = 1221;
  const rand = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const base = createInitialState().bins;
  let withExact = 0;
  for (let round = 0; round < 250; round += 1) {
    const edits = shelf.createEdits();
    for (const bin of base) if (rand(3) === 0) shelf.setStock(edits, bin.binId, rand(21));
    if (rand(2)) shelf.removeSize(edits, base[rand(base.length)]);
    for (let k = rand(4); k > 0; k -= 1) shelf.addSize(edits, base, fmt16(24 + rand(200)));
    const bins = shelf.shelfBins(base, edits);
    if (rand(3) === 0) bins[rand(bins.length)].observedStatus = 'empty_unverified';

    const target = 24 + rand(40 * 16);
    const ev = evaluateState({ requestText: `${fmt16(target)} inches`, bins });
    const want = bruteForce(bins, target);
    const got = ev.current.solve.exact.map((b) => b.pieces.map((p) => p.label).sort().join('+')).sort();
    assert.deepEqual(got, want.exact, `round ${round}: exact builds for ${fmt16(target)}`);
    if (!want.exact.length) {
      // The solver stops extending at the first overshoot, which never hides a nearer total.
      assert.equal(ev.current.under?.total ?? null, want.under, `round ${round}: under`);
      assert.equal(ev.current.over?.total ?? null, want.over, `round ${round}: over`);
    } else {
      withExact += 1;
      const best = ev.current.best;
      assert.equal(best.pieces.length, Math.min(...want.exact.map((s) => s.split('+').length)));
      const byLabel = Object.fromEntries(bins.map((b) => [b.label, b]));
      const price = best.pieces.reduce((sum, p) => sum + byLabel[p.label].priceCents, 140 * best.joints);
      assert.equal(ev.current.priceCents, price, `round ${round}: price`);
    }
  }
  assert.ok(withExact > 50, `enough exact cases (${withExact})`);
});

test('demo shelf edits are validated and never hide an open observation', () => {
  const base = createInitialState().bins;
  const edits = shelf.createEdits();
  for (const bad of ['', '21', '-1', '1.5', 'abc']) {
    assert.equal(shelf.setStock(edits, 'B-14-A1', bad), false, `stock ${bad}`);
  }
  assert.equal(shelf.setStock(edits, 'B-14-A1', '0'), true);
  assert.equal(shelf.setStock(edits, 'B-14-A1', '20'), true);
  for (const [text, error] of [
    ['banana', 'unreadable'],
    ['-4', 'unreadable'],
    ['7.03', 'sixteenth'],
    ['1', 'range'],
    ['49', 'range'],
    ['12', 'duplicate'],
  ]) {
    assert.equal(shelf.addSize(edits, base, text).error, error, text);
  }
  assert.equal(shelf.addSize(edits, base, '7 1/16').binId, 'DEMO-113');

  const flagged = { ...base[3], observedStatus: 'empty_unverified' };
  assert.equal(shelf.removeSize(edits, flagged), false);
  assert.equal(shelf.removeSize(edits, base[3]), true);
  assert.ok(!shelf.shelfBins(base, edits).some((b) => b.binId === 'B-14-B1'));
  // Another session flags the removed bin: it comes back.
  const later = base.map((b) => (b.binId === flagged.binId ? flagged : b));
  assert.ok(shelf.shelfBins(later, edits).some((b) => b.binId === 'B-14-B1'));
  assert.equal(shelf.addSize(edits, base, '3').binId, 'B-14-B1');
  assert.equal(base[0].recordedStock, 3, 'authoritative bins are never mutated');
});

const readsAs = (cases) => {
  for (const [text, want] of cases) {
    const r = parseRequest(text);
    assert.deepEqual([r.status, inches(r)], ['ok', want], text);
  }
};
const neverBuilds = (texts) => {
  for (const text of texts) {
    const r = parseRequest(text);
    assert.notEqual(r.status, 'ok', `${text} -> ${inches(r)}`);
    assert.notEqual(r.status, 'choose', `${text} offered a length`);
  }
};

test('codes, labels and stray numbers are never a length', () => {
  neverBuilds([
    'Do you have duct tape and WD-40?',
    'SKU 402 pipe',
    'SKU402',
    'item #12',
    'part number 88',
    'model 90',
    'aisle 12',
    'bay 14',
    'sch 40 pipe',
    'PVC schedule 40',
    'tubo cedula 40',
    'pasillo 14',
    'M8 bolts',
  ]);
  readsAs([['PVC schedule 40, 20 inches', 20], ['36', 36], ['20', 20], ['I need 36', 36], ['necesito 20', 20]]);
});

test('invented trick requests ask for a length', () => {
  neverBuilds([
    'call me at 312-555-0199',
    'my number is (773) 555 0142',
    'come back on 12/21/2026',
    'it closes December 22',
    'do you have the $20 wrench',
    'is it 15 dollars?',
    'open until 9:30',
    'where is aisle 7?',
    'we have 3 in stock',
    'el articulo 402 esta agotado',
    'necesito el modelo 36',
    'la llave cuesta $12',
    'necesito 2 niples',
    'busco el pasillo 9',
    'do you sell 12-pack batteries',
    'order 5521 for Marcus at the desk',
  ]);
});

test('invented real requests still read, EN and ES', () => {
  readsAs([
    ['SKU 402, make it 20 inches', 20],
    ['aisle 12 told me to ask: 31 inches', 31],
    ['model 5000 heater, I need 18 inches', 18],
    ['call 312-555-0199 when the 24 inch run is ready', 24],
    ['ocupo 30 pulgadas para el calentador modelo 40', 30],
    ['la pieza del pasillo 3 mide dos pies', 24],
    ['dame 36', 36],
    ['2ft7in', 31],
    ['I need a 20in run', 20],
    ['necesito un pie y medio', 18],
    ['Un pie y medio', 18],
    ['a foot and a half', 18],
    ['dos pies y medio', 30],
    ['1 and a half feet', 18],
  ]);
});

test('diameter by length and material words name the pipe size', () => {
  for (const [text, pipe] of [
    ['3/4" x 10" nipple', 12],
    ['1 inch black iron pipe, 14 inches long', 16],
    ['20 inches of 1-1/2 inch PVC', 24],
    ['3/4 x 10', 12],
    ['niple de 3/4 por 12 pulgadas', 12],
    ['niple de hierro negro de 1 por 6 pulgadas', 16],
    ['tubo galvanizado de 3/4, 20 pulgadas', 12],
    ['1 inch galvanized nipple, 6 inches', 16],
    ['18 inches of 3/4 copper', 12],
    ['3/4 inch copper', 12],
    ['1 inch black iron nipple', 16],
    ['20 inch run of 3/4 inch pipe', 12],
  ]) {
    const r = parseRequest(text);
    assert.deepEqual([r.status, r.pipe16], ['other_pipe', pipe], text);
  }
  for (const [text, want] of [
    ['1/2" x 10" nipple', 10],
    ['1/2 x 10', 10],
    ['Niple de 1/2 por 12 pulgadas', 12],
    ['niple de media por doce', 12],
    ['1/2 inch black iron pipe, 14 inches long', 14],
  ]) {
    const r = parseRequest(text);
    assert.deepEqual([r.status, inches(r), r.pipe16], ['ok', want, 8], text);
  }
});

test('the first number of a range in feet is in feet too', () => {
  const lengths = (text) => parseRequest(text).options.map((o) => o.n16 / 16);
  for (const text of ['3 to 4 feet', '3 or 4 ft', 'entre 3 y 4 pies', '3 o 4 pies']) {
    assert.deepEqual(lengths(text), [36, 48], text);
  }
  assert.deepEqual(lengths('20 or 24 inches'), [20, 24]);
});

test('wide pipe, short dates, wire gauges and bare prices never become a length', () => {
  const pipes = {
    '3 inch PVC pipe': 3, '4 inch ABS pipe': 4, '2-1/2 inch PVC pipe': 2.5, 'tubo PVC de 3 pulgadas': 3,
    'tubo de 4 pulgadas': 4, '6 inch PVC pipe': 6,
  };
  for (const [text, size] of Object.entries(pipes)) {
    const r = parseRequest(text);
    assert.equal(r.status, 'other_pipe', text);
    assert.equal(r.pipe16, size * 16, text);
  }
  for (const text of [
    '12/1', '12/2', 'need it 12/2', 'necesito 12/2', '12/3', '6/2', '3/1', '19.99', '12.00', 'need 4 in blue',
    '312 555 0194',
  ]) {
    assert.ok(!['ok', 'choose'].includes(parseRequest(text).status), text);
  }
});

test('the same sizes still read as lengths when the words say so', () => {
  const lengths = {
    'a pipe 4 inches long': 4, 'a pipe 2 inches long': 2, 'un tubo de 2 pulgadas de largo': 2,
    '6 inch pipe': 6, '3 inch black nipple': 3, '4 inch nipple': 4, '20.25': 20.25, '10.33 inches': 10.3125, '12.5': 12.5,
    '13-5/8': 13.625, 'cut it to 9/16 inch': 0.5625,
  };
  for (const [text, inches] of Object.entries(lengths)) {
    const r = parseRequest(text);
    assert.equal(r.status, 'ok', text);
    assert.equal(r.n16, inches * 16, text);
  }
});
