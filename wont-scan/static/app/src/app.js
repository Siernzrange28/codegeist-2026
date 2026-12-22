'use strict';

const bridge = require('./bridge');
const { h } = require('./dom');
const { listView } = require('./listview');
const live = require('./live');
const { logView } = require('./logview');
const { pretend } = require('./pretend');

const app = document.getElementById('app');
const announce = document.getElementById('announce');
const say = (text) => { announce.textContent = text; };
const call = async (name, payload) => {
  const said = await bridge.invokeResolver(name, payload)
    .catch(() => ({ ok: false, message: 'Jira did not answer. Reload the page.' }));
  if (said.ok) live.tell(name);
  return said;
};

let isPretend = false;
let onScreen = null;
let listening = false;
const TABS = [['log', "One won't scan"], ['list', 'Who keeps doing it']];

async function show(view, open) {
  // A count still being tapped in is saved before anybody reads or copies it.
  await onScreen?.settle?.();
  const data = await call('load');
  if (!data.ok) return empty(data.message);
  const tabs = TABS.map(([value, label]) => h('button', {
    type: 'button', class: 'tab', 'aria-current': String(value === view), onclick: () => show(value),
  }, label));
  const body = view === 'log'
    ? logView({ call, say, shippers: data.shippers, openTicket: bridge.openJiraIssue })
    : listView({
      data, call, say, open, openTicket: bridge.openJiraIssue, openEmail: bridge.openEmail,
    });
  onScreen = body;
  if (!isPretend && !listening) {
    listening = true;
    live.listen(() => { if (!isPretend && onScreen?.isConnected) onScreen.update?.(); });
  }
  return app.replaceChildren(
    h('header', null,
      // The public try-it page already says so, and has nothing to go back to.
      isPretend && bridge.hasForgeHost() && h('div', { class: 'banner' },
        h('p', null, 'Pretend warehouse. Nothing goes to Jira.'),
        h('button', { type: 'button', onclick: leave }, 'Leave')),
      h('h1', { class: 'title' }, "Won't Scan"),
      h('nav', null, tabs)),
    body);
}

function start(withPretend, view = 'log', open) {
  isPretend = withPretend;
  bridge.usePretend(withPretend ? pretend() : null);
  return show(view, open);
}

function leave() {
  isPretend = false;
  bridge.usePretend(null);
  return empty();
}

function empty(message) {
  const host = bridge.hasForgeHost();
  app.replaceChildren(h('div', { class: 'empty card' },
    h('h1', null, "Won't Scan"),
    h('p', null, "A label won't scan. Tap who sent it and what's wrong. " +
      'Then somebody can tell them.'),
    message && h('p', { class: 'warn' }, message),
    host && h('button', { type: 'button', class: 'go', onclick: () => start(false) }, 'Log a box'),
    h('button', { type: 'button', class: host ? '' : 'go', onclick: () => start(true) },
      'Show me with a pretend warehouse')));
}

async function begin() {
  if (!bridge.hasForgeHost()) {
    // Local preview only: #log or #list opens the pretend warehouse.
    const [, view] = /^#(log|list)/.exec(window.location.hash) ?? [];
    return view ? start(true, view) : empty();
  }
  const data = await call('load');
  if (data.ok && data.shippers.length) return start(false);
  return empty(data.ok ? null : data.message);
}

begin();
