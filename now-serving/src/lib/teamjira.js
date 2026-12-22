'use strict';

// "Waiting on my team". Reads only, always as the signed-in person.
const { route } = require('@forge/api');
const jira = require('./jira');
const { groupByHolder } = require('./team');
const { InputError, isBotUser, normalizePerson, toIsoString } = require('./validate');

const { isConsentError, mapWithConcurrency, requestJson, sortByCreated } = jira;

const DAY = 864e5;
const MOST = 100;
const MOST_APPROVALS = 50;
const MOST_PROJECTS = 50;
const STALE_DAYS = 14;
const DEADLINE = 18000;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,49}$/i;
const JSON_HEADERS = { headers: { Accept: 'application/json' } };

const get = (path, label) => requestJson(path, JSON_HEADERS, label);

// Up to `most` tickets, and whether Jira had more than that.
const search = async (jql, fields, most = MOST) => {
  const issues = [];
  let token;
  do {
    const data = await requestJson(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          jql, fields, maxResults: most - issues.length, ...(token ? { nextPageToken: token } : {}),
        }),
      },
      'Jira search',
    );
    const page = Array.isArray(data?.issues) ? data.issues : [];
    issues.push(...page);
    token = page.length ? data?.nextPageToken : undefined;
  } while (token && issues.length < most);
  return { issues: issues.slice(0, most), capped: Boolean(token) || issues.length > most };
};

const human = (user) => (user && !isBotUser(user) ? normalizePerson(user) : null);
const now = () => new Date().toISOString();
const entry = (actor, waiter, kind, key, title, since, more = {}) =>
  ({ actor, waiter, kind, key, title: title || key, since: toIsoString(since, now()), ...more });

const projects = async () => {
  const [recent, all] = await Promise.allSettled([
    get(route`/rest/api/3/project/recent`, 'Recent projects'),
    get(route`/rest/api/3/project/search?maxResults=50&orderBy=-lastIssueUpdatedTime`, 'Projects'),
  ]);
  for (const r of [recent, all]) if (r.status === 'rejected' && isConsentError(r.reason)) throw r.reason;
  if (recent.status === 'rejected' && all.status === 'rejected') throw all.reason;
  const found = new Map();
  for (const p of [...(recent.value ?? []), ...(all.value?.values ?? [])]) {
    if (p?.key && !found.has(p.key)) found.set(p.key, { key: p.key, name: p.name || p.key });
  }
  return {
    projects: [...found.values()].slice(0, MOST_PROJECTS),
    capped: found.size > MOST_PROJECTS || all.value?.isLast === false,
    partial: all.status === 'rejected',
  };
};

// (a) Who has to say yes. Jira's pending() search misses some requests that really are pending, so
// the open requests are looked at too, oldest first.
const approvals = async (project) => {
  const fields = ['summary', 'reporter', 'created'];
  const asked = await Promise.allSettled([
    search(`${project} AND "Approvals" = pending() ORDER BY created ASC`, fields, MOST_APPROVALS),
    search(`${project} AND "Request Type" IS NOT EMPTY ORDER BY created ASC`, fields, MOST_APPROVALS),
  ]);
  for (const r of asked) {
    if (r.status === 'rejected' && isConsentError(r.reason)) throw r.reason;
  }
  const got = asked.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!got.length) throw asked[0].reason;
  const found = {
    issues: [...new Map(got.flatMap((r) => r.issues).map((issue) => [issue.key, issue])).values()],
    capped: got.some((r) => r.capped),
  };
  let failed = false;
  const per = await mapWithConcurrency(found.issues, 10, async (issue) => {
    const waiter = human(issue.fields?.reporter);
    if (!waiter) return [];
    try {
      const data = await get(route`/rest/servicedeskapi/request/${issue.key}/approval`, 'Approval details');
      return (data?.values ?? [])
        .filter((a) => !a?.finalDecision || a.finalDecision === 'pending')
        .flatMap((a) => {
          const since = a.createdDate?.iso8601 || a.createdDate || issue.fields.created;
          const add = (actor) => entry(actor, waiter, 'approve', issue.key, issue.fields.summary, since);
          // Waiting for a yes with nobody set to give it: only a manager can fix that one.
          if (Array.isArray(a?.approvers) && !a.approvers.length) return [add(null)];
          return (a?.approvers ?? [])
            .filter((ap) => ap?.approverDecision === 'pending')
            .map((ap) => human(ap.approver))
            .filter((actor) => actor && actor.id !== waiter.id)
            .map(add);
        });
    } catch (error) {
      if (isConsentError(error)) throw error;
      failed = true;
      return [];
    }
  });
  return { entries: per.flat(), capped: found.capped, failed };
};

// (b) Open tickets here that other open tickets can't start without.
const blockers = async (project) => {
  const fields = ['summary', 'assignee', 'issuelinks', 'created'];
  let found;
  try {
    found = await search(`${project} AND issueLinkType = "blocks" ORDER BY created ASC`, fields);
  } catch (error) {
    if (error?.status !== 400) throw error;
    found = await search(`${project} ORDER BY created ASC`, fields);
  }
  const pairs = found.issues.flatMap((issue) => (issue.fields?.issuelinks ?? [])
    .filter((l) => l?.outwardIssue?.key
      && [l.type?.outward, l.type?.name].some((t) => t?.toLowerCase() === 'blocks')
      && l.outwardIssue.fields?.status?.statusCategory?.key !== 'done')
    .map((l) => ({ issue, blocked: l.outwardIssue.key })));
  if (!pairs.length) return { entries: [], capped: found.capped };
  // One question for all the blocked tickets: a link alone doesn't say whose they are.
  const keys = [...new Set(pairs.map((p) => p.blocked))].filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k));
  const theirs = await search(
    `key in (${keys.slice(0, MOST).join(',')}) AND statusCategory != Done`,
    ['assignee', 'reporter', 'created']);
  const byKey = new Map(theirs.issues.map((i) => [i.key, i.fields]));
  const entries = pairs.flatMap(({ issue, blocked }) => {
    const other = byKey.get(blocked);
    const waiter = human(other?.assignee) ?? human(other?.reporter);
    const actor = human(issue.fields.assignee);
    if (!waiter || waiter.id === actor?.id) return [];
    // Jira doesn't say here when the two were linked, only that nobody waited before both were there.
    const both = Date.parse(issue.fields.created) > Date.parse(other.created)
      ? issue.fields.created : other.created;
    return [entry(actor, waiter, 'unblock', issue.key, issue.fields.summary, both,
      { blockedKey: blocked })];
  });
  return { entries, capped: found.capped || keys.length > MOST };
};

// (c) Requests where the customer had the last word. Their words are read, never sent on.
const unanswered = async (project) => {
  let found;
  try {
    found = await search(`${project} AND "Request Type" IS NOT EMPTY ORDER BY created ASC`,
      ['summary', 'assignee', 'reporter', 'created', 'comment']);
  } catch (error) {
    if (error?.status !== 400) throw error;
    return { entries: [] };
  }
  let failed = false;
  const per = await mapWithConcurrency(found.issues, 10, async (issue) => {
    const waiter = human(issue.fields?.reporter);
    const actor = human(issue.fields?.assignee);
    if (!waiter || waiter.id === actor?.id) return null;
    try {
      const have = issue.fields.comment;
      const raw = Array.isArray(have?.comments) && have.comments.length === have.total
        ? have.comments : await jira.fetchComments(issue.key);
      const seen = sortByCreated(raw.filter((c) => c?.jsdPublic !== false && !isBotUser(c?.author)));
      const lastStaff = seen.map((c) => c.author?.accountType === 'atlassian'
        && c.author.accountId !== waiter.id).lastIndexOf(true);
      // Anyone on the request can ask again, not only whoever filed it.
      const since = seen[lastStaff + 1];
      if (lastStaff >= 0 && !since) return null;
      const asking = (since && human(since.author)) || waiter;
      if (asking.id === actor?.id) return null;
      return entry(actor, asking, 'reply', issue.key, issue.fields.summary,
        lastStaff < 0 ? issue.fields.created : since.created);
    } catch (error) {
      if (isConsentError(error)) throw error;
      failed = true;
      return null;
    }
  });
  return { entries: per.filter(Boolean), capped: found.capped, failed };
};

// (d) Past the due date, or given to somebody and left alone.
const late = async (project) => {
  const found = await search(
    `${project} AND (duedate < startOfDay() OR (assignee IS NOT EMPTY AND updated <= -${STALE_DAYS}d)) `
      + 'ORDER BY created ASC',
    ['summary', 'assignee', 'reporter', 'duedate', 'updated']);
  const at = Date.now();
  const entries = found.issues.flatMap((issue) => {
    const f = issue.fields ?? {};
    const waiter = human(f.reporter);
    const actor = human(f.assignee);
    if (!waiter || waiter.id === actor?.id) return [];
    const due = f.duedate ? Date.parse(f.duedate) + DAY : NaN;
    const touched = Date.parse(f.updated);
    const overdue = due < at;
    const stale = Boolean(actor) && at - touched >= STALE_DAYS * DAY;
    if (!overdue && !stale) return [];
    const useDue = overdue && !(stale && touched < due);
    return [entry(actor, waiter, 'late', issue.key, f.summary,
      new Date(useDue ? due : touched).toISOString(), { overdue: useDue })];
  });
  return { entries, capped: found.capped };
};

const within = (promise, ms) => {
  let timer;
  const tooSlow = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Jira took too long.')), ms);
  });
  return Promise.race([promise, tooSlow]).finally(() => clearTimeout(timer));
};

const team = async ({ projectKey } = {}, { deadline = DEADLINE } = {}) => {
  if (typeof projectKey !== 'string' || !PROJECT_KEY_RE.test(projectKey)) {
    throw new InputError('Pick a project from the list.');
  }
  const started = Date.now();
  let type = null;
  try {
    type = (await within(get(route`/rest/api/3/project/${projectKey}`, 'Project'), deadline / 3))
      ?.projectTypeKey ?? null;
  } catch (error) {
    if (isConsentError(error)) throw error;
    if (error?.status === 404) throw new InputError("Jira won't show you that project.");
  }
  const project = `project = "${projectKey}" AND statusCategory != Done`;
  // When Jira won't say what kind of project it is, ask everything.
  const sources = !type || type === 'service_desk'
    ? [approvals, blockers, unanswered, late] : [blockers, late];
  const left = Math.max(1, deadline - (Date.now() - started));
  const settled = await Promise.allSettled(sources.map((source) => within(source(project), left)));
  for (const r of settled) if (r.status === 'rejected' && isConsentError(r.reason)) throw r.reason;
  const ok = settled.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length) throw settled[0].reason;
  return {
    ...groupByHolder(ok.flatMap((r) => r.entries)),
    partial: ok.length < sources.length || ok.some((r) => r.failed),
    capped: ok.some((r) => r.capped),
  };
};

module.exports = { projects, team };
