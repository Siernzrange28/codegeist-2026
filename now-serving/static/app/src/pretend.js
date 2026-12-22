'use strict';

const { groupByHolder } = require('../../../src/lib/team');

// Made-up people, so an empty Jira still shows what the page does. It all lives in the browser.
const HOUR = 36e5;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

const PEOPLE = [
  ['Rosa Lind', 23 * DAY, 'approval', 'NOW-14', 'New laptop for the front desk',
    'needs your yes or no', 'Mine shuts off when I unplug it, so I carry the charger to every meeting.',
    ['approve', 'decline', 'reply', 'later']],
  ['Owen Pike', 3 * DAY, 'blocker', 'NOW-22', 'Send the price list to the printer',
    "can't start until you finish this", 'The print shop closes Friday.', ['done', 'reply', 'later', 'notme']],
  ['Mai Tran', 26 * HOUR, 'question', 'NOW-31', 'Holiday hours on the website',
    'asked you a question', 'Are we open on the 26th or not? Customers keep calling.', ['reply', 'later', 'notme']],
  ['Dana Ruiz', 20 * HOUR, 'question', 'NOW-33', 'Gift card will not work',
    "asked for help and hasn't heard from you", 'It says zero but I never used it. Can somebody check?', ['reply', 'later', 'notme']],
  ['Mai Tran', 7 * HOUR, 'approval', 'NOW-37', 'Swap the Saturday shift with Owen',
    'needs your yes or no', 'Owen already said yes. It just needs you.', ['approve', 'decline', 'reply', 'later']],
  ['Theo Marsh', 5 * HOUR, 'approval', 'NOW-35', 'Two days off in January',
    'needs your yes or no', 'January 14 and 15. Mai said she can cover.', ['approve', 'decline', 'reply', 'later']],
];

// The same made-up office from a manager's side: who the team is holding up.
const TEAM = [
  ['Mai Tran', 'Emma Hale', 'approve', 'NOW-7', 'Photo editing software', 548 * DAY],
  ['Mai Tran', 'Ben Ortiz', 'reply', 'NOW-41', "Badge reader at the side door doesn't work", 6 * DAY],
  ['Mai Tran', 'Priya Shah', 'late', 'NOW-27', 'Order new aprons', 19 * DAY, { overdue: false }],
  ['Theo Marsh', 'Owen Pike', 'unblock', 'NOW-18', "Agree next month's prices", 12 * DAY, { blockedKey: 'NOW-24' }],
  ['Theo Marsh', 'Rosa Lind', 'late', 'NOW-12', 'Fix the front desk phone', 8 * DAY, { overdue: true }],
  ['Owen Pike', 'Priya Shah', 'reply', 'NOW-44', 'Wrong amount on the March bill', 2 * DAY],
  [null, 'Ben Ortiz', 'reply', 'NOW-46', 'Key card for the new hire', 4 * DAY],
];

function pretendTeam(name) {
  if (name === 'projects') return { projects: [{ key: 'NOW', name: 'Front office' }], partial: false };
  const person = (n) => n && { id: `pretend-${n}`, name: n, first: n.split(' ')[0], avatar: null };
  const entries = TEAM.map(([actor, waiter, kind, key, title, waited, more]) =>
    ({ actor: person(actor), waiter: person(waiter), kind, key, title, since: ago(waited), ...more }));
  return { ...groupByHolder(entries), partial: false, capped: false };
}

function pretendPeople() {
  const people = [];
  PEOPLE.forEach(([name, waited, kind, key, title, line, quote, can]) => {
    const since = ago(waited);
    const item = { id: key, key, kind, title, line, quote, can, since };
    // One row per person, even when they're stuck on two things. The longest wait comes first.
    const known = people.find((p) => p.name === name);
    if (known) known.items.push(item);
    else people.push({ id: `pretend-${key}`, name, first: name.split(' ')[0], avatar: null, waitingSince: since, items: [item] });
  });
  const handled = new Set();
  const undoable = new Set(['reply', 'done', 'later', 'notme']);
  return async (name, payload) => {
    if (name === 'projects' || name === 'team') return pretendTeam(name);
    if (name === 'load') {
      const left = people.map((p) => ({ ...p, items: p.items.filter((i) => !handled.has(i.id)) }))
        .filter((p) => p.items.length)
        .map((p) => ({ ...p, waitingSince: p.items[0].since }))
        .sort((a, b) => new Date(a.waitingSince) - new Date(b.waitingSince));
      return { people: left, partial: false };
    }
    if (payload.action === 'undo') handled.delete(payload.itemId);
    else handled.add(payload.itemId);
    return {
      ok: true,
      message: 'Handed back to the team.',
      undo: undoable.has(payload.action) ? 'pretend' : null,
    };
  };
}

module.exports = { pretendPeople };
