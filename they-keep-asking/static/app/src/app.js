'use strict';

const { askView } = require('./askview');
const bridge = require('./bridge');
const { h } = require('./dom');
const { listView } = require('./listview');
const live = require('./live');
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

async function show(view, open) {
  const data = await call('load');
  if (!data.ok) return empty(data.message);
  const changed = async () => {
    const fresh = await call('load');
    return fresh.ok ? fresh : null;
  };
  const tabs = [['ask', 'Somebody asked'], ['list', 'What they ask for']].map(([value, label]) =>
    h('button', {
      type: 'button', class: 'tab', 'aria-current': String(value === view),
      onclick: () => show(value),
    }, label));
  const body = view === 'ask'
    ? askView({ call, say, mine: data.mine, changed, openItem: (id) => show('list', id) })
    : listView({
      items: data.items, call, say, open, openTicket: bridge.openJiraIssue,
      pretend: isPretend && bridge.hasForgeHost(),
    });
  onScreen = body;
  if (!isPretend && !listening) {
    listening = true;
    live.listen(() => { if (!isPretend && onScreen?.isConnected) onScreen.update(); });
  }
  return app.replaceChildren(
    h('header', null,
      h('h1', null, 'They Keep Asking'),
      // Outside Jira the page around this already says it's pretend, and leaving goes nowhere.
      isPretend && bridge.hasForgeHost() && h('p', { class: 'banner' }, 'Pretend store. Nothing goes to Jira. ',
        h('button', { type: 'button', class: 'plain', onclick: leave }, 'Leave')),
      h('nav', null, tabs)),
    body);
}

function start(withPretend, view = 'ask', open) {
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
  app.replaceChildren(h('div', { class: 'empty' },
    h('h1', null, 'They Keep Asking'),
    h('p', null, 'Customers keep asking for something. Count it, and somebody can finally answer.'),
    message && h('p', { class: 'warn' }, message),
    h('button', { type: 'button', class: 'go', onclick: () => start(true) },
      'Show me with a pretend store'),
    h('button', {
      type: 'button', class: 'second',
      onclick: () => {
        if (bridge.hasForgeHost()) start(false);
        else empty('Your own store needs the app running inside Jira.');
      },
    }, 'Start with mine')));
}

async function begin() {
  if (!bridge.hasForgeHost()) {
    // Local preview only: #ask, #list or #list-p1 opens the pretend store.
    const [, view, open] = /^#(ask|list)(?:-(p\d+))?/.exec(window.location.hash) ?? [];
    return view ? start(true, view, open) : empty();
  }
  const data = await call('load');
  if (data.ok && data.items.length) return start(false);
  return empty(data.ok ? null : data.message);
}

begin();
