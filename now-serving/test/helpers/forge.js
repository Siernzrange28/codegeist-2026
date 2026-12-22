'use strict';

// Deterministic in-memory fakes for @forge/api and @forge/kvs. No network calls.
// api.asApp() always throws to enforce user-scoped requests.
const api = require('@forge/api').default;
const { kvs } = require('@forge/kvs');

const store = new Map();

kvs.storageApi.get = async ({ key }) => structuredClone(store.get(key));
kvs.storageApi.set = async ({ key, value, options } = {}) => {
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
    const err = new Error('KVS key already exists.');
    err.name = 'ForgeKvsAPIError';
    err.code = 'FAIL_IF_EXISTS';
    throw err;
  }
  store.set(key, structuredClone(value));
};
kvs.storageApi.delete = async ({ key }) => {
  store.delete(key);
};

const calls = [];
let responder = null;

api.asUser = () => ({
  requestJira: async (path, options = {}) => {
    const rawPath = typeof path === 'string' ? path : path.value;
    const call = {
      path: rawPath,
      method: options.method ?? 'GET',
      body: options.body ? JSON.parse(options.body) : null,
    };
    calls.push(call);
    return responder(call);
  },
});

api.asApp = () => {
  throw new Error('asApp must not be used');
};

const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (status === 204 ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});

const makeAdf = (parts) => ({
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'paragraph',
      content: parts,
    },
  ],
});

const mentionAdf = (user, text) =>
  makeAdf([
    { type: 'mention', attrs: { id: user.accountId, text: `@${user.displayName}` } },
    { type: 'text', text: ` ${text}` },
  ]);

const textAdf = (text) => makeAdf([{ type: 'text', text }]);

const createFakeJira = ({
  me = {
    accountId: 'acc-me',
    displayName: 'Alex Mercer',
    accountType: 'atlassian',
    timeZone: 'America/Chicago',
    avatarUrls: { '48x48': 'https://example.invalid/me.png' },
  },
  issues = [],
  requests = [],
  approvalsByKey = {},
  commentsByKey = {},
  transitionsByKey = {},
  searchCommentFails = false,
  sourceStatus = {},
  consentError = false,
  onPostApproval = null,
  onRequest = null,
} = {}) => {
  const issueMap = new Map(issues.map((i) => [i.key, structuredClone(i)]));
  const requestList = structuredClone(requests);
  const approvalMap = new Map(
    Object.entries(approvalsByKey).map(([k, v]) => [k, structuredClone(v)]),
  );
  const commentMap = new Map(
    Object.entries(commentsByKey).map(([k, v]) => [k, structuredClone(v)]),
  );
  let nextCommentId = 900;

  const handler = (call) => {
    if (consentError) {
      const err = new Error('Needs auth');
      err.name = 'NEEDS_AUTHENTICATION_ERR';
      throw err;
    }

    if (onRequest) {
      const override = onRequest(call);
      if (override) return override;
    }

    if (call.path === '/rest/api/3/myself' && call.method === 'GET') {
      return reply(200, structuredClone(me));
    }

    if (call.path.startsWith('/rest/servicedeskapi/request?') && call.method === 'GET') {
      if (sourceStatus.approve) return reply(sourceStatus.approve, { error: 'INTERNAL_BODY' });
      return reply(200, { values: structuredClone(requestList) });
    }

    const approvalDecisionMatch = call.path.match(
      /^\/rest\/servicedeskapi\/request\/([^/]+)\/approval\/([^/]+)$/,
    );
    if (approvalDecisionMatch && call.method === 'POST') {
      const [, key, id] = approvalDecisionMatch;
      if (onPostApproval) {
        const custom = onPostApproval({ key, id, body: call.body });
        if (custom) return custom;
      }
      const list = approvalMap.get(key) || [];
      const found = list.find((a) => String(a.id) === String(id));
      if (!found) return reply(404, { error: 'not found' });
      found.finalDecision = call.body?.decision === 'approve' ? 'approved' : 'declined';
      if (Array.isArray(found.approvers)) {
        for (const ap of found.approvers) {
          if (ap?.approver?.accountId === me.accountId) {
            ap.approverDecision = call.body?.decision === 'approve' ? 'approved' : 'declined';
          }
        }
      }
      return reply(200, structuredClone(found));
    }

    const approvalListMatch = call.path.match(/^\/rest\/servicedeskapi\/request\/([^/]+)\/approval$/);
    if (approvalListMatch && call.method === 'GET') {
      if (sourceStatus.approve) return reply(sourceStatus.approve, { error: 'INTERNAL_BODY' });
      const key = approvalListMatch[1];
      return reply(200, { values: structuredClone(approvalMap.get(key) || []) });
    }

    if (call.path === '/rest/api/3/search/jql' && call.method === 'POST') {
      const jql = String(call.body?.jql || '');
      if (jql.includes('comment ~ currentUser()')) {
        if (sourceStatus.answer) return reply(sourceStatus.answer, { error: 'INTERNAL_BODY' });
        if (searchCommentFails) return reply(400, { errorMessages: ['unsupported jql'] });
        return reply(200, {
          issues: [...issueMap.values()].filter((i) => (commentMap.get(i.key) || []).length > 0),
        });
      }
      if (jql.includes('watcher = currentUser()')) {
        if (sourceStatus.answer) return reply(sourceStatus.answer, { error: 'INTERNAL_BODY' });
        return reply(200, {
          issues: [...issueMap.values()].filter(
            (i) =>
              i.fields?.assignee?.accountId === me.accountId ||
              i.fields?.reporter?.accountId === me.accountId ||
              (i.watchers || []).includes(me.accountId),
          ),
        });
      }
      if (jql.includes('"Request Type" IS NOT EMPTY')) {
        if (sourceStatus.silent) return reply(sourceStatus.silent, { error: 'INTERNAL_BODY' });
        return reply(200, {
          issues: [...issueMap.values()].filter(
            (i) =>
              i.isRequest &&
              i.fields?.assignee?.accountId === me.accountId &&
              i.fields?.reporter?.accountId !== me.accountId &&
              i.fields?.status?.statusCategory?.key !== 'done',
          ),
        });
      }
      if (jql.includes('assignee = currentUser()')) {
        if (sourceStatus.unblock) return reply(sourceStatus.unblock, { error: 'INTERNAL_BODY' });
        return reply(200, {
          issues: [...issueMap.values()].filter(
            (i) =>
              i.fields?.assignee?.accountId === me.accountId &&
              i.fields?.status?.statusCategory?.key !== 'done',
          ),
        });
      }
      if (jql.includes('reporter = currentUser()')) {
        if (sourceStatus.reply) return reply(sourceStatus.reply, { error: 'INTERNAL_BODY' });
        return reply(200, {
          issues: [...issueMap.values()].filter(
            (i) =>
              i.fields?.reporter?.accountId === me.accountId &&
              i.fields?.status?.statusCategory?.key !== 'done',
          ),
        });
      }
      return reply(200, { issues: [] });
    }

    const commentDeleteMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)\/comment\/([\w-]+)$/);
    if (commentDeleteMatch && call.method === 'DELETE') {
      const [, key, id] = commentDeleteMatch;
      const list = commentMap.get(key) || [];
      commentMap.set(
        key,
        list.filter((c) => String(c.id) !== String(id)),
      );
      return reply(204, '');
    }

    const commentMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)\/comment(?:\?(.*))?$/);
    if (commentMatch && call.method === 'GET') {
      const key = commentMatch[1];
      const qs = new URLSearchParams(commentMatch[2] || '');
      const list = structuredClone(commentMap.get(key) || []);
      if (qs.get('orderBy') === '-created') {
        list.sort((a, b) => (Date.parse(b?.created || '') || 0) - (Date.parse(a?.created || '') || 0));
      }
      const startAt = Number.parseInt(qs.get('startAt') || '0', 10) || 0;
      const maxResults = Number.parseInt(qs.get('maxResults') || '100', 10) || 100;
      return reply(200, {
        startAt,
        maxResults,
        total: list.length,
        comments: list.slice(startAt, startAt + maxResults),
      });
    }
    if (commentMatch && call.method === 'POST') {
      const key = commentMatch[1];
      if (!issueMap.has(key)) return reply(404, { error: 'not found' });
      nextCommentId += 1;
      const created = {
        id: String(nextCommentId),
        author: structuredClone(me),
        body: structuredClone(call.body?.body),
        created: new Date().toISOString(),
        jsdPublic: true,
      };
      const list = commentMap.get(key) || [];
      list.push(created);
      commentMap.set(key, list);
      return reply(201, structuredClone(created));
    }

    const transMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)\/transitions$/);
    if (transMatch) {
      const key = transMatch[1];
      const found = issueMap.get(key);
      if (!found) return reply(404, { error: 'not found' });
      const available = transitionsByKey[key] || [
        { id: '11', name: 'In Progress', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
        { id: '31', name: 'Done', to: { name: 'Done', statusCategory: { key: 'done' } } },
      ];
      if (call.method === 'GET') return reply(200, { transitions: available });
      if (call.method === 'POST') {
        const chosen = available.find((t) => String(t.id) === String(call.body?.transition?.id));
        if (chosen?.to) found.fields.status = structuredClone(chosen.to);
        return reply(204, '');
      }
    }

    const issueMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)(?:\?.*)?$/);
    if (issueMatch && call.method === 'GET') {
      const found = issueMap.get(issueMatch[1]);
      if (!found) return reply(404, { error: 'not found' });
      return reply(200, structuredClone(found));
    }

    return reply(404, { error: `Unhandled ${call.method} ${call.path}` });
  };

  handler.issues = issueMap;
  handler.comments = commentMap;
  handler.approvals = approvalMap;
  return handler;
};

const useJira = (next, { keepStorage = false } = {}) => {
  if (!keepStorage) store.clear();
  calls.length = 0;
  responder = next;
  return calls;
};

const app = require('../../src/index');
const jira = require('../../src/lib/jira');

const resolve = (functionKey, payload = {}) =>
  app.handler({ call: { functionKey, payload }, context: {} }, {});

module.exports = {
  app,
  createFakeJira,
  jira,
  makeAdf,
  mentionAdf,
  reply,
  resolve,
  store,
  textAdf,
  useJira,
};
