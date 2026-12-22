'use strict';

const HOUR = 36e5;
const DAY = 24 * HOUR;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function howLong(ms) {
  if (ms < 9e4) return 'a minute';
  if (ms < 59.5 * 6e4) return plural(Math.round(ms / 6e4), 'minute');
  if (ms < 36 * HOUR) return plural(Math.round(ms / HOUR), 'hour');
  if (ms < 60 * DAY) return plural(Math.round(ms / DAY), 'day');
  return `${Math.round(ms / (30.44 * DAY))} months`;
}

const ago = (iso) => {
  const ms = Date.now() - new Date(iso);
  return ms < 6e4 ? 'just now' : `${howLong(ms)} ago`;
};

// "You, day 3", the way the marker on the line says it.
function soFar(ms, who) {
  if (ms < HOUR || ms >= 60 * DAY) return `${who}, ${howLong(ms)} in`;
  if (ms < 36 * HOUR) return `${who}, hour ${Math.max(1, Math.round(ms / HOUR))}`;
  return `${who}, day ${Math.round(ms / DAY)}`;
}

module.exports = { ago, howLong, plural, soFar };
