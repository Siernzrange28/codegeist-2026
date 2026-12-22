'use strict';

const { face, h, keepFocus } = require('./dom');
const { tracker } = require('./tracker');
const { howLong, plural } = require('./words');

const SHOW = [['full', 'Full name'], ['first', 'First name'], ['team', 'No names']];

// How far along, against how long these take. The notch is the halfway request.
function track(row) {
  if (!row.half) return h('span', { class: 'open' }, howLong(row.elapsed));
  const end = row.most * 1.25;
  const at = (ms) => `${Math.min(100, (ms / end) * 100)}%`;
  return h('div', { class: `track${row.late ? ' late' : ''}` },
    h('span', { class: 'bar' },
      h('i', { style: `width:${at(row.elapsed)}` }),
      h('b', { style: `left:${at(row.half)}` })),
    h('span', { class: 'open' }, `${howLong(row.elapsed)}, usually ${howLong(row.half)}`));
}

function headline(rows) {
  const late = rows.filter((r) => r.late).length;
  if (!rows.length) return 'Nothing is open.';
  if (!late) return `${plural(rows.length, 'open request')}, none of them slow.`;
  return `${plural(late, 'request')} ${late === 1 ? 'is' : 'are'} slower than usual.`;
}

function deskPage(host, data, call, openIssue, { pretend, onPretend, inJira = true }) {
  const state = {
    settings: structuredClone(data.settings), picked: data.rows[0]?.key ?? null, fields: [], note: '',
  };
  const preview = h('div', { class: 'preview' });
  const controls = h('div', { class: 'controls' });
  const list = h('div', { class: 'rows' });
  let turn = 0;

  async function showPreview() {
    if (!state.picked) return;
    const mine = ++turn;
    const [seen, fields] = await Promise.all([
      call('deskPreview', { key: state.picked, settings: state.settings }),
      call('deskFields', { key: state.picked }),
    ]);
    if (mine !== turn) return;
    const onRemind = pretend
      ? async () => (await call('deskRemind', { key: seen.view.key })).message
      : null;
    if (seen.ok) tracker(preview, seen.view, { preview: true, onRemind });
    else preview.replaceChildren(h('p', { class: 'usual' }, seen.message));
    state.fields = fields.ok ? fields.fields : [];
    drawControls();
  }

  async function change(next) {
    const prev = structuredClone(state.settings);
    Object.assign(state.settings, next);
    state.note = '';
    drawControls();
    const saved = await call('deskSave', { settings: state.settings });
    if (!saved.ok) state.settings = prev;
    const kept = pretend ? 'This is what customers would see.' : 'Saved. Customers see it now.';
    state.note = saved.ok ? kept : saved.message;
    drawControls();
    showPreview();
  }

  const drawControls = () => keepFocus(controls, paintControls);
  const drawRows = () => keepFocus(list, paintRows);

  function paintControls() {
    const chosen = new Set(state.settings.fields.map((f) => f.id));
    const all = [...state.settings.fields,
      ...state.fields.filter((f) => !chosen.has(f.id))].slice(0, 14);
    const full = chosen.size >= 4;
    controls.replaceChildren(
      h('fieldset', { disabled: !data.canEdit },
        h('legend', null, 'Who has it'),
        h('div', { class: 'choice' }, SHOW.map(([id, label]) =>
          h('button', { type: 'button', 'aria-pressed': String(state.settings.show === id),
            onclick: () => change({ show: id }) }, label)))),
      all.length ? h('fieldset', { disabled: !data.canEdit },
        h('legend', null, 'Also show, up to 4'),
        h('div', { class: 'choice wrap' }, all.map((f) =>
          h('button', { type: 'button', 'aria-pressed': String(chosen.has(f.id)),
            disabled: full && !chosen.has(f.id),
            onclick: () => change({ fields: chosen.has(f.id)
              ? state.settings.fields.filter((x) => x.id !== f.id)
              : [...state.settings.fields, { id: f.id, name: f.name }] }) }, f.name)))) : '',
      h('p', { class: 'note', role: 'status' },
        state.note || (data.canEdit ? '' : 'Only a project admin can change this.')));
  }

  function paintRows() {
    list.replaceChildren(...data.rows.map((row) =>
      h('div', { class: `row${row.key === state.picked ? ' on' : ''}` },
        h('button', { class: 'pick', type: 'button', 'aria-pressed': String(row.key === state.picked),
          onclick: () => { state.picked = row.key; drawRows(); showPreview(); } },
        face(row.from, 36),
        h('span', { class: 'what' }, h('strong', null, row.title), h('span', null, row.headline)),
        track(row)),
        // Pretend keys lead nowhere, so they are not buttons.
        pretend
          ? h('span', { class: 'key' }, row.key)
          : h('button', { class: 'key', type: 'button', onclick: () => openIssue(row.key) }, row.key))));
  }

  // Without enough finished requests there are no dots, and the page can't show what it does.
  const thin = !data.rows.some((row) => row.half);
  host.replaceChildren(h('div', { class: 'desk' },
    h('div', { class: 'left' },
      // Outside Jira the page around this already says it's pretend, and leaving goes nowhere.
      pretend && inJira
        ? h('div', { class: 'pretend', role: 'status' },
          h('span', null, 'Pretend requests. Nothing here touches Jira.'),
          h('button', { class: 'quiet', type: 'button', onclick: () => onPretend(false) }, 'Back to my desk'))
        : null,
      h('h1', null, headline(data.rows)),
      thin && !pretend
        ? h('div', { class: 'thin' },
          h('p', null, 'Once five requests of the same kind are finished, this shows how long they really take.'),
          h('button', { class: 'go', type: 'button', onclick: () => onPretend(true) }, 'Look around with pretend requests'))
        : null,
      list,
      data.more ? h('p', { class: 'note' }, 'Showing the 40 slowest.') : null,
      data.older > 0
        ? h('p', { class: 'note' }, `${data.older} more ${data.older === 1 ? 'has' : 'have'} been open over a month.`)
        : null),
    h('aside', null,
      h('h2', null, 'What the customer sees'),
      data.rows.length ? preview : null,
      controls)));
  drawRows();
  drawControls();
  showPreview();
}

module.exports = { deskPage };
