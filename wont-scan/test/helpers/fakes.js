'use strict';

const core = require('../../src/lib/core');
const { memoryDb, ownWrites } = require('../../src/lib/db');
const { tickets } = require('../../src/lib/tickets');

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function fakeJira({ createStatus = 201, permitted = true, attachStatus = 200 } = {}) {
  const issues = new Map();
  const comments = [];
  const attached = [];
  const state = { createStatus, permitted, attachStatus };
  const requestJira = async (path, options = {}) => {
    const url = path.value ?? path;
    const method = options.method ?? 'GET';
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : options.body;
    await new Promise((r) => setImmediate(r));
    const key = /issue\/([A-Z]+-\d+)/.exec(url)?.[1];
    if (url.includes('mypermissions')) {
      const name = /permissions=([A-Z_]+)/.exec(url)[1];
      return reply(200, { permissions: { [name]: { havePermission: state.permitted } } });
    }
    if (url.includes('/createmeta/')) return reply(200, { issueTypes: [{ id: '1', name: 'Task' }] });
    if (url.endsWith('/search/jql')) {
      const label = /labels = "([^"]+)"/.exec(body.jql)[1];
      return reply(200, {
        issues: [...issues].filter(([, i]) => i.labels.includes(label)).map(([k]) => ({ key: k })),
      });
    }
    if (url.endsWith('/rest/api/3/issue') && method === 'POST') {
      if (state.createStatus !== 201) return reply(state.createStatus, {});
      const made = `DOCK-${issues.size + 1}`;
      issues.set(made, { ...body.fields, status: 'new' });
      return reply(201, { key: made });
    }
    if (!issues.has(key)) return reply(404, {});
    if (url.endsWith('/comment')) {
      if (state.commentStatus) return reply(state.commentStatus, {});
      comments.push({ key, text: body.body.content[0].content[0].text });
      return reply(201, {});
    }
    if (url.endsWith('/attachments')) {
      if (state.attachStatus !== 200) return reply(state.attachStatus, {});
      const file = body.get('file');
      attached.push({ key, type: file.type, size: file.size, headers: options.headers });
      return reply(200, []);
    }
    if (url.endsWith('/transitions')) {
      if (method === 'GET') {
        return reply(200, {
          transitions: ['new', 'indeterminate', 'done']
            .map((c) => ({ id: c, to: { statusCategory: { key: c } } })),
        });
      }
      issues.get(key).status = body.transition.id;
      return reply(204, {});
    }
    if (method === 'PUT') {
      if (state.refuseEdit) return reply(state.refuseEdit, {});
      const issue = issues.get(key);
      Object.assign(issue, body.fields);
      for (const { add } of body.update?.labels ?? []) if (!issue.labels.includes(add)) issue.labels.push(add);
    }
    return reply(200, {});
  };
  return { issues, comments, attached, state, api: { asUser: () => ({ requestJira }) } };
}

// One warehouse, with an env per person, like separate requests in Forge.
function warehouse({ jira = fakeJira(), clock = { now: Date.parse('2026-12-01T15:00:00Z') } } = {}) {
  const base = memoryDb();
  const env = (who = 'ana') => {
    const db = ownWrites(base);
    const now = () => clock.now;
    return {
      db, who, now, project: 'DOCK',
      jira: jira && tickets({ api: jira.api, db, project: 'DOCK', now }),
    };
  };
  const call = (name, payload = {}, who) => core.handlers[name](env(who), payload);
  const log = (shipper, problem = 'creased', more = {}, who) =>
    call('log', { shipper, problem, ...more }, who);
  const only = async () => (await call('load')).shippers;
  const days = (n) => { clock.now += n * 864e5; };
  return { base, env, call, log, only, days, jira, clock };
}

module.exports = { fakeJira, warehouse };
