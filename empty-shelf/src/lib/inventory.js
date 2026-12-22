'use strict';

// Read-only server side of the Inventory tab. Runs as the signed-in person, writes nothing.
const api = require('@forge/api').default;
const { route } = require('@forge/api');

const { WINDOW_DAYS, DAY_MS, summarize } = require('./audit');
const {
  APP_LABEL,
  findProjectId,
  hasValidStoredOwnership,
  matchesOwnedIssueData,
  validateProjectKey,
} = require('./jira');
const { readAllBinRecords, readShelf } = require('./reservations');

const PAGE_SIZE = 100;
const MAX_TICKETS = 300;
const MAX_PAGES = 12;
const BUDGET_MS = 14000; // for all Jira reads together, well inside the 20 second limit

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR';

// An answer that has not come by the deadline counts as no answer.
const before = (deadline, promise) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), Math.max(0, deadline - Date.now()));
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

// The ticket opens with "The system says N." A zero means nothing was wrong with the number.
const saidNone = (description) => /The system says 0\./.test(JSON.stringify(description?.content?.[0] ?? ''));

const binOfLabels = (labels) =>
  (Array.isArray(labels) ? labels : []).find((l) => typeof l === 'string' && l.startsWith('es-bin-'))?.slice(7);

const searchTickets = async (projectKey, deadline) => {
  const jql =
    `project = "${projectKey}" AND labels = "${APP_LABEL}" AND created >= -${WINDOW_DAYS}d ORDER BY created DESC`;
  const tickets = [];
  let token;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let body;
    try {
      const response = await before(
        deadline,
        api.asUser().requestJira(route`/rest/api/3/search/jql`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jql,
            fields: ['labels', 'created', 'description'],
            maxResults: Math.min(PAGE_SIZE, MAX_TICKETS - tickets.length),
            ...(token ? { nextPageToken: token } : {}),
          }),
        }),
      );
      body = response.ok ? await before(deadline, response.json()) : null;
    } catch (error) {
      if (isConsentError(error)) throw error;
      body = null;
    }
    if (!Array.isArray(body?.issues)) return { tickets, failed: true, capped: false };
    tickets.push(...body.issues.slice(0, MAX_TICKETS - tickets.length));
    token = body.nextPageToken;
    if (!token || body.isLast === true) return { tickets, failed: false, capped: false };
    if (tickets.length >= MAX_TICKETS) break;
  }
  return { tickets, failed: false, capped: true };
};

// The count ticket of one waiting bin, fetched by id so a fresh one never waits for search.
const readTicket = async ({ filing, projectId, projectKey, binId }, deadline) => {
  try {
    const response = await before(
      deadline,
      api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${filing.issueId}?fields=project,labels,status,reporter,created`, {
          headers: { Accept: 'application/json' },
        }),
    );
    if (response.status === 403 || response.status === 404) return { ticket: 'hidden' };
    if (!response.ok) return { ticket: 'unread' };
    const data = await before(deadline, response.json());
    const owned = matchesOwnedIssueData(data, {
      projectId,
      projectKey,
      binId,
      attemptToken: filing.attemptToken,
      expectedId: filing.issueId,
    });
    if (!owned) return { ticket: 'hidden' };
    return {
      ticket: data.fields.status?.statusCategory?.key === 'done' ? 'closed' : 'open',
      ticketKey: data.key,
      by: data.fields.reporter?.displayName || null,
      data,
    };
  } catch (error) {
    if (isConsentError(error)) throw error;
    return { ticket: 'unread' };
  }
};

const getInventory = async ({ projectKey }) => {
  const key = validateProjectKey(projectKey);
  const deadline = Date.now() + BUDGET_MS;
  const projectId = await findProjectId(key);
  const shelf = await readShelf(projectId);
  const records = await readAllBinRecords(projectId, shelf.bins);
  const shelved = shelf.bins.map((bin, i) => ({ bin, record: records[i] }));
  const waitingBins = shelved.filter(({ record }) => record.observedStatus === 'empty_unverified');

  const [search, read] = await Promise.all([
    searchTickets(key, deadline),
    Promise.all(
      waitingBins.map(({ bin, record }) => {
        const filing = record.data.filing;
        const owned = hasValidStoredOwnership(filing, { projectId, binId: bin.binId, cycle: record.cycle });
        return owned
          ? readTicket({ filing, projectId, projectKey: key, binId: bin.binId }, deadline)
          : { ticket: 'none' };
      }),
    ),
  ]);

  const waiting = waitingBins.map(({ bin, record }, i) => {
    const { data, ...seen } = read[i];
    return {
      binId: bin.binId,
      label: bin.label,
      systemSays: record.recordedStock,
      since: record.data.flaggedAt || data?.fields?.created || null,
      by: null,
      ticketKey: null,
      ...seen,
      // A count somebody pressed that has not finished syncing is not "closed without a count".
      unfinished: Boolean(record.data.resolution && ['pending_sync', 'in_progress'].includes(record.data.resolution.state)),
    };
  });

  const byId = new Map(search.tickets.map((t) => [String(t.id), t]));
  // Search can lag a ticket that was raised a moment ago.
  read.forEach(({ data }, i) => {
    if (data && !byId.has(String(data.id)) && waitingBins[i].record.recordedStock > 0) byId.set(String(data.id), data);
  });
  const since = Date.now() - WINDOW_DAYS * DAY_MS;
  const flags = [...byId.values()]
    .filter((t) => binOfLabels(t.fields?.labels) && !saidNone(t.fields?.description))
    .map((t) => ({ binId: binOfLabels(t.fields.labels), at: t.fields.created }))
    .filter((f) => Date.parse(f.at) >= since);

  const outcomes = {};
  for (const { bin, record } of shelved) {
    const last = record.data.lastResolution;
    if (last) outcomes[bin.binId] = { outcome: last.outcome, at: last.resolvedAt };
  }

  return {
    projectKey: key,
    ...summarize({ waiting, flags, bins: shelf.bins, outcomes }),
    capped: search.capped,
    historyMissing: search.failed,
    ticketsMissing: read.some((r) => r.ticket === 'unread'),
  };
};

module.exports = { MAX_TICKETS, getInventory };
