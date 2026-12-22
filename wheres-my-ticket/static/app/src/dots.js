'use strict';

// The picture: every dot is a finished request like this one, sitting at the time it took.
// Yours walks along the same line.
const HOUR = 36e5;
const DAY = 24 * HOUR;
const NS = 'http://www.w3.org/2000/svg';

const STEPS = [
  [HOUR, 'hour'], [2 * HOUR, 'hour'], [4 * HOUR, 'hour'], [8 * HOUR, 'hour'], [12 * HOUR, 'hour'],
  [DAY, 'day'], [2 * DAY, 'day'], [3 * DAY, 'day'], [5 * DAY, 'day'], [7 * DAY, 'day'],
  [14 * DAY, 'day'], [30 * DAY, 'day'], [60 * DAY, 'day'], [90 * DAY, 'day'],
];
const SIZE = { hour: HOUR, day: DAY };

const el = (name, attrs, text) => {
  const node = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text !== undefined) node.textContent = text;
  return node;
};

// One old ticket that took a year would squash everything else against the left edge.
function endOfLine(past, elapsed) {
  const usualEnd = Math.min(past.took[past.took.length - 1], past.most * 1.6);
  return Math.max(usualEnd, Math.min(elapsed, past.most * 2.2)) * 1.06;
}

function columns(took, end, width, dot) {
  const stacks = new Map();
  return took.map((ms) => {
    const off = ms > end;
    const x = Math.min(ms / end, 1) * (width - dot) + dot / 2;
    const column = Math.round(x / dot);
    const high = stacks.get(column) ?? 0;
    stacks.set(column, high + 1);
    return { ms, off, x: column * dot, high };
  });
}

function drawDots(host, past, elapsed, { you = 'You', done = false, small = false } = {}) {
  const width = Math.max(260, host.clientWidth || 600);
  const dot = small ? 11 : width < 480 ? 13 : 16;
  const end = endOfLine(past, elapsed);
  const spots = columns(past.took, end, width - dot, dot);
  const tall = Math.max(...spots.map((s) => s.high)) + 1;
  const top = small ? 4 : 30;
  const floor = top + Math.max(tall, 2) * dot + 4;
  const height = floor + 24;
  const words = past.took.filter((ms) => ms < elapsed).length;
  const svg = el('svg', {
    viewBox: `0 0 ${width} ${height}`,
    width: '100%',
    height,
    role: 'img',
    'aria-label': `${words} of the last ${past.took.length} requests like this were done by now.`,
  });
  // A wait that runs off the end sits past a break in the line, so nobody reads it as a few days more.
  const broken = !small && elapsed > end;
  const gap = width - dot / 2 - 30;
  const floors = broken ? [[0, gap - 4], [gap + 4, width]] : [[0, width]];
  for (const [x1, x2] of floors) svg.append(el('line', { x1, x2, y1: floor, y2: floor, class: 'floor' }));
  if (broken) {
    for (const x of [gap - 4, gap + 4]) {
      svg.append(el('line', { x1: x - 4, x2: x + 4, y1: floor + 8, y2: floor - 8, class: 'floor' }));
    }
  }

  const [step, unit] = STEPS.find(([ms]) => end / ms <= (width < 480 ? 5 : 8)) ?? [180 * DAY, 'day'];
  const spot = (ms) => (ms / end) * (width - dot) + dot / 2;
  for (let ms = step; ms < end * 0.97; ms += step) {
    if (broken && spot(ms) > gap - 30) break;
    const n = Math.round(ms / SIZE[unit]);
    svg.append(el('line', { x1: spot(ms), x2: spot(ms), y1: floor, y2: floor + 5, class: 'tick' }));
    svg.append(
      el('text', { x: spot(ms), y: floor + 18, class: 'when' }, `${n} ${unit}${n === 1 ? '' : 's'}`),
    );
  }
  spots.forEach((s, i) => {
    const cy = floor - dot / 2 - 2 - s.high * dot;
    const passed = s.ms < elapsed;
    const ring = el('circle', {
      cx: Math.max(dot / 2, s.x), cy, r: dot / 2 - 1.5, class: passed ? 'past gone' : 'past',
    });
    ring.style.setProperty('--i', i);
    svg.append(ring);
  });
  if (!small) {
    const x = Math.min(spot(elapsed), width - dot / 2);
    const late = elapsed > past.most;
    const mark = el('g', { class: `you${late && !done ? ' late' : ''}${done ? ' done' : ''}` });
    const label = you;
    const wide = label.length * 7.4 + 18;
    const left = Math.min(Math.max(x - wide / 2, 0), width - wide);
    mark.append(el('line', { x1: x, x2: x, y1: 22, y2: floor }));
    mark.append(el('rect', { x: left, y: 0, width: wide, height: 23, rx: 4 }));
    mark.append(el('text', { x: left + wide / 2, y: 16 }, label));
    svg.append(mark);
  }
  host.replaceChildren(svg);
}

module.exports = { drawDots, endOfLine };
