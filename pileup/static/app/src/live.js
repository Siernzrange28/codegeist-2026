'use strict';

// Tells everyone else with this page open in the same project that something happened.
// Only a nudge and a name travel. The tickets are always asked from Jira again, as the person looking.
const bridge = require('./bridge');

const CHANNEL = 'desk';
const HERE = Math.random().toString(36).slice(2);
// Jira only delivers this to people who can open the project.
const SCOPE = { contextOverrides: ['project'] };

function read(raw) {
  try {
    const said = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!said || said.from === HERE || typeof said.kind !== 'string') return null;
    return {
      kind: said.kind,
      who: typeof said.who === 'string' && said.who.trim() ? said.who.trim().slice(0, 60) : 'Somebody',
      keys: Array.isArray(said.keys) ? said.keys.filter((k) => typeof k === 'string').slice(0, 200) : [],
    };
  } catch {
    return null;
  }
}

async function listen(heard) {
  try {
    await bridge.realtime()?.subscribe(CHANNEL, (raw) => {
      const said = read(raw);
      if (said) heard(said);
    }, SCOPE);
  } catch {
    // Without it the page still asks Jira on its own every few seconds.
  }
}

async function tell(kind, more = {}) {
  try {
    await bridge.realtime()?.publish(CHANNEL, { ...more, kind, from: HERE }, SCOPE);
  } catch {
    // Nobody is waiting on this one. The next refresh shows the same thing.
  }
}

module.exports = { listen, read, tell };
