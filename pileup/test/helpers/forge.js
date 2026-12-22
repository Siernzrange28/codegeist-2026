'use strict';

const api = require('@forge/api').default;
const { kvs } = require('@forge/kvs');
const { adfToPlainText } = require('../../src/lib/adf');

const store = new Map();

kvs.storageApi.get = async ({ key }) => structuredClone(store.get(key));
kvs.storageApi.set = async ({ key, value, options }) => {
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
    throw Object.assign(new Error('Key already exists'), { code: 'KEY_ALREADY_EXISTS' });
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
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

function fakeJira({
  projectKey = 'OPS',
  projectName = 'IT Support',
  issues: seedIssues = [],
  user = { accountId: 'acc-agent-1', displayName: 'Alex Rivera' },
  admin = true,
  nonServiceRequests = [],
  closeRefusals = [],
  onRequest = null,
} = {}) {
  const issues = new Map();
  const comments = new Map(); // key -> [{ id, body, author, created, public, isServiceRequest }]
  const nonSrSet = new Set(nonServiceRequests);
  const closeRefusalSet = new Set(closeRefusals);
  let nextCommentId = 100;

  for (const item of seedIssues) {
    issues.set(item.key, {
      id: String(item.id ?? 10000 + issues.size + 1),
      key: item.key,
      fields: {
        project: { key: item.projectKey || projectKey },
        summary: item.summary || '',
        description: item.description ?? null,
        reporter: item.reporter ?? { accountId: 'acc-u', displayName: 'Pat Jordan' },
        assignee: item.assignee ?? null,
        status: item.status ?? { name: 'Open', statusCategory: { key: 'new' } },
        created: item.created || new Date().toISOString(),
      },
      transitions: item.transitions ?? [
        { id: '11', name: 'In Progress', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
        {
          id: '21',
          name: 'Resolve',
          to: { name: 'Resolved', statusCategory: { key: 'done' } },
          fields: item.requireResolution
            ? { resolution: { required: true, allowedValues: [{ name: 'Done' }, { name: 'Fixed' }] } }
            : {},
        },
        { id: '31', name: 'Reopen', to: { name: 'Open', statusCategory: { key: 'new' } } },
      ],
    });
  }

  const handler = async (call) => {
    if (onRequest) {
      const override = await onRequest(call, handler);
      if (override) return override;
    }

    if (call.path === '/rest/api/3/myself' && call.method === 'GET') {
      return reply(200, {
        accountId: handler.user.accountId,
        displayName: handler.user.displayName,
        avatarUrls: { '48x48': 'https://example.test/avatar.png' },
      });
    }

    if (call.path.startsWith('/rest/api/3/mypermissions?')) {
      return reply(200, {
        permissions: { ADMINISTER_PROJECTS: { havePermission: handler.admin } },
      });
    }

    const projectMatch = call.path.match(/^\/rest\/api\/3\/project\/([^/?]+)$/);
    if (projectMatch && call.method === 'GET') {
      if (projectMatch[1] !== projectKey) {
        return reply(404, { errorMessages: ['INTERNAL_PROJECT_NOT_FOUND'] });
      }
      return reply(200, { key: projectKey, name: projectName });
    }

    if (call.path === '/rest/api/3/search/jql' && call.method === 'POST') {
      const jql = String(call.body?.jql || '');
      const projMatch = jql.match(/project\s*=\s*"([^"]+)"/);
      const wantProject = projMatch ? projMatch[1] : null;
      const excludeDone = /statusCategory\s*!=\s*Done/.test(jql);
      const recentOnly = /created\s*>=\s*-30d/.test(jql);
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;

      const matched = [];
      for (const issue of issues.values()) {
        if (wantProject && issue.fields.project?.key !== wantProject) continue;
        if (excludeDone && issue.fields.status?.statusCategory?.key === 'done') continue;
        if (recentOnly && Date.parse(issue.fields.created) < cutoff) continue;
        matched.push({ id: issue.id, key: issue.key, fields: structuredClone(issue.fields) });
      }
      matched.sort((a, b) => Date.parse(b.fields.created) - Date.parse(a.fields.created));

      const start = call.body?.nextPageToken ? Number(call.body.nextPageToken) : 0;
      const max = Number(call.body?.maxResults || 100);
      const slice = matched.slice(start, start + max);
      const nextIdx = start + slice.length;
      const isLast = nextIdx >= matched.length;
      return reply(200, {
        issues: slice,
        isLast,
        ...(isLast ? {} : { nextPageToken: String(nextIdx) }),
      });
    }

    const sdCommentMatch = call.path.match(/^\/rest\/servicedeskapi\/request\/([^/]+)\/comment$/);
    if (sdCommentMatch && call.method === 'POST') {
      const key = sdCommentMatch[1];
      const issue = issues.get(key);
      if (!issue) return reply(404, { errorMessage: 'Request does not exist' });
      if (nonSrSet.has(key)) {
        return reply(404, { errorMessage: 'This issue is not a service desk customer request' });
      }
      nextCommentId += 1;
      const comment = {
        id: String(nextCommentId),
        body: call.body?.body,
        public: Boolean(call.body?.public),
        author: { accountId: handler.user.accountId, displayName: handler.user.displayName },
        created: new Date().toISOString(),
        isServiceRequest: true,
      };
      const list = comments.get(key) || [];
      list.push(comment);
      comments.set(key, list);
      return reply(201, { id: comment.id });
    }

    const v3CommentDel = call.path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment\/([^/?]+)$/);
    if (v3CommentDel && call.method === 'DELETE') {
      const [, key, cid] = v3CommentDel;
      const list = comments.get(key) || [];
      const idx = list.findIndex((c) => c.id === cid);
      if (idx < 0) return reply(404, { errorMessages: ['Comment not found'] });
      list.splice(idx, 1);
      return reply(204, {});
    }

    const v3CommentMatch = call.path.match(/^\/rest\/api\/3\/issue\/([^/?]+)\/comment(?:\?(.*))?$/);
    if (v3CommentMatch) {
      const key = v3CommentMatch[1];
      const issue = issues.get(key);
      if (!issue) return reply(404, { errorMessages: ['Issue not found'] });
      if (call.method === 'GET') {
        const list = comments.get(key) || [];
        const qs = new URLSearchParams(v3CommentMatch[2] || '');
        const startAt = Number.parseInt(qs.get('startAt') || '0', 10) || 0;
        const maxResults = Number.parseInt(qs.get('maxResults') || '100', 10) || 100;
        return reply(200, {
          startAt,
          maxResults,
          total: list.length,
          comments: structuredClone(list.slice(startAt, startAt + maxResults)),
        });
      }
      if (call.method === 'POST') {
        nextCommentId += 1;
        const comment = {
          id: String(nextCommentId),
          body: call.body?.body,
          public: false,
          author: { accountId: handler.user.accountId, displayName: handler.user.displayName },
          created: new Date().toISOString(),
          isServiceRequest: false,
        };
        const list = comments.get(key) || [];
        list.push(comment);
        comments.set(key, list);
        return reply(201, { id: comment.id });
      }
    }

    const transMatch = call.path.match(/^\/rest\/api\/3\/issue\/([^/?]+)\/transitions(?:\?.*)?$/);
    if (transMatch) {
      const key = transMatch[1];
      const issue = issues.get(key);
      if (!issue) return reply(404, { errorMessages: ['Issue not found'] });
      if (call.method === 'GET') {
        return reply(200, { transitions: structuredClone(issue.transitions) });
      }
      if (call.method === 'POST') {
        if (closeRefusalSet.has(key)) {
          return reply(400, { errorMessages: ['INTERNAL_WORKFLOW_BLOCKED'] });
        }
        const chosen = issue.transitions.find((t) => String(t.id) === String(call.body?.transition?.id));
        if (!chosen) return reply(400, { errorMessages: ['Invalid transition'] });
        if (chosen.fields?.resolution?.required && !call.body?.fields?.resolution?.name) {
          return reply(400, { errors: { resolution: 'Resolution is required.' } });
        }
        issue.fields.status = structuredClone(chosen.to);
        return reply(204, {});
      }
    }

    const issueMatch = call.path.match(/^\/rest\/api\/3\/issue\/([^/?]+)(?:\?.*)?$/);
    if (issueMatch && call.method === 'GET') {
      const issue = issues.get(issueMatch[1]);
      if (!issue) return reply(404, { errorMessages: ['Issue does not exist'] });
      return reply(200, { id: issue.id, key: issue.key, fields: structuredClone(issue.fields) });
    }

    return reply(404, { errorMessages: [`Unhandled ${call.method} ${call.path}`] });
  };

  handler.issues = issues;
  handler.comments = comments;
  handler.user = user;
  handler.admin = admin;
  handler.commentTexts = (key) => (comments.get(key) || []).map((c) => adfToPlainText(c.body));
  return handler;
}

const useJira = (next, { keepStorage = false } = {}) => {
  if (!keepStorage) store.clear();
  calls.length = 0;
  responder = next ?? fakeJira();
  return calls;
};

const app = require('../../src/index');

const resolve = (functionKey, payload = {}, extension = { project: { key: 'OPS' } }) =>
  app.handler({ call: { functionKey, payload }, context: { extension } }, {});

module.exports = {
  app,
  fakeJira,
  reply,
  resolve,
  store,
  useJira,
};
