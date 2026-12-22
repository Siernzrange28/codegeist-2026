'use strict';

// Lazy adapter around @forge/bridge so the packaged Custom UI works cleanly both inside
// Jira Cloud (Forge iframe) and offline without throwing at module load time.

let cachedBridge = null;
// When someone tries the app with pretend data, this answers instead of Jira. Nothing leaves the page.
let pretend = null;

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

function usePretend(answer) {
  pretend = answer;
}

async function invokeResolver(functionKey, payload) {
  if (pretend) return pretend(functionKey, payload);
  const bridge = getBridge();
  if (!bridge) {
    throw new Error('Forge Custom UI bridge is not available (offline local mode).');
  }
  return bridge.invoke(functionKey, payload);
}

// The "What do you drive?" box asks for real even while the desk shows pretend trucks.
async function invokeReal(functionKey, payload) {
  const bridge = getBridge();
  if (!bridge) throw new Error('offline');
  return bridge.invoke(functionKey, payload);
}

// Forge Realtime, or nothing outside Jira and with pretend data.
function realtime() {
  return pretend ? null : getBridge()?.realtime ?? null;
}

async function openJiraIssue(issueKey) {
  if (pretend) return;
  if (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) return;
  const bridge = getBridge();
  if (bridge?.router?.open) {
    await bridge.router.open(`/browse/${issueKey}`);
  }
}

async function hostContext() {
  const bridge = getBridge();
  return bridge ? bridge.view.getContext() : {};
}

module.exports = {
  hostContext,
  hasForgeHost,
  invokeReal,
  invokeResolver,
  openJiraIssue,
  realtime,
  usePretend,
};
