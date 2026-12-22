'use strict';

// How long requests like this one really took, from the desk's own finished tickets.
// No averages: one ticket that sat for a year would drag an average anywhere.
const HOUR = 36e5;
const DAY = 24 * HOUR;
const MIN_PAST = 5;
const LAST = 20;

const at = (sorted, part) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * part) - 1)];

function usual(pastMs) {
  const took = pastMs.filter((ms) => Number.isFinite(ms) && ms > 0).slice(0, LAST);
  took.sort((a, b) => a - b);
  if (took.length < MIN_PAST) return { n: took.length, enough: false };
  return { n: took.length, enough: true, half: at(took, 0.5), most: at(took, 0.8), took };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The size of a wait the way a person would say it.
function say(ms) {
  if (ms < 59.5 * 6e4) return plural(Math.max(1, Math.round(ms / 6e4)), 'minute');
  if (ms < 36 * HOUR) return plural(Math.round(ms / HOUR), 'hour');
  if (ms < 60 * DAY) return plural(Math.round(ms / DAY), 'day');
  return `${Math.round(ms / (30.44 * DAY))} months`;
}

// Where this request stands against the finished ones.
function standing(elapsedMs, past) {
  if (!past.enough) return { late: false, over: null, line: null };
  const quicker = past.took.filter((ms) => ms < elapsedMs).length;
  const late = elapsedMs > past.most;
  const over = quicker / past.n;
  const line = late
    ? `This one is slow: ${quicker} of the last ${past.n} were done by now.`
    : `Half of the last ${past.n} like it were done in ${say(past.half)}, most in ${say(past.most)}.`;
  return { late, over, line };
}

// Asking after four minutes only annoys the people doing the work. It opens when a wait is real.
function askOpens(story, facts, past) {
  if (story.ask === 'approver') return new Date(story.since ?? facts.created).getTime() + 4 * 36e5;
  const patience = Math.min(past.half ?? 2 * DAY, 2 * DAY);
  return new Date(facts.created).getTime() + patience;
}

function askText(facts, story, past) {
  const open = say(Date.now() - new Date(story.since ?? facts.created));
  if (story.ask === 'approver') return `This needs your yes or no. It has been waiting ${open}.`;
  const usually = past.enough ? ` Others like it were usually done in ${say(past.half)}.` : '';
  return `Is there any update? This has been open ${say(Date.now() - new Date(facts.created))}.${usually}`;
}

module.exports = { DAY, HOUR, LAST, MIN_PAST, askOpens, askText, say, standing, usual };
