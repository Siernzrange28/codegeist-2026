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

// The public try-it page fakes the bridge, so a bridge alone doesn't mean Jira. Real Jira always
// says which module is showing.
const isJiraContext = (hasHost, context) => Boolean(hasHost && (context?.moduleKey || context?.localId));

async function insideJira() {
  if (!hasForgeHost()) return false;
  return isJiraContext(true, await hostContext().catch(() => ({})));
}

module.exports = {
  hostContext,
  hasForgeHost,
  insideJira,
  invokeResolver,
  isJiraContext,
  openJiraIssue,
  usePretend,
};
