'use strict';

// Everything this app reads from or writes to Jira.
const api = require('@forge/api').default;
const { route } = require('@forge/api');
const { kvs } = require('@forge/kvs');
const { usual } = require('./usual');
const { NOT_FINISHED } = require('./tell');

class Plain extends Error {}

const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const SETTINGS = { show: 'first', fields: [] };
const JSON_HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function read(who, path, sorry = 'Jira did not answer. Try again in a minute.') {
  const response = await who.requestJira(path, { headers: { Accept: 'application/json' } });
  if (!response.ok) console.warn('Jira answered', response.status);
  if (response.status === 403 || response.status === 404) {
    throw new Plain("This request isn't shared with you.");
  }
  if (!response.ok) throw new Plain(sorry);
  return response.json();
}

async function search(who, body) {
  const response = await who.requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Plain('Jira did not answer the search. Try again in a minute.');
  return (await response.json()).issues ?? [];
}

async function count(who, jql) {
  const response = await who.requestJira(route`/rest/api/3/search/approximate-count`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ jql }),
  });
  if (!response.ok) return 0;
  return Number((await response.json()).count) || 0;
}

async function requestTypeField(who) {
  const fields = await read(who, route`/rest/api/3/field`).catch((error) => {
    if (error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError') {
      throw error;
    }
    return null;
  });
  if (!Array.isArray(fields)) return null;
  const hit =
    fields.find((f) => f?.schema?.custom === 'com.atlassian.servicedesk:vp-origin') ??
    fields.find((f) => /^request type$/i.test(f?.name ?? ''));
  return hit?.id ?? null;
}

const person = (user) =>
  user && {
    id: user.accountId,
    name: user.displayName,
    avatar: user.avatarUrls?.['48x48'] ?? user._links?.avatarUrls?.['48x48'] ?? null,
  };

const CATEGORY = { new: 'new', indeterminate: 'indeterminate', done: 'done' };

function textOf(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'mention') return node.attrs?.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const inner = (node.content ?? []).map(textOf).join('');
  return /paragraph|heading|listItem/.test(node.type) ? `${inner}\n` : inner;
}

// The portal hands over the request key. Still ask Jira whether this person may see it.
async function mayLook(key, accountId, accountType) {
  if (!KEY.test(String(key ?? ''))) throw new Plain('Open a request to see where it is.');
  if (accountType !== 'unlicensed') {
    return read(api.asUser(), route`/rest/servicedeskapi/request/${key}`);
  }
  if (!accountId) throw new Plain("This request isn't shared with you.");
  const [request, shared] = await Promise.all([
    read(api.asApp(), route`/rest/servicedeskapi/request/${key}`),
    read(api.asApp(), route`/rest/servicedeskapi/request/${key}/participant?limit=100`),
  ]);
  const people = [request.reporter, ...(shared.values ?? [])]
    .map((p) => p?.accountId)
    .filter(Boolean);
  if (!people.includes(accountId)) throw new Plain("This request isn't shared with you.");
  return request;
}

const mapApprovals = (values) =>
  (values ?? []).map((a) => ({
    finalDecision: a.finalDecision,
    created: a.createdDate?.iso8601 ?? null,
    approvers: (a.approvers ?? []).map((x) => ({
      ...person(x.approver),
      decision: x.approverDecision,
    })),
  }));

// The newest comment the customer can see, in the shape tell() reads.
function lastPublic(comments) {
  const last = (comments?.comments ?? []).find((c) => c.jsdPublic === true && !c.visibility);
  return last
    ? {
        author: person(last.author),
        robot: last.author?.accountType === 'app',
        created: last.created,
        text: textOf(last.body),
      }
    : null;
}

async function facts(key, request, extraFields = []) {
  const ask = [
    'status',
    'resolution',
    'assignee',
    'reporter',
    'created',
    'resolutiondate',
    'project',
    'summary',
  ];
  const fields = [...ask, ...extraFields].join(',');
  const [issue, approvals, comments] = await Promise.all([
    read(api.asApp(), route`/rest/api/3/issue/${key}?fields=${fields}&expand=names`),
    read(api.asApp(), route`/rest/servicedeskapi/request/${key}/approval`).catch(() => ({})),
    read(
      api.asApp(),
      route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=50`,
    ).catch(() => ({})),
  ]);
  const f = issue.fields;
  return {
    key,
    title: f.summary,
    project: { id: f.project.id, key: f.project.key },
    type: { id: String(request.requestTypeId), name: request.requestType?.name ?? null },
    status: {
      name: f.status.name,
      category: CATEGORY[f.status.statusCategory?.key] ?? 'indeterminate',
    },
    resolution: f.resolution?.name ?? null,
    statusSince: request.currentStatus?.statusDate?.iso8601 ?? null,
    created: f.created,
    resolved: f.resolutiondate,
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    approvals: mapApprovals(approvals.values),
    lastComment: lastPublic(comments),
    extras: extraFields
      .map((id) => ({ id, name: issue.names?.[id] ?? id, value: plainValue(f[id]) }))
      .filter((x) => x.value),
  };
}

// Field values come in a dozen shapes. Show the words, or nothing.
function plainValue(value) {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.map(plainValue).filter(Boolean).join(', ') || null;
  if (typeof value !== 'object') return String(value).slice(0, 120);
  if (value.completedCycles || value.ongoingCycle) return null;
  if (value.type === 'doc') return textOf(value).trim().slice(0, 120) || null;
  const words = value.displayName ?? value.name ?? value.value ?? null;
  if (words === null) return null;
  return value.child?.value ? `${words}, ${value.child.value}` : String(words).slice(0, 120);
}

const quoted = (text) => `"${String(text).replace(/[\\"]/g, '\\$&')}"`;

async function usualFor(project, type) {
  if (!type?.name) return usual([]);
  const cacheKey = `usual:${project.id}:${type.id}`;
  const kept = await kvs.get(cacheKey).catch(() => null);
  // A desk with too little history is looked at again after a minute, so the dots show up on time.
  if (kept) {
    const past = usual(kept.took);
    if (Date.now() - kept.at < (past.enough ? 6 * 36e5 : 6e4)) return past;
  }
  const issues = await search(api.asApp(), {
    jql:
      `project = ${quoted(project.key)} AND statusCategory = Done ` +
      `AND "Request Type" = ${quoted(type.name)} ORDER BY resolutiondate DESC`,
    fields: ['created', 'resolutiondate', 'status', 'resolution'],
    maxResults: 100,
  });
  const took = issues
    .filter((i) => i.fields.resolutiondate)
    .filter((i) => !NOT_FINISHED.test(`${i.fields.status?.name} ${i.fields.resolution?.name}`))
    .map((i) => new Date(i.fields.resolutiondate) - new Date(i.fields.created));
  await kvs
    .set(cacheKey, { at: Date.now(), took }, { ttl: { value: 1, unit: 'DAYS' } })
    .catch(() => {});
  return usual(took);
}

async function settings(projectId) {
  const saved = await kvs.get(`desk:${projectId}`);
  return { ...SETTINGS, ...(saved ?? {}) };
}

module.exports = {
  CATEGORY,
  KEY,
  Plain,
  SETTINGS,
  count,
  facts,
  lastPublic,
  mapApprovals,
  mayLook,
  person,
  plainValue,
  quoted,
  read,
  requestTypeField,
  search,
  settings,
  textOf,
  usualFor,
};
