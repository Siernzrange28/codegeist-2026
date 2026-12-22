'use strict';

// One pencil stroke for every day somebody has waited, crossed off in fives.
const NS = 'http://www.w3.org/2000/svg';
const DAY = 864e5;
const MOST = 20;

const wobble = (i, n) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1) * 2.6;

function line(x1, y1, x2, y2, i) {
  const path = document.createElementNS(NS, 'path');
  const mid = `${(x1 + x2) / 2 + wobble(i, 3)} ${(y1 + y2) / 2}`;
  path.setAttribute('d', `M${x1 + wobble(i, 1)} ${y1 + wobble(i, 2)} Q${mid} ${x2} ${y2 + wobble(i, 4)}`);
  path.setAttribute('pathLength', '1');
  path.style.setProperty('--i', i);
  return path;
}

// Drawn by hand once. After that the marks just stay on the page.
const drawn = new Set();

function tallyDays(since, now = Date.now()) {
  const all = Math.max(0, Math.floor((now - new Date(since)) / DAY));
  return { days: Math.min(MOST, all), capped: all > MOST };
}

// Said next to the marks once they stop growing, so 20 marks never read as 20 months.
const capLabel = (since, now) => (tallyDays(since, now).capped ? `${MOST}+ days` : null);

function tally(since) {
  const { days } = tallyDays(since);
  const groups = Math.ceil(days / 5);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${Math.max(1, groups) * 52} 38`);
  svg.setAttribute('height', '38');
  svg.setAttribute('width', String(Math.max(0, groups) * 52));
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('tally');
  if (!drawn.has(since)) svg.classList.add('fresh');
  drawn.add(since);
  for (let d = 0; d < days; d += 1) {
    const left = Math.floor(d / 5) * 52 + 6;
    const n = d % 5;
    svg.append(n === 4 ? line(left - 5, 30, left + 38, 8, d) : line(left + n * 9, 5, left + n * 9 + 1, 34, d));
  }
  return svg;
}

module.exports = { capLabel, tally, tallyDays };
