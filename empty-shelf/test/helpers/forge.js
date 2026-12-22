'use strict';

// Loads the Forge app with @forge/api's asUser and Forge KVS storageApi replaced by deterministic fakes.
// No network calls. api.asApp() always throws to enforce least-privilege user permissions.
// Runs the real @forge/kvs EntityImpl, TransactionBuilderImpl, Filter, and FilterConditions code
// against an in-memory transactional store validated against manifest.yml's app.storage.entities schema.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { parse } = require('yaml');
const api = require('@forge/api').default;
const { kvs } = require('@forge/kvs');

const manifest = parse(readFileSync(join(__dirname, '../../manifest.yml'), 'utf8'));
const entitySchemas = new Map(
  (manifest?.app?.storage?.entities ?? []).map((entry) => [entry.name, entry.attributes || {}]),
);

const store = new Map();
const entityStores = new Map();

const getEntityMap = (entityName) => {
  if (!entitySchemas.has(entityName)) {
    throw new Error(`Undeclared custom entity: ${entityName}`);
  }
  if (!entityStores.has(entityName)) {
    entityStores.set(entityName, new Map());
  }
  return entityStores.get(entityName);
};

const validateEntityValue = (entityName, value) => {
  const schema = entitySchemas.get(entityName);
  if (!schema) throw new Error(`Undeclared custom entity: ${entityName}`);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Entity ${entityName} value must be an object`);
  }
  for (const [attr, val] of Object.entries(value)) {
    const def = schema[attr];
    if (!def) {
      throw new Error(`Entity ${entityName} has undeclared attribute "${attr}"`);
    }
    if (val === undefined) continue;
    if (def.type === 'integer' && !Number.isInteger(val)) {
      throw new Error(`Entity ${entityName}.${attr} must be an integer, got ${typeof val}`);
    }
    if (def.type === 'string' && (typeof val !== 'string' || val.length === 0)) {
      throw new Error(`Entity ${entityName}.${attr} must be a non-empty string, got ${JSON.stringify(val)}`);
    }
    if (def.type === 'boolean' && typeof val !== 'boolean') {
      throw new Error(`Entity ${entityName}.${attr} must be a boolean, got ${typeof val}`);
    }
    if (def.type === 'float' && typeof val !== 'number') {
      throw new Error(`Entity ${entityName}.${attr} must be a number, got ${typeof val}`);
    }
  }
};

const evalCondition = (record, clause) => {
  const exists = record !== undefined;
  const val = exists ? record[clause.property] : undefined;
  switch (clause.condition) {
    case 'EXISTS':
      return exists && val !== undefined;
    case 'NOT_EXISTS':
      return !exists || val === undefined;
    case 'EQUAL_TO':
      if (clause.values[0] === '') {
        throw new Error('Custom entity EQUAL_TO condition must not use an empty string');
      }
      return exists && val === clause.values[0];
    case 'NOT_EQUAL_TO':
      return !exists || val !== clause.values[0];
    case 'GREATER_THAN':
      return exists && val > clause.values[0];
    case 'GREATER_THAN_EQUAL_TO':
      return exists && val >= clause.values[0];
    case 'LESS_THAN':
      return exists && val < clause.values[0];
    case 'LESS_THAN_EQUAL_TO':
      return exists && val <= clause.values[0];
    case 'CONTAINS':
      return exists && typeof val === 'string' && val.includes(clause.values[0]);
    case 'NOT_CONTAINS':
      return !exists || (typeof val === 'string' && !val.includes(clause.values[0]));
    case 'BEGINS_WITH':
      return exists && typeof val === 'string' && val.startsWith(clause.values[0]);
    case 'BETWEEN':
      return exists && val >= clause.values[0] && val <= clause.values[1];
    default:
      throw new Error(`Unsupported KVS condition: ${clause.condition}`);
  }
};

const evalConditions = (record, conditions) => {
  if (!conditions) return true;
  if (Array.isArray(conditions.and)) {
    return conditions.and.every((clause) => evalCondition(record, clause));
  }
  if (Array.isArray(conditions.or)) {
    return conditions.or.some((clause) => evalCondition(record, clause));
  }
  throw new Error('Invalid KVS transaction conditions');
};

const makeConflictError = (code, message) => {
  const err = new Error(message);
  err.code = code;
  return err;
};

kvs.storageApi.get = async ({ key }) => structuredClone(store.get(key));
kvs.storageApi.set = async ({ key, value, options }) => {
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
    throw makeConflictError('KEY_ALREADY_EXISTS', 'conflict');
  }
  const prev = store.get(key);
  store.set(key, structuredClone(value));
  if (options?.keyPolicy === 'OVERRIDE' && options?.returnValue) {
    return {
      key,
      value: structuredClone(options.returnValue === 'PREVIOUS' ? prev : value),
    };
  }
  return undefined;
};
kvs.storageApi.delete = async ({ key }) => {
  store.delete(key);
};
kvs.storageApi.getEntity = async ({ entityName, key }) => {
  const map = getEntityMap(entityName);
  return structuredClone(map.get(key));
};
kvs.storageApi.setEntity = async ({ entityName, key, value, options }) => {
  const map = getEntityMap(entityName);
  validateEntityValue(entityName, value);
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && map.has(key)) {
    throw makeConflictError('KEY_ALREADY_EXISTS', 'entity conflict');
  }
  const prev = map.get(key);
  map.set(key, structuredClone(value));
  if (options?.keyPolicy === 'OVERRIDE' && options?.returnValue) {
    return {
      key,
      value: structuredClone(options.returnValue === 'PREVIOUS' ? prev : value),
    };
  }
  return undefined;
};
kvs.storageApi.deleteEntity = async ({ entityName, key }) => {
  const map = getEntityMap(entityName);
  map.delete(key);
};
kvs.storageApi.transact = async (request) => {
  const sets = Array.isArray(request?.set) ? request.set : [];
  const deletes = Array.isArray(request?.delete) ? request.delete : [];
  const checks = Array.isArray(request?.check) ? request.check : [];

  // Phase 1: Validate all schemas and conditions atomically before mutating anything.
  for (const item of checks) {
    const map = getEntityMap(item.entityName);
    if (!evalConditions(map.get(item.key), item.conditions)) {
      throw makeConflictError('TRANSACTION_CONFLICT', 'Transaction check failed');
    }
  }
  for (const item of sets) {
    if (item.entityName) {
      const map = getEntityMap(item.entityName);
      validateEntityValue(item.entityName, item.value);
      if (item.conditions && !evalConditions(map.get(item.key), item.conditions)) {
        throw makeConflictError('TRANSACTION_CONFLICT', 'Transaction set condition failed');
      }
    }
  }
  for (const item of deletes) {
    if (item.entityName) {
      const map = getEntityMap(item.entityName);
      if (item.conditions && !evalConditions(map.get(item.key), item.conditions)) {
        throw makeConflictError('TRANSACTION_CONFLICT', 'Transaction delete condition failed');
      }
    }
  }

  // Phase 2: Commit all mutations in one synchronous step.
  for (const item of sets) {
    if (item.entityName) {
      getEntityMap(item.entityName).set(item.key, structuredClone(item.value));
    } else {
      store.set(item.key, structuredClone(item.value));
    }
  }
  for (const item of deletes) {
    if (item.entityName) {
      getEntityMap(item.entityName).delete(item.key);
    } else {
      store.delete(item.key);
    }
  }
};

const calls = [];
let responder = null;

api.asUser = () => ({
  requestJira: async (path, options = {}) => {
    const call = {
      path: path.value,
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

const FIELDS = ['project', 'issuetype', 'summary', 'description', 'labels', 'reporter'];
const SCREEN = FIELDS.map((fieldId) => ({
  fieldId,
  name: fieldId,
  required: fieldId !== 'labels',
  hasDefaultValue: fieldId === 'reporter',
}));

// Realistic Jira REST v3 emulator enforcing project, multi-label, and statusCategory JQL clauses,
// numeric Jira issue IDs, and lookup by either issue ID or issue key.
const fakeJira = ({
  projectKey = 'OPS',
  projectId = '10001',
  projectStatus = 200,
  existing = [], // [{ id?, key, projectKey?, projectId?, labels, statusName, statusCategory, hiddenStatus?, created? }]
  searchLag = false,
  searchStatus = 200,
  createStatus = 201,
  createBody = null,
  issueStatus = 200,
  commentStatus = 201,
  commentGetStatus = 200,
  transitions = [{ id: '31', name: 'Done', to: { name: 'Done', statusCategory: { key: 'done' } } }],
  transitionStatus = 204,
  types,
  fields = SCREEN,
  screens = {},
  admin = true,
  permissionStatus = 200,
} = {}) => {
  let nextSeq = 0;
  let nextId = 50000;
  const issues = new Map(); // key -> issue
  const comments = new Map(); // key -> comment[]

  const findIssue = (idOrKey) => {
    if (issues.has(idOrKey)) return issues.get(idOrKey);
    for (const issue of issues.values()) {
      if (issue.id === String(idOrKey)) return issue;
    }
    return null;
  };

  for (const item of existing) {
    nextId += 1;
    const id = String(item.id ?? nextId);
    const pKey = item.projectKey || projectKey;
    const pId = String(item.projectId || (pKey === projectKey ? projectId : '99999'));
    issues.set(item.key, {
      id,
      key: item.key,
      hiddenStatus: item.hiddenStatus ?? null,
      fields: {
        project: { id: pId, key: pKey },
        summary: item.summary || `Existing ${item.key}`,
        labels: Array.isArray(item.labels) ? [...item.labels] : [],
        status: {
          name: item.statusName || 'To Do',
          statusCategory: { key: item.statusCategory || 'new' },
        },
        created: item.created || '2026-12-21T10:00:00.000Z',
      },
      indexed: item.indexed !== false,
    });
  }

  const handler = (call) => {
    if (call.path.startsWith('/rest/api/3/mypermissions?')) {
      const query = new URLSearchParams(call.path.split('?')[1]);
      if (query.get('projectKey') !== projectKey || query.get('permissions') !== 'ADMINISTER_PROJECTS,ADMINISTER') {
        return reply(400, { errorMessages: ['bad permission query'] });
      }
      return reply(permissionStatus, { permissions: {
        ADMINISTER_PROJECTS: { havePermission: handler.admin === true },
        ADMINISTER: { havePermission: handler.admin === 'jira' },
      } });
    }
    const projectMatch = call.path.match(/^\/rest\/api\/3\/project\/([^/?]+)$/);
    if (projectMatch) {
      if (projectStatus !== 200) {
        return reply(projectStatus, { errorMessages: [`INTERNAL_PROJECT_BODY_${projectStatus}`] });
      }
      const reqKey = projectMatch[1];
      if (reqKey !== projectKey) {
        return reply(404, { errorMessages: [`Project ${reqKey} not found`] });
      }
      return reply(200, { id: projectId, key: projectKey });
    }
    const screenMatch = call.path.match(/\/createmeta\/[^/]+\/issuetypes\/(\w+)/);
    if (screenMatch) {
      const shown = screens[screenMatch[1]] ?? fields;
      return reply(200, { fields: shown, total: shown.length });
    }
    if (call.path.includes('/createmeta/')) {
      return reply(200, {
        issueTypes: types ?? [
          { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
          { id: '10002', name: 'Bug', subtask: false, hierarchyLevel: 0 },
        ],
      });
    }
    if (call.path === '/rest/api/3/search/jql' && call.method === 'POST') {
      if (searchStatus !== 200) {
        return reply(searchStatus, { errorMessages: [`INTERNAL_SEARCH_BODY_${searchStatus}`] });
      }
      const jql = String(call.body?.jql || '');
      const projMatch = jql.match(/\bproject\s*=\s*"([^"]+)"/);
      const wantProject = projMatch ? projMatch[1] : null;
      const wantLabels = [...jql.matchAll(/\blabels\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
      const excludeDone = /\bstatusCategory\s*!=\s*Done\b/.test(jql);
      const matched = [];
      for (const issue of issues.values()) {
        if (!issue.indexed) continue;
        if (issue.hiddenStatus) continue;
        if (wantProject && issue.fields.project?.key !== wantProject) continue;
        const issueLabels = issue.fields.labels || [];
        if (wantLabels.some((lbl) => !issueLabels.includes(lbl))) continue;
        if (excludeDone && issue.fields.status?.statusCategory?.key === 'done') continue;
        matched.push({ id: issue.id, key: issue.key, fields: structuredClone(issue.fields) });
      }
      matched.sort((a, b) => String(a.fields.created || '').localeCompare(String(b.fields.created || '')));
      const limit = Number.isInteger(call.body?.maxResults) ? call.body.maxResults : 50;
      return reply(200, { issues: matched.slice(0, limit) });
    }
    if (call.path === '/rest/api/3/issue' && call.method === 'POST') {
      if (createStatus !== 201) {
        return reply(createStatus, createBody ?? { errors: { labels: 'INTERNAL_CREATE_DETAIL_SECRET' } });
      }
      nextSeq += 1;
      nextId += 1;
      const id = String(nextId);
      const reqProj = call.body?.fields?.project?.key || projectKey;
      const key = `${reqProj}-${nextSeq}`;
      issues.set(key, {
        id,
        key,
        hiddenStatus: null,
        fields: {
          project: { id: reqProj === projectKey ? projectId : '99999', key: reqProj },
          summary: call.body?.fields?.summary || '',
          description: call.body?.fields?.description || null,
          labels: Array.isArray(call.body?.fields?.labels) ? [...call.body.fields.labels] : [],
          status: { name: 'To Do', statusCategory: { key: 'new' } },
          created: new Date().toISOString(),
        },
        indexed: !searchLag,
      });
      return reply(201, { id, key });
    }
    const commentMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)\/comment(?:\?(.*))?$/);
    if (commentMatch && call.method === 'GET') {
      const found = findIssue(commentMatch[1]);
      if (commentGetStatus >= 400) {
        return reply(commentGetStatus, { errorMessages: ['INTERNAL_COMMENT_GET_SECRET_BODY'] });
      }
      if (!found) return reply(404, { errorMessages: ['not found'] });
      if (found.hiddenStatus) return reply(found.hiddenStatus, { errorMessages: ['forbidden'] });
      const list = (comments.get(found.key) || []).map((body, idx) => ({ id: String(idx + 1), body }));
      const qs = new URLSearchParams(commentMatch[2] || '');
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
      const found = findIssue(commentMatch[1]);
      if (commentStatus >= 400) {
        return reply(commentStatus, { errorMessages: ['INTERNAL_COMMENT_SECRET_BODY'] });
      }
      if (!found) return reply(404, { errorMessages: ['not found'] });
      if (found.hiddenStatus) return reply(found.hiddenStatus, { errorMessages: ['forbidden'] });
      const list = comments.get(found.key) || [];
      list.push(call.body?.body);
      comments.set(found.key, list);
      return reply(commentStatus, { id: String(list.length) });
    }
    const transMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)\/transitions$/);
    if (transMatch) {
      const found = findIssue(transMatch[1]);
      if (!found) return reply(404, { errorMessages: ['not found'] });
      if (found.hiddenStatus) return reply(found.hiddenStatus, { errorMessages: ['forbidden'] });
      if (call.method === 'GET') {
        return reply(200, { transitions });
      }
      if (call.method === 'POST') {
        if (transitionStatus >= 400) {
          return reply(transitionStatus, { errorMessages: ['INTERNAL_TRANSITION_SECRET_BODY'] });
        }
        const chosen = transitions.find((t) => String(t.id) === String(call.body?.transition?.id));
        if (chosen?.to) {
          found.fields.status = structuredClone(chosen.to);
        }
        return reply(transitionStatus, {});
      }
    }
    const issueMatch = call.path.match(/^\/rest\/api\/3\/issue\/([\w-]+)(?:\?fields=.*)?$/);
    if (issueMatch && call.method === 'GET') {
      const idOrKey = issueMatch[1];
      if (issueStatus !== 200) {
        return reply(issueStatus, { errorMessages: [`INTERNAL_LOOKUP_SECRET_${idOrKey}`] });
      }
      const found = findIssue(idOrKey);
      if (!found) return reply(404, { errorMessages: ['Issue does not exist'] });
      if (found.hiddenStatus) {
        return reply(found.hiddenStatus, { errorMessages: [`Hidden ${found.key}`] });
      }
      return reply(200, { id: found.id, key: found.key, fields: structuredClone(found.fields) });
    }
    return reply(404, { errorMessages: [`unhandled ${call.method} ${call.path}`] });
  };

  handler.admin = admin;
  handler.issues = issues;
  handler.comments = comments;
  handler.findIssue = findIssue;
  return handler;
};

const useJira = (next, { keepStorage = false } = {}) => {
  if (!keepStorage) {
    store.clear();
    entityStores.clear();
  }
  calls.length = 0;
  responder = next ?? fakeJira();
  return calls;
};

const app = require('../../src/index');

const resolve = (functionKey, payload = {}, extension = { project: { key: 'OPS' } }) =>
  app.handler({ call: { functionKey, payload }, context: { extension } }, {});

module.exports = {
  SCREEN,
  app,
  entityStores,
  fakeJira,
  getEntityMap,
  reply,
  resolve,
  store,
  useJira,
};
