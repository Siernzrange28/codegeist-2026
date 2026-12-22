'use strict';

const api = require('@forge/api').default;
const { route } = require('@forge/api');

const { adfToPlainText, makeSnippet, normalizeText, plainTextToAdf } = require('./adf');
const { InputError, jqlQuote } = require('./validate');

const SEARCH_FIELDS = ['summary', 'description', 'reporter', 'created', 'status', 'assignee'];
const MAX_OPEN_TICKETS = 200;
const PAGE_SIZE = 100;

function isConsentError(error) {
  return error?.name === 'NEEDS_AUTHENTICATION_ERR';
}

function firstName(displayName) {
  const clean = typeof displayName === 'string' ? displayName.trim() : '';
  if (!clean) return 'there';
  const part = clean.split(/\s+/)[0];
  return part || 'there';
}

function avatarFrom(user) {
  if (!user?.avatarUrls) return null;
  return user.avatarUrls['48x48'] || user.avatarUrls['32x32'] || user.avatarUrls['24x24'] || null;
}

function mapIssueToTicket(issue) {
  const fields = issue?.fields || {};
  const reporter = fields.reporter || null;
  const assignee = fields.assignee || null;
  const descriptionText = normalizeText(fields.description);
  const summary = typeof fields.summary === 'string' ? fields.summary.trim() : '';
  const name = typeof reporter?.displayName === 'string' ? reporter.displayName.trim() : '';

  return {
    key: issue.key,
    id: String(issue.id ?? ''),
    summary,
    snippet: makeSnippet(descriptionText || summary, 140),
    person: {
      id: reporter?.accountId ? String(reporter.accountId) : '',
      name: name || 'Unknown',
      first: firstName(name),
      avatar: avatarFrom(reporter),
    },
    created: fields.created ? new Date(fields.created).toISOString() : new Date(0).toISOString(),
    status: fields.status?.name || 'Open',
    assignee: assignee
      ? {
          id: assignee.accountId ? String(assignee.accountId) : '',
          name: typeof assignee.displayName === 'string' ? assignee.displayName.trim() : 'Unknown',
          avatar: avatarFrom(assignee),
        }
      : null,
    _description: descriptionText,
  };
}

function stripInternalTicketFields(ticket) {
  const { _description, ...pub } = ticket;
  return pub;
}

async function requestJson(pathRoute, options = {}) {
  const response = await api.asUser().requestJira(pathRoute, {
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { ok: response.ok, status: response.status, data };
}

async function getMyself() {
  const res = await requestJson(route`/rest/api/3/myself`);
  if (!res.ok) {
    throw new InputError('Could not confirm your Jira account. Refresh and try again.');
  }
  return {
    accountId: String(res.data?.accountId || ''),
    displayName: typeof res.data?.displayName === 'string' ? res.data.displayName.trim() : 'Agent',
    avatar: avatarFrom(res.data),
  };
}

async function getProject(projectKey) {
  const res = await requestJson(route`/rest/api/3/project/${projectKey}`);
  if (res.status === 404) {
    throw new InputError(`Project ${projectKey} was not found or you do not have access to it.`);
  }
  if (!res.ok) {
    throw new InputError('Could not load this Jira project. Refresh and try again.');
  }
  return {
    key: res.data?.key || projectKey,
    name: typeof res.data?.name === 'string' && res.data.name.trim() ? res.data.name.trim() : projectKey,
  };
}

async function isProjectAdmin(projectKey) {
  try {
    const res = await requestJson(
      route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS`,
    );
    if (!res.ok) return false;
    return Boolean(res.data?.permissions?.ADMINISTER_PROJECTS?.havePermission);
  } catch (error) {
    if (isConsentError(error)) throw error;
    return false;
  }
}

async function searchTickets(jql, limit = MAX_OPEN_TICKETS) {
  const collected = [];
  let nextPageToken;

  while (collected.length < limit) {
    const body = {
      jql,
      fields: SEARCH_FIELDS,
      maxResults: Math.min(PAGE_SIZE, limit - collected.length),
    };
    if (nextPageToken) body.nextPageToken = nextPageToken;

    const res = await requestJson(route`/rest/api/3/search/jql`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new InputError('Could not load open tickets from Jira. Refresh and try again.');
    }
    const issues = Array.isArray(res.data?.issues) ? res.data.issues : [];
    for (const issue of issues) {
      collected.push(mapIssueToTicket(issue));
    }
    nextPageToken = res.data?.nextPageToken;
    if (!nextPageToken || issues.length === 0 || res.data?.isLast === true) break;
  }

  return collected;
}

async function fetchOpenTickets(projectKey) {
  const quoted = jqlQuote(projectKey);
  const recentJql = `project = ${quoted} AND statusCategory != Done AND created >= -30d ORDER BY created DESC`;
  const recent = await searchTickets(recentJql, MAX_OPEN_TICKETS);
  if (recent.length > 0) return recent;

  const fallbackJql = `project = ${quoted} AND statusCategory != Done ORDER BY created DESC`;
  return searchTickets(fallbackJql, MAX_OPEN_TICKETS);
}

// When each ticket came in, for the ones this person can see. Jira turns down a whole search when
// one key in it is gone, so a refused batch is split until the bad key is on its own.
async function fetchCreated(keys, { budgetMs = 14000 } = {}) {
  const created = new Map();
  const who = new Map();
  // Ordinary orders ("a second monitor") are not things that break.
  const requests = new Set();
  const deadline = Date.now() + budgetMs;
  let calls = 0;
  let missed = false;

  const search = async (batch) => {
    const left = deadline - Date.now();
    if (left <= 0 || calls >= 60) {
      missed = true;
      return;
    }
    calls += 1;
    let timer;
    let res;
    try {
      res = await Promise.race([
        requestJson(route`/rest/api/3/search/jql`, {
          method: 'POST',
          body: JSON.stringify({
            jql: `key in (${batch.map(jqlQuote).join(', ')})`,
            fields: ['created', 'reporter', 'issuetype'],
            maxResults: PAGE_SIZE,
          }),
        }),
        new Promise((done) => {
          timer = setTimeout(() => done({ ok: false, status: 0 }), left);
        }),
      ]);
    } catch (error) {
      if (isConsentError(error)) throw error;
      res = { ok: false, status: 0 };
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) {
      for (const issue of res.data?.issues || []) {
        if (issue.fields?.created) created.set(issue.key, issue.fields.created);
        if (issue.fields?.reporter?.accountId) who.set(issue.key, issue.fields.reporter.accountId);
        if (isServiceRequest(issue.fields?.issuetype?.name)) requests.add(issue.key);
      }
    } else if (res.status !== 400) {
      missed = true;
    } else if (batch.length > 1) {
      const half = Math.ceil(batch.length / 2);
      await Promise.all([search(batch.slice(0, half)), search(batch.slice(half))]);
    }
  };

  const batches = [];
  for (let i = 0; i < keys.length; i += PAGE_SIZE) batches.push(keys.slice(i, i + PAGE_SIZE));
  await Promise.all(batches.map(search));
  return { created, who, requests, missed };
}

// Jira Service Management names it "Service Request" or "[System] Service request".
const isServiceRequest = (name) => /service request/i.test(String(name || '')) && !/incident/i.test(String(name));

async function fetchIssueMeta(key) {
  const res = await requestJson(route`/rest/api/3/issue/${key}?fields=reporter,status`);
  if (res.status === 404) {
    return { ok: false, why: 'Ticket not found or you no longer have access to it.' };
  }
  if (!res.ok) {
    return { ok: false, why: 'Could not read this ticket from Jira.' };
  }
  const reporter = res.data?.fields?.reporter || null;
  const status = res.data?.fields?.status || null;
  return {
    ok: true,
    first: firstName(reporter?.displayName),
    prevStatus: status?.name || null,
    statusCategory: status?.statusCategory?.key || null,
  };
}

function looksLikeNotServiceRequest(res) {
  if (res.status === 404) return true;
  if (res.status !== 400 && res.status !== 403) return false;
  const msg = JSON.stringify(res.data || '').toLowerCase();
  return (
    msg.includes('not a service') ||
    msg.includes('servicedesk') ||
    msg.includes('customer request') ||
    msg.includes('request does not exist')
  );
}

async function addComment(key, text) {
  // Try JSM public comment first so customers see the reply on the portal.
  const sdRes = await requestJson(route`/rest/servicedeskapi/request/${key}/comment`, {
    method: 'POST',
    body: JSON.stringify({ body: text, public: true }),
  });
  if (sdRes.ok) {
    return {
      ok: true,
      commentId: sdRes.data?.id ? String(sdRes.data.id) : null,
      isServiceRequest: true,
    };
  }
  if (!looksLikeNotServiceRequest(sdRes)) {
    return {
      ok: false,
      unsure: sdRes.status >= 500,
      why:
        sdRes.status === 403
          ? 'You do not have permission to comment on this ticket.'
          : 'Jira did not accept the comment on this ticket.',
    };
  }

  // Fallback for regular Jira issues (not backed by a service desk request).
  const v3Res = await requestJson(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    body: JSON.stringify({ body: plainTextToAdf(text) }),
  });
  if (!v3Res.ok) {
    return {
      ok: false,
      unsure: v3Res.status >= 500,
      why:
        v3Res.status === 403
          ? 'You do not have permission to comment on this ticket.'
          : v3Res.status === 404
            ? 'Ticket not found or you no longer have access to it.'
            : 'Jira did not accept the comment on this ticket.',
    };
  }
  return {
    ok: true,
    commentId: v3Res.data?.id ? String(v3Res.data.id) : null,
    isServiceRequest: false,
  };
}

function normalizeComparable(value) {
  return adfToPlainText(value).replace(/\s+/g, ' ').trim();
}

async function findCommentSince(key, { text, authorId, sinceIso }) {
  const wantText = normalizeComparable(text);
  const sinceMs = sinceIso ? Date.parse(sinceIso) - 2000 : null; // the two clocks differ a little
  let startAt = 0;
  const maxResults = 100;

  while (true) {
    const res = await requestJson(
      route`/rest/api/3/issue/${key}/comment?startAt=${startAt}&maxResults=${maxResults}`,
    );
    if (!res.ok) return { ok: false, found: null };
    const list = Array.isArray(res.data?.comments) ? res.data.comments : [];
    for (const comment of list) {
      const createdMs = comment.created ? Date.parse(comment.created) : null;
      if (sinceMs !== null && Number.isFinite(createdMs) && createdMs < sinceMs) {
        continue;
      }
      if (authorId && comment.author?.accountId && String(comment.author.accountId) !== authorId) {
        continue;
      }
      if (normalizeComparable(comment.body) === wantText) {
        return { ok: true, found: { id: comment.id ? String(comment.id) : null } };
      }
    }
    const total = Number.isFinite(res.data?.total) ? res.data.total : list.length;
    startAt += list.length;
    if (list.length === 0 || startAt >= total) break;
  }
  return { ok: true, found: null };
}

// "Cancelled" and "Duplicate" count as done in Jira too. A fixed ticket must never end up there.
const NOT_FIXED = /cancel|declin|reject|won'?t|duplicate|withdraw|cannot|can't/i;

function pickCloseTransition(transitions) {
  const doneTransitions = (Array.isArray(transitions) ? transitions : []).filter(
    (t) =>
      t?.to?.statusCategory?.key === 'done' &&
      !NOT_FIXED.test(`${t.name ?? ''} ${t.to.name ?? ''}`),
  );
  if (doneTransitions.length === 0) return null;

  const preferredOrder = ['resolve', 'resolved', 'done'];
  for (const want of preferredOrder) {
    const exact = doneTransitions.find((t) => String(t.name || '').trim().toLowerCase() === want);
    if (exact) return exact;
  }
  return doneTransitions[0];
}

function pickResolutionName(transition) {
  const field = transition?.fields?.resolution;
  if (!field || !field.required) return null;
  const allowed = Array.isArray(field.allowedValues) ? field.allowedValues : [];
  if (allowed.length === 0) return null;
  const preferred = ['Done', 'Resolved', 'Fixed'];
  for (const name of preferred) {
    const hit = allowed.find((opt) => opt?.name === name);
    if (hit) return hit.name;
  }
  return allowed.find((opt) => opt?.name && !NOT_FIXED.test(opt.name))?.name || null;
}

async function closeTicket(key) {
  const listRes = await requestJson(
    route`/rest/api/3/issue/${key}/transitions?expand=transitions.fields`,
  );
  if (!listRes.ok) {
    return { closed: false, why: 'Comment posted, but could not check close options for this ticket.' };
  }
  const chosen = pickCloseTransition(listRes.data?.transitions);
  if (!chosen) {
    return { closed: false, why: 'Comment posted, but this ticket has no transition to Done.' };
  }

  const body = { transition: { id: String(chosen.id) } };
  const resolutionName = pickResolutionName(chosen);
  if (resolutionName) {
    body.fields = { resolution: { name: resolutionName } };
  }

  const postRes = await requestJson(route`/rest/api/3/issue/${key}/transitions`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  if (!postRes.ok) {
    return {
      closed: false,
      why: 'Comment posted, but Jira would not close this ticket.',
    };
  }
  return { closed: true, transitionName: chosen.name };
}

async function deleteComment(key, commentId) {
  const res = await requestJson(route`/rest/api/3/issue/${key}/comment/${commentId}`, {
    method: 'DELETE',
  });
  if (res.ok || res.status === 204) {
    return { deleted: true };
  }
  // Already gone is what we wanted.
  if (res.status === 404) return { deleted: true };
  if (res.status === 403) {
    return { deleted: false, why: 'You do not have permission to delete this comment.' };
  }
  return { deleted: false, why: 'Jira could not delete this comment.' };
}

async function reopenTicket(key, prevStatusName) {
  if (!prevStatusName) return { reopened: false, why: 'Previous status was not recorded.' };
  const listRes = await requestJson(route`/rest/api/3/issue/${key}/transitions`);
  if (!listRes.ok) {
    return { reopened: false, why: 'Could not check transitions to reopen this ticket.' };
  }
  const want = String(prevStatusName).trim().toLowerCase();
  const steps = listRes.data?.transitions || [];
  // Many help desks have no way straight back to "Open". Any step that opens it again will do.
  const chosen =
    steps.find((t) => String(t?.to?.name || '').trim().toLowerCase() === want) ??
    steps.find((t) => t?.to?.statusCategory?.key === 'new') ??
    steps.find((t) => t?.to?.statusCategory?.key === 'indeterminate');
  if (!chosen) {
    return { reopened: false, why: 'Jira has no step that opens this ticket again.' };
  }
  const postRes = await requestJson(route`/rest/api/3/issue/${key}/transitions`, {
    method: 'POST',
    body: JSON.stringify({ transition: { id: String(chosen.id) } }),
  });
  if (!postRes.ok) {
    return { reopened: false, why: `Could not move ticket back to "${prevStatusName}".` };
  }
  return { reopened: true };
}

module.exports = {
  addComment,
  closeTicket,
  deleteComment,
  fetchCreated,
  fetchIssueMeta,
  fetchOpenTickets,
  findCommentSince,
  firstName,
  getMyself,
  getProject,
  isConsentError,
  isProjectAdmin,
  mapIssueToTicket,
  pickCloseTransition,
  pickResolutionName,
  reopenTicket,
  stripInternalTicketFields,
};
