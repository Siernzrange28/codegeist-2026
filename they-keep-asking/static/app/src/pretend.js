// A made-up hardware store. The same core code runs here on a Map: no model and no Jira.
'use strict';

const { handlers } = require('../../../src/lib/core');
const { memoryDb } = require('../../../src/lib/db');

const DAY = 864e5;
const ME = 'you';
const L = 'left';
const B = 'bought';
const C = 'back';

// [name, kind, how many, price, [days ago, what was said, what they did, logged by you]]
const STORE = [
  ['Shower door seal', 'carry', 14, 12.5, [
    [1, 'shower door seal for frameless glass', L, true],
    [2, 'the clear thing at the bottom of the shower door', B],
    [4, 'sello para la puerta de la regadera', L],
    [6, 'seal for a glass shower door', C, true],
    [9, 'the clear strip for my shower door', L],
  ]],
  ['Gas lines', 'find', 11, 18, [
    [1, 'gas line for a stove', L], [2, 'where are the gas lines', null, true],
    [5, 'flex line for the dryer, gas', B], [8, 'línea de gas para la estufa', L],
  ]],
  ['1/2 inch copper couplings', 'find', 9, null, [
    [1, 'half inch copper couplings', null, true], [3, '1/2 copper coupling', B],
    [7, 'coples de cobre de media', L],
  ]],
  ['1 x 1 x 3/4 tee', 'carry', 7, 6, [
    [2, '1 x 1 x 3/4 tee', L], [6, 'I need a 1 x 1 x 3/4 tee, you only have 1 x 3/4 x 1', L],
  ]],
  ['Bath towels', 'carry', 6, null, [[3, 'bath towels', L], [12, 'toallas de baño', L]]],
  ['Main water shutoff key', 'out', 5, 14, [
    [1, 'the key for the main water shutoff', L, true], [4, 'water shutoff key', C],
  ]],
  ['1-1/2 x 2 x 2 tee', 'carry', 4, null, [[5, '1-1/2 x 2 x 2 tee', L, true]]],
  ['Hair catcher for the drain', 'out', 4, 7, [
    [2, 'hair catcher for the shower drain', B], [10, 'the thing that catches hair in the drain', L],
  ]],
  ['1/2 to 5/8 flare adapter', 'carry', 3, null, [[4, '1/2 to 5/8 dryer flare adapter', L]]],
  ['Gate lock', 'out', 3, 9, [[3, 'gate lock, the shelf is empty', C]]],
  ['Shorter PVC lengths', 'carry', 3, null, [[11, 'PVC shorter than 10 feet', B, true]]],
  ['Spigot freeze cover', 'find', 2, null, [[1, 'freeze cover for the outside faucet', C]]],
];

const inDays = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

async function seed(db) {
  const now = Date.now();
  for (const [index, [name, kind, count, price, said]] of STORE.entries()) {
    const id = `p${index}`;
    const decision = {
      'Shower door seal': { type: 'yes', date: inDays(23), at: now - 3600e3 },
      'Shorter PVC lengths': {
        type: 'no', reason: 'we can cut a 10 ft length for you', at: now - 2 * DAY,
      },
      'Gas lines': {
        type: 'here', reason: 'aisle 12, bottom shelf, under the hoses', at: now - DAY,
      },
    }[name] ?? null;
    await db.set(`item:PRETEND:${id}`, {
      id, name, kind, price, decision, issueKey: null, created: now - 35 * DAY,
    });
    for (let n = 0; n < count; n += 1) {
      // The written-out asks are the recent ones; the rest repeat them further back.
      const [days, quote, did, mine] = said[n % said.length];
      const ago = n < said.length ? days : 8 + ((n * 7 + index * 3) % 27);
      await db.set(`ask:PRETEND:${id}:s${n}`, {
        id: `s${n}`, item: id, at: now - ago * DAY, kind, quote, did,
        by: mine && n < said.length ? ME : 'someone',
      });
    }
  }
}

function pretend() {
  const db = memoryDb();
  const env = { db, llm: null, jira: null, project: 'PRETEND', who: ME, now: Date.now };
  const ready = seed(db);
  return async (name, payload = {}) => {
    await ready;
    try {
      return { ok: true, ...(await handlers[name](env, payload)) };
    } catch (error) {
      return { ok: false, message: error.message };
    }
  };
}

module.exports = { pretend };
