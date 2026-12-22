'use strict';

// The Inventory tab: one sentence, the bins to count, the bins that keep being wrong.
const { DAY_MS } = require('../../../src/lib/audit');

const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);

function waited(words, since, now) {
  const ms = Math.max(0, now - Date.parse(since));
  if (ms >= DAY_MS) return words.days(Math.floor(ms / DAY_MS));
  const hours = Math.floor(ms / 3600000);
  return hours ? words.hours(hours) : words.underHour;
}

function dayName(words, at, now) {
  const date = new Date(at);
  const days = Math.round((midnight(now) - midnight(date.getTime())) / DAY_MS);
  if (days <= 0) return words.today;
  if (days === 1) return words.yesterday;
  if (days < 7) return words.weekday(date.toLocaleDateString(words.locale, { weekday: 'long' }));
  return words.date(date.toLocaleDateString(words.locale, { month: 'long', day: 'numeric' }));
}

const sinceDay = (words, at) =>
  words.date(new Date(at).toLocaleDateString(words.locale, { month: 'long', day: 'numeric' }));

function headline(words, waiting, now) {
  if (!waiting.length) return words.nothing;
  const oldest = waiting.find((bin) => bin.since);
  const count = words.need(waiting.length);
  if (!oldest) return count;
  const age = waited(words, oldest.since, now);
  return `${count} ${waiting.length === 1 ? words.itWaited(age) : words.oldestWaited(age)}`;
}

/**
 * view: { words, size, data, loading, error, note, example, offerExample, now }
 * on:   { count(binId), open(ticketKey), retry(), example(show) }
 */
function drawInventory(doc, root, view, on) {
  const { words, data, now } = view;
  const make = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (cls, text, click) => {
    const b = make('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  };
  root.textContent = '';

  if (!data) {
    root.append(make('h1', 'inv-headline', view.error ? words.failed : words.loading));
    if (view.error) {
      root.append(make('p', 'inv-note', view.error), button('btn btn-sm', words.retry, on.retry));
    }
    return;
  }

  root.append(make('h1', 'inv-headline', headline(words, data.waiting, now)));
  if (view.note) root.append(make('p', 'inv-note', view.note));
  if (view.loading) root.append(make('p', 'inv-note', words.loading));
  if (view.error) root.append(make('p', 'inv-note bad', `${words.stale} ${view.error}`));
  if (data.ticketsMissing) root.append(make('p', 'inv-note bad', words.ticketsMissing));
  if (view.offerExample || view.example) {
    const b = button('btn btn-sm', view.example ? words.exampleOff : words.exampleOn, () => on.example(!view.example));
    b.dataset.example = view.example ? 'off' : 'on';
    root.append(b);
  }

  const columns = make('div', 'inv-columns');
  const queue = make('section', 'inv-queue');
  queue.append(make('h2', '', words.queueTitle));
  if (!data.waiting.length) queue.append(make('p', 'inv-note', words.queueNone));
  for (const bin of data.waiting) {
    const row = make('div', 'inv-row');
    row.dataset.waitingBin = bin.binId;
    row.append(make('p', 'inv-bin', words.bin(bin.binId, view.size(bin.label))));
    row.append(make('p', 'inv-line', words.says(bin.systemSays)));
    if (bin.since) {
      const age = waited(words, bin.since, now);
      row.append(make('p', 'inv-line', bin.by ? words.flaggedBy(bin.by, age) : words.flagged(age)));
    }
    if (bin.unfinished) row.append(make('p', 'inv-line bad', words.unfinished));
    else if (bin.ticket === 'closed') row.append(make('p', 'inv-line bad', words.closed));
    else if (bin.ticket === 'none') row.append(make('p', 'inv-line', words.noTicket));
    else if (bin.ticket === 'hidden') row.append(make('p', 'inv-line', words.hidden));
    else if (bin.ticket === 'unread') row.append(make('p', 'inv-line', words.unread));

    const actions = make('div', 'inv-actions');
    const count = button('btn btn-sm btn-info', words.count, () => on.count(bin.binId));
    count.dataset.countBin = bin.binId;
    count.setAttribute('aria-label', words.countAria(bin.binId));
    if (!view.example) actions.append(count);
    if (bin.ticketKey && bin.ticket !== 'local') {
      const link = button('btn-link', words.ticket(bin.ticketKey), () => on.open(bin.ticketKey));
      link.dataset.issueKey = bin.ticketKey;
      actions.append(link);
    } else if (bin.ticketKey) {
      actions.append(make('span', 'inv-line', words.localTicket(bin.ticketKey)));
    }
    row.append(actions);
    queue.append(row);
  }

  const wrong = make('section', 'inv-wrong');
  wrong.append(make('h2', '', words.wrongTitle), make('p', 'inv-note', words.wrongHelp));
  if (data.historyMissing) wrong.append(make('p', 'inv-note bad', words.historyMissing));
  if (data.capped) wrong.append(make('p', 'inv-note', words.capped));
  if (!data.repeats.length && !data.historyMissing) wrong.append(make('p', 'inv-note', words.wrongNone));
  for (const bin of data.repeats) {
    const row = make('div', 'inv-row');
    row.dataset.wrongBin = bin.binId;
    row.append(
      make('p', 'inv-bin', bin.onShelf ? words.bin(bin.binId, view.size(bin.label)) : words.binOnly(bin.binId)),
    );
    row.append(make('p', 'inv-line', words.wrong(bin.count, sinceDay(words, bin.first), dayName(words, bin.last, now))));
    if (bin.outcome) {
      row.append(make('p', 'inv-line', bin.outcome === 'confirmed_zero' ? words.wasZero : words.wasStocked));
    }
    if (!bin.onShelf) row.append(make('p', 'inv-line', words.offShelf));
    wrong.append(row);
  }

  columns.append(queue, wrong);
  root.append(columns);
}

module.exports = { dayName, drawInventory, headline, waited };
