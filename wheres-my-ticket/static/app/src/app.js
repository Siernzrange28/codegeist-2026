'use strict';

const { hostContext, invokeResolver, isRealJira, openJiraIssue, usePretend } = require('./bridge');
const { h } = require('./dom');
const { pace } = require('./pace');
const { redrawKey, tracker } = require('./tracker');
const { deskPage } = require('./deskpage');
const { pretendDesk } = require('./pretend');
const { drawDots } = require('./dots');

const app = document.getElementById('app');
const REFRESH = 12000;

const call = (name, payload) =>
  invokeResolver(name, payload).catch(() => ({ ok: false, message: 'Jira did not answer. Reload the page.' }));
const say = (text) => app.replaceChildren(h('p', { class: 'usual' }, text));

async function customer() {
  let shown = '';
  let lastHeadline = '';
  const show = (view, sent = false) => {
    const now = redrawKey(view);
    if (now === shown) return;
    if (!sent && app.querySelector('.draft') && view.headline === lastHeadline) return;
    shown = now;
    lastHeadline = view.headline;
    tracker(app, view, { onRemind: async () => {
      const said = await call('remind');
      if (!said.ok) return said.message;
      show(said.view, true);
      return null;
    } });
  };
  const load = async () => {
    const said = await call('track');
    if (said.ok) show(said.view);
    else if (!shown) say(said.message);
  };
  await load();
  const due = pace();
  setInterval(() => { if (due()) load(); }, REFRESH);
}

async function beforeAsking() {
  const said = await call('expect');
  if (!said.ok || !said.line) return app.replaceChildren();
  const chart = h('div', { class: 'dots' });
  app.replaceChildren(h('section', { class: 'tracker before' }, h('h2', null, said.line), chart));
  drawDots(chart, said.past, 0, { small: true });
  return null;
}

// A new desk has no history to show, so anyone can look around with made-up requests.
let inJira = true;

async function desk(pretend = false) {
  usePretend(pretend ? pretendDesk() : null);
  const data = await call('deskLoad');
  if (!data.ok) {
    return app.replaceChildren(h('div', { class: 'desk' }, h('div', { class: 'left' },
      h('h1', null, data.message),
      h('div', { class: 'thin' },
        h('p', null, 'You can still look around with pretend requests.'),
        h('button', { class: 'go', type: 'button', onclick: () => desk(true) }, 'Look around with pretend requests')))));
  }
  return deskPage(app, data, call, openJiraIssue, { pretend, onPretend: desk, inJira });
}

async function start() {
  const context = await hostContext();
  const { moduleKey, extension } = context;
  inJira = isRealJira(context);
  if (moduleKey === 'desk-page') return desk();
  return extension?.page === 'create_request' ? beforeAsking() : customer();
}

start();
