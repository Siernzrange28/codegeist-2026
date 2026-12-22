'use strict';

// Forge resolver entry point for Empty Shelf (Jira Project Page).
// The project key always comes from Forge's trusted page context, never from browser payload.
// NeedsAuthenticationError always propagates so Forge can prompt user consent.
// Unexpected internal errors are sanitized so raw bodies or stack details are never echoed.
const Resolver = require('@forge/resolver').default;

const { findBuild } = require('./lib/find-build');
const { getInventory } = require('./lib/inventory');
const {
  InputError,
  flagBinEmpty,
  getShelfState,
  loadCloset,
  resetShelf,
  resolveBinCount,
  saveShelf,
} = require('./lib/jira');
const { StorageError } = require('./lib/reservations');

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR';

const guard = (run) => async (...args) => {
  try {
    return await run(...args);
  } catch (error) {
    if (isConsentError(error)) {
      throw error;
    }
    if (error instanceof InputError || error instanceof StorageError) {
      return { error: error.message };
    }
    console.warn('Empty Shelf resolver error');
    return { error: 'An unexpected error occurred while syncing with Jira. Refresh and try again.' };
  }
};

const resolver = new Resolver();

resolver.define(
  'getShelfState',
  guard(async ({ context }) =>
    getShelfState({
      projectKey: context?.extension?.project?.key,
    }),
  ),
);

resolver.define(
  'flagBinEmpty',
  guard(async ({ payload = {}, context }) =>
    flagBinEmpty({
      projectKey: context?.extension?.project?.key,
      binId: payload.binId,
      rev: payload.rev,
      lang: payload.lang,
      targetN16: payload.targetN16,
      expectedCycle: payload.expectedCycle,
      confirmedAttempt: payload.confirmedAttempt,
    }),
  ),
);

resolver.define(
  'resolveBinCount',
  guard(async ({ payload = {}, context }) =>
    resolveBinCount({
      projectKey: context?.extension?.project?.key,
      binId: payload.binId,
      rev: payload.rev,
      outcome: payload.outcome,
      lang: payload.lang,
      expectedCycle: payload.expectedCycle,
      ackUncertain: payload.ackUncertain,
    }),
  ),
);

resolver.define(
  'saveShelf',
  guard(async ({ payload = {}, context }) =>
    saveShelf({
      projectKey: context?.extension?.project?.key,
      text: payload.text,
      expectedVersion: payload.expectedVersion,
    }),
  ),
);

resolver.define(
  'loadCloset',
  guard(async ({ payload = {}, context }) =>
    loadCloset({
      projectKey: context?.extension?.project?.key,
      expectedVersion: payload.expectedVersion,
    }),
  ),
);

resolver.define(
  'resetShelf',
  guard(async ({ payload = {}, context }) =>
    resetShelf({
      projectKey: context?.extension?.project?.key,
      expectedVersion: payload.expectedVersion,
    }),
  ),
);

resolver.define(
  'getInventory',
  guard(async ({ context }) => getInventory({ projectKey: context?.extension?.project?.key })),
);

exports.handler = resolver.getDefinitions();

// Rovo agent and MCP. Read-only: it finds a build, it never flags a bin or writes to Jira.
exports.findPipeBuild = guard(async (payload = {}) =>
  findBuild({
    request: payload.request,
    emptyBins: payload.emptyBins,
    projectKey: payload.projectKey || payload.context?.jira?.projectKey || undefined,
  }),
);
