// "Somebody asked": say it, tap once, read the answer.
'use strict';

const { h } = require('./dom');
const { DID, KINDS, people } = require('./words');

const UNDO_SECONDS = 10;
const TAP_MS = 1000;

// A second tap on the same row within a second is a slip, not another customer.
function oncePerSecond(now = () => Date.now()) {
  const last = new Map();
  return (id) => {
    const at = now();
    if (at - (last.get(id) ?? -Infinity) < TAP_MS) return false;
    last.set(id, at);
    return true;
  };
}

const plusOne = (m, onAgain) => h('button', {
  type: 'button', class: 'again', 'aria-label': `One more person asked for ${m.name}`,
  onclick: () => onAgain(m.id),
}, '+1');

// The answers to what this person logged. This is why anyone keeps logging.
function cameBack(mine, openItem, onAgain) {
  if (!mine.length) return h('section', { class: 'back' });
  const answered = mine.filter((m) => m.answer);
  const waiting = mine.filter((m) => !m.answer);
  const times = (n) => (n === 1 ? 'once' : `${n} times`);
  return h('section', { class: 'back' },
    h('h2', null, 'What came back'),
    answered.length === 0 && h('p', { class: 'quiet' }, 'No answers yet on the things you logged.'),
    answered.map((m) => h('div', { class: 'came-row' }, h('button', {
      type: 'button', class: `came ${m.type}`, onclick: () => openItem(m.id),
    },
    h('span', { class: 'came-name' }, m.name),
    h('span', { class: 'came-answer' }, m.answer),
    h('span', { class: 'quiet' }, `You logged it ${times(m.yours)}. ${people(m.total)} asked.`)),
    plusOne(m, onAgain))),
    waiting.length > 0 && h('h3', null, 'Still waiting'),
    h('ul', { class: 'waiting' }, waiting.map((m) => h('li', null,
      h('button', { type: 'button', class: 'plain', onclick: () => openItem(m.id) }, m.name),
      h('span', { class: 'so-far' }, `${people(m.total)} so far`),
      plusOne(m, onAgain)))));
}

function askView({ call, say, mine, openItem, changed }) {
  const box = h('textarea', {
    id: 'what', rows: '2', maxlength: '200', placeholder: 'shower door seal, the clear one',
    enterkeyhint: 'done',
  });
  const result = h('div', { class: 'result' });
  const fresh = oncePerSecond();
  const back = h('div', null, cameBack(mine, openItem, again));
  const buttons = Object.entries(KINDS).map(([kind, label]) =>
    h('button', { type: 'button', class: `kind ${kind}`, onclick: () => send(kind) }, label));

  const refresh = async () => {
    const data = await changed();
    if (data) back.replaceChildren(cameBack(data.mine, openItem, again));
  };

  // Straight to that item: no typing, no matching, no model.
  async function again(itemId) {
    if (!fresh(itemId)) return;
    const said = await call('again', { itemId });
    if (!said.ok) {
      result.replaceChildren(h('p', { class: 'warn', role: 'alert' }, said.message));
      result.scrollIntoView?.({ block: 'start' });
      return;
    }
    show(said);
    result.scrollIntoView?.({ block: 'start' });
  }

  async function send(kind) {
    buttons.forEach((b) => { b.disabled = true; });
    const said = await call('ask', { text: box.value, kind });
    buttons.forEach((b) => { b.disabled = false; });
    if (!said.ok) {
      result.replaceChildren(h('p', { class: 'warn', role: 'alert' }, said.message));
      return;
    }
    box.value = '';
    show(said);
  }

  // The count is on screen as soon as it's saved; the model's opinion arrives afterwards.
  function show(first) {
    let state = first;
    let gone = false;
    let checking = !first.matched;
    const ids = () => ({ askId: state.askId, itemId: state.item.id });
    const main = h('div', null);
    const note = h('p', { class: 'quiet' });
    // A "+1" is already final when it comes back, so there is nothing to think about.
    const done = first.final === true;
    const thought = done
      ? Promise.resolve()
      : first.matched
        ? call('think', ids()).then(adopt)
        : (note.textContent = 'Checking the list…', call('think', ids()).then(adopt));
    if (done) note.textContent = first.jiraProblem ?? '';

    function adopt(said) {
      if (gone) return;
      checking = false;
      if (!said.ok) {
        note.textContent = said.message;
        draw();
        return;
      }
      state = { ...state, ...said };
      note.textContent = [said.why && `Matched by words. ${said.why}`, said.jiraProblem]
        .filter(Boolean).join(' ');
      draw();
      refresh();
    }

    function question() {
      const into = state.maybe.id;
      const answer = async (yes) => {
        const said = await call('same', { ...ids(), into, yes });
        if (!said.ok) {
          note.textContent = said.message;
          return;
        }
        state = { ...state, ...said, maybe: null };
        draw();
        refresh();
      };
      return h('div', { class: 'question' },
        h('p', null, `Same thing as ${state.maybe.name}?`),
        h('button', { type: 'button', class: 'yes', onclick: () => answer(true) }, 'Yes, same'),
        h('button', { type: 'button', class: 'no', onclick: () => answer(false) }, "No, it's new"));
    }

    function draw() {
      const item = state.item;
      const count = item.month === item.count
        ? `That's ${people(item.month)} in the past month.`
        : `That's ${people(item.month)} in the past month, ${item.count} in all.`;
      const asking = !checking && state.maybe;
      main.replaceChildren(...[
        item.answer && h('p', { class: 'told' },
          h('span', null, 'Tell the customer'), h('strong', null, item.answer)),
        asking ? question() : h('h2', { class: 'count', tabindex: '-1' }, count),
        h('p', { class: 'name' }, `${item.name} (${KINDS[item.kind].toLowerCase()})`),
        !asking && item.said.length > 0 &&
          h('ul', { class: 'quotes' }, item.said.map((q) => h('li', null, `“${q}”`))),
      ].filter(Boolean));
      say(asking ? `Same thing as ${state.maybe.name}?` : `${item.answer ?? ''} ${count}`);
    }

    let left = UNDO_SECONDS;
    const undo = h('button', { type: 'button', class: 'plain undo' }, `Undo (${left})`);
    const timer = setInterval(() => {
      left -= 1;
      undo.textContent = `Undo (${left})`;
      if (left <= 0 || !undo.isConnected) {
        clearInterval(timer);
        undo.remove();
      }
    }, 1000);
    undo.addEventListener('click', async () => {
      clearInterval(timer);
      undo.disabled = true;
      await thought;
      const said = await call('undo', ids());
      if (!said.ok) {
        note.textContent = said.message;
        return;
      }
      gone = true;
      result.replaceChildren(h('p', { class: 'quiet' }, 'Undone. It was not counted.'));
      refresh();
    });

    const after = h('div', { class: 'after' },
      h('p', null, 'What did they do? Skip if you like.'),
      Object.entries(DID).map(([value, label]) => h('button', {
        type: 'button',
        onclick: async (event) => {
          await thought;
          const said = await call('did', { ...ids(), did: value });
          if (!said.ok) {
            note.textContent = said.message;
            return;
          }
          after.querySelectorAll('button').forEach((b) =>
            b.setAttribute('aria-pressed', String(b === event.target)));
        },
        'aria-pressed': 'false',
      }, label)));

    draw();
    result.replaceChildren(main, note, undo, after);
    result.querySelector('.count')?.focus();
    refresh();
  }

  const view = h('div', { class: 'ask' },
    h('div', { class: 'now' },
      h('label', { for: 'what' }, 'What did they ask for?'),
      box,
      h('div', { class: 'kinds' }, buttons),
      result),
    back);
  // Somebody answered, or somebody else asked. What came back changes without a reload.
  view.update = refresh;
  return view;
}

module.exports = { askView, cameBack, oncePerSecond };
