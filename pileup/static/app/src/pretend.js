'use strict';

// Made-up tickets, sorted into piles by the same code that sorts real ones.
// It all lives in the browser: nothing is written to Jira and nobody gets a message.
const { applyPutTogether, enrichPilesWithSent, pileTickets } = require('../../../src/lib/pile');

const { buildHistory } = require('../../../src/lib/history');

const MINUTE = 6e4;
// Earlier outages: title, days ago, people, minutes to the first answer, minutes to fixed.
const EARLIER = [
  ["Can't get on the VPN", 68, 9, 52, 190],
  ["Can't get on the VPN", 27, 6, 14, 95],
  ['Email is not arriving', 41, 11, 23, 160],
  ['Label printer prints blank labels', 12, 4, 33, null],
];
const TICKETS = [
  ['Marta Quinlan', 41, "Can't get on the VPN", 'The VPN says error 809 since this morning.'],
  ['Desmond Oyelaran', 39, 'vpn down??', 'Error 809 every time I connect to the VPN.'],
  ['Wren Takahashi', 36, 'No shared drives', 'The VPN will not connect. Error 809 on the VPN.'],
  ['Gil Fairbanks', 33, 'VPN error 809', 'Restarted twice. The VPN still will not connect.'],
  ['Noor Haddad', 28, 'Nothing opens from home', 'The VPN will not connect. VPN error 809.'],
  ['Petra Lindqvist', 24, 'VPN keeps failing', 'The VPN connects for a second and drops. Error 809.'],
  ['Sol Arceneaux', 12, 'Is the VPN broken for everyone?', 'Error 809 for my whole team on the VPN.'],
  ['Joelle Brandt', 95, 'Label printer prints blank labels', 'The label printer feeds blank labels at packing.'],
  ['Kofi Mensah', 88, 'Blank labels at packing', 'Label printer at packing, every label is blank.'],
  ['Ruthie Kalb', 71, 'label printer broken again', 'Blank labels. Changed the roll, printer still blank.'],
  ['Imani Brooks', 8, 'Clock-in page is white. VPN?', 'My manager needs my hours by noon.'],
  ['Anselm Dorsey', 130, 'New badge for Monday', 'A new person starts Monday and needs a door badge.'],
  ['Yara Petrossian', 190, 'Second monitor', 'My desk has one monitor. Could I get another?'],
  ['Tobias Hartnell', 240, 'Payroll shows my old address', 'I moved in November.'],
];
const ORDERS = new Set(['New badge for Monday', 'Second monitor']);

function pretendTickets() {
  const first = (name) => name.split(' ')[0];
  const all = TICKETS.map(([name, minutes, summary, words], i) => ({
    key: `PILE-${i + 1}`,
    summary,
    _description: words,
    created: new Date(Date.now() - minutes * MINUTE).toISOString(),
    person: { id: name, name, first: first(name), avatar: null },
  }));
  const sent = [];
  let rules = { keepApart: [], putTogether: [] };
  const before = [];
  const created = new Map(all.map((t) => [t.key, t.created]));
  const who = new Map(all.map((t) => [t.key, t.person.id]));
  // Ordinary orders, the way Jira Service Management types them. They never count as breaking.
  const requests = new Set(all.filter((t) => ORDERS.has(t.summary)).map((t) => t.key));
  EARLIER.forEach(([pileTitle, days, count, answer, fix], i) => {
    const start = Date.now() - days * 24 * 60 * MINUTE;
    const keys = Array.from({ length: count }, (_, n) => `OLD${i}-${n + 1}`);
    keys.forEach((key, n) => created.set(key, new Date(start + n * MINUTE).toISOString()));
    const reply = (minutes, closing) => ({
      pileTitle, closing, done: keys, at: new Date(start + minutes * MINUTE).toISOString(),
    });
    before.push(reply(answer, false));
    if (fix) before.push(reply(fix, true));
  });
  const closed = () => new Set(sent.filter((s) => s.closing && !s.undone).flatMap((s) => s.done));

  const answers = {
    load() {
      const gone = closed();
      const open = all.filter((t) => !gone.has(t.key));
      return {
        project: { key: 'PILE', name: 'Pretend desk' },
        tickets: open.map(({ _description, ...ticket }) => ticket),
        piles: enrichPilesWithSent(pileTickets(open, rules), open, sent),
        sent: [...sent].reverse(),
      };
    },
    history() {
      return { problems: buildHistory([...before, ...sent], created, who, Date.now(), requests), any: true };
    },
    send(job) {
      const record = {
        id: job.attempt, pileTitle: job.pileTitle, text: job.text, closing: job.close,
        at: new Date().toISOString(), byName: 'You', done: [...job.keys], failed: [],
        undoable: true, undone: false,
      };
      sent.push(record);
      return { sent: record };
    },
    undo({ id }) {
      const record = sent.find((s) => s.id === id);
      record.undone = true;
      return { done: record.done, failed: [] };
    },
    putTogether({ keys }) {
      rules = applyPutTogether(rules, keys);
      return {};
    },
  };
  return async (name, payload) => {
    if (name === 'send' || name === 'undo') await new Promise((done) => setTimeout(done, 700));
    return answers[name](payload);
  };
}

module.exports = { pretendTickets };
