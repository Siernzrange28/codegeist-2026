// Word and size matching in code. It runs when the model is off, and it has the last word on
// sizes even when the model is on.
'use strict';

const SPANISH = {
  sello: 'seal', empaque: 'seal', puerta: 'door', regadera: 'shower', ducha: 'shower',
  toalla: 'towel', bano: 'bath', llave: 'key', agua: 'water', gas: 'gas', linea: 'line',
  manguera: 'line', cobre: 'copper', cople: 'coupling', union: 'coupling', pelo: 'hair',
  cabello: 'hair', coladera: 'drain', desague: 'drain', tapon: 'catcher', adaptador: 'adapter',
  principal: 'main', pulgada: 'inch', media: 'half',
};
const SAME = {
  strip: 'seal', gasket: 'seal', sweep: 'seal', tees: 'tee', coupler: 'coupling',
  adaptor: 'adapter', shutoff: 'shut', strainer: 'catcher', trap: 'catcher', bathroom: 'bath',
};
const STOP = new Set(('a an the of for to at on in with and or do does you u have has had got ' +
  'carry sell stock need needs needed looking look where is are was were i we they he she it ' +
  'that this those these there some any can could would get find found x by my your his her ' +
  'que de del la el los las para por en con un una unos unas tienen tiene hay busco busca ' +
  'donde esta estan se lo le y o customer asked wants want one').split(' '));
// Words that may sit beside an item's name without making it a different thing.
const HARMLESS = new Set(('clear white black small big new replacement thing kind type piece ' +
  'bottom top inch inches size more another please half').split(' '));

// ½ and 1½ are typed on phones all the time. They have to read the same as 1/2 and 1 1/2.
const FRACTIONS = {
  '¼': '1/4', '½': '1/2', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8',
  '⅞': '7/8', '⅙': '1/6', '⅚': '5/6', '⅕': '1/5', '⅖': '2/5', '⅗': '3/5', '⅘': '4/5',
};
const plainFractions = (s) => String(s).replace(/\s*([¼½¾⅓⅔⅛⅜⅝⅞⅙⅚⅕⅖⅗⅘])/g, (_, f) => ` ${FRACTIONS[f]}`)
  .replace(/\u2044/g, '/');

const plainLetters = (s) => plainFractions(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const single = (w) =>
  w.length > 3 && /(s|x|ch|sh)es$/.test(w) ? w.slice(0, -2)
    : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && w !== 'gas' ? w.slice(0, -1) : w;

function tokens(text) {
  const out = new Set();
  for (const raw of plainLetters(text).replace(/\$\s*\d+(\.\d+)?/g, ' ').match(/[a-z]+/g) ?? []) {
    const word = SPANISH[raw] ?? SPANISH[single(raw)] ?? SAME[raw] ?? single(raw);
    const final = SAME[word] ?? word;
    if (!STOP.has(raw) && !STOP.has(final) && final.length > 1) out.add(final);
  }
  return out;
}

// The sizes in the order they were said: "1 x 3/4 x 1" is not "1 x 1 x 3/4".
function sizes(text) {
  const value = plainLetters(text)
    .replace(/\$\s*\d+(\.\d+)?/g, ' ')
    .replace(/\bthree[- ]quarters?\b/g, '3/4')
    .replace(/\b(a |one )?quarter\b/g, '1/4')
    .replace(/\b(a |one )?half\b|\bmedia\b/g, '1/2')
    .replace(/\b(\d+)\s+(?:and\s+)?(\d\/\d)/g, '$1-$2');
  return (value.match(/\d+-\d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?/g) ?? []).join(',');
}

const shared = (a, b) => [...a].filter((w) => b.has(w)).length;

// An item's sizes come from what people said first; a tidied-up name may have dropped them.
function itemSizes(item) {
  for (const phrase of [...(item.phrasings ?? []), item.name]) {
    const found = sizes(phrase);
    if (found) return found;
  }
  return '';
}

// How `text` relates to one item: 'sure', 'maybe' (ask the person) or null.
function compare(text, item) {
  const mine = sizes(text);
  const theirs = itemSizes(item);
  if (mine && theirs && mine !== theirs) return null;
  const said = tokens(text);
  if (!said.size) return null;
  let best = null;
  for (const phrase of [item.name, ...(item.phrasings ?? [])]) {
    const known = tokens(phrase);
    const both = shared(said, known);
    if (!both) continue;
    const extra = [...said].filter((w) => !known.has(w) && !HARMLESS.has(w));
    const whole = both === known.size && (known.size >= 2 || said.size === 1) && !extra.length;
    if (whole && mine === theirs) return { level: 'sure', score: 2 };
    const score = both / Math.max(said.size, known.size);
    if ((both >= 2 || both === Math.min(said.size, known.size)) && score >= 0.4 &&
      (!best || score > best.score)) best = { level: 'maybe', score };
  }
  return best;
}

function closest(text, items) {
  let found = null;
  for (const item of items) {
    const c = compare(text, item);
    if (c && (!found || c.score > found.score)) found = { item, ...c };
  }
  return found;
}

const LEAD = /^(\s*(hi|hey|um|so)[, ]+)?(do (you|y'?all) (guys )?(have|carry|sell)|have you got|(i'?m |he'?s |she'?s |they'?re )?looking for|where(’|'| i)?s|where (is|are|do i find)|(i )?need|(you )?got|tienen|busco|d[oó]nde est[aá]n?)\s+/i;

// A short name from what was typed, for when the model hasn't named it.
function nameFrom(text) {
  const bare = String(text).replace(/\$\s*\d+(\.\d+)?/g, '').replace(LEAD, '')
    .replace(/^((the|a|an|some|any|los|las|el|la)\s+)+/i, '').replace(/[?!.,;:]+\s*$/g, '')
    .replace(/\s+/g, ' ').trim();
  const name = bare.split(' ').slice(0, 12).join(' ').slice(0, 60);
  return name ? name[0].toUpperCase() + name.slice(1) : 'Something';
}

module.exports = { closest, compare, itemSizes, nameFrom, shared, sizes, tokens };
