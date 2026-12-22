'use strict';

const { hasForgeHost, hostContext, invokeResolver, openJiraIssue, usePretend } = require('./bridge');
const { face, h, keepFocus } = require('./dom');
const { historyView } = require('./history-view');
const { listen, tell } = require('./live');
const { pace } = require('./pace');
const { pretendTickets } = require('./pretend');
const { canLeave, choice, insideJira, readsAs } = require('./screens');

const app = document.getElementById('app');
const HOLD_SECONDS = 8;
const REFRESH = 15000;
const READY = [
  {
    id: 'looking', label: "We're on it", close: false,
    text: "Hi {first}, we know about this and we're working on it now. You don't need to do anything. We'll tell you here when it's fixed.",
  },
  {
    id: 'fixed', label: "It's fixed", close: true,
    text: "Hi {first}, this is fixed now. If it still happens to you, answer here and we'll look again.",
  },
];

const state = {
  data: null, pile: null, out: new Set(), mode: null, chose: false, text: '', touched: false,
  phase: 'write', left: 0, stamped: new Set(), seen: new Set(), failed: [], result: null, job: null, note: '', from: null, pretend: false,
  tab: 'piles', broke: null, others: [], told: 0, inJira: false,
};
let timer = null;
const NO_RECALL = "You can take the reply back for 24 hours, but not the emails Jira already sent.";

const call = async (name, payload) => {
  const said = await invokeResolver(name, payload)
    .catch(() => ({ error: 'Jira did not answer. Reload the page.' }));
  return said ?? { error: 'Jira did not answer. Reload the page.' };
};
// Empty pieces stay out, the same way h() leaves them out.
const fill = (host, ...parts) => host.replaceChildren(...parts.flat().filter(Boolean));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const byKey = () => new Map(state.data.tickets.map((t) => [t.key, t]));
const clock = (iso) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

function when(iso) {
  const days = Math.floor((Date.now() - new Date(iso)) / 864e5);
  if (days < 1) return clock(iso);
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const people = (keys, map) => new Set(keys.map((k) => map.get(k)?.person?.id ?? k)).size;
// One person can file the same thing three times. Then the tickets are what there are several of.
const size = (keys, map) => {
  const count = people(keys, map);
  return count === 1 && keys.length > 1 ? plural(keys.length, 'ticket') : count === 1 ? '1 person' : `${count} people`;
};
const chosen = () => state.pile.keys.filter((k) => !state.out.has(k));
// Pretend keys lead nowhere, so they aren't buttons.
const ticketKey = (key) => (state.pretend
  ? h('span', { class: 'key' }, key)
  : h('button', { class: 'link', type: 'button', onclick: () => openJiraIssue(key) }, key));

// The reply that already went to this pile, when newer tickets have joined it since.
const lastSent = (pile) =>
  state.data.sent.find((s) => !s.undone && s.text && s.done.some((k) => pile.keys.includes(k)));

function pick(pile) {
  const fresh = pile.fresh?.length && lastSent(pile);
  Object.assign(state, {
    pile, phase: 'write', stamped: new Set(pile.sentTo ?? []), failed: [],
    result: null, note: '', touched: false, chose: false,
  });
  setMode(fresh ? null : 'looking');
  if (fresh) state.text = fresh.text;
}

function setMode(id) {
  const ready = READY.find((r) => r.id === id);
  state.mode = id;
  if (ready && !state.touched) state.text = ready.text;
}

// Everyone still waiting for this answer. Closing speaks to everyone again.
const targets = () => {
  const closing = state.mode === 'fixed';
  return chosen().filter((k) => closing || !(state.pile.sentTo ?? []).includes(k));
};

// ---- Other people on this page ----

const OTHERS_FOR = 40000;
const overlaps = (keys) => Boolean(state.pile?.keys.some((k) => keys.includes(k)));
const other = (keys) => state.others.find((o) => o.until > Date.now() && o.keys.some((k) => keys.includes(k)));

// Says it at most every 15 seconds while somebody keeps writing.
function answering() {
  if (Date.now() - state.told < 15000) return;
  state.told = Date.now();
  tell('answering', { who: state.data.me, keys: state.pile.keys });
}

const otherWords = () => {
  const one = state.pile && other(state.pile.keys);
  return one ? `${one.who} is answering this pile right now.` : '';
};

function showOthers() {
  const line = document.querySelector('.other');
  if (line) line.textContent = otherWords();
  for (const el of document.querySelectorAll('[data-pile]')) {
    const pile = state.data.piles.find((p) => p.id === el.dataset.pile);
    const one = pile && other(pile.keys);
    el.textContent = one ? `${one.who} is answering` : el.dataset.was;
  }
}

async function heard({ kind, who, keys }) {
  if (state.pretend || !state.data) return;
  if (kind === 'answering') {
    state.others = [...state.others.filter((o) => o.who !== who), { who, keys, until: Date.now() + OTHERS_FOR }];
    showOthers();
    setTimeout(showOthers, OTHERS_FOR + 100);
    return;
  }
  state.others = state.others.filter((o) => o.who !== who);
  if (state.tab === 'broke') { showBroke(); return; }
  const mine = overlaps(keys);
  // Two people were about to say the same thing. The one who was first wins.
  const caught = kind === 'sent' && mine && state.phase === 'hold';
  if (caught) stop();
  if (state.phase !== 'write') { showOthers(); return; }
  const { text, mode, touched } = state;
  await load();
  if (state.phase !== 'write' || !state.data) return;
  if (touched) Object.assign(state, { text, mode, touched });
  if (kind === 'sent' && mine) {
    state.note = `${who} just answered this pile.${caught ? ' Yours was stopped and nobody got it twice.' : ''}`;
  }
  await redraw();
}

// ---- Sending ----

function hold() {
  if (!state.text.trim()) { state.note = 'Write something first.'; return draw(); }
  state.phase = 'hold';
  state.left = HOLD_SECONDS;
  state.note = '';
  state.told = 0;
  answering();
  timer = setInterval(() => {
    state.left -= 1;
    // Only the number and the bar change, so Stop is the same button for the whole countdown.
    if (state.left > 0) return state.tick?.();
    clearInterval(timer);
    return send();
  }, 1000);
  return draw();
}

function stop() {
  if (state.phase !== 'hold') return;
  clearInterval(timer);
  state.phase = 'write';
  state.note = 'Stopped. Nothing was sent.';
  draw();
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

// A button that's redrawn between finger down and finger up loses the press. So a refresh waits.
let pressing = false;
document.addEventListener('pointerdown', () => { pressing = true; }, true);
for (const up of ['pointerup', 'pointercancel']) {
  document.addEventListener(up, () => setTimeout(() => { pressing = false; }, 30), true);
}
async function redraw() {
  while (pressing) await wait(40);
  if (state.phase === 'write') draw();
}

async function stamp(keys) {
  for (const key of keys) {
    if (state.stamped.has(key)) continue;
    state.stamped.add(key);
    document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.classList.add('stamped');
    await wait(90);
  }
}

// The same job, with the same attempt id, is used until it's finished. Nobody gets it twice.
function send() {
  state.job = {
    keys: targets(), text: state.text, close: state.mode === 'fixed',
    pileTitle: state.pile.title, attempt: crypto.randomUUID(),
  };
  state.result = null;
  if (state.job.close) state.stamped = new Set();
  return carryOn();
}

const settled = () => (state.result?.done.length ?? 0) + (state.result?.failed.length ?? 0);

async function carryOn() {
  Object.assign(state, { phase: 'sending', note: '' });
  draw();
  // A big pile takes several trips. Give up only when nothing has moved for a while.
  let stuck = 0;
  while (stuck < 6) {
    const before = settled();
    const said = await call('send', state.job);
    if (said.sent) {
      state.result = said.sent;
      await stamp(said.sent.done);
    }
    if (said.sent && !said.more) {
      // What keeps breaking has to ask again.
      Object.assign(state, { phase: 'sent', failed: state.result.failed, job: null, broke: null });
      if (state.result.done.length) tell('sent', { who: state.data.me, keys: state.result.done });
      return draw();
    }
    if (settled() > before) stuck = 0;
    else {
      stuck += 1;
      // Turned down before anything went out, so there's nothing to finish.
      if (said.error && !state.result && stuck > 1) break;
      await wait(1500 * stuck);
    }
    state.note = said.error ?? '';
  }
  state.phase = 'stuck';
  return draw();
}

async function undo(sent = state.result) {
  const before = state.phase;
  state.phase = 'undoing';
  state.note = '';
  draw();
  let said;
  const done = new Set();
  const failed = new Map();
  // A big pile takes several trips here too.
  for (let trip = 0; trip < 25; trip += 1) {
    said = await call('undo', { id: sent.id, skip: [...failed.keys()] });
    for (const key of said.done ?? []) done.add(key);
    for (const one of said.failed ?? []) failed.set(one.key, one);
    if (said.error || !said.more) break;
  }
  if (!said.error) said = { ...said, done: [...done], failed: [...failed.values()] };
  if (said.error) Object.assign(state, { phase: before, note: said.error });
  else {
    if (said.done.length) tell('changed', { who: state.data.me, keys: said.done });
    for (const key of said.done) state.stamped.delete(key);
    Object.assign(state, {
      broke: null,
      // Not finished: stay where the button to carry on is.
      phase: said.more ? before : 'write',
      failed: said.failed,
      note: `Took it back from ${plural(said.done.length, 'ticket')}. Emails that already went out can't be pulled back.${
        said.more ? ' Not all of it is back yet. Press Take it back again.' : ''}`,
    });
    // The tickets are open again, so the whole pile is waiting for an answer.
    const { note, failed } = state;
    if (before === 'write') await load(state.pile?.keys[0]);
    else if (!said.failed.length) state.pile = { ...state.pile, sentTo: state.pile.sentTo.filter((k) => !said.done.includes(k)) };
    Object.assign(state, { note, failed });
  }
  draw();
}

// ---- Drawing ----

function slip(ticket) {
  const out = state.out.has(ticket.key);
  const stamped = state.stamped.has(ticket.key);
  const busy = state.phase !== 'write';
  // Only say fixed once it really went out that way.
  const closing = state.job?.close ?? (state.phase === 'sent' && state.result?.closing);
  // Pretend tickets can't be opened in Jira, so the reply can be read right on the card.
  const sent = state.pretend && stamped && state.phase === 'sent' ? state.result?.text : null;
  const got = sent && state.seen.has(ticket.key) ? sent : null;
  return h('article', { class: `slip${out ? ' out' : ''}${stamped ? ' stamped' : ''}${sent ? ' see' : ''}${got ? ' got' : ''}`, 'data-key': ticket.key },
    h('header', null, face(ticket.person, 28), h('strong', null, ticket.person?.name ?? 'Someone'),
      h('time', { datetime: ticket.created }, when(ticket.created))),
    h('p', null, got ? got.replace(/\{first\}/g, ticket.person?.first ?? 'there') : ticket.summary),
    h('footer', null,
      ticketKey(ticket.key),
      sent ? h('button', { class: 'link', type: 'button', onclick: () => {
        if (got) state.seen.delete(ticket.key); else state.seen.add(ticket.key);
        draw();
      } }, got ? 'See the ticket' : `See what ${ticket.person?.first ?? 'they'} got`) : null,
      busy || stamped ? null : h('button', { class: 'link', type: 'button', onclick: () => {
        if (out) state.out.delete(ticket.key); else state.out.add(ticket.key);
        draw();
      } }, out ? 'Put back' : 'Not this')),
    h('span', { class: 'stamp', 'aria-hidden': 'true' }, closing ? 'Fixed' : 'Answered'));
}

function drawComposer() {
  const box = document.getElementById('composer');
  if (!box) return;
  const map = byKey();
  const keys = targets();
  const n = keys.length;
  const count = people(keys, map);

  if (state.phase === 'hold') {
    const words = h('p', { class: 'big', role: 'status' });
    const bar = h('i');
    state.tick = () => {
      words.textContent = `Sending to ${size(keys, map)} in ${state.left}`;
      bar.style.width = `${(state.left / HOLD_SECONDS) * 100}%`;
    };
    state.tick();
    // Stops as soon as it's touched. Waiting for the finger to lift could be too late.
    fill(box, words, h('div', { class: 'fuse' }, bar), h('p', { class: 'other', role: 'status' }, otherWords()),
      h('button', { class: 'main stop', type: 'button', onpointerdown: stop, onclick: stop }, 'Stop'),
      h('p', { class: 'note' }, NO_RECALL));
    return;
  }
  if (state.phase === 'sending' || state.phase === 'undoing') {
    fill(box, h('p', { class: 'big', role: 'status' },
      state.phase === 'sending' ? 'Answering everyone' : 'Taking it back'));
    return;
  }
  if (state.phase === 'stuck') {
    const got = state.result?.done.length ?? 0;
    fill(box,
      h('p', { class: 'big', role: 'status' }, got
        ? `Stopped partway. ${got} of ${state.job.keys.length} tickets answered.`
        : "It didn't go out."),
      h('p', { class: 'note', role: 'alert' }, `${state.note || 'Jira stopped answering.'} Pressing again only reaches the ones still waiting.`),
      h('button', { class: 'main', type: 'button', onclick: carryOn }, got ? 'Finish the rest' : 'Try again'),
      got ? null : h('button', { class: 'plain', type: 'button', onclick: () => {
        Object.assign(state, { phase: 'write', job: null, note: '' }); draw();
      } }, 'Change the words'));
    return;
  }
  if (state.phase === 'sent') {
    const got = state.result.done.length;
    fill(box, 
      h('p', { class: 'big', role: 'status' },
        `One reply. ${size(state.result.done, map)} answered${state.result.closing ? `, ${plural(got, 'ticket')} closed` : ''}.`),
      state.failed.length
        ? h('ul', { class: 'failed' }, state.failed.map((f) => h('li', null, `${f.key}: ${f.why}`)))
        : null,
      h('div', { class: 'pair' },
        state.result.undoable
          ? h('button', { class: 'plain', type: 'button', onclick: () => undo() }, 'Take it back')
          : null,
        state.result.closing
          ? null
          : h('button', { class: 'main', type: 'button', onclick: () => {
            Object.assign(state, { touched: false, chose: true, phase: 'write', note: '' }); setMode('fixed'); draw();
          } }, "It's fixed now")),
      state.note ? h('p', { class: 'note', role: 'alert' }, state.note) : null,
    );
    return;
  }
  const area = h('textarea', { rows: '6', maxlength: '3000', 'aria-label': 'Your reply', oninput: (e) => {
    state.text = e.target.value; state.touched = true; answering();
  } });
  area.value = state.text;
  fill(box, 
    h('div', { class: 'modes' }, READY.map((r) =>
      h('button', { type: 'button', 'aria-pressed': String(state.mode === r.id), onclick: () => {
        Object.assign(state, { touched: false, chose: true }); setMode(r.id); draw();
      } }, r.label))),
    area,
    h('p', { class: 'other', role: 'status' }, otherWords()),
    preview(keys.length ? keys : chosen(), map),
    n ? h('p', { class: 'note' }, NO_RECALL) : null,
    h('button', { class: 'main', type: 'button', disabled: n === 0, onclick: hold },
      n === 0 ? 'Everyone here has been answered'
        : state.mode === 'fixed' ? `Answer ${count === 1 ? '' : `${count} `}and close ${plural(n, 'ticket')}`
          : n === 1 ? 'Send the answer' : `Answer all ${count === 1 ? n : count} at once`),
    state.note ? h('p', { class: 'note', role: 'status' }, state.note) : null,
    state.failed.length
      ? h('ul', { class: 'failed' }, state.failed.map((f) => h('li', null, `${f.key}: ${f.why}`)))
      : null,
    takeBack(lastSent(state.pile)),
  );
}

// One quiet line with the first person's own version of the words.
function preview(keys, map) {
  const words = readsAs(state.text, map.get(keys[0])?.person?.first);
  return words ? h('p', { class: 'note reads' }, words) : null;
}

// Still possible after the page was closed and opened again.
const takeBack = (sent) => (sent?.undoable && Date.now() - new Date(sent.at) < 864e5
  ? h('p', { class: 'note' }, `You can still take back the reply from ${clock(sent.at)}. `,
    h('button', { class: 'link', type: 'button', onclick: () => undo(sent) }, 'Take it back'))
  : null);

// Replies that closed their tickets, so there's no pile left to take them back from.
function closedToday() {
  const open = new Set(state.data.tickets.map((t) => t.key));
  const gone = state.data.sent.filter((s) => s.undoable && s.closing && s.done.length
    && Date.now() - new Date(s.at) < 864e5 && !s.done.some((k) => open.has(k)));
  if (!gone.length || state.phase !== 'write') return null;
  return h('section', { class: 'maybe' }, h('strong', null, 'Closed in the last 24 hours'),
    h('ul', null, gone.slice(0, 5).map((s) => h('li', null,
      h('span', null, `${s.pileTitle}: ${plural(s.done.length, 'ticket')} at ${clock(s.at)}`),
      h('button', { class: 'link', type: 'button', onclick: () => undo(s) }, 'Take it back')))));
}

// The small line on a pile. Somebody answering it right now takes its place for a moment.
const still = (id, keys, was) => {
  const one = other(keys);
  return h('em', { 'data-pile': id, 'data-was': was }, one ? `${one.who} is answering` : was);
};

function stack(pile, map) {
  const on = pile.id === state.pile?.id;
  const answered = pile.keys.every((k) => (pile.sentTo ?? []).includes(k));
  return h('button', { class: `stack${on ? ' on' : ''}`, type: 'button', 'aria-pressed': String(on),
    style: `--deep:${Math.min(pile.keys.length, 14)}`, onclick: () => { if (state.phase === 'write' || state.phase === 'sent') { pick(pile); draw(); } } },
  h('b', null, size(pile.keys, map).split(' ')[0]),
  h('span', null, pile.title),
  still(pile.id, pile.keys, pile.fresh?.length ? `${pile.fresh.length} new since the last answer`
    : answered ? 'Answered' : ''));
}

// Tickets that name the same thing but read differently. One press puts them in.
function maybes(map) {
  const keys = (state.pile.maybe ?? []).filter((k) => map.has(k));
  if (!keys.length || state.phase !== 'write') return null;
  return h('section', { class: 'maybe' },
    h('div', { class: 'maybe-top' },
      h('strong', null, keys.length === 1 ? 'Probably the same too' : `Probably the same too: ${keys.length}`),
      h('button', { class: 'plain', type: 'button', onclick: () => add(keys) },
        keys.length === 1 ? 'Add it' : 'Add them')),
    h('ul', null, keys.map((k) => h('li', null, ticketKey(k), h('span', null, map.get(k).summary)))));
}

async function add(keys) {
  const said = await call('putTogether', { keys: [state.pile.keys[0], ...keys] });
  if (said.error) state.note = said.error;
  else {
    tell('changed', { who: state.data.me, keys });
    await load(state.pile.keys[0]);
  }
  draw();
}

function loose(map) {
  const inPile = new Set(state.data.piles.flatMap((p) => [...p.keys, ...(p.maybe ?? [])]));
  const alone = state.data.tickets.filter((t) => !inPile.has(t.key));
  if (!alone.length) return null;
  return h('details', { class: 'loose' },
    h('summary', null, `${plural(alone.length, 'other ticket')}, each its own problem`),
    h('ul', null, alone.slice(0, 40).map((t) => h('li', null,
      ticketKey(t.key),
      h('span', null, t.summary),
      state.pile && state.phase === 'write'
        ? h('button', { class: 'link', type: 'button', onclick: () => add([t.key]) }, 'Same problem, add it') : null))));
}

// An empty desk shows nothing about how this works, so anyone can try it on made-up tickets.
async function tryPretend(on) {
  if (state.phase !== 'write' && state.phase !== 'sent') return;
  usePretend(on ? pretendTickets() : null);
  Object.assign(state, { data: null, pile: null, phase: 'write', note: '', touched: false, job: null, pretend: on });
  state.broke = null;
  await load();
  if (!state.data) return;
  draw();
  if (state.tab === 'broke') await showBroke();
}

// Outside Jira the page around this already says it's pretend, and there are no tickets to go back to.
const pretendBar = () => (state.pretend && state.inJira
  ? h('div', { class: 'pretend', role: 'status' },
    h('span', null, 'Pretend tickets. Nothing here goes to Jira and nobody gets a message.'),
    h('button', { class: 'link', type: 'button', onclick: () => tryPretend(false) }, 'Back to my tickets'))
  : null);

// ---- The two screens ----

// A countdown keeps you here, so Stop is never out of sight.
const tabs = () => h('nav', { class: 'tabs', 'aria-label': 'Screens' },
  [['piles', 'Piles'], ['broke', 'What keeps breaking']].map(([id, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(state.tab === id), disabled: !canLeave(state.phase),
      onclick: () => {
        if (state.tab === id) return;
        state.tab = id;
        draw();
        focusTab();
        if (id === 'broke') showBroke();
      } }, label)));

const focusTab = () => app.querySelector('.tabs [aria-pressed="true"]')?.focus();

// Asked again each time, so a reply that just went out is there.
async function showBroke() {
  const mode = state.pretend;
  const [history, desk] = await Promise.all([call('history'), call('load')]);
  if (mode !== state.pretend) return;
  const next = { history, desk };
  if (JSON.stringify(next) === JSON.stringify(state.broke)) return;
  state.broke = next;
  if (state.tab !== 'broke') return;
  const onTab = document.activeElement?.closest?.('.tabs');
  draw();
  if (onTab) focusTab();
}

const draw = () => keepFocus(app, paint);

function paint() {
  const { data, pile } = state;
  if (state.tab === 'broke') {
    app.replaceChildren(h('div', { class: 'page' }, tabs(), pretendBar(), historyView(state.broke, showBroke)));
    return;
  }
  const map = byKey();
  if (!pile) {
    app.replaceChildren(h('div', { class: 'page' },
      tabs(),
      pretendBar(),
      h('h1', null, data.tickets.length ? 'No repeats right now.' : 'Nothing is open.'),
      h('p', { class: 'lead' }, data.tickets.length
        ? `${plural(data.tickets.length, 'open ticket')}, all different. When three tickets say the same thing, they'll pile up here.`
        : 'When three tickets say the same thing, they pile up here.'),
      state.pretend ? null
        : h('button', { class: 'plain try', type: 'button', onclick: () => tryPretend(true) }, 'Try it with pretend tickets'),
      state.note ? h('p', { class: 'note', role: 'status' }, state.note) : null,
      closedToday(),
      loose(map)));
    return;
  }
  const count = people(pile.keys, map);
  app.replaceChildren(h('div', { class: 'page' },
    tabs(),
    pretendBar(),
    h('h1', null, count === 1 ? `${plural(pile.keys.length, 'ticket')} about the same problem.` : `${count} people have the same problem.`),
    h('div', { class: 'stacks' }, data.piles.map((p) => stack(p, map))),
    h('div', { class: 'work' },
      h('div', null,
        h('section', { class: 'slips', 'aria-label': 'Tickets in this pile' },
          pile.keys.map((k) => map.get(k)).filter(Boolean)
            .sort((a, b) => new Date(a.created) - new Date(b.created)).map(slip)),
        maybes(map)),
      h('aside', { id: 'composer' })),
    closedToday(),
    loose(map)));
  drawComposer();
}

async function load(keepKey) {
  const { pretend: mode, phase } = state;
  const said = await call('load');
  // They switched while this was on its way.
  if (mode !== state.pretend) return;
  // They pressed send while this was on its way. What's on the screen is newer than this answer.
  if (state.phase !== phase) return;
  if (said.error) {
    if (!state.data) app.replaceChildren(h('div', { class: 'page' }, h('p', { class: 'lead' }, said.error)));
    return;
  }
  state.data = said;
  // "Not this" holds until the ticket is gone, whichever pile you look at in between.
  const here = new Set(said.tickets.map((t) => t.key));
  state.out = new Set([...state.out].filter((k) => here.has(k)));
  const key = keepKey ?? state.pile?.keys[0] ?? state.from;
  const same = said.piles.find((p) => p.keys.includes(key)) ?? said.piles[0] ?? null;
  const kept = choice(state, same);
  if (same) pick(same); else state.pile = null;
  if (kept) Object.assign(state, kept);
}

async function panel(key) {
  const said = await call('load');
  const pile = said.piles?.find((p) => p.keys.includes(key));
  if (!pile) {
    app.replaceChildren(h('p', { class: 'panel' }, said.error ?? 'Nobody else has reported this.'));
    return;
  }
  const map = new Map(said.tickets.map((t) => [t.key, t]));
  const others = pile.keys.filter((k) => k !== key);
  app.replaceChildren(h('div', { class: 'panel' },
    h('strong', null, `${plural(others.length, 'other ticket')} ${others.length === 1 ? 'has' : 'have'} the same problem.`),
    h('ul', null, others.slice(0, 5).map((k) => h('li', null,
      h('button', { class: 'link', type: 'button', onclick: () => openJiraIssue(k) }, k), ` ${map.get(k).summary}`))),
    h('p', null, 'Open Pileup in this project to answer them all at once.')));
}

async function start() {
  const context = await hostContext().catch(() => ({}));
  const { moduleKey, extension } = context ?? {};
  state.inJira = insideJira(hasForgeHost(), context);
  if (/panel/i.test(moduleKey ?? '')) return panel(extension?.issue?.key);
  await load();
  if (state.data) draw();
  listen(heard);
  const due = pace();
  setInterval(async () => {
    if (state.phase === 'hold' || !due()) return;
    if (state.tab === 'broke') return showBroke();
    // Never redraw under someone who is writing or sending.
    if (state.phase !== 'write' || state.touched) return;
    const seen = JSON.stringify(state.data?.piles);
    await load();
    if (state.data && JSON.stringify(state.data.piles) !== seen) await redraw();
  }, REFRESH);
  return null;
}

start();
