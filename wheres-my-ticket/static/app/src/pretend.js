'use strict';

// Made-up requests, told and timed by the same code that reads real ones.
// It all lives in the browser: nothing is read from or written to Jira.
const { called, tell } = require('../../../src/lib/tell');
const { DAY, HOUR, askOpens, askText, standing, usual } = require('../../../src/lib/usual');

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const person = (name) => ({ id: name, name, avatar: null });

// How long the last twenty of each kind took, in days.
const PAST = {
  software: [0.2, 0.3, 0.5, 0.8, 1, 1.2, 1.5, 2, 2, 2.4, 3, 3.2, 4, 4.5, 5, 6, 7, 9, 12, 15],
  laptop: [2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 10, 11, 12, 14, 16, 21],
  access: [0.1, 0.1, 0.2, 0.2, 0.2, 0.3, 0.3, 0.4, 0.5, 0.5, 0.6, 0.8, 1, 1, 1.2, 1.5, 2, 2, 3, 4],
};
const ROWS = [
  ['WMT-3', 'Photo editor for the flyers', 'Dana Kowalski', 'software', 31, { approver: 'Walt Simmons' }],
  ['WMT-9', 'Access to the payroll folder', 'Marcus Bell', 'access', 6, {}],
  ['WMT-14', 'Laptop for a new hire', 'Priya Nair', 'laptop', 9, { holder: 'Beth Morales', started: true }],
  ['WMT-17', 'Design app for the window signs', 'Carl Jensen', 'software', 2,
    { holder: 'Beth Morales', started: true, question: 'Which team should this be billed to?' }],
  ['WMT-18', 'Access to the holiday calendar', 'Gloria Ortiz', 'access', 0.1, { holder: 'Raj Patel' }],
];
const FIELDS = [
  { id: 'priority', name: 'Priority', value: 'Medium' },
  { id: 'team', name: 'Team', value: 'Store support' },
  { id: 'needed', name: 'Needed by', value: 'January 4' },
];

function facts([key, title, from, kind, days, how]) {
  const created = ago(days * DAY);
  return {
    key, title, kind, created, resolved: null,
    status: { name: 'Open', category: how.started ? 'indeterminate' : 'new' },
    statusSince: ago(days * DAY * 0.8),
    assignee: how.holder ? person(how.holder) : null,
    reporter: person(from),
    approvals: how.approver
      ? [{ finalDecision: 'pending', created, approvers: [{ ...person(how.approver), decision: 'pending' }] }]
      : [],
    lastComment: how.question
      ? { author: person(how.holder), text: how.question, created: ago(5 * HOUR), robot: false }
      : null,
  };
}

function pretendDesk() {
  const found = ROWS.map(facts);
  const past = Object.fromEntries(Object.entries(PAST).map(([kind, days]) => [kind, usual(days.map((d) => d * DAY))]));
  const elapsed = (f) => Date.now() - new Date(f.created);
  let settings = { show: 'full', fields: [] };

  const answers = {
    deskLoad() {
      const rows = found.map((f) => {
        const story = tell(f, { viewer: null, show: 'full' });
        const { half, most } = past[f.kind];
        const { late, over } = standing(elapsed(f), past[f.kind]);
        return { key: f.key, title: f.title, from: f.reporter, headline: story.headline,
          elapsed: elapsed(f), half, most, late, over };
      });
      return { ok: true, canEdit: true, settings, more: false, older: 0,
        rows: rows.sort((a, b) => b.over - a.over || b.elapsed - a.elapsed) };
    },
    deskFields: () => ({ ok: true, fields: FIELDS }),
    deskPreview({ key, settings: wanted }) {
      const f = found.find((x) => x.key === key);
      const story = tell(f, { viewer: f.reporter.id, show: wanted.show });
      const who = wanted.show === 'team' ? null : story.who;
      return { ok: true, view: {
        key, title: f.title, mine: true, kind: story.kind, headline: story.headline,
        quote: story.quote ?? null, since: story.since, created: f.created, elapsed: elapsed(f),
        who: who ? { name: called(who, wanted.show), avatar: null } : null,
        past: past[f.kind], standing: standing(elapsed(f), past[f.kind]),
        extras: FIELDS.filter((x) => wanted.fields.some((w) => w.id === x.id)),
        ask: story.ask ? {
          to: story.askWho && wanted.show !== 'team' ? called(story.askWho, wanted.show) : null,
          text: askText(f, story, past[f.kind]),
          asked: null,
          opens: askOpens(story, f, past[f.kind]),
        } : null,
      } };
    },
    // Only the pretend desk can press the reminder. It says what would go out and sends nothing.
    deskRemind({ key }) {
      const f = found.find((x) => x.key === key);
      const story = tell(f, { viewer: f.reporter.id, show: settings.show });
      return { ok: true, message: `Pretend reminder, so nothing went to Jira. A real one would post this on ${key}: "${askText(f, story, past[f.kind])}"` };
    },
    deskSave({ settings: next }) {
      settings = structuredClone(next);
      return { ok: true, settings };
    },
  };
  return async (name, payload) => answers[name](payload);
}

module.exports = { pretendDesk };
