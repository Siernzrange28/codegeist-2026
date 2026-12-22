'use strict';

// What keeps breaking, worked out from the replies that were kept. Pure: the server and the
// pretend desk both use it.
const { tokenize } = require('./pile');

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 90 * DAY_MS;
// Words that only say "it broke". Every other title word has to match.
const BROKE = new Set([
  'break', 'broke', 'broken', 'fail', 'connect', 'connection', 'error', 'outage', 'offline',
  'everyone', 'everybody',
]);

function signature(title) {
  const text = String(title || '');
  const stems = tokenize(text).map((t) => t.stem);
  const codes = new Set(stems.filter((s) => /\d/.test(s)));
  return {
    words: [...new Set(stems.filter((s) => !/\d/.test(s) && !BROKE.has(s)))].sort().join(' '),
    codes: [...codes].sort().join(' '),
    // "floor 3" and "floor 5" are different problems.
    numbers: (text.match(/\d+/g) || []).filter((n) => !codes.has(n)).sort().join(' '),
  };
}

// When unsure, no.
function sameProblem(a, b) {
  if (a === 'Untitled pile' || b === 'Untitled pile') return false;
  const [x, y] = [signature(a), signature(b)];
  return Boolean(x.words) && x.words === y.words && x.numbers === y.numbers
    && (!x.codes || !y.codes || x.codes === y.codes);
}

const reached = (record) => (Array.isArray(record.told) ? record.told : record.done) || [];

// One entry per outage. Answers that share a ticket belong together, and so does a same-day
// follow-up to newer tickets about a problem that is not marked fixed.
function buildOutages(records) {
  const sends = (records || [])
    .filter((r) => r && !r.undone && reached(r).length && Number.isFinite(Date.parse(r.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let outages = [];
  for (const record of sends) {
    const keys = reached(record);
    const at = Date.parse(record.at);
    let same = outages.filter((o) => keys.some((k) => o.keys.has(k)));
    if (!same.length) {
      const open = outages.filter((o) => o.fixedAt === null && at - o.lastAt <= DAY_MS
        && sameProblem(o.title, record.pileTitle));
      same = open.slice(-1);
    }
    const outage = same[0]
      ?? { title: record.pileTitle, keys: new Set(), answeredAt: at, lastAt: at, fixedAt: null, stuck: 0 };
    for (const other of same.slice(1)) {
      for (const k of other.keys) outage.keys.add(k);
      outage.answeredAt = Math.min(outage.answeredAt, other.answeredAt);
      outage.fixedAt = outage.fixedAt === null || other.fixedAt === null
        ? null : Math.max(outage.fixedAt, other.fixedAt);
    }
    for (const k of keys) outage.keys.add(k);
    outage.lastAt = at;
    if (record.closing) {
      // Fixed means every ticket of that send closed.
      outage.stuck = (record.failed || []).length + (record.left || 0);
      outage.fixedAt = outage.stuck ? null : at;
    }
    outages = outages.filter((o) => !same.includes(o));
    outages.push(outage);
  }
  return outages.sort((a, b) => a.answeredAt - b.answeredAt);
}

const recent = (records, now = Date.now()) =>
  buildOutages(records).filter((o) => now - o.answeredAt <= WINDOW_MS);

// created: Map of ticket key to the ISO time it came in, only for tickets this person can see.
// who: Map of ticket key to whoever reported it. One person with three tickets is one person.
// requests: ticket keys that are ordinary service requests. An outage made only of those is left out.
function buildHistory(records, created, who = new Map(), now = Date.now(), requests = new Set()) {
  const people = (outages) =>
    new Set(outages.flatMap((o) => [...o.keys]).map((k) => who.get(k) ?? k)).size;
  const groups = [];
  // Titles come from tickets, so an outage shows only when this person can open one of them.
  const breaks = (o) => [...o.keys].filter((k) => created.has(k)).some((k) => !requests.has(k));
  for (const outage of recent(records, now).filter(breaks)) {
    const times = [...outage.keys].map((k) => Date.parse(created.get(k))).filter(Number.isFinite);
    const first = times.length ? Math.min(...times) : null;
    const since = (end) => (first === null || end === null || end < first ? null : end - first);
    const entry = {
      title: outage.title,
      at: new Date(outage.answeredAt).toISOString(),
      people: people([outage]),
      stuck: outage.stuck,
      outage,
      fixed: outage.fixedAt !== null,
      answerMs: since(outage.answeredAt),
      fixMs: since(outage.fixedAt),
    };
    const group = groups.find((g) => g.every((o) => sameProblem(o.title, entry.title)));
    if (group) group.push(entry); else groups.push([entry]);
  }
  return groups
    .map((outages) => ({
      // The newest title that starts like a sentence, so "vpn down??" is not what the boss reads.
      title: (outages.findLast((o) => /^\p{Lu}/u.test(o.title)) ?? outages.at(-1)).title,
      times: outages.length,
      people: people(outages.map((o) => o.outage)),
      since: outages[0].at,
      outages: outages.map(({ outage, ...entry }) => entry),
    }))
    .sort((a, b) => (b.times > 1) - (a.times > 1) || b.people - a.people
      || b.outages.at(-1).at.localeCompare(a.outages.at(-1).at));
}

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function duration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return 'less than a minute';
  if (minutes < 90) return count(minutes, 'minute', 'minutes');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return count(hours, 'hour', 'hours');
  return count(Math.round(hours / 24), 'day', 'days');
}

const plain = (title) => String(title || '').trim().replace(/[\s.?!:;,]+$/, '') || 'Untitled pile';
const month = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'long' });
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const often = (n) => (n === 2 ? 'twice' : `${n} times`);

function line(problem) {
  const last = problem.outages.at(-1);
  const again = problem.times > 1;
  const parts = [
    `${plain(problem.title)}.`,
    again ? `${often(problem.times).replace(/^t/, 'T')} since ${month(problem.since)}.` : `Once, on ${day(last.at)}.`,
    `${count(problem.people, 'person', 'people')}.`,
  ];
  if (last.answerMs !== null) {
    parts.push(`${again ? 'Last time, the' : 'The'} first answer took ${duration(last.answerMs)}.`);
  }
  if (!last.fixed) {
    parts.push(last.stuck
      ? `Not marked fixed yet: ${count(last.stuck, 'ticket', 'tickets')} didn't close.`
      : 'Not marked fixed yet.');
  }
  else if (last.fixMs !== null) parts.push(`Marked fixed after ${duration(last.fixMs)}.`);
  return parts.join(' ');
}

function headline(problems) {
  const worst = problems.filter((p) => p.times > 1).sort((a, b) => b.times - a.times)[0];
  if (!worst) return 'Nothing has broken twice.';
  return `“${plain(worst.title)}” has happened ${often(worst.times)} since ${month(worst.since)}.`;
}

// Open piles where some people have had no answer at all.
function waiting(piles, tickets) {
  const byKey = new Map((tickets || []).map((t) => [t.key, t]));
  const person = (k) => byKey.get(k)?.person?.id || k;
  return (piles || [])
    .map((pile) => {
      const told = new Set(pile.sentTo || []);
      const heard = new Set([...told].map(person));
      const quiet = new Set(pile.keys.filter((k) => !told.has(k)).map(person).filter((p) => !heard.has(p)));
      return { title: pile.title, people: quiet.size, more: told.size > 0 };
    })
    .filter((w) => w.people > 0)
    .sort((a, b) => b.people - a.people);
}

function waitingLine(w) {
  const who = `${w.people}${w.more ? ' more' : ''} ${w.people === 1 ? 'person' : 'people'}`;
  return `${who} reported “${plain(w.title)}” and nobody has told them anything.`;
}

module.exports = {
  WINDOW_MS,
  buildHistory,
  buildOutages,
  duration,
  headline,
  line,
  recent,
  sameProblem,
  waiting,
  waitingLine,
};
