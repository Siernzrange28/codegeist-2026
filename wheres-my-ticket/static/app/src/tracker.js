'use strict';

const { face, h } = require('./dom');
const { drawDots } = require('./dots');
const { ago, howLong, plural, soFar } = require('./words');

const day = (iso) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function under(view) {
  if (view.kind === 'closed') {
    return view.since ? `On ${day(view.since)}, ${ago(view.since)}.` : '';
  }
  if (view.kind === 'done') {
    const { past, elapsed } = view;
    if (!past.took) return `It took ${howLong(elapsed)}.`;
    const slower = past.took.filter((ms) => ms > elapsed).length;
    return slower > past.n / 2
      ? `It took ${howLong(elapsed)}. That's faster than ${slower} of the last ${past.n}.`
      : `It took ${howLong(elapsed)}.`;
  }
  if (view.kind === 'nobody') return `${view.mine ? 'You sent it' : 'Sent'} ${ago(view.created)}.`;
  const since = view.since ? `Since ${day(view.since)}, ${ago(view.since)}.` : '';
  return view.kind === 'approval' ? `${since} Work starts after that.` : since;
}

function button(view, { onRemind }) {
  if (!view.ask) return null;
  if (view.ask.asked) return h('p', { class: 'asked' }, `Reminder sent ${ago(view.ask.asked)}. You can send another tomorrow.`);
  if (view.ask.opens > Date.now()) {
    return h('p', { class: 'later' }, `Still nothing in ${howLong(view.ask.opens - Date.now())}? You can ask from here.`);
  }
  const label = view.ask.to ? `Remind ${view.ask.to}` : 'Ask for an update';
  const box = h('div', { class: 'nudge' });
  const first = h('button', { class: 'go', type: 'button', onclick: () => {
    const send = h('button', { class: 'go', type: 'button', onclick: async () => {
      send.disabled = true;
      send.textContent = 'Sending';
      const said = await onRemind();
      if (said) {
        box.replaceChildren(h('p', { class: 'asked', role: 'alert' }, said));
      }
    } }, 'Send it');
    box.replaceChildren(
      h('p', { class: 'draft' }, view.ask.text),
      h('div', { class: 'pair' }, send,
        h('button', { class: 'quiet', type: 'button', onclick: () => box.replaceChildren(first) }, 'Not now')),
    );
    send.focus();
  } }, label);
  box.append(first);
  return box;
}

// Redraw only when something really changed, so nobody loses the box they opened.
function redrawKey(view) {
  const askState = view.ask
    ? [view.ask.to, view.ask.asked, view.ask.opens <= Date.now()]
    : null;
  return JSON.stringify([
    view.headline,
    view.quote,
    view.since,
    view.who,
    view.standing?.late,
    view.past?.n,
    view.past?.took,
    askState,
    view.extras,
  ]);
}

function tracker(host, view, options = {}) {
  const chart = h('div', { class: 'dots' });
  const late = view.standing.late && view.kind !== 'done' && view.kind !== 'closed';
  const box = h('section', { class: `tracker ${view.kind}${late ? ' late' : ''}` },
    h('div', { class: 'now' },
      view.who ? face(view.who, 48) : null,
      h('div', { class: 'say' },
        h('h2', null, view.headline),
        view.quote ? h('blockquote', null, view.quote) : null,
        h('p', null, under(view))),
      options.preview && !options.onRemind ? null : button(view, options)),
    view.past.took ? chart : null,
    view.kind === 'closed'
      ? null
      : h('p', { class: 'usual' },
        view.kind === 'done' && view.past.took
          ? `Each dot is one of the last ${view.past.n} requests like it.`
          : view.standing.line
            ?? (view.past.n
              ? `Only ${plural(view.past.n, 'request')} like this finished before, too few to say how long it takes.`
              : 'This is the first request of its kind, so nobody knows yet how long it takes.')),
    view.extras.length
      ? h('dl', null, view.extras.map((x) => h('div', null, h('dt', null, x.name), h('dd', null, x.value))))
      : null);
  host.replaceChildren(box);
  if (view.past.took) {
    const draw = () => drawDots(chart, view.past, view.elapsed, {
      you: marker(view),
      done: view.kind === 'done',
    });
    draw();
    if (globalThis.ResizeObserver) {
      let wide = chart.clientWidth;
      new ResizeObserver(() => {
        if (Math.abs(chart.clientWidth - wide) < 8) return;
        wide = chart.clientWidth;
        draw();
      }).observe(chart);
    }
  }
}

// The dot for this request says the same thing on the customer page and in the desk preview.
function marker(view) {
  return view.kind === 'done' ? `This one, ${howLong(view.elapsed)}` : soFar(view.elapsed, 'This one');
}

module.exports = { marker, redrawKey, tracker };
