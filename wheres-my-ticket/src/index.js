'use strict';

const Resolver = require('@forge/resolver').default;
const api = require('@forge/api').default;
const { route } = require('@forge/api');
const { kvs } = require('@forge/kvs');
const desk = require('./lib/desk');
const { askOpens, askText, say, standing } = require('./lib/usual');
const { called, tell } = require('./lib/tell');

const { KEY, Plain } = desk;
const DAY = 24 * 36e5;
const APPROVAL_STATUS = /approv|aprob|aprov|approb|genehmig/i;
const resolver = new Resolver();

const isNeedsAuth = (error) =>
  error?.name === 'NEEDS_AUTHENTICATION_ERR' || error?.name === 'NeedsAuthenticationError';

const allowAuth = (error) => {
  if (isNeedsAuth(error)) throw error;
  return null;
};

// Every answer to the screen is either { ok: true, ... } or one plain sentence.
const define = (name, work) =>
  resolver.define(name, async (request) => {
    try {
      return { ok: true, ...(await work(request)) };
    } catch (error) {
      if (error instanceof Plain) return { ok: false, message: error.message };
      if (isNeedsAuth(error)) throw error;
      console.error(name, error?.name, error?.message);
      return { ok: false, message: 'Something went wrong here. Reload the page.' };
    }
  });

const lastAsk = async (key) => {
  const kept = await kvs.get(`reminded:${key}`);
  return kept && Date.now() - kept.at < DAY ? kept : null;
};

async function look(key, accountId, accountType, override) {
  const request = await desk.mayLook(key, accountId, accountType);
  const projectId = String(request.serviceDeskId);
  const first = override ?? (await desk.settings(projectId));
  const [found, type] = await Promise.all([
    desk.facts(key, request, first.fields.map((f) => f.id)),
    desk.read(
      api.asApp(),
      route`/rest/servicedeskapi/servicedesk/${projectId}/requesttype/${request.requestTypeId}`,
    ).catch(() => null),
  ]);
  found.type.name = type?.name ?? null;
  const [past, asked] = await Promise.all([
    desk.usualFor(found.project, found.type).catch(() => ({ n: 0, enough: false })),
    lastAsk(key),
  ]);
  const story = tell(found, { viewer: accountId, show: first.show });
  return { found, story, past, asked, settings: first, deskId: projectId, viewer: accountId };
}

function screen({ found, story, past, asked, settings, viewer }, accountType) {
  const finished = story.kind === 'done' || story.kind === 'closed';
  const end = finished ? new Date(found.resolved ?? found.statusSince ?? Date.now()) : Date.now();
  const elapsed = Math.max(0, end - new Date(found.created));
  const who = settings.show === 'team' ? null : story.who;
  const closed = story.kind === 'closed';
  return {
    key: found.key,
    title: found.title,
    mine: Boolean(viewer) && viewer === found.reporter?.id,
    kind: story.kind,
    headline: story.headline,
    quote: story.quote ?? null,
    since: story.since,
    created: found.created,
    resolved: found.resolved,
    elapsed,
    who: who ? { name: called(who, settings.show), avatar: who.avatar } : null,
    past:
      !closed && past.enough
        ? { n: past.n, half: past.half, most: past.most, took: past.took }
        : { n: closed ? 0 : past.n },
    standing: closed ? { late: false, over: null, line: null } : standing(elapsed, past),
    extras: found.extras.map(({ name, value }) => ({ name, value })),
    ask:
      story.ask && accountType !== 'unlicensed'
        ? {
            to: story.askWho && settings.show !== 'team' ? called(story.askWho, settings.show) : null,
            text: askText(found, story, past),
            asked: asked ? asked.at : null,
            opens: askOpens(story, found, past),
          }
        : null,
  };
}

const requestKey = (context) => context.extension?.request?.key;

define('track', async ({ context }) => {
  const seen = await look(requestKey(context), context.accountId, context.accountType);
  return { view: screen(seen, context.accountType) };
});

// Before anyone files a request: how long do these take?
define('expect', async ({ context }) => {
  const { portal, request } = context.extension ?? {};
  const typeId = Number(request?.typeId);
  const portalId = Number(portal?.id);
  if (!Number.isInteger(typeId) || typeId <= 0 || !Number.isInteger(portalId) || portalId <= 0) {
    return { past: { n: 0 } };
  }
  const app = api.asApp();
  const type = await desk.read(
    app,
    route`/rest/servicedeskapi/servicedesk/${portalId}/requesttype/${typeId}`,
  );
  const home = await desk.read(app, route`/rest/servicedeskapi/servicedesk/${portalId}`);
  const past = await desk.usualFor(
    { id: home.projectId, key: home.projectKey },
    { id: String(typeId), name: type.name },
  );
  return { past, name: type.name, line: standing(0, past).line };
});

const CANT_TELL = "Jira didn't say whether that went out. Look at the comments below.";

// Did a comment from this person arrive since? null when Jira can't say.
async function arrived(key, who, at) {
  const found = await desk
    .read(api.asApp(), route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=50`)
    .catch(() => null);
  if (!found) return null;
  // The two clocks differ a little.
  return (found.comments ?? []).some((c) => c.author?.accountId === who && Date.parse(c.created) >= at - 5000);
}

// Who the reminder is for. A tag shows the full name, so it's used when the desk shows full names,
// and for a yes: Jira's own page already lists who that waits for, and only a tag reaches them.
// Whoever holds the request hears about a customer's comment from Jira anyway.
function addressed({ settings, story }) {
  if (settings.show === 'team' || !story.askWho) return '';
  if (settings.show === 'full' || story.ask === 'approver') return `[~accountid:${story.askWho.id}] `;
  const name = called(story.askWho, settings.show);
  return name ? `${name}: ` : '';
}

define('remind', async ({ context }) => {
  const key = requestKey(context);
  if (context.accountType === 'unlicensed') throw new Plain('Add a comment below to ask.');
  const seen = await look(key, context.accountId, context.accountType);
  if (!seen.story.ask) throw new Plain('That just changed. Have another look.');
  if (askOpens(seen.story, seen.found, seen.past) > Date.now()) {
    throw new Plain("It's too soon to ask. Give them a little longer.");
  }
  // One reminder a day per request, even when two people press at the same second.
  const at = Date.now();
  if (seen.asked) throw new Plain('Someone already asked today. You can ask again tomorrow.');
  const prior = await kvs.get(`reminded:${key}`).catch(() => null);
  if (prior) {
    if (at - prior.at < DAY) {
      throw new Plain('Someone already asked today. You can ask again tomorrow.');
    }
    await kvs.delete(`reminded:${key}`).catch(() => {});
  }
  try {
    await kvs.set(
      `reminded:${key}`,
      { at, by: context.accountId },
      { ttl: { value: 1, unit: 'DAYS' }, keyPolicy: 'FAIL_IF_EXISTS' },
    );
  } catch {
    throw new Plain('Someone already asked today. You can ask again tomorrow.');
  }
  let response;
  try {
    response = await api
      .asUser()
      .requestJira(route`/rest/servicedeskapi/request/${key}/comment`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          body: addressed(seen) + askText(seen.found, seen.story, seen.past),
          public: true,
        }),
      });
  } catch (error) {
    if (isNeedsAuth(error)) {
      await kvs.delete(`reminded:${key}`).catch(() => {});
      throw error;
    }
    response = { ok: false, status: 0 };
  }
  if (!response.ok) {
    // No answer, or Jira broke while answering: the comment may be there. A clear no means it isn't.
    const unsure = response.status === 0 || response.status >= 500;
    const there = unsure ? await arrived(key, context.accountId, at) : false;
    // Keep today's mark, so nobody gets reminded twice on a guess.
    if (there === null) throw new Plain(CANT_TELL);
    if (!there) {
      await kvs.delete(`reminded:${key}`).catch(() => {});
      throw new Plain("The reminder didn't go through. Add a comment below instead.");
    }
  }
  return { view: screen({ ...seen, asked: { at } }, context.accountType) };
});

// ---- The desk's own page ----

const projectOf = (context) => {
  const project = context.extension?.project;
  if (!project?.id || !project?.key) throw new Plain('Open this page from a service project.');
  return { id: String(project.id), key: project.key };
};

async function deskId(project) {
  const home = await desk
    .read(api.asUser(), route`/rest/servicedeskapi/servicedesk/${project.key}`)
    .catch(allowAuth);
  if (home) return String(home.id);
  throw new Plain('This project has no help desk yet.');
}

async function inBatches(items, size, work) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  }
  return out;
}

define('deskLoad', async ({ context }) => {
  const project = projectOf(context);
  const id = await deskId(project);
  const openBase =
    `project = ${desk.quoted(project.key)} AND statusCategory != Done ` +
    'AND "Request Type" IS NOT EMPTY';
  const [saved, rtField, types, admin, older] = await Promise.all([
    desk.settings(id),
    desk.requestTypeField(api.asUser()),
    desk.read(api.asUser(), route`/rest/servicedeskapi/servicedesk/${id}/requesttype?limit=100`),
    isAdmin(project.key),
    desk.count(api.asUser(), `${openBase} AND created < -30d`),
  ]);
  const searchFields = [
    'summary',
    'created',
    'status',
    'statuscategorychangedate',
    'assignee',
    'reporter',
    ...(rtField ? [rtField] : []),
  ];
  // This month oldest first, plus the oldest of the ones everybody forgot about.
  const [month, forgotten] = await Promise.all([
    desk.search(api.asUser(), {
      jql: `${openBase} AND created >= -30d ORDER BY created ASC`,
      fields: searchFields,
      maxResults: 100,
    }),
    desk.search(api.asUser(), {
      jql: `${openBase} AND created < -30d ORDER BY created ASC`,
      fields: searchFields,
      maxResults: 20,
    }),
  ]);
  const issues = [...forgotten, ...month];
  const names = new Map((types.values ?? []).map((t) => [String(t.id), t.name]));
  const pasts = new Map();
  const pastFor = (type) => {
    if (!type.id && !type.name) return Promise.resolve({ n: 0, enough: false });
    const cacheKey = type.id || type.name;
    if (!pasts.has(cacheKey)) {
      const reading = desk.usualFor(project, type).catch(() => ({ n: 0, enough: false }));
      pasts.set(cacheKey, reading);
    }
    return pasts.get(cacheKey);
  };
  const rows = await inBatches(issues, 8, async (issue) => {
    try {
      const f = issue.fields ?? {};
      const rtVal =
        (rtField && f[rtField]) ||
        Object.values(f).find((v) => v && typeof v === 'object' && v.requestType);
      const typeId = String(rtVal?.requestType?.id ?? '');
      const type = {
        id: typeId,
        name: rtVal?.requestType?.name ?? names.get(typeId) ?? null,
      };
      const statusName = f.status?.name ?? '';
      const approvals = APPROVAL_STATUS.test(statusName)
        ? desk.mapApprovals(
            (
              await desk
                .read(api.asApp(), route`/rest/servicedeskapi/request/${issue.key}/approval`)
                .catch(() => ({}))
            ).values,
          )
        : [];
      const found = {
        key: issue.key,
        title: f.summary,
        project,
        type,
        status: {
          name: statusName,
          category: desk.CATEGORY[f.status?.statusCategory?.key] ?? 'indeterminate',
        },
        statusSince:
          rtVal?.currentStatus?.statusDate?.iso8601 ?? f.statuscategorychangedate ?? f.created,
        created: f.created,
        resolved: null,
        assignee: desk.person(f.assignee),
        reporter: desk.person(f.reporter),
        approvals,
        lastComment: null,
        extras: [],
      };
      const past = await pastFor(found.type);
      // The desk always sees real names. Only the customer view is trimmed.
      const story = tell(found, { viewer: context.accountId, show: 'full' });
      const elapsed = Math.max(0, Date.now() - new Date(found.created));
      return {
        found,
        key: found.key,
        title: found.title,
        from: found.reporter,
        type: found.type.name,
        kind: story.kind,
        headline: story.headline,
        since: story.since,
        elapsed,
        half: past.half ?? null,
        most: past.most ?? null,
        over: standing(elapsed, past).over,
        late: standing(elapsed, past).late,
      };
    } catch {
      return null;
    }
  });
  const sorted = rows
    .filter(Boolean)
    .sort((a, b) => (b.over ?? -1) - (a.over ?? -1) || b.elapsed - a.elapsed);
  // The latest public comment, read only for the rows shown and five at a time, so the desk
  // and the customer agree on whose turn it is. A failed read keeps the row as it was.
  const shown = await inBatches(sorted.slice(0, 40), 5, async ({ found, ...row }) => {
    const comments = await desk
      .read(api.asUser(), route`/rest/api/3/issue/${found.key}/comment?orderBy=-created&maxResults=50`)
      .catch(() => null);
    found.lastComment = comments ? desk.lastPublic(comments) : null;
    if (!found.lastComment) return row;
    const story = tell(found, { viewer: context.accountId, show: 'full' });
    return { ...row, kind: story.kind, headline: story.headline, since: story.since };
  });
  return {
    project,
    canEdit: admin,
    settings: saved,
    rows: shown,
    more: sorted.length > 40,
    older: Math.max(0, older - forgotten.length),
  };
});

async function isAdmin(projectKey) {
  const mine = await desk
    .read(
      api.asUser(),
      route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS,ADMINISTER`,
    )
    .catch(allowAuth);
  // A Jira admin who was never added to this project's admins still runs the site.
  return ['ADMINISTER_PROJECTS', 'ADMINISTER'].some((name) => mine?.permissions?.[name]?.havePermission === true);
}

// What could be shown: fields that actually hold something on this request.
define('deskFields', async ({ payload, context }) => {
  const project = projectOf(context);
  const key = String(payload?.key ?? '');
  if (!KEY.test(key) || !key.startsWith(`${project.key}-`)) throw new Plain('Pick a request first.');
  const issue = await desk.read(api.asUser(), route`/rest/api/3/issue/${key}?expand=names`);
  const skip = new Set(['summary', 'status', 'assignee', 'reporter', 'creator', 'created', 'comment',
    'updated', 'lastViewed', 'project', 'description', 'statuscategorychangedate', 'attachment',
    'watches', 'votes', 'issuetype', 'progress', 'aggregateprogress', 'workratio', 'timetracking',
    'worklog', 'issuelinks', 'subtasks', 'statusCategory', 'security', 'resolution']);
  const fields = Object.entries(issue.fields)
    .filter(([id]) => !skip.has(id))
    .map(([id, value]) => ({ id, name: issue.names?.[id] ?? id, value: desk.plainValue(value) }))
    .filter((f) => f.value && !/^\{|^\d+\|/.test(f.value))
    .filter((f) => !/^\[CHART\]|^Approvals$|^Sentiment$/i.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { fields };
});

const cleanSettings = (raw) => {
  const seen = new Set();
  const fields = [];
  for (const f of Array.isArray(raw?.fields) ? raw.fields : []) {
    if (typeof f?.id !== 'string' || !/^[a-zA-Z]\w{1,60}$/.test(f.id) || seen.has(f.id)) continue;
    seen.add(f.id);
    fields.push({ id: f.id, name: String(f.name ?? f.id).slice(0, 60) });
    if (fields.length === 4) break;
  }
  return {
    show: ['full', 'first', 'team'].includes(raw?.show) ? raw.show : 'first',
    fields,
  };
};

define('deskPreview', async ({ payload, context }) => {
  const project = projectOf(context);
  const key = String(payload?.key ?? '');
  if (!KEY.test(key) || !key.startsWith(`${project.key}-`)) throw new Plain('Pick a request first.');
  const override = (await isAdmin(project.key)) ? cleanSettings(payload?.settings) : undefined;
  const seen = await look(key, context.accountId, 'licensed', override);
  // Preview as the customer who filed it, not as the person setting this up.
  seen.viewer = seen.found.reporter?.id;
  seen.story = tell(seen.found, { viewer: seen.viewer, show: seen.settings.show });
  return { view: screen(seen, 'customer') };
});

define('deskSave', async ({ payload, context }) => {
  const project = projectOf(context);
  if (!(await isAdmin(project.key))) throw new Plain('Only a project admin can change this.');
  const clean = cleanSettings(payload?.settings);
  await kvs.set(`desk:${await deskId(project)}`, clean);
  return { settings: clean };
});

exports.handler = resolver.getDefinitions();

// For Rovo and for any AI connected over MCP. Same rules, same words.
exports.whereIsRequest = async (payload) => {
  const key = String(payload?.requestKey ?? '').trim().toUpperCase();
  const accountId = payload?.context?.accountId ?? payload?.accountId ?? null;
  try {
    const seen = await look(key, accountId, 'licensed');
    const view = screen(seen, 'licensed');
    const finished = view.kind === 'done' || view.kind === 'closed';
    const usual =
      view.kind === 'closed'
        ? null
        : finished && view.past.half
          ? `Half of the last ${view.past.n} like it were done in ${say(view.past.half)}, most in ${say(view.past.most)}.`
          : view.standing.line ?? 'Not enough finished requests like this one to say.';
    return {
      request: view.key,
      title: view.title,
      right_now: view.headline,
      open_for: say(view.elapsed),
      usual,
      later_than_usual: finished ? false : view.standing.late,
      question_for_customer: view.quote,
      link: `/servicedesk/customer/portal/${seen.deskId}/${view.key}`,
    };
  } catch (error) {
    if (error instanceof Plain) return { error: error.message };
    throw error;
  }
};
