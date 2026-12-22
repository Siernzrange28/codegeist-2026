'use strict';

// The second screen, for whoever runs the help desk.
const { headline, line, waiting, waitingLine } = require('../../../src/lib/history');
const { h } = require('./dom');

const SHOWN = 50;

function rightNow(desk) {
  if (desk.error) return h('p', { class: 'note', role: 'alert' }, "Some is missing: open tickets didn't load.");
  const all = waiting(desk.piles, desk.tickets);
  if (!all.length) return null;
  return h('section', { class: 'now' },
    h('ul', null, all.slice(0, 5).map((w, i) => h('li', null, `${i ? '' : 'Right now: '}${waitingLine(w)}`))),
    all.length > 5 ? h('p', null, `${all.length - 5} more piles are waiting. See Piles.`) : null);
}

function historyView(broke, retry) {
  if (!broke) return h('div', { class: 'broke' }, h('p', { class: 'lead', role: 'status' }, 'Looking.'));
  const { history, desk } = broke;
  if (history.error) {
    return h('div', { class: 'broke' },
      h('h1', null, "The history didn't load."),
      h('p', { class: 'lead', role: 'alert' }, history.error),
      h('button', { class: 'plain try', type: 'button', onclick: retry }, 'Try again'),
      rightNow(desk));
  }
  const { problems } = history;
  let title = headline(problems);
  if (!problems.length) {
    title = history.missed ? "Jira didn't answer, so there's nothing to show yet." : history.any
      ? 'No answered problems in the last 90 days.'
      : 'Nothing here yet. After you answer a pile, it shows up here.';
  }
  return h('div', { class: 'broke' },
    h('h1', null, title),
    rightNow(desk),
    problems.length
      ? h('ul', { class: 'problems' }, problems.slice(0, SHOWN).map((p) => h('li', null, line(p))))
      : null,
    problems.length > SHOWN ? h('p', { class: 'note' }, `Showing ${SHOWN} of ${problems.length} problems.`) : null,
    history.missed
      ? h('p', { class: 'note', role: 'alert' }, "Some is missing, because Jira didn't answer for every ticket. Open this again in a minute.")
      : null,
    history.capped ? h('p', { class: 'note' }, 'There are too many to show them all. The oldest are left out.') : null,
    h('p', { class: 'source' },
      'Only problems answered with Pileup are counted, over the last 90 days. Someone with three tickets counts once. You only see problems with a ticket you can open. Times start when the first ticket came in.'));
}

module.exports = { historyView };
