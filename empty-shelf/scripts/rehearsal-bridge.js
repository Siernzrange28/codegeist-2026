'use strict';

// Offline-only bridge stub bundled exclusively into rehearsal/empty-shelf-local-rehearsal.html.
// Guarantees zero @forge/bridge code, zero external loads, and explicit local simulation mode
// even if opened inside a browser context that defines globalThis.__bridge.

function hasForgeHost() {
  return false;
}

async function invokeResolver() {
  throw new Error('Offline local rehearsal runs in local simulation only and is not connected to Jira.');
}

async function openJiraIssue() {}

module.exports = {
  hasForgeHost,
  invokeResolver,
  openJiraIssue,
};
