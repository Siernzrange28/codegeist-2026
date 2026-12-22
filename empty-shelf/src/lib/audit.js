'use strict';

// What the person who runs inventory sees. Pure: the server feeds it Jira and storage answers, the
// pretend shelf feeds it made-up history, and both are counted the same way.

const DAY_MS = 86400000;
const WINDOW_DAYS = 90;

const time = (at) => {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : null;
};

/**
 * waiting:  [{ binId, label, systemSays, since, by, ticketKey, ticket, unfinished }]
 * flags:    [{ binId, at }] one per count ticket that was raised while the system showed stock
 * bins:     the shelf as it is now, [{ binId, label }]
 * outcomes: { [binId]: { outcome, at } } the last finished count of a bin
 */
function summarize({ waiting = [], flags = [], bins = [], outcomes = {}, now = Date.now() }) {
  const queue = [...waiting].sort(
    (a, b) => (time(a.since) ?? Infinity) - (time(b.since) ?? Infinity) || a.binId.localeCompare(b.binId),
  );

  const onShelf = new Map(bins.map((bin) => [bin.binId.toLowerCase(), bin]));
  const groups = new Map();
  for (const flag of flags) {
    const at = time(flag.at);
    if (at === null || at < now - WINDOW_DAYS * DAY_MS) continue;
    const id = String(flag.binId).toLowerCase();
    const group = groups.get(id) ?? { count: 0, first: at, last: at };
    group.count += 1;
    group.first = Math.min(group.first, at);
    group.last = Math.max(group.last, at);
    groups.set(id, group);
  }

  const repeats = [...groups]
    .filter(([, g]) => g.count >= 2)
    .map(([id, g]) => {
      const bin = onShelf.get(id);
      const binId = bin ? bin.binId : id.toUpperCase();
      const known = outcomes[binId];
      // Only a count made after the latest flag says how that one turned out.
      const outcome = known && time(known.at) >= g.last ? known.outcome : null;
      return {
        binId,
        label: bin ? bin.label : null,
        onShelf: Boolean(bin),
        count: g.count,
        first: new Date(g.first).toISOString(),
        last: new Date(g.last).toISOString(),
        outcome,
      };
    })
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last) || a.binId.localeCompare(b.binId));

  return { waiting: queue, repeats };
}

// Made-up history for the pretend shelf: which bin (by position) was flagged how many days ago.
const PRETEND = [
  [0, [33, 19, 9, 2]],
  [2, [27, 6]],
  [4, [48, 40, 12]],
  [1, [15]],
];

function pretendHistory(bins, now = Date.now()) {
  const flags = [];
  const outcomes = {};
  for (const [index, days] of PRETEND) {
    const bin = bins[index];
    if (!bin) continue;
    for (const ago of days) flags.push({ binId: bin.binId, at: new Date(now - ago * DAY_MS).toISOString() });
    outcomes[bin.binId] = {
      outcome: index === 4 ? 'confirmed_zero' : 'restocked',
      at: new Date(now - (Math.min(...days) - 0.1) * DAY_MS).toISOString(),
    };
  }
  return { flags, outcomes };
}

module.exports = { DAY_MS, WINDOW_DAYS, pretendHistory, summarize };
