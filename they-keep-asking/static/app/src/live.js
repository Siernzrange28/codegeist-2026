'use strict';

// Tells everyone else with this page open in the same project that something changed.
// Nothing about the customer or the item travels. Each page asks again, as the person looking.
const bridge = require('./bridge');

const CHANNEL = 'asks';
const HERE = Math.random().toString(36).slice(2);
// Jira only delivers this to people who can open the project.
const SCOPE = { contextOverrides: ['project'] };
// The calls that change what somebody else is looking at.
const CHANGES = new Set(['ask', 'again', 'think', 'same', 'did', 'undo', 'decide', 'moveOut', 'price']);

function fromElsewhere(raw) {
  try {
    const said = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Boolean(said) && typeof said.from === 'string' && said.from !== HERE;
  } catch {
    return false;
  }
}

// Ten people logging at once is one reload, not ten.
function soon(run, wait = 400) {
  let timer = null;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(run, wait);
  };
}

async function listen(changed) {
  const later = soon(changed);
  try {
    await bridge.realtime()?.subscribe(CHANNEL, (raw) => { if (fromElsewhere(raw)) later(); }, SCOPE);
  } catch {
    // Without it the page still shows everything on the next click.
  }
}

async function tell(name) {
  if (!CHANGES.has(name)) return;
  try {
    await bridge.realtime()?.publish(CHANNEL, { from: HERE }, SCOPE);
  } catch {
    // Nobody is waiting on this one.
  }
}

module.exports = { fromElsewhere, listen, soon, tell };
