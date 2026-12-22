// "One won't scan": who sent it, then one tap on a picture.
'use strict';

const { OURS, PROBLEMS, nameKey } = require('../../../src/lib/words');
const { h } = require('./dom');
const { prepare } = require('./photo');
const { picture } = require('./pictures');
const { bump, stepper } = require('./stepper');

function logView({ call, say, shippers, openTicket }) {
  const root = h('div', { class: 'log' });
  const recent = shippers.map((s) => ({ id: s.id, name: s.name, month: s.month, last: s.last }))
    .sort((a, b) => b.month - a.month || b.last - a.last);

  let counting = null;
  root.settle = () => counting?.flush();

  function form() {
    const box = h('input', {
      id: 'who', type: 'text', maxlength: '60', autocomplete: 'off', enterkeyhint: 'done',
      placeholder: 'Type a name',
    });
    const names = h('div', { class: 'names' });
    const note = h('p', { class: 'note' });
    const problem = h('p', { class: 'warn', role: 'alert' });
    const question = h('div', null);
    let busy = false;

    function drawNames() {
      recent.sort((a, b) => b.month - a.month || b.last - a.last);
      const typed = nameKey(box.value);
      const exact = recent.find((s) => nameKey(s.name) === typed);
      const shown = (typed && !exact
        ? recent.filter((s) => nameKey(s.name).includes(typed))
        : recent).slice(0, 8);
      if (exact && !shown.includes(exact)) shown[shown.length - 1] = exact;
      names.replaceChildren(...shown.map((s) => h('button', {
        type: 'button', class: 'name', 'aria-pressed': String(s === exact),
        onclick: () => {
          box.value = s.name;
          problem.textContent = '';
          drawNames();
          grid.scrollIntoView({ block: 'nearest' });
        },
      }, s.name)));
      note.textContent = typed && !exact && !shown.length ? 'New shipper' : '';
    }
    box.addEventListener('input', () => {
      problem.textContent = '';
      question.replaceChildren();
      drawNames();
    });

    async function save(kind, extra = {}) {
      if (busy) return;
      if (!nameKey(box.value)) {
        problem.textContent = 'Tap who sent it first.';
        box.focus();
        return;
      }
      busy = true;
      grid.setAttribute('aria-busy', 'true');
      const said = await call('log', { shipper: box.value, problem: kind, ...extra });
      busy = false;
      grid.removeAttribute('aria-busy');
      if (!said.ok) {
        problem.textContent = said.message;
        problem.scrollIntoView({ block: 'center' });
        return;
      }
      if (!said.saved) {
        const { maybe } = said;
        note.textContent = '';
        question.replaceChildren(h('div', { class: 'question card' },
          h('h2', { tabindex: '-1' }, `Same as ${maybe.name}?`),
          h('div', { class: 'pair' },
            h('button', {
              type: 'button', class: 'go', onclick: () => save(kind, { shipperId: maybe.id }),
            }, 'Yes'),
            h('button', { type: 'button', onclick: () => save(kind, { isNew: true }) }, 'No'))));
        question.querySelector('h2').focus();
        question.scrollIntoView({ block: 'center' });
        return;
      }
      const known = recent.find((s) => s.id === said.shipperId);
      if (known) bump(recent, said.shipperId, said.howMany);
      else recent.unshift({ id: said.shipperId, name: said.shipper, month: said.howMany, last: 0 });
      saved(said);
    }

    const grid = h('div', { class: 'pictures' }, Object.entries(PROBLEMS).map(([kind, [text]]) =>
      h('button', { type: 'button', class: 'problem', onclick: () => save(kind) },
        picture(kind), h('span', null, text))));

    root.replaceChildren(
      h('label', { for: 'who', class: 'ask' }, 'Who sent it?'),
      box, note, names,
      h('button', { type: 'button', class: 'notus', onclick: ourForm }, "It's not on them"),
      h('h2', { class: 'ask' }, "What's wrong with it?"),
      problem, question, grid);
    drawNames();
  }

  // Our own building sent it here. No shipper to pick.
  function ourForm() {
    const problem = h('p', { class: 'warn', role: 'alert' });
    let busy = false;
    const pick = async (kind) => {
      if (busy) return;
      busy = true;
      grid.setAttribute('aria-busy', 'true');
      const said = await call('log', { side: 'us', problem: kind });
      busy = false;
      grid.removeAttribute('aria-busy');
      if (!said.ok) {
        problem.textContent = said.message;
        return;
      }
      saved(said);
    };
    const grid = h('div', { class: 'pictures ours' }, Object.entries(OURS).map(([kind, [text]]) =>
      h('button', { type: 'button', class: 'problem', onclick: () => pick(kind) },
        picture(kind), h('span', null, text))));
    root.replaceChildren(
      h('h2', { class: 'ask', tabindex: '-1' }, 'Not on them. What happened?'),
      h('p', { class: 'note' }, "This doesn't count against any shipper."),
      problem, grid,
      h('button', { type: 'button', class: 'back', onclick: form }, 'Back to who sent it'));
    root.querySelector('h2').focus();
    window.scrollTo(0, 0);
  }

  function saved(first) {
    let state = first;
    let undone = false;
    const line = h('h2', { class: 'result', tabindex: '-1' });
    const ticket = h('p', null);
    const problem = h('p', { class: 'warn', role: 'alert' });
    const shown = h('strong', { class: 'many' }, String(first.howMany));
    const status = h('p', { class: 'note', role: 'status' });
    const ids = () => ({ itemId: state.itemId, askId: state.askId });

    const file = h('input', {
      id: 'photo', type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden-text',
    });
    const photo = [file, h('label', { for: 'photo', class: 'button', tabindex: '0' }, 'Add a photo')];

    // The total moves with the plus, before the save comes back.
    const sum = (n) => {
      const all = state.month - state.howMany + n;
      line.textContent = state.ours
        ? `${state.label}. On us. ${all} in 30 days.`
        : `${state.shipper}, ${state.label.toLowerCase()}. ${all} in 30 days.`;
    };
    const draw = () => {
      sum(state.howMany);
      ticket.replaceChildren(...(state.issueKey ? [h('button', {
        type: 'button', class: 'link', onclick: () => openTicket(state.issueKey),
      }, `Open ${state.issueKey}`)] : []));
      problem.textContent = state.jiraProblem ?? '';
      photo.forEach((node) => { node.hidden = !state.photoOk; });
      say(line.textContent);
    };

    const many = counting = stepper({
      start: first.howMany,
      show: (n) => { shown.textContent = String(n); sum(n); },
      send: async (n) => {
        const said = await call('howMany', { ...ids(), howMany: n });
        if (!said.ok) {
          problem.textContent = said.message;
          return;
        }
        bump(recent, state.shipperId, said.howMany - state.howMany);
        state = { ...state, ...said };
        draw();
      },
    });

    file.addEventListener('change', () => {
      const chosen = file.files[0];
      if (!chosen) return;
      status.textContent = 'Saving the photo…';
      many.flush();
      many.run(async () => {
        if (undone) return;
        let said;
        try {
          said = await call('photo', { itemId: state.itemId, ...(await prepare(chosen)) });
        } catch {
          said = { ok: false };
        }
        status.textContent = said.ok ? 'Photo saved.'
          : said.message ?? "The photo didn't save. The count did.";
        file.value = '';
      });
    });

    const number = h('input', {
      id: 'number', type: 'text', maxlength: '40', autocomplete: 'off', enterkeyhint: 'done',
    });
    const numberForm = !first.ours && h('form', {
      class: 'heard',
      onsubmit: (event) => {
        event.preventDefault();
        const typed = number.value;
        many.flush();
        many.run(async () => {
          if (undone) return;
          const said = await call('track', { ...ids(), number: typed });
          status.textContent = said.ok ? `Saved. The message will name ${said.number}.` : said.message;
        });
      },
    },
    h('label', { for: 'number' }, 'Tracking or PO number, if you have it'),
    h('div', null, number, h('button', { type: 'submit' }, 'Save')));

    const step = (by, name, sign) => h('button', {
      type: 'button', 'aria-label': name, onclick: () => many.step(by),
    }, sign);
    const less = step(-1, 'One less', '−');
    const more = step(1, 'One more', '+');
    const lock = (on) => { less.disabled = on; more.disabled = on; };

    const undo = h('button', {
      type: 'button',
      onclick: async () => {
        undo.disabled = true;
        lock(true);
        many.stop();
        const said = await many.run(async () => {
          const answer = await call('undo', ids());
          undone = answer.ok;
          return answer;
        });
        if (!said.ok) {
          problem.textContent = said.message;
          undo.disabled = false;
          lock(false);
          many.resume();
          return;
        }
        bump(recent, state.shipperId, -state.howMany);
        root.replaceChildren(h('div', { class: 'card saved' },
          h('h2', { class: 'result' }, 'Undone. Not counted.'),
          said.jiraProblem && h('p', { class: 'warn' }, said.jiraProblem),
          h('button', { type: 'button', class: 'go', onclick: form }, 'Next box')));
      },
    }, 'Undo');

    root.replaceChildren(h('div', { class: 'card saved' },
      line, ticket, problem,
      h('p', { class: 'ask', id: 'many-label' }, 'How many like this?'),
      h('div', { class: 'stepper', role: 'group', 'aria-labelledby': 'many-label' },
        less, shown, more),
      photo,
      numberForm || null,
      status,
      h('button', {
        type: 'button', class: 'go',
        onclick: () => {
          many.flush();
          form();
          window.scrollTo(0, 0);
        },
      }, 'Next box'),
      undo));
    draw();
    line.focus();
    window.scrollTo(0, 0);
  }

  // Enter on the file label opens the camera or file picker.
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches('label.button')) event.target.control.click();
  });
  form();
  return root;
}

module.exports = { logView };
