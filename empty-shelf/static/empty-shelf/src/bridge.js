'use strict';

// Lazy adapter around @forge/bridge so the packaged Custom UI works cleanly both inside
// Jira Cloud (Forge iframe) and offline without throwing at module load time.

let cachedBridge = null;

function hasForgeHost() {
  return typeof globalThis.__bridge?.callBridge === 'function';
}

function getBridge() {
  if (!hasForgeHost()) return null;
  if (!cachedBridge) {
    // Loaded lazily only when Forge's Custom UI bridge is actually present.
    cachedBridge = require('@forge/bridge');
  }
  return cachedBridge;
}

async function invokeResolver(functionKey, payload) {
  const bridge = getBridge();
  if (!bridge) {
    throw new Error('Forge Custom UI bridge is not available (offline local mode).');
  }
  return bridge.invoke(functionKey, payload);
}

// Tells everyone else on this project's shelf to look again. Only a nudge travels: each page asks
// the server itself, as the person looking. Without it the Refresh button does the same thing.
const CHANNEL = 'shelf';
const SCOPE = { contextOverrides: ['project'] };
const HERE = Math.random().toString(36).slice(2);

function fromElsewhere(raw) {
  try {
    const said = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Boolean(said) && typeof said.from === 'string' && said.from !== HERE;
  } catch {
    return false;
  }
}

async function tellOthers() {
  try {
    await getBridge()?.realtime?.publish(CHANNEL, { from: HERE }, SCOPE);
  } catch {
    // The change is saved. The others see it when they refresh.
  }
}

async function hearOthers(changed) {
  try {
    await getBridge()?.realtime?.subscribe(CHANNEL, (raw) => { if (fromElsewhere(raw)) changed(); }, SCOPE);
  } catch {
    // Same: Refresh still works.
  }
}

async function openJiraIssue(issueKey) {
  if (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) return;
  const bridge = getBridge();
  if (bridge?.router?.open) {
    await bridge.router.open(`/browse/${issueKey}`);
  }
}

module.exports = {
  fromElsewhere,
  hasForgeHost,
  hearOthers,
  invokeResolver,
  openJiraIssue,
  tellOthers,
};
