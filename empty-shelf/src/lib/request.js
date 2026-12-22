'use strict';

// Deterministic EN/ES customer-request reader. Finds one run length (and an optional pipe size)
// inside a normal sentence. No model, no guessing: anything unclear is reported, not resolved.

const SHELF_PIPE = 8; // 1/2" in sixteenths
const MAX_RUN16 = 600 * 16;
// Nominal pipe sizes, in sixteenths.
const PIPE_SIZES = new Set([2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64]);
// 6 and 8 inch are drain pipe sizes, but an ordinary length for anything else.
const DRAIN_SIZES = new Set([96, 128]);

const UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, cero: 0, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
  siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veintiuno: 21, veintiuna: 21,
  veintiun: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
  veintisiete: 27, veintiocho: 28, veintinueve: 29,
};
const TENS = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80,
  noventa: 90,
};
const FRACTIONS = {
  half: 2, halves: 2, medio: 2, media: 2, medios: 2, medias: 2, quarter: 4, quarters: 4, cuarto: 4,
  cuartos: 4, eighth: 8, eighths: 8, octavo: 8, octavos: 8, sixteenth: 16, sixteenths: 16,
  dieciseisavo: 16, dieciseisavos: 16,
};
const INCH = new Set(['inches', 'inch', 'in', 'pulgadas', 'pulgada', 'pulg', '"']);
const FOOT = new Set(['feet', 'foot', 'ft', 'pies', 'pie', "'"]);
const METRIC = new Set([
  'mm', 'cm', 'm', 'meter', 'meters', 'metre', 'metres', 'centimeter', 'centimeters', 'millimeter',
  'millimeters', 'metro', 'metros', 'centimetro', 'centimetros', 'milimetro', 'milimetros',
]);
// A number followed by one of these is not a length.
const OTHER_UNIT = new Set([
  'gallon', 'gallons', 'gal', 'galon', 'galones', 'psi', 'dollar', 'dollars', 'dolares', 'minute',
  'minutes', 'minutos', 'year', 'years', 'anos', 'degree', 'degrees', 'grados', 'am', 'pm',
]);
const COUNT_NOUN = new Set([
  'pieces', 'runs', 'pipes', 'nipples', 'piezas', 'tramos', 'tubos', 'niples', 'of', 'couplings',
  'coples', 'customers', 'clientes',
]);
const PIPE_NOUN = new Set([
  'pipe', 'piping', 'tube', 'tubing', 'tubo', 'tuberia', 'cano', 'diameter', 'dia', 'diametro',
  'nps',
]);
const NIPPLE_NOUN = new Set(['nipple', 'niple']);
const ONE_WORD = new Set(['a', 'an', 'un', 'una']);
const MATERIAL = new Set([
  'black', 'iron', 'galvanized', 'galvanised', 'pvc', 'cpvc', 'pex', 'abs', 'copper', 'brass',
  'steel', 'stainless', 'plastic', 'threaded', 'hierro', 'fierro', 'negro', 'galvanizado',
  'galvanizada', 'cobre', 'laton', 'acero', 'inoxidable', 'plastico', 'roscado',
]);
const BY = new Set(['x', '\u00d7', 'by', 'por']);
// A number right after one of these names a thing, not a length.
const LABEL = new Set([
  'sku', 'item', 'model', 'part', 'aisle', 'bay', 'schedule', 'sch', 'number', 'numero', 'num',
  'pasillo', 'bahia', 'articulo', 'modelo', 'parte', 'cedula', 'codigo', 'code', 'upc', 'phone',
  'telefono', 'room', 'unit', 'grade', 'store', 'order', 'orden',
]);
// A bare number is a length only when the rest of the request is made of these.
const FILLER = new Set([
  'i', 'we', 'need', 'needs', 'want', 'wants', 'looking', 'for', 'a', 'an', 'the', 'run', 'of',
  'length', 'long', 'is', 'it', 's', 'that', 'be', 'to', 'get', 'reach', 'make', 'cut', 'me',
  'can', 'you', 'give', 'total', 'customer', 'necesito', 'necesitamos', 'ocupo', 'ocupamos',
  'quiero', 'queremos', 'quiere', 'dame', 'un', 'una', 'de', 'del', 'tramo', 'largo', 'medida',
  'es', 'son', 'llegar', 'hacer', 'hazme', 'cliente', 'pipe', 'tubo', 'nipple', 'niple',
  '.', ',', '!', '?', ';', ':', '(', ')', '"', "'",
]);
const LINK = new Set(['or', 'o', 'to', 'a', '-', 'and', 'y', ',']);
// Letters allowed to touch a digit; anything else ("WD-40", "B-14", "SKU402") is a code.
const AFTER_DIGIT = new Set([
  ...INCH, ...FOOT, ...METRIC, ...OTHER_UNIT, 'st', 'nd', 'rd', 'th', 'x', 'by', 'por', 'and',
  'y', 'od', 'id', 'pipe', 'nipple', 'hundred', 'long',
]);

const APPROX = /~|\b(?:about|around|roughly|approximately|approx|almost|nearly|or so|como|mas o menos|aproximadamente|aprox|alrededor de|cerca de|casi|unos|unas)\b/g;

function clean(input) {
  let s = String(input ?? '')
    .replace(/[½¼¾⅛⅜⅝⅞]/g, (c) => ` ${{ '½': '1/2', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' }[c]}`)
    .replace(/[“”″]/g, '"')
    .replace(/[‘’′]/g, "'")
    .replace(/''/g, '"')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"') && (s.match(/"/g) || []).length === 2) {
    s = s.slice(1, -1);
  }
  return s.slice(0, 400);
}

const isCode = (chunk) =>
  [...chunk.matchAll(/[a-z]+/g)].some((m) => {
    const before = chunk.slice(0, m.index);
    if (/\d[-_]?$/.test(before)) return !AFTER_DIGIT.has(m[0]);
    return /^[-_]?\d/.test(chunk.slice(m.index + m[0].length)) && m[0] !== 'x';
  });

const RULER = new Set([2, 4, 8, 16, 32, 64]);
// Phone numbers, dates, times, prices and product codes never reach the number reader.
const maskNonLengths = (s) =>
  s
    .replace(/(?:\+?1[-.\s])?(?:\(\d{3}\)\s*|\b\d{3}[-.\s])?\b\d{3}[-.]\d{4}\b/g, ' zzcode ')
    .replace(/\b\d{1,4}([/-])\d{1,2}\1\d{2,4}\b/g, ' zzcode ')
    .replace(/\b\d{3}\s\d{3}\s\d{4}\b/g, ' zzcode ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' zzcode ')
    // "12/2" is a date or a wire gauge: a length fraction is under 1 with a ruler's denominator.
    .replace(/\b(\d+)\s*\/\s*(\d+)\b/g, (c, a, b) =>
      !Number(b) || (Number(a) < Number(b) && RULER.has(Number(b))) ? c : ' zzcode ',
    )
    // "19.99" with no unit is a price. "20.25" and "20.75" can still be lengths.
    .replace(/(?<![\d.])\d+\.(?!25\b|75\b)\d{2}\b(?!\s*-?\s*(?:["']|in\b|inch|pulg|ft\b|feet|foot|pies?\b))/g, ' zzcode ')
    .replace(/\$\s*\d+(?:[.,]\d+)*/g, ' zzcode ')
    .replace(/[a-z0-9_./-]*(?:[a-z][-_]?\d|\d[-_]?[a-z])[a-z0-9_./-]*/g, (c) =>
      isCode(c) ? ' zzcode ' : c,
    );

function tokenize(s) {
  const out = [];
  const re = /(\d+\s*\/\s*\d+)|(\d+(?:\.\d+)?|\.\d+)|([a-z]+)|(["'])|([-–—])|([,;.?!:()×*$#])/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m[1]) {
      const [a, b] = m[1].split('/').map((x) => parseInt(x, 10));
      out.push({ t: m[1], frac: b ? a / b : NaN });
    } else if (m[2]) {
      out.push({ t: m[2], num: parseFloat(m[2]) });
    } else {
      out.push({ t: m[5] ? '-' : m[0] });
    }
  }
  return out;
}

const tok = (T, i) => T[i]?.t ?? '';
const isUnit = (w) => INCH.has(w) || FOOT.has(w);

// Fraction starting at i: "1/2", "a half", "tres cuartos", "media". Returns {v, end, unclear}.
function readFraction(T, i) {
  if (T[i]?.frac !== undefined) return { v: T[i].frac, end: i + 1, unclear: !(T[i].frac < 1) };
  if (FRACTIONS[tok(T, i)]) return { v: 1 / FRACTIONS[tok(T, i)], end: i + 1 };
  const w = tok(T, i);
  const den = FRACTIONS[tok(T, i + 1)];
  if (!den) return null;
  const count = ONE_WORD.has(w) ? 1 : (UNITS[w] ?? T[i]?.num);
  if (!Number.isInteger(count) || count < 1) return null;
  return { v: count / den, end: i + 2, unclear: count > den };
}

// Whole number starting at i: digits or words ("treinta y cinco", "one hundred and five").
function readWhole(T, i) {
  const w = tok(T, i);
  if (T[i]?.num !== undefined) {
    return tok(T, i + 1) === 'hundred' ? readHundred(T, i + 2, T[i].num) : { v: T[i].num, end: i + 1 };
  }
  if ((w === 'a' || w === 'one') && tok(T, i + 1) === 'hundred') return readHundred(T, i + 2, 1);
  if (w === 'cien' || w === 'ciento') return readHundred(T, i + 1, 1);
  if (TENS[w] !== undefined) {
    let j = i + 1;
    const joined = tok(T, j) === 'and' || tok(T, j) === 'y';
    if (joined || tok(T, j) === '-') j += 1;
    const u = ['un', 'una'].includes(tok(T, j)) && joined ? 1 : UNITS[tok(T, j)];
    if (u >= 1 && u <= 9) {
      if (!FRACTIONS[tok(T, j + 1)]) return { v: TENS[w] + u, end: j + 1 };
      // "twenty three quarters" could be 23 quarters or 20-3/4.
      if (!joined) return { v: TENS[w], end: j + 2, unclear: true };
    }
    return { v: TENS[w], end: i + 1 };
  }
  if (w === 'once' && /^(?:i|you|we|the|it|a|an|that|again|more)$/.test(tok(T, i + 1))) return null;
  if (UNITS[w] !== undefined) {
    return tok(T, i + 1) === 'hundred' ? readHundred(T, i + 2, UNITS[w]) : { v: UNITS[w], end: i + 1 };
  }
  return null;
}

function readHundred(T, i, count) {
  let j = i;
  if (['and', 'y'].includes(tok(T, j))) j += 1;
  if (!FRACTIONS[tok(T, j)] && !ONE_WORD.has(tok(T, j))) {
    const rest = readWhole(T, j);
    if (rest && rest.v < 100 && Number.isInteger(rest.v)) return { v: count * 100 + rest.v, end: rest.end };
  }
  return { v: count * 100, end: i };
}

// One quantity (without its unit): whole, mixed, fraction, or decimal in words.
function readNumber(T, i) {
  const w = tok(T, i);
  // "a half inch", "un cuarto de pulgada", "half an inch", "media pulgada".
  if (ONE_WORD.has(w) || FRACTIONS[w]) {
    const f = FRACTIONS[w] ? { v: 1 / FRACTIONS[w], end: i + 1 } : readFraction(T, i);
    if (f) return hasUnitSoon(T, f.end) || BY.has(tok(T, f.end)) ? { ...f, frac: true } : null;
    if (w !== 'a' && w !== 'an' && w !== 'un' && w !== 'una') return null;
    if (tok(T, i + 1) === 'hundred') return readHundred(T, i + 2, 1);
    return isUnit(tok(T, i + 1)) ? { v: 1, end: i + 1 } : null;
  }
  if (T[i]?.frac !== undefined) {
    return { v: T[i].frac, end: i + 1, frac: true, unclear: !Number.isFinite(T[i].frac) };
  }
  if (w === 'point' || w === 'punto') {
    const d = readDecimals(T, i);
    return d && { v: d.v, end: d.end };
  }
  const whole = readWhole(T, i);
  if (!whole) return null;
  const { v, end } = whole;
  if (whole.unclear) return whole;
  const weak = (w === 'one' || w === 'uno') && end === i + 1;
  if (tok(T, end) === 'point' || tok(T, end) === 'punto') {
    const d = readDecimals(T, end);
    if (d) return { v: v + d.v, end: d.end };
  }
  // "1 1/2", "13-5/8"
  const next = tok(T, end) === '-' ? end + 1 : end;
  if (T[next]?.frac !== undefined && Number.isInteger(v)) {
    return { v: v + T[next].frac, end: next + 1, unclear: !(T[next].frac < 1) };
  }
  // "and a half", "y tres cuartos"
  if (tok(T, end) === 'and' || tok(T, end) === 'y') {
    const f = readFraction(T, end + 1);
    if (f) return { v: v + f.v, end: f.end, unclear: f.unclear };
  }
  // "three quarters"; "twenty one half" is unclear, not 21/2.
  const den = FRACTIONS[tok(T, end)];
  if (den) return { v: v / den, end: end + 1, frac: true, unclear: !Number.isInteger(v) || v > den };
  return { v, end, weak };
}

function readDecimals(T, i) {
  let j = i + 1;
  let digits = '';
  while (T[j]) {
    if (T[j].num !== undefined && Number.isInteger(T[j].num)) digits += T[j].t;
    else if (UNITS[T[j].t] <= 9) digits += String(UNITS[T[j].t]);
    else break;
    j += 1;
  }
  return digits ? { v: parseFloat(`0.${digits}`), end: j } : null;
}

// Index just past an optional "of an"/"de"/"-" before a unit.
function unitAt(T, i) {
  let j = i;
  while (['-', 'of', 'de', 'a', 'an', 'un', 'una'].includes(tok(T, j))) j += 1;
  // "3 in stock", "5 in the back": the English word, not inches.
  if (tok(T, j) === 'in' && /^(?:stock|aisle|bay|row|the|my|your|this|that|total|bulk|blue|red|green|white|yellow|gray|grey|orange)$/.test(tok(T, j + 1))) {
    return -1;
  }
  return isUnit(tok(T, j)) ? j : -1;
}
const hasUnitSoon = (T, i) => unitAt(T, i) >= 0;

function readMeasures(T) {
  const out = [];
  let i = 0;
  while (i < T.length) {
    const n = readNumber(T, i);
    if (!n) {
      i += 1;
      continue;
    }
    const m = { v: n.v, start: i, unit: null, unclear: n.unclear, frac: n.frac, weak: n.weak };
    let j = n.end;
    const u = unitAt(T, j);
    if (u >= 0) {
      m.unit = FOOT.has(tok(T, u)) ? 'ft' : 'in';
      m.weak = false;
      j = u + 1;
      if (tok(T, j) === '.') j += 1;
    }
    m.end = j;
    if (m.unit === 'in') j = absorbTrailingFraction(T, m, j);
    if (m.unit === 'ft') {
      m.v *= 12;
      j = absorbInches(T, m, j);
    }
    m.end = j;
    const next = tok(T, m.end) === '-' ? tok(T, m.end + 1) : tok(T, m.end);
    const ignored = isLabeled(T, m) || (!m.unit && OTHER_UNIT.has(next));
    if (m.unit === null && METRIC.has(next)) m.metric = true;
    if (!ignored) out.push(m);
    i = Math.max(m.end, i + 1);
  }
  return out;
}

function isLabeled(T, m) {
  if (tok(T, m.start - 1) === '#' || (!m.unit && tok(T, m.start - 1) === '$')) return true;
  const skip = m.unit ? ['#', ':', '.'] : ['#', ':', '.', 'is', 'es'];
  let k = m.start - 1;
  while (skip.includes(tok(T, k))) k -= 1;
  return LABEL.has(tok(T, k)) || (tok(T, k) === 'no' && tok(T, k + 1) === '.');
}

// "15 inches and a half", "quince pulgadas y media"
function absorbTrailingFraction(T, m, j) {
  if (tok(T, j) !== 'and' && tok(T, j) !== 'y') return j;
  const f = readFraction(T, j + 1);
  if (!f || isUnit(tok(T, f.end)) || PIPE_NOUN.has(tok(T, f.end))) return j;
  m.v += f.v;
  m.unclear ||= f.unclear || !Number.isInteger(m.v - f.v);
  return f.end;
}

// "2 ft 7 in", "2 pies y 7 pulgadas", "5 ft, 8"
function absorbInches(T, m, j) {
  let k = j;
  while ([',', '-', 'and', 'y', 'con', 'plus'].includes(tok(T, k))) k += 1;
  if ((tok(T, j) === 'and' || tok(T, j) === 'y') && (FRACTIONS[tok(T, k)] || FRACTIONS[tok(T, k + 1)])) {
    const f = readFraction(T, k);
    if (f && !isUnit(tok(T, f.end))) {
      // "un pie y medio", "a foot and a half": half a foot.
      const last = tok(T, f.end - 1);
      if (last === 'medio' || last === 'half') {
        m.v += f.v * 12;
        return f.end;
      }
      // "y media", "and a quarter": of a foot or of an inch? Not ours to decide.
      m.unclear = true;
      return f.end;
    }
  }
  const n = readNumber(T, k);
  if (!n) return j;
  const u = unitAt(T, n.end);
  const after = u >= 0 ? u + 1 : n.end;
  if (u >= 0 && FOOT.has(tok(T, u))) return j;
  if (PIPE_NOUN.has(tok(T, after))) return j;
  if (u < 0 && (OTHER_UNIT.has(tok(T, after)) || COUNT_NOUN.has(tok(T, after)))) return j;
  // "between 2 ft and 7 in", "2 ft and 31 inches": two lengths, not one.
  if (n.v >= 12 || T.some((t) => t.t === 'between' || t.t === 'entre')) return j;
  if (u < 0 && n.frac) m.unclear = true;
  m.v += n.v;
  m.unclear ||= n.unclear;
  return u >= 0 ? absorbTrailingFraction(T, m, after) : after;
}

// Marks the measures that are a pipe size instead of a run length.
function tagPipeSizes(T, measures) {
  const drain = T.some((t) => t.t === 'pvc' || t.t === 'abs');
  for (const m of measures) {
    const v16 = Math.round(m.v * 16);
    if (m.unit === 'ft' || !(PIPE_SIZES.has(v16) || (drain && DRAIN_SIZES.has(v16)))) continue;
    const others = measures.filter((o) => o !== m);
    let material = false;
    let a = m.end;
    for (;;) {
      const w = tok(T, a);
      if (MATERIAL.has(w)) material = true;
      else if (w === 'schedule' || w === 'sch') {
        a += tok(T, a + 1) === '.' ? 2 : 1;
        if (T[a]?.num === undefined) break;
      } else if (!(['-', 'od', 'id'].includes(w) || ((v16 < 16 || material) && ['of', 'de'].includes(w)))) {
        break;
      }
      a += 1;
    }
    let b = m.start - 1;
    let materialBefore = false;
    for (;;) {
      const w = tok(T, b);
      if (MATERIAL.has(w)) materialBefore = true;
      else if (!['of', 'de', 'is', 'es', 'size', 'medida', ':', 'a', 'an', 'un', 'una'].includes(w)) break;
      b -= 1;
    }
    // "a pipe 2 inches long" gives the length.
    const long = tok(T, a) === 'de' ? tok(T, a + 1) : tok(T, a);
    if (['long', 'length', 'largo'].includes(long)) continue;
    // Nipples are sold in 2-1/2 to 4 inch lengths, so "3 inch black nipple" is a length.
    const small = v16 <= 32;
    const strong =
      PIPE_NOUN.has(tok(T, a)) ||
      PIPE_NOUN.has(tok(T, b)) ||
      tok(T, a) === 'size' ||
      (material && (small || !NIPPLE_NOUN.has(tok(T, a)))) ||
      (small && materialBefore && others.length > 0);
    const fraction = v16 < 16;
    const nipple = fraction && others.length > 0 && NIPPLE_NOUN.has(tok(T, a));
    const prep =
      fraction &&
      others.some((o) => o.unit) &&
      /^(?:for|in|on|en|of|de|para|con)$/.test(tok(T, m.start - 1));
    if (strong || nipple || prep) m.pipe = v16;
  }
}

// "1/2 x 10", "media por doce": hardware wording for diameter by length.
function tagDimensions(T, measures) {
  let bad = false;
  measures.forEach((a, i) => {
    const b = measures[i + 1];
    if (!b) return;
    const between = T.slice(a.end, b.start).filter((t) => t.t !== '.' && t.t !== '-');
    if (between.length !== 1 || !BY.has(between[0].t)) return;
    const v16 = Math.round(a.v * 16);
    if (a.unit !== 'ft' && PIPE_SIZES.has(v16) && b.v > a.v) {
      a.pipe = v16;
      b.dimension = true;
    } else {
      bad = true;
    }
  });
  return !bad;
}

// Keeps a number without a unit only when the request is little more than that number, or it is
// offered as the alternative to a number that has one ("20 or 24 inches").
function dropStrayNumbers(T, measures) {
  const inMeasure = (i) => measures.some((m) => i >= m.start && i < m.end);
  const littleMore = T.every((t, i) => inMeasure(i) || FILLER.has(t.t) || LINK.has(t.t));
  const linked = (from, to) =>
    to > from && T.slice(from, to).every((t) => LINK.has(t.t));
  return measures.filter(
    (m) =>
      m.pipe ||
      m.unit ||
      m.dimension ||
      littleMore ||
      measures.some((o) => o.unit && (linked(m.end, o.start) || linked(o.end, m.start))),
  );
}

function parseRequest(input) {
  const raw = clean(input);
  const approx = new RegExp(APPROX.source).test(raw);
  const base = { status: 'none', n16: null, rounded: false, approx, pipe16: null, options: [] };
  const s = maskNonLengths(
    raw
      .replace(APPROX, ' ')
      .replace(/\b(?:por favor|please|thank you|thanks|gracias)\b/g, ' ')
      .replace(/(\d),(5|25|75|125|375|625|875)(?!\d)(?=\s*(?:"|'|pulg|pies?\b|in\b|inch))/g, '$1.$2'),
  );
  if (!s.trim()) return base;
  if (
    /(?:^|[\s(:])[-–—]\s*\.?\d/.test(s) ||
    /\d\s*\+|\+\s*\d|\b(?:minus|negative|negativo|plus|times|menos)\b/.test(s)
  ) {
    return { ...base, status: 'invalid' };
  }

  const T = tokenize(s);
  let measures = readMeasures(T);
  if (measures.some((m) => m.metric)) return { ...base, status: 'metric' };
  // "one", "2 pieces of 20 inches", "two 12 inch nipples", "the 1st run": not lengths.
  const hasUnit = measures.some((m) => m.unit);
  measures = measures.filter((m, i) => {
    if (m.unit || m.frac) return true;
    if (m.weak || /^(?:st|nd|rd|th)$/.test(tok(T, m.end))) return false;
    const next = measures[i + 1];
    if (next?.unit && next.start === m.end && Number.isInteger(m.v)) return false;
    return !(hasUnit && COUNT_NOUN.has(tok(T, m.end)));
  });
  if (measures.some((m) => m.unclear || !Number.isFinite(m.v))) return { ...base, status: 'invalid' };
  // "3 to 4 feet": the first number is in feet too.
  measures.forEach((m, i) => {
    const next = measures[i + 1];
    if (m.unit || next?.unit !== 'ft' || next.start !== m.end + 1) return;
    if (!['to', 'or', '-', 'a', 'o', 'and', 'y'].includes(tok(T, m.end))) return;
    m.v *= 12;
    m.unit = 'ft';
  });
  if (!tagDimensions(T, measures)) return { ...base, status: 'invalid' };
  tagPipeSizes(T, measures);
  measures = dropStrayNumbers(T, measures);

  const pipes = [...new Set(measures.filter((m) => m.pipe).map((m) => m.pipe))];
  const lengths = measures.filter((m) => !m.pipe);
  const otherPipe = pipes.find((p) => p !== SHELF_PIPE);
  if (otherPipe) return { ...base, status: 'other_pipe', pipe16: otherPipe };
  base.pipe16 = pipes[0] ?? null;

  const options = [];
  for (const m of lengths) {
    const x = m.v * 16;
    const n16 = Math.round(x);
    if (n16 <= 0 || n16 > MAX_RUN16) return { ...base, status: 'range' };
    if (!options.some((o) => o.n16 === n16)) options.push({ n16, rounded: Math.abs(x - n16) > 1e-6 });
  }
  if (!options.length) return { ...base, status: pipes.length ? 'need_length' : 'none' };
  if (options.length > 1) return { ...base, status: 'choose', options };
  return { ...base, status: 'ok', ...options[0] };
}

module.exports = { parseRequest };
