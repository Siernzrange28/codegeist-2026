'use strict';

// The other side of the page: who on a team other people are waiting on.
// Pure, so Jira answers and the pretend team are grouped by the same code.

const NOBODY = 'nobody';
const ORDER = ['approve', 'unblock', 'reply', 'late'];
const DAY = 864e5;

const age = (a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0);

function waited(iso, now = Date.now()) {
  const ms = now - Date.parse(iso);
  const some = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (ms < 36e5) return some(Math.max(1, Math.round(ms / 6e4)), 'minute');
  if (ms < DAY) return some(Math.round(ms / 36e5), 'hour');
  if (ms < 60 * DAY) return some(Math.floor(ms / DAY), 'day');
  return `${Math.round(ms / (30.44 * DAY))} months`;
}

const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;

// One ticket, one waiting person, one holder: keep the most pressing reason only.
function dedupe(entries) {
  // A request still waiting for a yes is not also waiting for a reply.
  const unapproved = new Set(entries.filter((e) => e.kind === 'approve').map((e) => e.key));
  const best = new Map();
  for (const entry of entries) {
    if (entry.kind === 'reply' && unapproved.has(entry.key)) continue;
    const id = JSON.stringify([entry.actor?.id ?? NOBODY, entry.key, entry.waiter.id]);
    const had = best.get(id);
    if (!had || ORDER.indexOf(entry.kind) < ORDER.indexOf(had.kind)) best.set(id, entry);
  }
  return [...best.values()];
}

function groupByHolder(entries) {
  const rows = new Map();
  const everyone = new Set();
  for (const entry of dedupe(entries)) {
    const { actor, ...item } = entry;
    const id = actor?.id ?? NOBODY;
    if (!rows.has(id)) {
      rows.set(id, { id, name: actor?.name ?? null, avatar: actor?.avatar ?? null, items: [] });
    }
    rows.get(id).items.push(item);
    everyone.add(item.waiter.id);
  }
  const list = [...rows.values()];
  for (const row of list) {
    row.items.sort(age);
    row.waiting = new Set(row.items.map((i) => i.waiter.id)).size;
    row.since = row.items[0].since;
  }
  // Unheld work first, because handing it to somebody is the quickest fix. Then longest wait.
  list.sort((a, b) => (b.id === NOBODY) - (a.id === NOBODY) || age(a, b));
  return { rows: list, waiting: everyone.size };
}

function headline(waiting) {
  if (!waiting) return 'Nobody is waiting on your team.';
  return `${people(waiting)} ${waiting === 1 ? 'is' : 'are'} waiting on your team.`;
}

const WHAT = {
  approve: (title) => `for a yes on ${title}`,
  unblock: (title) => `for ${title} to be finished`,
  reply: (title) => `for a reply on ${title}`,
  late: (title) => `for ${title}`,
};

function rowSentences(row, now) {
  const first = row.items[0];
  const lead = row.id === NOBODY
    ? `Nobody has these. ${people(row.waiting)} ${row.waiting === 1 ? 'is' : 'are'} waiting.`
    : `${row.name} has ${people(row.waiting)} waiting.`;
  const what = WHAT[first.kind](first.title).replace(/\.+$/, '');
  const start = row.waiting === 1 ? 'It is' : 'The longest is';
  return [lead, `${start} ${first.waiter.first}, ${waited(first.since, now)}, ${what}.`];
}

function itemSentence(item, now) {
  const who = item.waiter.name;
  const long = waited(item.since, now);
  if (item.kind === 'approve') return `${who} has needed a yes or no for ${long}.`;
  if (item.kind === 'reply') return `${who} has been waiting ${long} for a reply.`;
  if (item.kind === 'unblock') {
    return `${who} can't start ${item.blockedKey} until this is finished. Both have been open for ${long}.`;
  }
  return item.overdue
    ? `${who} asked for this. Its due date passed ${long} ago.`
    : `${who} asked for this. Nobody has touched it for ${long}.`;
}

// One row per waiting person: their longest wait, then the rest of theirs. Items come oldest first.
function byWaiter(items) {
  const rows = new Map();
  for (const item of items) {
    const id = item.waiter?.id ?? item.key;
    if (rows.has(id)) rows.get(id).rest.push(item);
    else rows.set(id, { id, first: item, rest: [] });
  }
  return [...rows.values()];
}

module.exports = { NOBODY, byWaiter, groupByHolder, headline, itemSentence, rowSentences, waited };
