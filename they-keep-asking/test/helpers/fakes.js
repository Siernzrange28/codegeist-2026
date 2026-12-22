'use strict';

const core = require('../../src/lib/core');
const { memoryDb, ownWrites } = require('../../src/lib/db');
const { tickets } = require('../../src/lib/tickets');

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function fakeJira({ createStatus = 201, mayMove = true } = {}) {
  const issues = new Map();
  const comments = [];
  const watched = [];
  const requestJira = async (path, options = {}) => {
    const url = path.value ?? path;
    const method = options.method ?? 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    await new Promise((r) => setImmediate(r));
    const key = /issue\/([A-Z]+-\d+)/.exec(url)?.[1];
    if (url.includes('mypermissions')) {
      const name = /permissions=([A-Z_]+)/.exec(url)[1];
      return reply(200, { permissions: { [name]: { havePermission: mayMove } } });
    }
    if (url.includes('/createmeta/')) return reply(200, { issueTypes: [{ id: '1', name: 'Task' }] });
    if (url.endsWith('/search/jql')) {
      const label = /labels = "([^"]+)"/.exec(body.jql)[1];
      const done = body.jql.includes('statusCategory = Done');
      return reply(200, {
        issues: [...issues]
          .filter(([, i]) => i.labels.includes(label) && (!done || i.status === 'done'))
          .map(([k]) => ({ key: k })),
      });
    }
    if (url.endsWith('/rest/api/3/issue') && method === 'POST') {
      if (createStatus !== 201) return reply(createStatus, {});
      const made = `SHOP-${issues.size + 1}`;
      issues.set(made, { ...body.fields, status: 'new' });
      return reply(201, { key: made });
    }
    if (!issues.has(key)) return reply(404, {});
    if (url.endsWith('/comment')) {
      comments.push({ key, text: body.body.content[0].content[0].text });
      return reply(201, {});
    }
    if (url.endsWith('/watchers')) {
      watched.push(key);
      return reply(204, {});
    }
    if (url.endsWith('/transitions')) {
      if (method === 'GET') {
        return reply(200, {
          transitions: [
            { id: 'p', to: { statusCategory: { key: 'indeterminate' } } },
            { id: 'd', to: { statusCategory: { key: 'done' } } },
          ],
        });
      }
      issues.get(key).status = body.transition.id === 'd' ? 'done' : 'indeterminate';
      return reply(204, {});
    }
    if (method === 'PUT') {
      const issue = issues.get(key);
      Object.assign(issue, body.fields);
      for (const { add } of body.update?.labels ?? []) if (!issue.labels.includes(add)) issue.labels.push(add);
    }
    return reply(200, {});
  };
  return { issues, comments, watched, api: { asUser: () => ({ requestJira }) } };
}

// A scripted model: decide(typed, list) returns the tool arguments.
function fakeLlm(decide, { fail } = {}) {
  const prompts = [];
  return {
    prompts,
    list: async () => ({ models: [{ model: 'claude-haiku-5-5', status: 'ACTIVE' }] }),
    chat: async (prompt) => {
      prompts.push(prompt);
      if (fail) throw fail;
      const { typed, list } = JSON.parse(prompt.messages[1].content);
      const args = decide?.(typed, list) ??
        { match: 'new', sure: true, name: 'Thing', quote: typed, lang: 'en' };
      return { choices: [{ message: { tool_calls: [{ function: { name: 'file_ask', arguments: args } }] } }] };
    },
  };
}

// One store, with an env per person, like separate requests in Forge.
function shop({ llm = null, jira = fakeJira(), clock = { now: Date.parse('2026-12-22T15:00:00Z') } } = {}) {
  const base = memoryDb();
  const env = (who = 'ana') => {
    const db = ownWrites(base);
    const now = () => clock.now;
    return {
      db, llm, who, now, project: 'SHOP',
      jira: jira && tickets({ api: jira.api, db, project: 'SHOP', now }),
    };
  };
  const call = (name, payload, who) => core.handlers[name](env(who), payload);
  // What the screen does: save, then think.
  const log = async (text, kind = 'carry', who = 'ana') => {
    const first = await call('ask', { text, kind }, who);
    const after = await call('think', { askId: first.askId, itemId: first.item.id }, who);
    return { first, ...after };
  };
  return { base, env, call, log, jira, clock };
}

module.exports = { fakeJira, fakeLlm, shop };
