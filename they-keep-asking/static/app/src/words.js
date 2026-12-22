'use strict';

const KINDS = {
  carry: "We don't carry it",
  out: "We're out",
  find: "Couldn't find it",
};
const DID = { left: 'Left', bought: 'Bought something else', back: 'Will come back' };

const people = (n) => (n === 1 ? '1 person' : `${n} people`);

// Only the day, never who.
function dayName(at, now = Date.now()) {
  const date = new Date(at);
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  const weekday = date.toLocaleDateString('en-US', { weekday: 'long' });
  return days < 7
    ? weekday
    : `${weekday}, ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

module.exports = { DID, KINDS, dayName, people };
