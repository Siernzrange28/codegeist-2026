'use strict';

const Resolver = require('@forge/resolver').default;

const { isConsentError } = require('./lib/jira');
const {
  findSameProblem,
  keepApart,
  loadDesk,
  loadHistory,
  putTogether,
  sendReply,
  undoSend,
} = require('./lib/service');
const { InputError } = require('./lib/validate');

const guard = (run) => async (...args) => {
  try {
    return await run(...args);
  } catch (error) {
    if (isConsentError(error)) {
      throw error;
    }
    if (error instanceof InputError) {
      return { error: error.message };
    }
    console.warn('Pileup resolver error');
    return { error: 'Something went wrong talking to Jira. Refresh and try again.' };
  }
};

const resolver = new Resolver();

resolver.define(
  'load',
  guard(async ({ context }) =>
    loadDesk({
      projectKey: context?.extension?.project?.key,
    }),
  ),
);

resolver.define(
  'history',
  guard(async ({ context }) =>
    loadHistory({
      projectKey: context?.extension?.project?.key,
    }),
  ),
);

resolver.define(
  'send',
  guard(async ({ payload = {}, context }) =>
    sendReply({
      projectKey: context?.extension?.project?.key,
      keys: payload.keys,
      text: payload.text,
      close: payload.close,
      pileTitle: payload.pileTitle,
      attempt: payload.attempt,
    }),
  ),
);

resolver.define(
  'undo',
  guard(async ({ payload = {}, context }) =>
    undoSend({
      projectKey: context?.extension?.project?.key,
      id: payload.id,
      skip: payload.skip,
    }),
  ),
);

resolver.define(
  'keepApart',
  guard(async ({ payload = {}, context }) =>
    keepApart({
      projectKey: context?.extension?.project?.key,
      keys: payload.keys,
    }),
  ),
);

resolver.define(
  'putTogether',
  guard(async ({ payload = {}, context }) =>
    putTogether({
      projectKey: context?.extension?.project?.key,
      keys: payload.keys,
    }),
  ),
);

exports.handler = resolver.getDefinitions();

// Rovo agent and MCP action. Read-only: never comments, closes, or writes to KVS.
exports.findSameProblem = guard(async (payload = {}) =>
  findSameProblem({
    projectKey: payload.projectKey || payload.context?.jira?.projectKey,
    requestKey: payload.requestKey,
  }),
);
