'use strict';

const { insideJira, invokeResolver, openJiraIssue, usePretend } = require('./bridge');
const { face, h, keepFocus } = require('./dom');
const { pace } = require('./pace');
const { pretendPeople } = require('./pretend');
const { capLabel, tally } = require('./tally');
const { createTeamView } = require('./team-view');

const app = document.getElementById('app');
const REFRESH = 20000;
const HOLD = 4;
const QUICK = ['Yes.', 'No.', "I'll look at it today.", "I'm not sure. Can you tell me more?"];

const state = { data: null, more: new Set(), open: null, text: '', holding: null, done: [], notes: new Map(), pretend: false, tab: 'me', inJira: false, notMine: null, who: '' };
let timer = null;

const fill = (host, ...parts) => host.replaceChildren(...parts.flat().filter(Boolean));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const call = async (name, payload) =>
  (await invokeResolver(name, payload).catch(() => null))
    ?? { error: 'Jira did not answer. Reload the page.' };

function waited(iso) {
  const ms = Date.now() - new Date(iso);
  if (ms < 36e5) return plural(Math.max(1, Math.round(ms / 6e4)), 'minute');
  if (ms < 864e5) return plural(Math.round(ms / 36e5), 'hour');
  if (ms < 60 * 864e5) return plural(Math.floor(ms / 864e5), 'day');
  return `${Math.round(ms / (30.44 * 864e5))} months`;
}

const isDone = (item) => state.done.some((d) => d.id === item.id && !d.undone);
const waiting = () => state.data.people.filter((p) => p.items.some((i) => !isDone(i)));

async function act(person, item, action, text) {
  state.notes.set(item.id, 'Working on it');
  draw();
  const said = await call('act', {
    itemId: item.id, key: item.key, kind: item.kind, action, text,
  });
  if (said.error || !said.ok) {
    state.notes.set(item.id, said.error ?? said.message);
  } else {
    state.notes.delete(item.id);
    const words = {
      reply: `${person.first} has your answer.`,
      done: `${person.first} can start now.`,
      approve: `You said yes to ${person.first}.`,
      decline: `You said no to ${person.first}.`,
      later: 'Back here tomorrow at 8.',
    };
    state.done.push({
      id: item.id, person, item, message: words[action] ?? said.message, undo: said.undo,
    });
    if (state.open === item.id) { state.open = null; state.text = ''; }
    if (state.notMine === item.id) { state.notMine = null; state.who = ''; }
  }
  draw();
}

async function takeBack(entry) {
  const said = await call('act', {
    itemId: entry.id, key: entry.item.key, kind: entry.item.kind, action: 'undo', text: entry.undo,
  });
  if (said.ok) entry.undone = true;
  else entry.message = said.error ?? said.message;
  draw();
}

// A yes can't be taken back in Jira, so there are a few seconds to stop it first.
function hold(person, item, action) {
  if (state.holding) return;
  clearInterval(timer);
  state.holding = { id: item.id, action, left: HOLD };
  timer = setInterval(() => {
    state.holding.left -= 1;
    // Only the number changes, so Stop is the same button for the whole countdown.
    if (state.holding.left > 0) return state.holding.say?.();
    clearInterval(timer);
    state.holding = null;
    return act(person, item, action);
  }, 1000);
  draw();
}

function answerBox(person, item) {
  const area = h('textarea', { rows: '3', maxlength: '3000', 'aria-label': `Your answer to ${person.first}`,
    oninput: (e) => { state.text = e.target.value; } });
  area.value = state.text;
  return h('div', { class: 'answer' },
    h('div', { class: 'quick' }, QUICK.map((q) =>
      h('button', { type: 'button', onclick: () => { state.text = q; area.value = q; area.focus(); } }, q))),
    area,
    h('div', { class: 'pair' },
      h('button', { class: 'yes', type: 'button', onclick: () => {
        if (state.text.trim()) act(person, item, 'reply', state.text.trim());
        else area.focus();
      } }, `Send to ${person.first}`),
      h('button', { class: 'quiet', type: 'button', onclick: () => { state.open = null; draw(); } }, 'Close')));
}

// One optional line, so the note says where it should go. Works with nothing typed.
function notMineBox(person, item) {
  const input = h('input', { type: 'text', maxlength: '80', id: `who-${item.id}`, autocomplete: 'off',
    placeholder: 'Optional', oninput: (e) => { state.who = e.target.value; } });
  input.value = state.who;
  return h('div', { class: 'answer' },
    h('label', { for: `who-${item.id}` }, 'Who should have it?'),
    input,
    h('div', { class: 'pair' },
      h('button', { class: 'yes', type: 'button', onclick: () => act(person, item, 'notme', state.who.trim()) },
        'Say not mine'),
      h('button', { class: 'quiet', type: 'button', onclick: () => { state.notMine = null; state.who = ''; draw(); } },
        'Close')));
}

// Pretend keys lead nowhere, so they are plain words there.
const where = (item, words) => (state.pretend
  ? h('span', { class: 'where' }, words)
  : h('button', { class: 'where', type: 'button', onclick: () => openJiraIssue(item.key) }, words));

function buttons(person, item) {
  const can = new Set(item.can);
  if (state.holding?.id === item.id) {
    const { holding } = state;
    const words = h('span', { class: 'saying', role: 'status' });
    holding.say = () => {
      words.textContent = `Saying ${holding.action === 'approve' ? 'yes' : 'no'} in ${holding.left}`;
    };
    holding.say();
    const stop = () => {
      if (state.holding !== holding) return;
      clearInterval(timer);
      state.holding = null;
      draw();
    };
    // Stops as soon as it's touched. Waiting for the finger to lift could be too late.
    return h('div', { class: 'pair' }, words,
      h('button', { class: 'plain', type: 'button', onpointerdown: stop, onclick: stop }, 'Stop'));
  }
  const talk = (label, main) => h('button', { class: main ? 'yes' : 'plain', type: 'button',
    onclick: () => { state.open = item.id; state.text = ''; draw(); } }, label);
  return h('div', { class: 'pair' },
    can.has('approve') && h('button', { class: 'yes', type: 'button', onclick: () => hold(person, item, 'approve') }, 'Yes'),
    can.has('decline') && h('button', { class: 'plain', type: 'button', onclick: () => hold(person, item, 'decline') }, 'No'),
    can.has('done') && h('button', { class: 'yes', type: 'button', onclick: () => act(person, item, 'done') }, "It's done"),
    can.has('reply') && talk(can.has('approve') ? 'Ask first' : can.has('done') ? `Tell ${person.first}` : `Answer ${person.first}`,
      !can.has('approve') && !can.has('done')),
    can.has('later') && h('button', { class: 'quiet', type: 'button', onclick: () => act(person, item, 'later') }, 'Tomorrow'),
    can.has('notme') && h('button', { class: 'quiet', type: 'button', onclick: () => {
      state.notMine = item.id; state.who = ''; draw();
    } }, 'Not mine'));
}

function ask(person, item) {
  const entry = state.done.find((d) => d.id === item.id && !d.undone);
  if (entry) {
    return h('div', { class: 'ask over' }, h('p', { role: 'status' }, entry.message),
      entry.undo ? h('button', { class: 'quiet', type: 'button', onclick: () => takeBack(entry) }, 'Undo') : null);
  }
  const note = state.notes.get(item.id);
  return h('div', { class: 'ask' },
    h('p', { class: 'line' }, `${person.first} ${item.line}.`.replace(/\.\.$/, '.')),
    item.quote ? h('blockquote', null, item.quote) : null,
    where(item, item.quote === item.title ? item.key : `${item.key}  ${item.title}`),
    note ? h('p', { class: 'note', role: 'status' }, note) : null,
    note === 'Working on it' ? null
      : state.open === item.id ? answerBox(person, item)
        : state.notMine === item.id ? notMineBox(person, item) : buttons(person, item));
}

function row(person) {
  const over = person.items.every(isDone);
  // One thing at a time per person. The rest opens on demand.
  const all = state.more.has(person.id) || person.items.length === 1;
  const next = person.items.filter((i) => !isDone(i))[0];
  const shown = all ? person.items : person.items.filter((i) => isDone(i) || i === next);
  const hidden = person.items.length - shown.length;
  return h('article', { class: `person${over ? ' over' : ''}` },
    face(person, 72),
    h('div', { class: 'body' }, h('h2', null, person.name), shown.map((i) => ask(person, i)),
      hidden ? h('button', { class: 'quiet more', type: 'button', onclick: () => {
        state.more.add(person.id); draw();
      } }, `${hidden} more from ${person.first}`) : null),
    h('div', { class: 'wait' }, tally(person.waitingSince),
      capLabel(person.waitingSince) ? h('small', { class: 'cap' }, capLabel(person.waitingSince)) : null,
      h('span', null, waited(person.waitingSince))));
}

// An empty page shows nothing about how this works, so anyone can try it on made-up people.
function tryPretend(on) {
  if (state.holding) return null;
  usePretend(on ? pretendPeople() : null);
  teamView.reset();
  Object.assign(state, { data: null, more: new Set(), open: null, text: '', done: [], notes: new Map(), pretend: on, notMine: null, who: '' });
  if (state.tab === 'team') { teamView.open(); draw(); }
  return load();
}

// Outside Jira the page around this already says it's pretend, and there is no Jira to go back to.
const pretendBar = () => (state.inJira ? h('div', { class: 'pretend', role: 'status' },
  h('span', null, 'Pretend people. Nothing you press here reaches Jira.'),
  h('button', { class: 'quiet', type: 'button', onclick: () => tryPretend(false) }, 'Back to my Jira')) : null);

function headline(left) {
  if (!left.length) return 'Nobody is waiting on you.';
  return `${left.length} ${left.length === 1 ? 'person is' : 'people are'} waiting on you.`;
}

function pickTab(tab) {
  // Stop has to stay on the screen while a yes is counting down.
  if (state.tab === tab || state.holding) return;
  state.tab = tab;
  if (tab === 'team') teamView.open();
  draw();
  app.querySelector('.tabs [aria-pressed="true"]')?.focus();
}

const tabs = () => h('nav', { class: 'tabs', 'aria-label': 'Which way' },
  [['me', 'Waiting on me'], ['team', 'Waiting on my team']].map(([id, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(state.tab === id), disabled: Boolean(state.holding),
      onclick: () => pickTab(id) }, label)));

const draw = () => keepFocus(app, paint);

function paint() {
  if (state.tab === 'team') {
    return fill(app, tabs(), state.pretend ? pretendBar() : null,
      teamView.view(state.pretend ? null : () => tryPretend(true)));
  }
  if (!state.data) return fill(app, tabs(), state.pretend ? pretendBar() : null);
  const { people, partial } = state.data;
  const left = waiting();
  const longest = left[0];
  fill(app,
    tabs(),
    state.pretend ? pretendBar() : null,
    h('header', null,
      h('h1', null, headline(left)),
      h('p', null, longest
        ? `${longest.first} has waited longest: ${waited(longest.waitingSince)}.`
        : state.done.length ? 'You got everyone moving again.' : "When someone needs a yes, an answer or your part finished, they'll be here."),
      !people.length && !state.pretend
        ? h('button', { class: 'plain try', type: 'button', onclick: () => tryPretend(true) }, 'Try it with pretend people')
        : null),
    h('section', { class: 'people' }, people.map(row)),
    partial ? h('p', { class: 'note' }, "Some of Jira didn't answer, so there may be more people than this.") : null);
}

async function load() {
  const mode = state.pretend;
  const said = await call('load');
  // They switched while this was on its way.
  if (mode !== state.pretend) return;
  if (state.holding) return;
  if (said.error) {
    if (!state.data && state.tab === 'me') {
      fill(app, tabs(), h('header', null, h('h1', null, "Can't check right now."), h('p', null, said.error)));
    }
    return;
  }
  // Keep the ones just handled on the page until it's reloaded, so nothing jumps.
  const here = new Set(said.people.map((p) => p.id));
  const kept = (state.data?.people ?? []).filter((p) => !here.has(p.id) && p.items.some(isDone));
  state.data = { ...said, people: [...said.people, ...kept]
    .sort((a, b) => new Date(a.waitingSince) - new Date(b.waitingSince)) };
  draw();
}

const teamView = createTeamView({ call, redraw: () => { if (state.tab === 'team') draw(); }, pretend: () => state.pretend });

insideJira().then((yes) => { state.inJira = yes; if (yes && state.pretend) draw(); }).catch(() => {});
draw();
load();
const due = pace();
setInterval(() => {
  if (!state.open && !state.notMine && !state.holding && due()) load();
}, REFRESH);
