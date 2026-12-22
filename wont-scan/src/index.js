'use strict';

const Resolver = require('@forge/resolver').default;
const api = require('@forge/api').default;
const { route } = require('@forge/api');

const core = require('./lib/core');
const { forgeDb } = require('./lib/forgedb');
const { Plain } = require('./lib/plain');
const { tickets } = require('./lib/tickets');
const { PROBLEMS, nameKey, nearName, oneLine } = require('./lib/words');

const PROJECT = /^[A-Z][A-Z0-9_]{0,20}$/;

const envFor = (project, who, tz) => {
  const db = forgeDb();
  return { db, project, who, tz, now: Date.now, jira: tickets({ api, db, project }) };
};

const isNeedsAuth = (error) =>
  error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

// Stored boxes aren't Jira data, so Jira is asked whether this person may see or add them.
async function may(project, permission) {
  const response = await api.asUser().requestJira(
    route`/rest/api/3/mypermissions?projectKey=${project}&permissions=${permission}`);
  const mine = response.ok ? await response.json() : null;
  if (mine?.permissions?.[permission]?.havePermission !== true) {
    throw new Plain("You don't have access to do that in this project. Ask your Jira admin.");
  }
}

const WRITES = new Set(['log', 'howMany', 'track', 'undo', 'photo', 'told', 'said']);
// The app counts in UTC days; weekdays use the person's own timezone from Jira.
const zone = (context) => (typeof context?.timezone === 'string' ? context.timezone : 'UTC');

const resolver = new Resolver();
for (const [name, work] of Object.entries(core.handlers)) {
  resolver.define(name, async ({ payload, context }) => {
    try {
      const project = context?.extension?.project?.key;
      if (!PROJECT.test(project ?? '')) throw new Plain('Open this from a Jira project.');
      const needs = WRITES.has(name) ? 'CREATE_ISSUES' : 'BROWSE_PROJECTS';
      await may(project, name === 'minutes' ? 'EDIT_ISSUES' : needs);
      return { ok: true, ...(await work(envFor(project, context.accountId, zone(context)),
        payload ?? {})) };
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
    if (!PROJECT.test(project)) throw new Plain('Which project? Give its key, for example DOCK.');
    await may(project, permission);
    const who = context?.principal?.accountId ?? context?.accountId ??
      payload.context?.accountId ?? 'agent';
    return await work(envFor(project, who, zone(context)), payload);
  } catch (error) {
    if (isNeedsAuth(error)) throw error;
    if (error instanceof Plain) return { error: error.message };
    console.error('action', error?.name);
    return { error: "Something went wrong. Try from the Won't Scan page." };
  }
};

// "Tape over it", "tape_over_it" and "tape" all mean the same button.
function problemFrom(value) {
  const said = oneLine(value).toLowerCase().replace(/[_-]+/g, ' ');
  return Object.keys(PROBLEMS).find((k) =>
    k === said || PROBLEMS[k][0].toLowerCase() === said || PROBLEMS[k][1] === said) ?? null;
}

exports.logBadLabel = action('CREATE_ISSUES', async (env, payload) => {
  const problem = problemFrom(payload.problem);
  if (!problem) {
    throw new Plain(`Which problem? One of: ${Object.values(PROBLEMS).map((p) => p[0]).join(', ')}.`);
  }
  const done = await core.handlers.log(env, {
    shipper: payload.shipper, problem, howMany: payload.howMany,
    isNew: payload.newShipper === true || payload.newShipper === 'true',
  });
  if (!done.saved) {
    return {
      saved: false,
      same_as: done.maybe.name,
      note: 'Nothing was saved. Ask if it is the same shipper. If yes, call again with that ' +
        'name. If no, call again with newShipper true.',
    };
  }
  return {
    saved: true, shipper: done.shipper, problem: done.label, logged_now: done.howMany,
    this_month: done.month, ticket: done.issueKey, came_back: done.reopened,
    note: done.jiraProblem,
  };
});

exports.whoKeepsSendingBadLabels = action('BROWSE_PROJECTS', async (env, payload) => {
  // Older days are kept only as totals after 120 days.
  const days = Math.min(120, Math.max(1, Math.round(Number(payload.days)) || 30));
  const since = Math.floor(env.now() / 864e5) - days + 1;
  await core.check(env);
  const all = await core.everything(env);
  const rows = all.shippers.map((shipper) => {
    const causes = all.items.filter((i) => i.shipper === shipper.id).map((item) => ({
      problem: PROBLEMS[item.problem][0],
      boxes: all.events.filter((e) => e.item === item.id && e.day >= since)
        .reduce((n, e) => n + e.n, 0),
      ticket: item.issueKey,
    })).filter((c) => c.boxes).sort((a, b) => b.boxes - a.boxes);
    const boxes = causes.reduce((n, c) => n + c.boxes, 0);
    const sum = core.summarise(all, shipper, env.now());
    return {
      shipper: shipper.name,
      boxes,
      minutes_lost: Math.round(boxes * all.minutes),
      state: sum.state.text,
      different_days_last_30: sum.days,
      they_said: sum.said,
      causes,
    };
  }).filter((r) => r.boxes).sort((a, b) => b.boxes - a.boxes);
  // Our own reasons. These are never a shipper's fault.
  const onUs = core.ours(all, env.now())
    .map((o) => ({ reason: o.label, boxes_last_30_days: o.month, ticket: o.issueKey }));
  return {
    days, shippers: rows.slice(0, 20), more: Math.max(0, rows.length - 20), on_us: onUs,
  };
});

exports.messageForShipper = action('BROWSE_PROJECTS', async (env, payload) => {
  const name = oneLine(payload.shipper).slice(0, 60);
  if (!nameKey(name)) throw new Plain('Which shipper?');
  await core.check(env);
  const all = await core.everything(env);
  const found = all.shippers.find((s) => nameKey(s.name) === nameKey(name));
  if (!found) {
    const near = nearName(name, all.shippers);
    throw new Plain(near ? `No shipper by that name. Did you mean ${near.name}?`
      : 'No shipper by that name.');
  }
  const sum = core.summarise(all, found, env.now());
  return {
    shipper: sum.name,
    message: sum.message,
    last_30_days: sum.causes.map((c) => ({ problem: c.label, boxes: c.month, ticket: c.issueKey })),
    total_last_30_days: sum.month,
    different_days_last_30: sum.days,
    they_said: sum.said,
    state: sum.state.text,
  };
});
