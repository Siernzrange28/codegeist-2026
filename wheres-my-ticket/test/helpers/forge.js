'use strict';

// Fake @forge/api (asUser + asApp) and @forge/kvs for offline node --test runs. No network.
const api = require('@forge/api').default;
const { kvs } = require('@forge/kvs');

const store = new Map();

const conflict = () => {
  const err = new Error('KEY_ALREADY_EXISTS');
  err.code = 'KEY_ALREADY_EXISTS';
  return err;
};

kvs.storageApi.get = async ({ key }) => structuredClone(store.get(key));
kvs.storageApi.set = async ({ key, value, options }) => {
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw conflict();
  store.set(key, structuredClone(value));
};
kvs.storageApi.delete = async ({ key }) => {
  store.delete(key);
};

const calls = [];
let responder = null;

const makeClient = (as) => () => ({
  requestJira: async (path, options = {}) => {
    const rawPath = typeof path === 'string' ? path : path.value;
    const call = {
      as,
      path: rawPath,
      method: options.method ?? 'GET',
      body: options.body ? JSON.parse(options.body) : null,
    };
    calls.push(call);
    return responder(call);
  },
});

api.asUser = makeClient('user');
api.asApp = makeClient('app');

const reply = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const unescapeJql = (text) => text.replace(/\\(["\\])/g, '$1');

function fakeJira({
  projectId = '10001',
  projectKey = 'ITS',
  serviceDeskId = '1',
  requestTypes = [{ id: '10', name: 'Laptop Help' }],
  issues: seedIssues = [],
  admin = true,
  deniedKeys = [],
  commentStatus = 201,
  onRequest = null,
} = {}) {
  const issues = new Map();
  const postedComments = new Map();
  const denied = new Set(deniedKeys);
  const types = new Map(requestTypes.map((t) => [String(t.id), { id: String(t.id), name: t.name }]));

  for (const item of seedIssues) {
    const pKey = item.projectKey ?? projectKey;
    const pId = item.projectId ?? projectId;
    issues.set(item.key, {
      key: item.key,
      serviceDeskId: String(item.serviceDeskId ?? serviceDeskId),
      requestTypeId: String(item.requestTypeId ?? requestTypes[0].id),
      requestTypeName: item.requestTypeName ?? types.get(String(item.requestTypeId ?? requestTypes[0].id))?.name ?? null,
      statusSince: item.statusSince ?? item.created ?? '2026-12-20T10:00:00.000Z',
      participants: item.participants ?? [],
      approvals: item.approvals ?? [],
      comments: item.comments ?? [],
      names: item.names ?? {},
      fields: {
        summary: item.summary ?? `Request ${item.key}`,
        project: { id: pId, key: pKey },
        status: item.status ?? { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        resolution: item.resolution ?? null,
        assignee: item.assignee ?? null,
        reporter: item.reporter ?? { accountId: 'acc-cust-1', displayName: 'Customer One' },
        created: item.created ?? '2026-12-20T10:00:00.000Z',
        resolutiondate: item.resolutiondate ?? null,
        statuscategorychangedate: item.statusSince ?? item.created ?? '2026-12-20T10:00:00.000Z',
        customfield_10010: {
          requestType: {
            id: String(item.requestTypeId ?? requestTypes[0].id),
            name:
              item.requestTypeName ??
              types.get(String(item.requestTypeId ?? requestTypes[0].id))?.name ??
              null,
          },
          currentStatus: {
            status: (item.status ?? { name: 'In Progress' }).name,
            statusDate: { iso8601: item.statusSince ?? item.created ?? '2026-12-20T10:00:00.000Z' },
          },
        },
        ...(item.extraFields ?? {}),
      },
    });
  }

  const handler = async (call) => {
    if (onRequest) {
      const override = await onRequest(call, handler);
      if (override) return override;
    }

    if (call.path.startsWith('/rest/api/3/mypermissions?')) {
      return reply(200, {
        permissions: {
          ADMINISTER_PROJECTS: { havePermission: handler.admin === true },
          ADMINISTER: { havePermission: handler.admin === 'jira' },
        },
      });
    }

    if (call.path === '/rest/api/3/field' && call.method === 'GET') {
      return reply(200, [
        {
          id: 'customfield_10010',
          name: 'Request Type',
          schema: { custom: 'com.atlassian.servicedesk:vp-origin' },
        },
      ]);
    }

    const matchJql = (jql) => {
      const projMatch = jql.match(/project\s*=\s*"((?:\\.|[^"\\])*)"/);
      const typeMatch = jql.match(/"Request Type"\s*=\s*"((?:\\.|[^"\\])*)"/);
      const wantProject = projMatch ? unescapeJql(projMatch[1]) : null;
      const wantType = typeMatch ? unescapeJql(typeMatch[1]) : null;
      const onlyDone = /statusCategory\s*=\s*Done/.test(jql);
      const excludeDone = /statusCategory\s*!=\s*Done/.test(jql);
      const recent30 = /created\s*>=\s*-30d/.test(jql);
      const older30 = /created\s*<\s*-30d/.test(jql);
      const cutoff = Date.now() - 30 * 24 * 36e5;

      const matched = [];
      for (const issue of issues.values()) {
        if (wantProject && issue.fields.project?.key !== wantProject) continue;
        if (wantType && issue.requestTypeName !== wantType) continue;
        const isDone = issue.fields.status?.statusCategory?.key === 'done';
        if (onlyDone && !isDone) continue;
        if (excludeDone && isDone) continue;
        const createdMs = Date.parse(issue.fields.created || 0);
        if (recent30 && createdMs < cutoff) continue;
        if (older30 && createdMs >= cutoff) continue;
        matched.push({
          key: issue.key,
          fields: structuredClone(issue.fields),
        });
      }
      return matched;
    };

    if (call.path === '/rest/api/3/search/approximate-count' && call.method === 'POST') {
      const matched = matchJql(String(call.body?.jql ?? ''));
      return reply(200, { count: matched.length });
    }

    if (call.path === '/rest/api/3/search/jql' && call.method === 'POST') {
      const jql = String(call.body?.jql ?? '');
      const matched = matchJql(jql);
      if (/ORDER BY resolutiondate DESC/.test(jql)) {
        matched.sort((a, b) => Date.parse(b.fields.resolutiondate || 0) - Date.parse(a.fields.resolutiondate || 0));
      } else if (/ORDER BY created ASC/.test(jql)) {
        matched.sort((a, b) => Date.parse(a.fields.created || 0) - Date.parse(b.fields.created || 0));
      } else if (/ORDER BY created DESC/.test(jql)) {
        matched.sort((a, b) => Date.parse(b.fields.created || 0) - Date.parse(a.fields.created || 0));
      }
      const max = Number(call.body?.maxResults || 50);
      return reply(200, { issues: matched.slice(0, max) });
    }

    // Service desk metadata & request types
    const rtOne = call.path.match(/^\/rest\/servicedeskapi\/servicedesk\/([^/]+)\/requesttype\/([^/?]+)$/);
    if (rtOne && call.method === 'GET') {
      const found = types.get(rtOne[2]);
      if (!found) return reply(404, { errorMessage: 'Request type not found' });
      return reply(200, structuredClone(found));
    }
    const rtList = call.path.match(/^\/rest\/servicedeskapi\/servicedesk\/([^/]+)\/requesttype(?:\?.*)?$/);
    if (rtList && call.method === 'GET') {
      return reply(200, { values: [...types.values()] });
    }
    const sdMatch = call.path.match(/^\/rest\/servicedeskapi\/servicedesk\/([^/?]+)$/);
    if (sdMatch && call.method === 'GET') {
      if (sdMatch[1] !== projectKey && sdMatch[1] !== String(serviceDeskId)) {
        return reply(404, { errorMessage: 'Service desk not found' });
      }
      return reply(200, { id: String(serviceDeskId), projectId, projectKey });
    }

    // Service desk request endpoints
    const reqComment = call.path.match(/^\/rest\/servicedeskapi\/request\/([^/]+)\/comment$/);
    if (reqComment && call.method === 'POST') {
      const key = reqComment[1];
      if (!issues.has(key)) return reply(404, { errorMessage: 'Not found' });
      if (handler.commentStatus >= 400) {
        return reply(handler.commentStatus, { errorMessage: 'Comment failed' });
      }
      const list = postedComments.get(key) ?? [];
      list.push(structuredClone(call.body));
      postedComments.set(key, list);
      return reply(handler.commentStatus, { id: String(list.length) });
    }

    const reqPart = call.path.match(/^\/rest\/servicedeskapi\/request\/([^/]+)\/participant(?:\?.*)?$/);
    if (reqPart && call.method === 'GET') {
      const issue = issues.get(reqPart[1]);
      if (!issue) return reply(404, { errorMessage: 'Not found' });
      return reply(200, { values: structuredClone(issue.participants) });
    }

    const reqApproval = call.path.match(/^\/rest\/servicedeskapi\/request\/([^/]+)\/approval(?:\?.*)?$/);
    if (reqApproval && call.method === 'GET') {
      const issue = issues.get(reqApproval[1]);
      if (!issue) return reply(404, { errorMessage: 'Not found' });
      return reply(200, { values: structuredClone(issue.approvals) });
    }

    const reqOne = call.path.match(/^\/rest\/servicedeskapi\/request\/([^/?]+)$/);
    if (reqOne && call.method === 'GET') {
      const key = reqOne[1];
      if (call.as === 'user' && denied.has(key)) {
        return reply(403, { errorMessage: 'Forbidden' });
      }
      const issue = issues.get(key);
      if (!issue) return reply(404, { errorMessage: 'Not found' });
      return reply(200, {
        issueKey: issue.key,
        serviceDeskId: issue.serviceDeskId,
        requestTypeId: issue.requestTypeId,
        requestType: { name: issue.requestTypeName },
        reporter: structuredClone(issue.fields.reporter),
        currentStatus: {
          status: issue.fields.status.name,
          statusDate: { iso8601: issue.statusSince },
        },
      });
    }

    // Jira v3 issue comments & issue GET
    const v3Comments = call.path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment(?:\?(.*))?$/);
    if (v3Comments && call.method === 'GET') {
      const issue = issues.get(v3Comments[1]);
      if (!issue) return reply(404, { errorMessages: ['Not found'] });
      const qs = new URLSearchParams(v3Comments[2] || '');
      const max = Number(qs.get('maxResults') || 10);
      const sorted = [...issue.comments].sort(
        (a, b) => Date.parse(b.created || 0) - Date.parse(a.created || 0),
      );
      return reply(200, { comments: structuredClone(sorted.slice(0, max)) });
    }

    const v3Issue = call.path.match(/^\/rest\/api\/3\/issue\/([^/?]+)(?:\?.*)?$/);
    if (v3Issue && call.method === 'GET') {
      const issue = issues.get(v3Issue[1]);
      if (!issue) return reply(404, { errorMessages: ['Not found'] });
      return reply(200, {
        key: issue.key,
        fields: structuredClone(issue.fields),
        names: structuredClone(issue.names),
      });
    }

    return reply(404, { errorMessages: [`Unhandled ${call.method} ${call.path}`] });
  };

  handler.admin = admin;
  handler.commentStatus = commentStatus;
  handler.issues = issues;
  handler.postedComments = postedComments;
  return handler;
}

const useJira = (next, { keepStorage = false } = {}) => {
  if (!keepStorage) store.clear();
  calls.length = 0;
  responder = next ?? fakeJira();
  return calls;
};

const app = require('../../src/index');

const resolve = (functionKey, payload = {}, context = {}) => {
  const merged = {
    accountId: 'acc-cust-1',
    accountType: 'customer',
    extension: { project: { id: '10001', key: 'ITS' } },
    ...context,
  };
  return app.handler(
    { call: { functionKey, payload }, context: merged },
    { principal: { accountId: merged.accountId } },
  );
};

module.exports = {
  app,
  fakeJira,
  reply,
  resolve,
  store,
  useJira,
};
