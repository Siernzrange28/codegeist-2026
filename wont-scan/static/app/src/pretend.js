// A made-up warehouse. The same core code runs here on a Map: no Jira.
'use strict';

const { US, causeId, handlers } = require('../../../src/lib/core');
const { memoryDb } = require('../../../src/lib/db');

const DAY = 864e5;

// Days ago, spread evenly: `count` boxes between `from` and `to` days back.
const spread = (count, from, to) =>
  Array.from({ length: count }, (_, i) => from + ((to - from) * (i + 0.5)) / count);

// Four on this weekday each week, so the forecast and "Mostly on" show.
const sameDay = [7, 14, 21, 28].flatMap((d) => [d, d, d, d]);

// [shipper, days since told or null, { problem: days ago for each box }, what they said]
const WAREHOUSE = [
  ['Fernwick Candles', null, {
    creased: [...sameDay, ...spread(7, 0, 29)], smudged: spread(5, 1, 26),
  }],
  ['Pell and Daughter Auto Parts', 12, {
    edge: [...spread(24, 12, 40), 2, 8], tape: [...spread(12, 12, 40), 5, 10],
  }, [9, 'Moving the labels to the top of the box']],
  ['Marlowe Paper Goods', null, {
    old: spread(11, 0, 28), edge: spread(3, 4, 20), broken: spread(4, 2, 22),
  }],
  // Told and not better, so the firmer message shows.
  ['Otterline Outdoors', 10, {
    tape: [...spread(8, 10.5, 38), ...spread(6, 0.5, 9.5)], creased: spread(2, 3, 18),
  }],
  ['Tinwhistle Toys', 3, { none: spread(8, 4, 30) }],
  ['Quillby Books', 24, { smudged: spread(24, 24.2, 52) }],
  ['Brackish Bay Soap', null, { hazmat: spread(4, 2, 25), building: spread(2, 6, 15) }],
];

// Numbers somebody typed off a label.
const NUMBERS = { 'Fernwick Candles': { creased: ['PO 4471', 'PO 4480'] } };

// Our own reasons: no truck, wrong belt, hazmat in the wrong area.
const OURS = { notruck: spread(6, 0.3, 20), belt: spread(3, 1, 25), hazlane: spread(2, 4, 18) };

async function seed(db) {
  const now = Date.now();
  for (const [problem, days] of Object.entries(OURS)) {
    const id = causeId(US, problem);
    await db.set(`item:PRETEND:${id}`, {
      id, shipper: US, problem, created: now - 50 * DAY, issueKey: null, done: false,
    });
    for (const [n, ago] of days.entries()) {
      await db.set(`ask:PRETEND:${id}:s${n}`, {
        id: `s${n}`, item: id, at: now - ago * DAY, n: 1, by: 'someone',
      });
    }
  }
  for (const [index, [name, toldAgo, causes, said]] of WAREHOUSE.entries()) {
    const sid = `p${index}`;
    const at = toldAgo === null ? null : now - toldAgo * DAY;
    const before = {};
    for (const [problem, days] of Object.entries(causes)) {
      const id = causeId(sid, problem);
      await db.set(`item:PRETEND:${id}`, {
        id, shipper: sid, problem, created: now - 50 * DAY, issueKey: null, done: false,
        ...(NUMBERS[name]?.[problem] ? {
          numbers: NUMBERS[name][problem].map((text, n) => ({ ask: `s${n}`, text, at: now - (n + 1) * DAY })),
        } : {}),
      });
      for (const [n, ago] of days.entries()) {
        await db.set(`ask:PRETEND:${id}:s${n}`, {
          id: `s${n}`, item: id, at: now - ago * DAY, n: 1, by: 'someone',
        });
      }
      if (at) before[problem] = days.filter((d) => d >= toldAgo && d < toldAgo + 28).length / 4;
    }
    await db.set(`shipper:PRETEND:${sid}`, {
      id: sid, name, created: now - 50 * DAY,
      told: at && {
        at, before: Object.values(before).reduce((a, b) => a + b, 0), causes: before,
        cameBack: null, stoppedAt: null,
      },
      ...(said ? { said: { text: said[1], at: now - said[0] * DAY } } : {}),
    });
  }
}

function pretend() {
  const db = memoryDb();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const env = { db, jira: null, project: 'PRETEND', who: 'you', now: Date.now, tz };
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
