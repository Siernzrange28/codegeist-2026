'use strict';

// Two ways to change the shelf: a store's own bins typed as text (saved per project), and
// session-only edits to the demo shelf, layered over it and never saved or sent to Jira.

const { CLOSE16, PIPE_SIZE, fmt16, parseLength } = require('./solver');

const MIN_BINS = 2;
const MAX_BINS = 12;
const MAX_PRICE_CENTS = 99999;
const MAX_TEXT = 2000;
const BIN_NAME = /^[A-Z0-9-]{1,12}$/;
const HEADER = /^(length|size|largo|longitud|medida)\b/i;

const LINE_ERRORS = {
  fields: () => 'write length, stock, price and an optional bin name',
  length: () => 'the length could not be read',
  sixteenth: () => 'use steps of 1/16"',
  stock: () => 'stock is a whole number from 0 to 20',
  price: () => 'price is from 0 to 999.99',
  name: () => 'a bin name is up to 12 letters, numbers or hyphens',
  dupLength: (e) => `same length as line ${e.other}`,
  dupName: (e) => `same bin name as line ${e.other}`,
  nameIsLength: (e) => `that bin name is the length on line ${e.other}`,
  count: () => `a shelf holds ${MIN_BINS} to ${MAX_BINS} bins`,
  tooLong: () => 'the text is too long',
};

const describeLineErrors = (errors) =>
  `Nothing was saved. ${errors
    .map((e) => `${e.line ? `Line ${e.line}: ` : ''}${LINE_ERRORS[e.code](e)}.`)
    .join(' ')}`;

const autoName = (label) => `L-${label.replace(/[/]/g, '-')}`.toUpperCase();

// One bin per line: length, stock, price, optional bin name. Returns { bins } or { errors }.
function parseShelfText(text) {
  if (typeof text !== 'string') return { errors: [{ line: 0, code: 'count' }] };
  if (text.length > MAX_TEXT) return { errors: [{ line: 0, code: 'tooLong' }] };
  const rows = [];
  const errors = [];
  let first = true;
  text.split(/\r\n|\r|\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    const line = index + 1;
    const header = first && HEADER.test(raw.trim());
    first = false;
    if (header) return;
    const fields = raw.split(/[,\t|]/).map((field) => field.trim());
    while (fields.length > 3 && !fields.at(-1)) fields.pop();
    const fail = (code, other) => errors.push({ line, code, ...(other ? { other } : {}) });
    if (fields.length < 3 || fields.length > 4) return fail('fields');
    const [lengthText, stockText, priceText, nameText = ''] = fields;
    const close = /^(close|cerrado)$/i.test(lengthText);
    const parsed = close ? { n16: CLOSE16[PIPE_SIZE] } : parseLength(lengthText);
    if (!parsed) return fail('length');
    if (parsed.rounded) return fail('sixteenth');
    if (!/^\d{1,2}$/.test(stockText) || Number(stockText) > MAX_STOCK) return fail('stock');
    const price = priceText.replace(/^\$\s*/, '');
    const priceCents = Math.round(Number(price) * 100);
    if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(price) || priceCents > MAX_PRICE_CENTS) return fail('price');
    const label = close ? 'close' : fmt16(parsed.n16);
    const binId = nameText ? nameText.toUpperCase() : autoName(label);
    if (!BIN_NAME.test(binId)) return fail('name');
    const sameLength = rows.find((row) => row.bin.n16 === parsed.n16);
    if (sameLength) return fail('dupLength', sameLength.line);
    const sameName = rows.find((row) => row.bin.binId === binId);
    if (sameName) return fail('dupName', sameName.line);
    rows.push({
      line,
      bin: { binId, label, n16: parsed.n16, close, recordedStock: Number(stockText), priceCents },
    });
    return undefined;
  });
  // A bin named like another bin's length would make "the 3 bin" mean two things.
  for (const row of rows) {
    const other = rows.find((r) => r !== row && r.bin.label.toUpperCase() === row.bin.binId);
    if (other) errors.push({ line: row.line, code: 'nameIsLength', other: other.line });
  }
  if (!errors.length && (rows.length < MIN_BINS || rows.length > MAX_BINS)) {
    errors.push({ line: rows.length > MAX_BINS ? rows[MAX_BINS].line : 0, code: 'count' });
  }
  return errors.length ? { errors } : { bins: rows.map((row) => row.bin) };
}

const formatShelfText = (bins) =>
  bins
    .map((b) => `${b.label}, ${b.initialRecordedStock ?? b.recordedStock}, ${(b.priceCents / 100).toFixed(2)}, ${b.binId}`)
    .join('\n');

// A bin in a new shelf is the same physical bin only when every saved field matches.
const isSameBin = (a, b) =>
  a.binId === b.binId &&
  a.item === b.item &&
  a.n16 === b.n16 &&
  a.close === b.close &&
  a.recordedStock === b.recordedStock &&
  a.priceCents === b.priceCents;

const MAX_STOCK = 20;
const MIN_SIZE16 = 24; // 1-1/2"; anything shorter is the close nipple
const MAX_SIZE16 = 48 * 16;
const MAX_SIZES = 12;

const createEdits = () => ({ stock: new Map(), removed: new Set(), added: [] });

// A bin with an open observation is never hidden or rewritten by a session edit.
const isUntouched = (bin) => bin.observedStatus === 'stocked' && !bin.jira;

// Synthetic price, close to the fixed catalog's curve, to the nearest 5 cents.
const priceFor = (n16) => Math.round((125 + (27.5 * n16) / 16) / 5) * 5;

function shelfBins(baseBins, edits) {
  const bins = [...baseBins, ...edits.added]
    .filter((b) => !(edits.removed.has(b.binId) && isUntouched(b)))
    .map((b) => {
      const qty = edits.stock.get(b.binId);
      if (qty === undefined) return b;
      return { ...b, recordedStock: qty, initialRecordedStock: qty };
    });
  return bins.map((b, i) => ({ ...b, shelfRow: Math.floor(i / 3), shelfCol: i % 3 }));
}

const isEdited = (edits) => edits.stock.size > 0 || edits.removed.size > 0 || edits.added.length > 0;

function setStock(edits, binId, value) {
  const text = String(value).trim();
  const qty = Number(text);
  if (!text || !Number.isInteger(qty) || qty < 0 || qty > MAX_STOCK) return false;
  edits.stock.set(binId, qty);
  return true;
}

function addSize(edits, baseBins, text) {
  const p = parseLength(text);
  if (!p) return { error: 'unreadable' };
  if (p.rounded) return { error: 'sixteenth' };
  if (p.n16 < MIN_SIZE16 || p.n16 > MAX_SIZE16) return { error: 'range' };
  const fixed = baseBins.find((b) => b.n16 === p.n16);
  if (fixed && edits.removed.has(fixed.binId)) {
    edits.removed.delete(fixed.binId);
    return { binId: fixed.binId };
  }
  const current = shelfBins(baseBins, edits);
  if (current.some((b) => b.n16 === p.n16)) return { error: 'duplicate' };
  if (current.length >= MAX_SIZES) return { error: 'full' };
  const binId = `DEMO-${p.n16}`;
  edits.added.push({
    binId,
    label: fmt16(p.n16),
    n16: p.n16,
    close: false,
    custom: true,
    recordedStock: 2,
    initialRecordedStock: 2,
    priceCents: priceFor(p.n16),
    observedStatus: 'stocked',
    cycle: 0,
    jira: null,
  });
  return { binId };
}

function removeSize(edits, bin) {
  // A demo length has no count request behind it, so it can always go.
  if (!bin.custom && !isUntouched(bin)) return false;
  edits.stock.delete(bin.binId);
  const i = edits.added.findIndex((b) => b.binId === bin.binId);
  if (i >= 0) edits.added.splice(i, 1);
  else edits.removed.add(bin.binId);
  return true;
}

module.exports = {
  MAX_BINS,
  MAX_SIZES,
  MAX_STOCK,
  MIN_BINS,
  addSize,
  createEdits,
  describeLineErrors,
  formatShelfText,
  isEdited,
  isSameBin,
  parseShelfText,
  isUntouched,
  priceFor,
  removeSize,
  setStock,
  shelfBins,
};
