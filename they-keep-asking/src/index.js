'use strict';

const Resolver = require('@forge/resolver').default;
const api = require('@forge/api').default;
const { route } = require('@forge/api');

const core = require('./lib/core');
const { forgeDb } = require('./lib/forgedb');
const { Plain } = require('./lib/plain');
const { tickets } = require('./lib/tickets');
const { shared, tokens } = require('./lib/words');

const PROJECT = /^[A-Z][A-Z0-9_]{0,20}$/;

// Loaded on first use so nothing but an ask touches the model SDK.
const llm = {
  list: () => require('@forge/llm').list(),
  chat: (prompt) => require('@forge/llm').chat(prompt),
};

const envFor = (project, who) => {
  const db = forgeDb();
  return { db, llm, project, who, now: Date.now, jira: tickets({ api, db, project }) };
};

const isNeedsAuth = (error) =>
  error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

// Stored asks aren't Jira data, so Jira is asked whether this person may see or add them.
async function may(project, permission) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?projectKey=${project}&permissions=${permission}`);
  if (response.status >= 500 || response.status === 429) {
    throw new Plain("Jira didn't answer. Try again in a moment.");
  }
  const mine = response.ok ? await response.json() : null;
  if (mine?.permissions?.[permission]?.havePermission !== true) {
    throw new Plain("You don't have access to that project.");
  }
}

const WRITES = new Set(['ask', 'again', 'think', 'same', 'did', 'undo', 'moveOut', 'price', 'decide']);

const resolver = new Resolver();
for (const [name, work] of Object.entries(core.handlers)) {
  resolver.define(name, async ({ payload, context }) => {
    try {
      const project = context?.extension?.project?.key;
      if (!PROJECT.test(project ?? '')) throw new Plain('Open this from a Jira project.');
      await may(project, WRITES.has(name) ? 'CREATE_ISSUES' : 'BROWSE_PROJECTS');
      return { ok: true, ...(await work(envFor(project, context.accountId), payload ?? {})) };
    } catch (error) {
      if (isNeedsAuth(error)) throw error;
      if (error instanceof Plain) return { ok: false, message: error.message };
      console.error(name, error?.name);
      return { ok: false, message: 'Something went wrong here. Try again.' };
    }
  });
}
exports.handler = resolver.getDefinitions();

// ---- Rovo and MCP ----

const action = (permission, work) => async (payload = {}, context = {}) => {
  try {
    const project = String(payload.projectKey ?? '').trim().toUpperCase();
    if (!PROJECT.test(project)) throw new Plain('Which project? Give its key, for example SHOP.');
    await may(project, permission);
    const who = context?.principal?.accountId ?? context?.accountId ??
      payload.context?.accountId ?? 'agent';
    return await work(envFor(project, who), payload);
  } catch (error) {
    if (isNeedsAuth(error)) throw error;
    if (error instanceof Plain) return { error: error.message };
    console.error('action', error?.name);
    return { error: 'Something went wrong. Try from the They Keep Asking page.' };
  }
};

exports.logAsk = action('CREATE_ISSUES', async (env, payload) => {
  const kind = String(payload.kind ?? '').trim().toLowerCase();
  const first = await core.handlers.ask(env, { text: payload.what, kind });
  const after = await core.handlers.think(env, { askId: first.askId, itemId: first.item.id });
  return {
    item: after.item.name,
    people_this_month: after.item.month,
    times_in_all: after.item.count,
    answer_for_the_customer: after.item.answer,
    ticket: after.item.issueKey,
    maybe_same_as: after.maybe?.name ?? null,
    note: after.maybe
      ? 'Saved on its own. A person can join the two on the They Keep Asking page.'
      : after.why ? `Matched by words. ${after.why}` : null,
  };
});

exports.whatDoTheyAskFor = action('BROWSE_PROJECTS', async (env, payload) => {
  const kind = String(payload.kind ?? '').trim().toLowerCase();
  const days = Math.min(365, Math.max(1, Math.round(Number(payload.days)) || 30));
  const since = env.now() - days * 864e5;
  const [items, asks] = await Promise.all([
    env.db.list(`item:${env.project}:`), env.db.list(`ask:${env.project}:`),
  ]);
  const rows = items
    .filter((i) => !core.KINDS.includes(kind) || i.kind === kind)
    .map((i) => {
      const mine = asks.filter((a) => a.item === i.id && a.at >= since);
      return {
        item: i.name,
        kind: i.kind,
        times: mine.length,
        left_without_buying: mine.filter((a) => a.did === 'left').length,
        in_their_words: mine.slice(-2).map((a) => a.quote),
        answer: core.answerLine(i.decision, env.now(), i.kind),
        ticket: i.issueKey,
      };
    })
    .filter((r) => r.times)
    .sort((a, b) => b.times - a.times);
  return { days, items: rows.slice(0, 20), more: Math.max(0, rows.length - 20) };
});

exports.whatWasDecided = action('BROWSE_PROJECTS', async (env, payload) => {
  const said = tokens(String(payload.words ?? '').slice(0, 200));
  if (!said.size) throw new Plain('Which item? Say what the customer calls it.');
  const items = await env.db.list(`item:${env.project}:`);
  const found = items
    .map((i) => ({ i, hit: shared(said, tokens(i.name)) }))
    .filter((x) => x.hit >= Math.min(2, said.size))
    .sort((a, b) => b.hit - a.hit)
    .slice(0, 5);
  return {
    matches: found.map(({ i }) => ({
      item: i.name, kind: i.kind, ticket: i.issueKey,
      answer: core.answerLine(i.decision, env.now(), i.kind) ?? 'No answer yet.',
    })),
  };
});
