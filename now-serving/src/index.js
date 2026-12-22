'use strict';

const Resolver = require('@forge/resolver').default;
const { act, answerSomeone, load, whoIsWaitingOnMe } = require('./lib/jira');
const { projects, team } = require('./lib/teamjira');
const { InputError } = require('./lib/validate');

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR';

const guard = (run) => async (...args) => {
  try {
    return await run(...args);
  } catch (error) {
    if (isConsentError(error)) {
      throw error;
    }
    if (error instanceof InputError) {
      return { ok: false, error: error.message, message: error.message, undo: null };
    }
    console.warn('Now Serving resolver error');
    return {
      ok: false,
      error: 'Could not reach Jira right now. Refresh the page and try again.',
      message: 'Could not reach Jira right now. Refresh the page and try again.',
      undo: null,
    };
  }
};

const resolver = new Resolver();

resolver.define(
  'load',
  guard(async () => load()),
);

resolver.define(
  'act',
  guard(async ({ payload = {} }) =>
    act({
      itemId: payload.itemId,
      key: payload.key,
      kind: payload.kind,
      action: payload.action,
      text: payload.text,
    }),
  ),
);

resolver.define(
  'projects',
  guard(async () => projects()),
);

resolver.define(
  'team',
  guard(async ({ payload = {} }) => team({ projectKey: payload.projectKey })),
);

exports.handler = resolver.getDefinitions();

exports.whoIsWaitingOnMe = guard(async () => whoIsWaitingOnMe());

exports.answerSomeone = guard(async (payload = {}) =>
  answerSomeone({
    issueKey: payload.issueKey,
    text: payload.text,
  }),
);
