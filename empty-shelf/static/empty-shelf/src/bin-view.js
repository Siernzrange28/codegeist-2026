'use strict';

// One bin on the shelf. The picture shows as many pipe ends as there are pieces in stock, so the
// count can be seen without reading it.

const COLS = 13; // bins.webp: a row per piece length, a column per count (0 to 12)

const ITEMS = ['laptop', 'dock', 'charger', 'mouse', 'headset', 'cable']; // closet.webp: one full bin each

function binPicture(n16, count) {
  const row = n16 <= 28 ? 0 : n16 <= 72 ? 1 : 2;
  const col = Math.max(0, Math.min(COLS - 1, count));
  return { x: `${(col / (COLS - 1)) * 100}%`, y: `${(row / 2) * 100}%` };
}

/**
 * view: { state: 'take' | 'idle' | 'none' | 'empty' | 'zero' | 'unknown', size, note, aria, confirm,
 *         issue, issueWord, stamp, busy }
 */
function drawBin(doc, bin, view, on) {
  const make = (tag, cls, text) => {
    const n = doc.createElement(tag);
    n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const cell = make('div', `bin is-${view.state}${view.confirm ? ' is-asking' : ''}${view.busy ? ' is-busy' : ''}`);
  cell.dataset.shelfBin = bin.binId;
  const seen = ['take', 'idle', 'unknown'].includes(view.state) ? bin.recordedStock : 0;

  const hit = make('button', 'iso-bin');
  hit.type = 'button';
  hit.dataset.tapBin = bin.binId;
  hit.setAttribute('aria-label', view.aria);
  hit.disabled = Boolean(view.busy);
  const pic = make('span', 'bin-pic');
  if (bin.item && seen) {
    pic.className = 'bin-pic is-item';
    pic.style.backgroundPosition = `${(ITEMS.indexOf(bin.item) / (ITEMS.length - 1)) * 100}% 0`;
  } else {
    const at = binPicture(bin.n16, seen);
    pic.style.backgroundPosition = `${at.x} ${at.y}`;
  }
  const tag = make('span', 'bin-tag');
  const size = make('b', bin.item || view.size.length > 5 ? 'long' : '', view.size);
  tag.append(size, make('span', 'bin-note', view.note));
  if (view.stamp) pic.append(make('span', 'bin-stamp', view.stamp));
  hit.append(pic, tag);
  hit.addEventListener('click', () => on.tap(bin));
  cell.append(hit);

  if (view.confirm) {
    const yes = make('button', 'bin-yes', view.confirm);
    yes.type = 'button';
    yes.dataset.quickEmptyBin = bin.binId;
    yes.dataset.quickEmptyLabel = bin.label;
    yes.addEventListener('click', () => on.empty(bin));
    cell.append(yes);
  }
  if (view.issue) {
    const link = make('button', 'bin-issue', `${view.issueWord} `);
    link.append(make('b', '', view.issue));
    link.type = 'button';
    link.dataset.shelfIssue = view.issue;
    link.setAttribute('aria-label', view.issueAria);
    link.addEventListener('click', () => on.open(bin));
    cell.append(link);
  }
  return cell;
}

module.exports = { binPicture, drawBin };
