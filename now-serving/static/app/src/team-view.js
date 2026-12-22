'use strict';

const { openJiraIssue } = require('./bridge');
const { h } = require('./dom');
const { byWaiter, headline, itemSentence, rowSentences } = require('../../../src/lib/team');

const SHOWN = 4;
const PICK = 'waiting-team-project';

// A browser that blocks storage just forgets the pick.
const remembered = () => { try { return localStorage.getItem(PICK); } catch { return null; } };
const remember = (key) => { try { localStorage.setItem(PICK, key); } catch { /* not kept */ } };

function createTeamView({ call, redraw, pretend = () => false }) {
  let s;
  // Every answer checks it still belongs to the latest question.
  let turn = 0;
  const reset = () => { turn += 1; s = { projects: null, key: null, data: null, error: null, more: new Set(), theirs: new Set() }; };
  reset();

  async function look(key) {
    const mine = ++turn;
    if (key !== s.key) Object.assign(s, { key, data: null, more: new Set(), theirs: new Set() });
    s.error = null;
    redraw();
    const said = await call('team', { projectKey: key });
    if (mine !== turn) return;
    if (said.error) s.error = said.error;
    else s.data = said;
    redraw();
  }

  async function open() {
    if (s.projects?.length) return look(s.key);
    const mine = ++turn;
    s.error = null;
    const said = await call('projects');
    if (mine !== turn) return null;
    if (said.error) { s.error = said.error; return redraw(); }
    s.projects = said.projects;
    s.listCapped = said.capped;
    if (!s.projects.length) return redraw();
    const saved = remembered();
    return look((s.projects.find((p) => p.key === saved) ?? s.projects[0]).key);
  }

  function title() {
    if (s.error) return ["Can't check right now.", s.error];
    if (s.projects && !s.projects.length) {
      return ['Nobody is waiting on your team.', "Jira didn't show you any projects."];
    }
    if (!s.data) return ['Checking who is waiting.', null];
    const { waiting, partial } = s.data;
    return [!waiting && partial ? "Can't check everything right now." : headline(waiting),
      "This shows open work only. It's here so you can help, not keep score."];
  }

  function picker() {
    if (!s.projects?.length) return null;
    const select = h('select', { id: 'project', onchange: (e) => { remember(e.target.value); look(e.target.value); } },
      s.projects.map((p) => h('option', { value: p.key }, p.name)));
    select.value = s.key;
    return h('div', { class: 'pick' }, h('label', { for: 'project' }, 'Project'), select,
      s.listCapped ? h('span', { class: 'note' }, 'Only the first 50 projects are listed.') : null);
  }

  // Pretend keys lead nowhere, so they are plain words there.
  const where = (item) => (pretend()
    ? h('span', { class: 'where' }, `${item.key}  ${item.title}`)
    : h('button', { class: 'where', type: 'button', onclick: () => openJiraIssue(item.key) },
      `${item.key}  ${item.title}`));
  const one = (item) => h('li', null, h('p', null, itemSentence(item)), where(item));

  // One person once. Their longest wait shows; the rest open on a press.
  function waiter(row, person) {
    const id = `${row.id}|${person.id}`;
    const open = s.theirs.has(id);
    return [one(person.first),
      ...(open ? person.rest.map(one) : []),
      person.rest.length && !open ? h('li', { class: 'also' }, h('button', { class: 'quiet more', type: 'button',
        onclick: () => { s.theirs.add(id); redraw(); } }, `and ${person.rest.length} more`)) : null];
  }

  function holder(row) {
    const [lead, longest] = rowSentences(row);
    const people = byWaiter(row.items);
    const shown = s.more.has(row.id) ? people : people.slice(0, SHOWN);
    const hidden = people.length - shown.length;
    return h('article', { class: 'holder' },
      h('div', null, h('h2', null, lead), h('p', null, longest)),
      h('ul', null,
        shown.flatMap((p) => waiter(row, p)),
        hidden ? h('li', null, h('button', { class: 'quiet more', type: 'button',
          onclick: () => { s.more.add(row.id); redraw(); } }, `Show ${hidden} more`)) : null));
  }

  function view(tryPretend) {
    const [big, small] = title();
    const data = s.error ? null : s.data;
    return h('div', null,
      h('header', null, h('h1', null, big), small ? h('p', null, small) : null, picker(),
        tryPretend && (s.error || (data && !data.waiting) || (s.projects && !s.projects.length))
          ? h('button', { class: 'plain try', type: 'button', onclick: tryPretend }, 'Try it with pretend people')
          : null),
      data ? h('section', null, data.rows.map(holder)) : null,
      data?.capped ? h('p', { class: 'note' },
        'This project has more open work than fits here. Only the oldest tickets are counted.') : null,
      data?.partial ? h('p', { class: 'note' },
        "Some of Jira didn't answer, so there may be more people than this.") : null);
  }

  return { open, reset, view };
}

module.exports = { createTeamView };
