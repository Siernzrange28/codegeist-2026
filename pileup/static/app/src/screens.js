'use strict';

// Small rules the screen follows, kept apart so they can be tested without a browser.

// While a reply is counting down, going out or being taken back, the page stays put. Leaving
// mid-way showed counts from before the change, and nothing asked again once it was done.
const LOCKED = new Set(['hold', 'sending', 'undoing']);
const canLeave = (phase) => !LOCKED.has(phase);

// The public try-it page fakes the bridge, so a bridge alone doesn't mean Jira. Real Jira always
// says which module is showing.
const insideJira = (hasHost, context) => Boolean(hasHost && (context?.moduleKey || context?.localId));

// The page asks Jira again every few seconds. That never changes what somebody already picked for
// the pile they're on, like "It's fixed".
function choice({ chose, pile, mode, text, touched }, same) {
  const still = chose && same && pile?.keys.some((k) => same.keys.includes(k));
  return still ? { chose, mode, text, touched } : null;
}

const LONGEST = 90;

// What the first person will actually get, cut to one line. Null when nothing is filled in.
function readsAs(text, first) {
  if (!String(text).includes('{first}')) return null;
  const name = String(first ?? '').trim();
  const words = String(text).replace(/\{first\}/g, name || 'there').replace(/\s+/g, ' ').trim();
  const cut = words.length > LONGEST ? `${words.slice(0, LONGEST).replace(/\s+\S*$/, '')}...` : words;
  return `${name || 'They'} will read: “${cut}”`;
}

module.exports = { canLeave, choice, insideJira, readsAs };
