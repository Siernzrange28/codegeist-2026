'use strict';

const { parseRequest } = require('./request');

// =============================================================================
// Empty Shelf shared deterministic solver, bilingual EN/ES parser & catalog
// Reused from the tested word-to-pipe + empty-shelf-demo engine.
// All lengths are whole numbers of sixteenths of an inch, so sums are exact.
// =============================================================================

const CLOSE16 = {
  '1/8': 12,
  '1/4': 14,
  '3/8': 16,
  '1/2': 18,
  '3/4': 22,
  '1': 24,
  '1-1/4': 26,
  '1-1/2': 28,
  '2': 32,
};
const DEFAULT_SIZES = '12, 10, 8, 6, 5, 4-1/2, 4, 3-1/2, 3, 2-1/2, 1-1/2, close';
const WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const UNICODE_FRACS = {
  '½': '1/2', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8',
};

function gcd(a, b) {
  while (b) {
    [a, b] = [b, a % b];
  }
  return a;
}

function fmt16(n) {
  const neg = n < 0;
  n = Math.abs(n);
  const whole = Math.floor(n / 16);
  const rest = n % 16;
  let s;
  if (!rest) {
    s = String(whole);
  } else {
    const g = gcd(rest, 16);
    const f = `${rest / g}/${16 / g}`;
    s = whole ? `${whole}-${f}` : f;
  }
  return (neg ? '-' : '') + s;
}

function wordsToDigits(s) {
  const tens = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
  const units = 'one|two|three|four|five|six|seven|eight|nine';
  s = s.replace(new RegExp(`\\b(${tens})[\\s-]+(${units})\\b`, 'g'), (m, t, u) => String(WORDS[t] + WORDS[u]));
  return s.replace(new RegExp(`\\b(${Object.keys(WORDS).join('|')})\\b`, 'g'), (m, w) => String(WORDS[w]));
}

const DEN = {
  half: 2, halves: 2, quarter: 4, quarters: 4, eighth: 8, eighths: 8, sixteenth: 16, sixteenths: 16,
};
const FRAC_WORD = 'halves|half|quarters|quarter|eighths|eighth|sixteenths|sixteenth';

function readQty(s) {
  const m = s.trim().match(/^(?:(?:(\d+)(?:\s+|-))?(\d+)\s*\/\s*(\d+)|(\d+(?:\.\d+)?|\.\d+))$/);
  if (!m) return null;
  if (m[4] !== undefined) return parseFloat(m[4]);
  const den = parseInt(m[3], 10);
  if (!den) return null;
  return (m[1] !== undefined ? parseInt(m[1], 10) : 0) + parseInt(m[2], 10) / den;
}

function parseLength(input) {
  if (input == null) return null;
  let s = String(input).toLowerCase().trim();
  if (!s) return null;
  s = s.replace(/[½¼¾⅛⅜⅝⅞]/g, (c) => ` ${UNICODE_FRACS[c]}`);
  if (/\s-|-\s|\+|\b(?:minus|less|plus|times)\b/.test(s)) return null;
  if (/,/.test(s) && !/^(?:[^,]+(?:\bfeet\b|\bfoot\b|\bft\b\.?|['′’]))\s*,\s*(?![^,]*(?:\bfeet\b|\bfoot\b|\bft\b\.?|['′’]))[^,]+$/.test(s)) {
    return null;
  }
  s = s.replace(/&/g, ' and ').replace(/,/g, ' ');
  s = s.replace(/(\d)-(?=[a-z])/g, '$1 ').replace(/([a-z])-(?=\d)/g, '$1 ');
  s = s.replace(/(\d)(?=[a-z])/g, '$1 ').replace(/([a-z])(?=\d)/g, '$1 ');
  s = s.replace(/(^|\band\s+)an?\s+(?=(?:foot|inch)\b)/g, '$11 ');
  s = wordsToDigits(s);
  s = s.replace(new RegExp(`\\ban?\\s+(${FRAC_WORD})\\b`, 'g'), (m, w) => `1/${DEN[w]}`);
  s = s.replace(
    /(^|[^\d./])\b(\d+|a)\s+hundred\b(?:\s+(?:and\s+)?(\d{1,2})\b(?!\s*(?:\/|\.|point|hal|quarter|eighth|sixteenth)))?/g,
    (m, pre, h, r) => pre + String((h === 'a' ? 1 : parseInt(h, 10)) * 100 + (r ? parseInt(r, 10) : 0)),
  );
  let unclear = false;
  s = s.replace(new RegExp(`\\b(\\d+)\\s+(${FRAC_WORD})\\b`, 'g'), (m, n, w) => {
    if (parseInt(n, 10) > DEN[w]) unclear = true;
    return `${n}/${DEN[w]}`;
  });
  if (unclear) return null;
  s = s.replace(new RegExp(`\\b(${FRAC_WORD})\\b`, 'g'), (m, w) => ` 1/${DEN[w]}`);
  s = s.replace(/(\d*)\s*\bpoint\b((?:\s*\d)+)/g, (m, a, d) => `${a}.${d.replace(/\s+/g, '')}`);
  s = s.replace(/\b(?:and|of|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
  let feet = 0;
  const fm = s.match(/^(.*?)\s*(?:\bfeet\b|\bfoot\b|\bft\b\.?|['′’])(.*)$/);
  if (fm) {
    feet = readQty(fm[1]);
    if (feet == null) return null;
    s = fm[2];
  }
  const inchMark = /\binches\b|\binch\b|\bin\b\.?|["″”]/;
  const inchMatches = s.match(new RegExp(inchMark.source, 'g'));
  if (inchMatches && inchMatches.length > 1) return null;
  const saidInches = Boolean(inchMatches);
  s = s.replace(new RegExp(inchMark.source, 'g'), ' ').replace(/\s+/g, ' ').trim();
  if (fm && !saidInches && /^\d+\s*\/\s*\d+$/.test(s)) return null;
  let inches = 0;
  if (s) {
    inches = readQty(s);
    if (inches == null) return null;
  } else if (!fm) {
    return null;
  }
  const x = (feet * 12 + inches) * 16;
  const n16 = Math.round(x);
  if (!Number.isFinite(x) || n16 <= 0 || n16 > 16 * 600) return null;
  return { n16, rounded: Math.abs(x - n16) > 1e-6 };
}

function parseSizes(text, close16) {
  const out = [];
  const seen = new Set();
  for (const raw of String(text || '').split(/[,;\n]+/)) {
    const tok = raw.trim();
    if (!tok) continue;
    let item;
    if (/^close$/i.test(tok)) {
      item = { label: 'close', n16: close16, close: true };
    } else {
      const p = parseLength(tok);
      if (!p) continue;
      item = { label: fmt16(p.n16), n16: p.n16, close: false };
    }
    if (seen.has(item.label)) continue;
    seen.add(item.label);
    out.push(item);
  }
  return out.sort((a, b) => b.n16 - a.n16);
}

function repeatsOf(pieces) {
  const c = {};
  for (const p of pieces) c[p.label] = (c[p.label] || 0) + 1;
  return Object.entries(c).filter(([, n]) => n > 1);
}

function cmpDesc(a, b) {
  for (let i = 0; i < a.pieces.length; i += 1) {
    const d = b.pieces[i].n16 - a.pieces[i].n16;
    if (d) return d;
  }
  return 0;
}

function solve(target, sizes, coupling, maxPieces) {
  maxPieces = maxPieces || 6;
  const S = sizes.filter((s) => s.n16 > 0).slice().sort((a, b) => b.n16 - a.n16);
  const exact = [];
  let under = null;
  let over = null;
  const pick = [];
  function consider(total) {
    const b = { pieces: pick.map((i) => S[i]), total, joints: pick.length - 1 };
    if (total === target) {
      exact.push(b);
    } else if (total < target) {
      if (!under || total > under.total || (total === under.total && b.pieces.length < under.pieces.length)) {
        under = b;
      }
    } else if (!over || total < over.total || (total === over.total && b.pieces.length < over.pieces.length)) {
      over = b;
    }
  }
  function dfs(start, sum) {
    for (let i = start; i < S.length; i += 1) {
      pick.push(i);
      const total = sum + S[i].n16 + (pick.length - 1) * coupling;
      consider(total);
      if (total < target && pick.length < maxPieces) dfs(i, sum + S[i].n16);
      pick.pop();
    }
  }
  if (target > 0 && coupling >= 0) dfs(0, 0);
  const repeats = (b) => b.pieces.length - new Set(b.pieces.map((p) => p.label)).size;
  const odd = (b) => b.pieces.filter((p) => p.close || p.n16 % 16).length;
  exact.sort((a, b) => a.pieces.length - b.pieces.length || repeats(a) - repeats(b) || odd(a) - odd(b) || cmpDesc(a, b));
  return { exact, under, over };
}

function buildText(b) {
  return b.pieces.map((p) => p.label).join(' + ');
}

function mathText(b, coupling) {
  const nipples = b.total - b.joints * coupling;
  const parts = b.pieces.map((p) => (p.close ? fmt16(p.n16) : p.label)).join(' + ');
  if (!b.joints) return `${parts} in. One piece, no coupling.`;
  return `${parts} = ${fmt16(nipples)}, plus ${b.joints} × ${fmt16(coupling)} = ${fmt16(b.total)} in`;
}

// =============================================================================
// 2. CUSTOMER REQUEST (EN + ES sentences) — see ./request.js
// =============================================================================
function parseCustomerRequest(input) {
  const r = parseRequest(input);
  return r.status === 'ok' ? { n16: r.n16, rounded: r.rounded } : null;
}

// True when two different run lengths were found and the associate has to pick one.
function hasAmbiguousDimensions(input) {
  return parseRequest(input).status === 'choose';
}

// =============================================================================
// 3. SYNTHETIC CATALOG & SINGLE SHARED OPERATIONS STATE
// =============================================================================
const PIPE_SIZE = '1/2';
const COUPLING16 = 8; // +1/2 in per coupling
const MAX_PIECES = 6;
const COUPLING_PRICE_CENTS = 140; // $1.40 synthetic

const SYNTHETIC_CATALOG = [
  { binId: 'B-14-A1', label: '12', n16: 192, close: false, recordedStock: 3, priceCents: 460, shelfRow: 0, shelfCol: 0 },
  { binId: 'B-14-A2', label: '6', n16: 96, close: false, recordedStock: 6, priceCents: 280, shelfRow: 0, shelfCol: 1 },
  { binId: 'B-14-A3', label: '4', n16: 64, close: false, recordedStock: 4, priceCents: 220, shelfRow: 0, shelfCol: 2 },
  { binId: 'B-14-B1', label: '3', n16: 48, close: false, recordedStock: 1, priceCents: 195, shelfRow: 1, shelfCol: 0, lastPieceNote: true },
  { binId: 'B-14-B2', label: '2-1/2', n16: 40, close: false, recordedStock: 2, priceCents: 185, shelfRow: 1, shelfCol: 1 },
  { binId: 'B-14-B3', label: 'close', n16: CLOSE16[PIPE_SIZE], close: true, recordedStock: 5, priceCents: 150, shelfRow: 1, shelfCol: 2 },
];

const EXAMPLES = [
  { id: '20', es: 'Necesito llegar a veinte pulgadas.', en: 'I need a 20-inch run.', chip: '20"' },
  { id: '7.5', es: 'Necesito siete y media pulgadas.', en: 'I need a 7-1/2 inch run.', chip: '7-1/2"' },
  { id: '7', es: 'Necesito siete pulgadas.', en: 'I need a 7-inch run.', chip: '7"' },
  { id: '13.6', es: 'Necesito 13-5/8 pulgadas.', en: 'I need a 13-5/8 inch run.', chip: '13-5/8"' },
];

function findCatalogBin(binIdOrLabel, catalog = SYNTHETIC_CATALOG) {
  if (typeof binIdOrLabel !== 'string') return null;
  const q = binIdOrLabel.trim();
  if (!q) return null;
  const upper = q.toUpperCase();
  const lower = q.toLowerCase();
  return (
    catalog.find((b) => b.binId.toUpperCase() === upper) ??
    catalog.find((b) => b.label.toLowerCase() === lower) ??
    null
  );
}

function fmtUsd(cents) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? '-' : ''}$${(abs / 100).toFixed(2)}`;
}

function fmtSignedUsd(cents) {
  if (cents === 0) return '$0.00';
  return `${cents > 0 ? '+' : '-'}$${(Math.abs(cents) / 100).toFixed(2)}`;
}

function priceOfBuild(build, binMap) {
  if (!build) return 0;
  let total = build.joints * COUPLING_PRICE_CENTS;
  for (const p of build.pieces) {
    const bin = binMap[p.label];
    total += bin ? bin.priceCents : 0;
  }
  return total;
}

function createInitialState() {
  const bins = SYNTHETIC_CATALOG.map((c) => ({
    ...c,
    initialRecordedStock: c.recordedStock,
    observedStatus: 'stocked', // 'stocked' | 'empty_unverified' | 'verified_out'
    cycle: 0,
    jira: null,
  }));
  return {
    lang: 'en',
    requestText: EXAMPLES[0].en,
    associateNumber: 1,
    replayedFlag: false,
    bins,
    countRequests: [],
    nextRequestSeq: 1,
    audit: [{ kind: 'init', associate: 1, detail: '20"' }],
  };
}

function getBinMap(state) {
  const m = {};
  for (const b of state.bins) m[b.label] = b;
  return m;
}

function getOpenCountRequests(state) {
  return state.countRequests.filter((r) => r.status === 'open');
}

function solveWithStockCaps(target, cappedSizes, coupling, maxPieces) {
  maxPieces = maxPieces || MAX_PIECES;
  const S = cappedSizes
    .filter((s) => s.n16 > 0 && s.cap > 0)
    .slice()
    .sort((a, b) => b.n16 - a.n16);
  const exact = [];
  let under = null;
  let over = null;
  const pick = [];
  const used = new Array(S.length).fill(0);
  function consider(total) {
    const b = { pieces: pick.map((i) => S[i]), total, joints: pick.length - 1 };
    if (total === target) {
      exact.push(b);
    } else if (total < target) {
      if (!under || total > under.total || (total === under.total && b.pieces.length < under.pieces.length)) {
        under = b;
      }
    } else if (!over || total < over.total || (total === over.total && b.pieces.length < over.pieces.length)) {
      over = b;
    }
  }
  function dfs(start, sum) {
    for (let i = start; i < S.length; i += 1) {
      if (used[i] >= S[i].cap) continue;
      used[i] += 1;
      pick.push(i);
      const total = sum + S[i].n16 + (pick.length - 1) * coupling;
      consider(total);
      if (total < target && pick.length < maxPieces) dfs(i, sum + S[i].n16);
      pick.pop();
      used[i] -= 1;
    }
  }
  if (target > 0 && coupling >= 0) dfs(0, 0);
  const repeats = (b) => b.pieces.length - new Set(b.pieces.map((p) => p.label)).size;
  const odd = (b) => b.pieces.filter((p) => p.close || p.n16 % 16).length;
  exact.sort((a, b) => a.pieces.length - b.pieces.length || repeats(a) - repeats(b) || odd(a) - odd(b) || cmpDesc(a, b));
  return { exact, under, over };
}

function evaluateState(state) {
  const request = parseRequest(state.requestText);
  const ambiguousDimensions = request.status === 'choose';
  const parsed = request.status === 'ok' ? { n16: request.n16, rounded: request.rounded } : null;
  const binMap = getBinMap(state);
  const allSizes = state.bins.map((b) => ({
    label: b.label,
    n16: b.n16,
    close: b.close,
    cap: b.initialRecordedStock,
  }));
  const availableSizes = state.bins
    .filter((b) => b.observedStatus === 'stocked' && b.recordedStock > 0)
    .map((b) => ({ label: b.label, n16: b.n16, close: b.close, cap: b.recordedStock }));
  const excludedLabels = state.bins
    .filter((b) => b.observedStatus !== 'stocked' || b.recordedStock <= 0)
    .map((b) => b.label);

  if (!parsed) {
    return {
      request,
      parsed: null,
      ambiguousDimensions,
      baseline: null,
      current: null,
      availableSizes,
      excludedLabels,
      delta: null,
    };
  }

  const baselineSolve = solveWithStockCaps(parsed.n16, allSizes, COUPLING16, MAX_PIECES);
  const currentSolve = solveWithStockCaps(parsed.n16, availableSizes, COUPLING16, MAX_PIECES);
  const baselineBest = baselineSolve.exact[0] || null;
  const currentBest = currentSolve.exact[0] || null;
  const baselinePrice = priceOfBuild(baselineBest, binMap);
  const currentPrice = priceOfBuild(currentBest, binMap);

  let delta = null;
  if (excludedLabels.length > 0 && baselineBest && currentBest && buildText(baselineBest) !== buildText(currentBest)) {
    delta = {
      changed: true,
      nippleDiff: currentBest.pieces.length - baselineBest.pieces.length,
      couplingDiff: currentBest.joints - baselineBest.joints,
      totalPartsDiff: currentBest.pieces.length + currentBest.joints - (baselineBest.pieces.length + baselineBest.joints),
      priceDiffCents: currentPrice - baselinePrice,
      baselinePriceCents: baselinePrice,
      currentPriceCents: currentPrice,
      baselineBuild: buildText(baselineBest),
      currentBuild: buildText(currentBest),
    };
  }

  return {
    request,
    parsed,
    ambiguousDimensions: false,
    baseline: { solve: baselineSolve, best: baselineBest, priceCents: baselinePrice },
    current: {
      solve: currentSolve,
      best: currentBest,
      priceCents: currentPrice,
      under: currentSolve.under,
      underPriceCents: priceOfBuild(currentSolve.under, binMap),
      over: currentSolve.over,
      overPriceCents: priceOfBuild(currentSolve.over, binMap),
    },
    availableSizes,
    excludedLabels,
    delta,
  };
}

// Deterministic summary for Jira count request descriptions (contains zero raw free-text / PII)
function describeTargetImpact(bins, targetN16) {
  if (!Number.isInteger(targetN16) || targetN16 <= 0 || targetN16 > 16 * 600) return null;
  const state = createInitialState();
  state.requestText = `${fmt16(targetN16)}"`;
  state.bins = bins.map((b) => ({ ...b }));
  const ev = evaluateState(state);
  if (!ev.parsed || !ev.current) return null;
  const targetStr = `${fmt16(ev.parsed.n16)}"`;
  if (ev.current.best) {
    const build = buildText(ev.current.best);
    const price = fmtUsd(ev.current.priceCents);
    if (ev.delta?.changed) {
      return `The customer needs ${targetStr}. Was ${ev.delta.baselineBuild} (${fmtUsd(ev.delta.baselinePriceCents)}). Now ${build} (${price}, ${fmtSignedUsd(ev.delta.priceDiffCents)}).`;
    }
    return `The customer needs ${targetStr}: ${build} (${price}).`;
  }
  const parts = [];
  if (ev.current.under) {
    parts.push(`closest shorter is ${fmt16(ev.current.under.total)}" (${buildText(ev.current.under)}, ${fmt16(ev.parsed.n16 - ev.current.under.total)}" short)`);
  }
  if (ev.current.over) {
    parts.push(`closest longer is ${fmt16(ev.current.over.total)}" (${buildText(ev.current.over)}, ${fmt16(ev.current.over.total - ev.parsed.n16)}" over)`);
  }
  return `The customer needs ${targetStr}. Nothing left fits exactly${parts.length ? `: ${parts.join('; ')}` : ''}.`;
}

// Local offline mutations (preserved for offline mode and prior tests)
function markBinEmpty(state, label) {
  const bin = state.bins.find((b) => b.label === label || b.binId === label);
  if (!bin) return { createdRequest: false, request: null };
  bin.observedStatus = 'empty_unverified';

  const existingOpen = state.countRequests.find((r) => r.label === bin.label && r.status === 'open');
  if (existingOpen) {
    state.audit.unshift({ kind: 'duplicate_tap', associate: state.associateNumber, label: bin.label, reqId: existingOpen.id });
    state.audit = state.audit.slice(0, 8);
    return { createdRequest: false, request: existingOpen };
  }

  const req = {
    id: `CR-${String(state.nextRequestSeq++).padStart(2, '0')}`,
    binId: bin.binId,
    label: bin.label,
    recordedAtFlag: bin.recordedStock,
    status: 'open',
    resolution: null,
    flaggedByAssociate: state.associateNumber,
    resolvedByAssociate: null,
  };
  state.countRequests.unshift(req);
  state.audit.unshift({
    kind: 'flag_empty',
    associate: state.associateNumber,
    label: bin.label,
    binId: bin.binId,
    reqId: req.id,
    recorded: bin.recordedStock,
  });
  state.audit = state.audit.slice(0, 8);
  return { createdRequest: true, request: req };
}

function resolveCountConfirmZero(state, reqId) {
  const req = state.countRequests.find((r) => r.id === reqId && r.status === 'open');
  if (!req) return false;
  const bin = state.bins.find((b) => b.label === req.label);
  if (!bin) return false;
  bin.recordedStock = 0;
  bin.observedStatus = 'verified_out';
  req.status = 'resolved';
  req.resolution = 'confirmed_zero';
  req.resolvedByAssociate = state.associateNumber;
  state.audit.unshift({ kind: 'confirm_zero', associate: state.associateNumber, label: bin.label, reqId: req.id });
  state.audit = state.audit.slice(0, 8);
  return true;
}

function restockBin(state, label) {
  const bin = state.bins.find((b) => b.label === label || b.binId === label);
  if (!bin) return false;
  bin.recordedStock = bin.initialRecordedStock;
  bin.observedStatus = 'stocked';
  for (const r of state.countRequests) {
    if (r.label === bin.label && r.status === 'open') {
      r.status = 'resolved';
      r.resolution = 'restocked';
      r.resolvedByAssociate = state.associateNumber;
    }
  }
  state.audit.unshift({ kind: 'restock', associate: state.associateNumber, label: bin.label });
  state.audit = state.audit.slice(0, 8);
  return true;
}

function replayAsNextAssociate(state) {
  state.associateNumber += 1;
  state.replayedFlag = true;
  const openCount = getOpenCountRequests(state).length;
  const excluded = state.bins.filter((b) => b.observedStatus !== 'stocked').map((b) => b.label);
  state.audit.unshift({ kind: 'replay', associate: state.associateNumber, openCount, excluded });
  state.audit = state.audit.slice(0, 8);
  return evaluateState(state);
}

function switchLanguage(state, nextLang) {
  if (nextLang !== 'es' && nextLang !== 'en') return;
  const prevLang = state.lang;
  if (prevLang === nextLang) return;
  const trimmed = state.requestText.trim();
  for (const ex of EXAMPLES) {
    if (trimmed === ex[prevLang]) {
      state.requestText = ex[nextLang];
      break;
    }
  }
  state.lang = nextLang;
}

function resetState(state) {
  const fresh = createInitialState();
  fresh.lang = state.lang;
  fresh.requestText = state.lang === 'en' ? EXAMPLES[0].en : EXAMPLES[0].es;
  Object.assign(state, fresh);
}

module.exports = {
  CLOSE16,
  DEFAULT_SIZES,
  fmt16,
  parseLength,
  parseSizes,
  solve,
  buildText,
  mathText,
  repeatsOf,
  parseRequest,
  hasAmbiguousDimensions,
  parseCustomerRequest,
  solveWithStockCaps,
  PIPE_SIZE,
  COUPLING16,
  MAX_PIECES,
  COUPLING_PRICE_CENTS,
  SYNTHETIC_CATALOG,
  EXAMPLES,
  findCatalogBin,
  fmtUsd,
  fmtSignedUsd,
  priceOfBuild,
  createInitialState,
  getBinMap,
  evaluateState,
  describeTargetImpact,
  getOpenCountRequests,
  markBinEmpty,
  resolveCountConfirmZero,
  restockBin,
  replayAsNextAssociate,
  switchLanguage,
  resetState,
};
