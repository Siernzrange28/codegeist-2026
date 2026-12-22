// The words on the screen and in the message, and how shipper names are compared. No I/O.
'use strict';

// [button, ticket title, line in the message, how to fix it]
const PROBLEMS = {
  creased: ['Creased', 'creased labels', 'Creased',
    "Stick the label on the flattest side and smooth it down before it ships."],
  edge: ['On the edge', 'labels on the edge', 'Label on the edge',
    'Put the whole label on one flat side, away from the edges and corners.'],
  smudged: ['Smudged', 'smudged labels', 'Smudged',
    'Check the printer and let the ink dry. Cover paper labels if they can get wet.'],
  old: ['Old label still on', 'old labels still on', 'Old label still on',
    'Peel off or fully cover every old label before adding the new one.'],
  tape: ['Tape over it', 'tape over labels', 'Tape over the label',
    'Keep tape off the bars. Glare from tape stops the scanner.'],
  none: ['No label', 'no label', 'No label',
    'Check every box has a label before it leaves your dock.'],
  hazmat: ['No hazmat mark', 'no hazmat mark', 'No hazmat mark',
    'Put the hazmat mark on every box that needs one, on the same side as the label.'],
  building: ['Wrong building', 'wrong building', 'Sent to the wrong building',
    'Check the building and dock in the address against the order before printing.'],
  broken: ['Box is broken', 'broken boxes', 'Box is broken',
    "Use a stronger box and tape every seam. If it left you in one piece, tell us and we'll " +
    'check our side.'],
};

// Boxes that land at the desk because of our own building. Never counted against a shipper.
// [button, ticket title, what happened]
const OURS = {
  notruck: ['No truck for it', 'No truck for it',
    'Boxes came to the desk because there was no truck for them.'],
  belt: ['Wrong belt', 'Wrong belt',
    'Boxes came to the desk because they went down the wrong belt.'],
  hazlane: ['Hazmat, wrong area', 'Hazmat, wrong area',
    'Hazmat boxes came to the desk because they were sent to the wrong area.'],
};
const SEND_BACK = 'We may send the next ones back to you.';

const DAY = 864e5;
const WEEK = 7 * DAY;
const COMPANY = new Set(['inc', 'llc', 'co', 'corp', 'company', 'ltd', 'incorporated', 'limited']);

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

// Case, punctuation and Inc, LLC, Co don't make a different shipper.
function nameWords(name) {
  const words = String(name ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/\b(l\.l\.c|l\.l\.c\.)/g, 'llc').replace(/['’]/g, '')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
  while (words.length > 1 && COMPANY.has(words.at(-1))) words.pop();
  return words;
}
const nameKey = (name) => nameWords(name).join('');

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

// The closest name that isn't the same one: a typo, or a shorter or longer form of it.
function nearName(name, shippers) {
  const words = nameWords(name);
  const key = words.join('');
  let best = null;
  for (const shipper of shippers) {
    const theirs = nameWords(shipper.name);
    const other = theirs.join('');
    if (!other || other === key) continue;
    const short = Math.min(key.length, other.length);
    const off = distance(key, other);
    const allowed = short >= 10 ? 3 : short >= 5 ? 2 : short >= 4 ? 1 : 0;
    const [few, many] = words.length < theirs.length ? [words, theirs] : [theirs, words];
    const partOf = few.join('').length >= 4 && few.every((w, i) => many[i] === w);
    const score = off <= allowed ? off : partOf ? 10 : null;
    if (score !== null && (!best || score < best.score)) best = { shipper, score };
  }
  return best?.shipper ?? null;
}

const shortDate = (at) =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const boxes = (n) => (n === 1 ? '1 box' : `${n} boxes`);

const rate = (n) => (n === 0 ? '0' : n < 1 ? 'under 1' : String(Math.round(n)));

function duration(minutes) {
  if (minutes < 60) {
    const m = Math.round(minutes);
    return m === 1 ? '1 minute' : `${m} minutes`;
  }
  const hours = Math.round(minutes / 30) / 2;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

const howOften = (days) => (days > 1 ? `It happened on ${days} different days.` : '');

// Built only from counts, so it can't say something that didn't happen.
// `firm` is { day, before, after } once telling them didn't help; `back` adds the send-back line.
function message(name, causes, { days = 0, since = null, firm = null, back = false } = {}) {
  const rows = causes.filter((c) => c.month > 0);
  const total = rows.reduce((n, c) => n + c.month, 0);
  if (!total) {
    return `Hi ${name} team,\n\nNo boxes of yours needed fixing ${
      since ? `since we wrote to you on ${since}` : 'in the last 30 days'}. Thank you.`;
  }
  const from = firm ? 'Since then' : since ? `Since we wrote to you on ${since}` : 'In the last 30 days';
  const example = (c) => (c.numbers?.length ? ` For example: ${c.numbers.join(', ')}.` : '');
  const often = howOften(days);
  return [
    `Hi ${name} team,`,
    '',
    ...(firm ? [
      `We wrote to you on ${firm.day} about boxes we had to fix by hand.`,
      `Before that it was ${firm.before} a week. Now it is ${firm.after} a week.`,
      '',
    ] : []),
    [`${from} we had to fix ${boxes(total)} of yours by hand.`, often]
      .filter(Boolean).join(' '),
    '',
    ...rows.map((c) => `${PROBLEMS[c.problem][2]}: ${boxes(c.month)}. ${PROBLEMS[c.problem][3]}${example(c)}`),
    '',
    ...(firm ? ['Please tell us the date this will be fixed.', ...(back ? [SEND_BACK] : []),
      'Thank you.'] : ['Can you check this on your side? Thank you.']),
  ].join('\n');
}

module.exports = {
  DAY, OURS, PROBLEMS, SEND_BACK, WEEK, boxes, duration, howOften, message, nameKey, nameWords,
  nearName, oneLine, rate, shortDate,
};
