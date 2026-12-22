// "Who keeps doing it": the worst first, and one page per shipper with the message to send.
'use strict';

const { boxes, howOften } = require('../../../src/lib/words');
const { copy } = require('./copy');
const { h } = require('./dom');
const { picture } = require('./pictures');

const bars = (weeks) => {
  const top = Math.max(1, ...weeks);
  return h('span', { class: 'bars', role: 'img', 'aria-label': `By week: ${weeks.join(', ')}` },
    weeks.map((n) => h('i', { class: `h${n ? Math.ceil((n / top) * 8) : 0}` })));
};

// Words like "under 1" or "Too soon" are set smaller, so they fit on a phone.
const figure = (label, value) => h('p', null,
  h('span', null, label), h('strong', { class: /^\d+$/.test(value) ? '' : 'soon' }, value));

function listView({ data, call, say, openTicket, openEmail, open }) {
  const root = h('div', { class: 'list' });
  let { shippers, minutes, ours = [], coming = null } = data;

  async function reload() {
    const fresh = await call('load');
    if (fresh.ok) ({ shippers, minutes, ours = [], coming = null } = fresh);
  }

  // Boxes that are on us. Kept apart from the shippers, and never in a message.
  const onUs = () => h('section', { class: 'card onus' },
    h('h2', null, 'On us'),
    h('p', { class: 'note' }, 'Our side, not the shipper. Last 30 days.'),
    h('ul', null, ours.map((o) => h('li', null,
      picture(o.problem),
      h('span', { class: 'what' },
        h('strong', null, o.label),
        o.issueKey && h('button', {
          type: 'button', class: 'link', onclick: () => openTicket(o.issueKey),
        }, `Open ${o.issueKey}`)),
      h('span', { class: 'number' }, String(o.month))))));

  let onList = true;
  let moved = new Set();

  // Somebody logged a box or told a company. The list follows; a page somebody is writing on waits.
  root.update = async () => {
    if (!onList || root.contains(document.activeElement) && document.activeElement.matches('input')) return;
    const was = new Map(shippers.map((s) => [s.id, `${s.month} ${s.state.text}`]));
    await reload();
    if (!onList || !root.isConnected) return;
    moved = new Set(shippers.filter((s) => was.get(s.id) !== `${s.month} ${s.state.text}`).map((s) => s.id));
    rows(document.activeElement?.dataset?.id);
    moved = new Set();
  };

  function rows(focusId) {
    onList = true;
    const input = h('input', { id: 'minutes', type: 'text', inputmode: 'decimal', maxlength: '4' });
    input.value = String(minutes);
    const problem = h('p', { class: 'warn', role: 'alert' });
    // replaceChildren would print "false", so the parts left out are dropped first.
    root.replaceChildren(...[
      coming && h('p', { class: 'coming' }, coming),
      h('p', { class: 'note' }, 'Boxes in the last 30 days'),
      data.jiraProblem && h('p', { class: 'warn', role: 'alert' }, data.jiraProblem),
      shippers.length === 0 && h('p', { class: 'card' },
        'Nobody yet. Log a box on the other tab.'),
      h('ul', { class: 'rows' }, shippers.map((s) => h('li', null,
        h('button', {
          type: 'button', class: `row ${s.state.code}${moved.has(s.id) ? ' moved' : ''}`, 'data-id': s.id, onclick: () => detail(s.id),
        },
        h('span', { class: 'number' }, String(s.month)),
        h('span', { class: 'who' },
          h('strong', null, s.name),
          h('span', null, s.time)),
        bars(s.weeks),
        h('span', { class: 'state' }, s.state.text),
        s.said && h('span', { class: 'said' }, s.said))))),
      ours.some((o) => o.month) && onUs(),
      data.mayEdit && h('form', {
        class: 'minutes',
        onsubmit: async (event) => {
          event.preventDefault();
          const said = await call('minutes', { minutes: input.value });
          if (!said.ok) {
            problem.textContent = said.message;
            return;
          }
          await reload();
          rows();
          say('Saved.');
        },
      },
      h('label', { for: 'minutes' }, 'Minutes to fix one label'),
      h('div', null, input, h('button', { type: 'submit' }, 'Save')),
      problem)].filter(Boolean));
    if (focusId) root.querySelector(`[data-id="${focusId}"]`)?.focus();
  }

  function paint(s, jiraProblem) {
    onList = false;
    const area = h('textarea', { id: 'message', readonly: true, rows: '4' });
    area.value = s.message;
    const status = h('p', { class: 'note', role: 'status' });
    const problem = h('p', { class: 'warn', role: 'alert' }, jiraProblem ?? '');
    const fit = () => {
      area.style.height = 'auto';
      area.style.height = `${area.scrollHeight + 6}px`;
    };
    // Off by default. Checked, the message says we may send the next ones back.
    const backBox = s.messageBack && h('input', { id: 'back', type: 'checkbox' });
    backBox?.addEventListener('change', () => {
      area.value = backBox.checked ? s.messageBack : s.message;
      fit();
    });
    const sendBack = backBox && h('label', { for: 'back', class: 'check' },
      backBox, h('span', null, 'Say we may send the next ones back'));
    const email = h('button', {
      type: 'button',
      onclick: async () => {
        const opened = await openEmail(`Boxes we fixed by hand: ${s.name}`, area.value)
          .catch(() => false);
        status.textContent = opened ? 'Opened your email. Add who it goes to.'
          : 'In Jira this opens your email with the message in it.';
      },
    }, 'Open in email');
    const tell = h('button', { type: 'button' }, s.told?.noteMissing ? 'Post the note again' : s.told ? 'I told them again' : 'I told them');
    const copyButton = h('button', { type: 'button', class: s.told ? '' : 'go' }, 'Copy message');
    copyButton.addEventListener('click', async () => {
      const done = await copy(area);
      status.textContent = done ? 'Copied. Send it, then press I told them.'
        : 'Press and hold the message to copy it.';
      if (done && !s.told) {
        copyButton.classList.remove('go');
        tell.classList.add('go');
      }
    });
    tell.addEventListener('click', async () => {
      tell.disabled = true;
      const said = await call('told', { shipperId: s.id });
      if (!said.ok) {
        tell.disabled = false;
        problem.textContent = said.message;
        return;
      }
      paint(said.shipper, said.jiraProblem);
      root.querySelector('h2').focus();
      window.scrollTo(0, 0);
      say(said.shipper.state.text);
    });

    const change = s.told && h('section', { class: 'card change' },
      h('div', { class: 'figures' },
        figure('Per week before', s.told.before),
        figure('Per week now', s.told.ready ? s.told.after : 'Too soon')),
      h('p', null, s.state.text));

    // What they said back, once they were told. Saved as text, shown as text.
    const heard = h('input', { id: 'heard', type: 'text', maxlength: '200', autocomplete: 'off' });
    const heardProblem = h('p', { class: 'warn', role: 'alert' });
    const saidForm = s.told && h('form', {
      class: 'heard',
      onsubmit: async (event) => {
        event.preventDefault();
        const said = await call('said', { shipperId: s.id, text: heard.value });
        if (!said.ok) {
          heardProblem.textContent = said.message;
          return;
        }
        paint(said.shipper, said.jiraProblem);
        say('Saved.');
        root.querySelector('#heard')?.focus();
      },
    },
    h('label', { for: 'heard' }, 'What did they say?'),
    h('div', null, heard, h('button', { type: 'submit' }, 'Save')),
    heardProblem);

    const facts = [`${boxes(s.month)} in 30 days.`, howOften(s.days), `${s.time}.`]
      .filter(Boolean).join(' ');

    root.replaceChildren(h('article', { class: 'detail' },
      h('button', {
        type: 'button', class: 'back',
        onclick: async () => { await reload(); rows(s.id); },
      }, 'Back to the list'),
      h('h2', { tabindex: '-1' }, s.name),
      h('p', { class: 'sum' }, facts),
      s.mostly && h('p', { class: 'stamp' }, s.mostly),
      s.said && h('p', { class: 'said card' }, s.said),
      !s.told && h('p', { class: 'stamp' }, s.state.text),
      h('div', { class: 'columns' },
        h('div', null,
          change,
          h('ul', { class: 'causes' }, s.causes.map((c) => h('li', { class: 'card' },
            picture(c.problem),
            h('span', { class: 'what' },
              h('strong', null, c.label),
              c.numbers?.length > 0 && h('span', { class: 'numbers' }, c.numbers.join(', ')),
              c.issueKey && h('button', {
                type: 'button', class: 'link', onclick: () => openTicket(c.issueKey),
              }, `Open ${c.issueKey}`)),
            h('span', { class: 'number' }, String(c.month)),
            c.photo && h('img', { src: c.photo, alt: `Photo of a ${c.label.toLowerCase()} label` }))))),
        h('section', { class: 'card send' },
          h('label', { for: 'message' }, s.firm ? 'Second message, firmer' : 'Message for them'),
          area, sendBack, problem, h('div', { class: 'pair' }, copyButton, email), status,
          !s.lately ? h('p', { class: 'note' }, 'Nothing lately.')
            : (!s.told || s.told.ready || s.told.noteMissing) && tell,
          saidForm))));
    fit();
  }

  async function detail(id) {
    const said = await call('shipper', { shipperId: id });
    if (!said.ok) {
      root.prepend(h('p', { class: 'warn', role: 'alert' }, said.message));
      return;
    }
    paint(said.shipper);
    root.querySelector('h2').focus();
    window.scrollTo(0, 0);
  }

  rows();
  if (open) detail(open);
  return root;
}

module.exports = { listView };
