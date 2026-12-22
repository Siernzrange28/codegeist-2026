// "What they ask for": shelf tags, biggest number first.
'use strict';

const { h } = require('./dom');
const { DID, KINDS, dayName, people } = require('./words');

const bars = (weeks) => {
  const top = Math.max(1, ...weeks);
  return h('span', { class: 'bars', role: 'img', 'aria-label': `Asks by week: ${weeks.join(', ')}` },
    weeks.map((n) => h('i', { class: `h${n ? Math.ceil((n / top) * 6) : 0}` })));
};

function tag(item, open, moved) {
  return h('li', null,
    h('button', { type: 'button', class: `tag ${item.kind}${moved ? ' moved' : ''}`, 'data-id': item.id, onclick: () => open(item.id) },
      h('span', { class: 'number' }, String(item.count)),
      h('span', { class: 'what' },
        h('span', { class: 'item-name' }, item.name),
        h('span', { class: 'meta' }, KINDS[item.kind],
          item.leftMonth ? `, ${item.leftMonth} left without buying` : ''),
        item.answer && h('span', { class: `stamp ${item.decision.type}` }, item.answer)),
      bars(item.weeks)));
}

const inDays = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// The answer has to fit the problem: nobody orders more of a thing that's already on the shelf.
const ANSWERS = {
  carry: [['yes', "We'll order it"], ['try', 'Try a few'], ['no', 'No']],
  out: [['more', 'More is coming'], ['no', 'Not coming back']],
  find: [['here', 'Say where it is'], ['no', "It's not here"]],
};
const WHY = ['Why? One line. The next associate tells the customer.', 'too many sizes'];
const ASK = {
  no: WHY,
  closed: WHY,
  here: ['Where is it? The next associate says this out loud.', 'aisle 12, bottom shelf, left end'],
};
const SAVE = {
  yes: "Say we'll order it",
  try: 'Say we try a few',
  more: "Say it's coming",
  here: 'Save where it is',
  no: 'Say no',
  closed: 'Save the reason',
};
// The save button matches the answer button it came from.
const SAVE_NO = { out: "Say it's not coming back", find: "Say it's not here" };
const saveLabel = (type, kind) => (type === 'no' && SAVE_NO[kind]) || SAVE[type];

function decideBox(item, send) {
  const slot = h('div', null);
  const form = (type) => {
    const words = ASK[type];
    const input = words
      ? h('input', { type: 'text', maxlength: '140', required: true, placeholder: words[1] })
      : h('input', { type: 'date', required: true, min: inDays(0) });
    if (!words) input.value = inDays(14);
    slot.replaceChildren(h('form', {
      onsubmit: (event) => {
        event.preventDefault();
        send({ type, [words ? 'reason' : 'date']: input.value });
      },
    },
    h('label', null, words ? words[0] : 'When is it coming?', input),
    h('button', { type: 'submit', class: 'save' }, saveLabel(type, item.kind))));
    input.focus();
  };
  if (item.decision?.type === 'closed' && !item.decision.reason) {
    form('closed');
    return h('section', { class: 'decide' }, slot);
  }
  return h('section', { class: 'decide' },
    h('h3', null, item.answer ? 'Change the answer' : 'Your answer'),
    h('div', { class: 'choices' }, ANSWERS[item.kind].map(([type, label]) =>
      h('button', { type: 'button', onclick: () => form(type) }, label))),
    slot);
}

function detail({ data, call, redraw, close, openTicket, pretend }) {
  const { item, asks } = data;
  const problem = h('p', { class: 'warn', role: 'alert' }, data.jiraProblem ?? '');
  const act = async (name, payload) => {
    const said = await call(name, { itemId: item.id, ...payload });
    if (!said.ok) problem.textContent = said.message;
    else redraw(said);
  };
  const price = h('input', { type: 'text', inputmode: 'decimal', maxlength: '10' });
  if (item.price) price.value = String(item.price);
  return h('article', { class: 'detail' },
    h('button', { type: 'button', class: 'plain close', onclick: close }, 'Back to the list'),
    h('h2', { tabindex: '-1' }, item.name),
    h('p', { class: 'total' }, h('strong', null, String(item.count)),
      `${item.count === 1 ? 'person' : 'people'} asked. ${KINDS[item.kind]}.`),
    item.answer && h('p', { class: 'told' }, h('span', null, 'The answer'), h('strong', null, item.answer)),
    item.money && h('p', { class: 'money' },
      `About $${item.money.total.toLocaleString('en-US')} walked out in the past month`,
      h('small', null, `${people(item.money.left)} left × $${item.money.price}`)),
    problem,
    decideBox(item, (payload) => act('decide', payload)),
    h('h3', null, 'How they asked'),
    h('ul', { class: 'asks' }, asks.map((a) => h('li', null,
      h('blockquote', null, `“${a.quote}”`),
      h('span', { class: 'quiet' }, dayName(a.at), a.did ? `, ${DID[a.did].toLowerCase()}` : ''),
      asks.length > 1 && h('button', {
        type: 'button', class: 'plain', onclick: () => act('moveOut', { askId: a.id }),
      }, "These aren't the same")))),
    h('form', {
      class: 'price',
      onsubmit: (event) => {
        event.preventDefault();
        act('price', { price: price.value });
      },
    },
    h('label', null, 'Price, if you know it', price),
    h('button', { type: 'submit' }, 'Save price')),
    item.issueKey && h('button', {
      type: 'button', class: 'plain', onclick: () => openTicket(item.issueKey),
    }, `Open ${item.issueKey}`),
    pretend && h('p', { class: 'quiet' }, 'Pretend store: nothing is saved to Jira.'));
}

// One line for whoever decides what to buy. Only asks somebody marked, only prices somebody typed.
function lost(items) {
  const left = items.reduce((n, i) => n + i.leftMonth, 0);
  const money = items.reduce((n, i) => n + (i.money?.total ?? 0), 0);
  return left > 0 && h('div', { class: 'lost' },
    h('strong', null, `${people(left)} left without buying in the past month.`),
    money > 0 && h('span', null,
      `About $${Math.round(money).toLocaleString('en-US')}, counting only the items with a price.`));
}

function listView({ items, call, say, openTicket, pretend, open }) {
  let all = items;
  const total = h('div', null);
  let filter = 'all';
  let chosen = null;
  let moved = new Set();
  const list = h('ul', { class: 'tags' });
  const pane = h('div', { class: 'pane' });
  const wrap = h('div', { class: 'list' });

  const draw = () => {
    const shown = all.filter((i) => filter === 'all' || i.kind === filter);
    total.replaceChildren(...[lost(shown)].filter(Boolean));
    list.replaceChildren(...(shown.length
      ? shown.map((i) => tag(i, choose, moved.has(i.id)))
      : [h('li', { class: 'quiet' }, 'Nothing on this one.')]));
    list.querySelectorAll('.tag').forEach((b) =>
      b.setAttribute('aria-current', String(b.dataset.id === chosen)));
  };
  const filters = [['all', 'All'], ...Object.entries(KINDS)].map(([value, label]) => h('button', {
    type: 'button', class: `filter ${value}`, 'aria-pressed': String(value === filter),
    onclick: (event) => {
      filter = value;
      filters.forEach((b) => b.setAttribute('aria-pressed', String(b === event.target)));
      draw();
    },
  }, label));

  const close = () => {
    const was = chosen;
    chosen = null;
    wrap.classList.remove('open');
    pane.replaceChildren();
    draw();
    list.querySelector(`[data-id="${was}"]`)?.focus();
  };

  function paint(data) {
    pane.replaceChildren(detail({ data, call, close, openTicket, pretend, redraw: refresh }));
  }
  async function refresh(data) {
    paint(data);
    const fresh = await call('load');
    if (fresh.ok) all = fresh.items;
    draw();
    say(data.item.answer ?? 'Saved.');
  }
  // Somebody else logged an ask or gave an answer. The list moves; what you're typing doesn't.
  async function update() {
    const fresh = await call('load');
    if (!fresh.ok || !wrap.isConnected) return;
    const was = new Map(all.map((i) => [i.id, `${i.count} ${i.answer}`]));
    moved = new Set(fresh.items.filter((i) => was.get(i.id) !== `${i.count} ${i.answer}`).map((i) => i.id));
    all = fresh.items;
    const held = list.contains(document.activeElement) && document.activeElement.dataset.id;
    draw();
    if (held) list.querySelector(`[data-id="${held}"]`)?.focus();
    const typing = pane.contains(document.activeElement) && document.activeElement.matches('input');
    if (chosen && moved.has(chosen) && !typing) {
      const id = chosen;
      const data = await call('item', { itemId: id });
      if (data.ok && chosen === id) paint(data);
    }
    moved = new Set();
  }
  async function choose(id) {
    chosen = id;
    draw();
    const data = await call('item', { itemId: id });
    if (chosen !== id) return;
    wrap.classList.add('open');
    if (data.ok) paint(data);
    else pane.replaceChildren(h('p', { class: 'warn', role: 'alert' }, data.message));
    pane.querySelector('h2')?.focus();
  }

  wrap.append(
    h('div', { class: 'left' }, h('div', { class: 'filters' }, filters), total,
      h('div', { class: 'wall' }, list)),
    pane);
  draw();
  if (open) choose(open);
  wrap.update = update;
  return wrap;
}

module.exports = { listView, decideBox };
