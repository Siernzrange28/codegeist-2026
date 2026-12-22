'use strict';

// Jira REST v3 integration for Empty Shelf.
// Always runs as the current Jira user (api.asUser()), never api.asApp(), so project permissions apply.
// NeedsAuthenticationError is always propagated so Forge can prompt the user for consent.
// Ownership of every Jira issue is proved from a stored app-created (issueId, cycle, projectId, binId, attemptToken)
// record AND verified on fresh GET (id, project, app+bin+attempt labels) before any comment or status transition.
// Raw Jira response bodies and raw internal error strings are never echoed to callers.
const api = require('@forge/api').default;
const { route } = require('@forge/api');

const { descriptionFor, resolutionCommentFor, summaryFor } = require('./adf');
const { SYNTHETIC_CATALOG, describeTargetImpact, findCatalogBin } = require('./solver');
const { describeLineErrors, isSameBin, parseShelfText } = require('./shelf');
const { CLOSET_BINS } = require('./closet');
const {
  IDLE_OWNER,
  RUN_OVER_MS,
  StorageError,
  UNCERTAIN_SETTLE_MS,
  appendAudit,
  casBinRecord,
  casShelf,
  commentRetryOpensAt,
  isCommentRetrySettled,
  isStalePending,
  newAttemptToken,
  newOwnerId,
  overridable,
  readAllBinRecords,
  readAudit,
  readBinRecord,
  readShelf,
  retryOpensAt,
} = require('./reservations');

class InputError extends Error {}

const APP_LABEL = 'empty-shelf';
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,254}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const ISSUE_ID = /^\d+$/;
const ATTEMPT_TOKEN = /^[a-f0-9]{16}$/;
// Standard level-0 types suitable for Jira Business Teams and Software projects. Never Epic or Sub-task.
const ALLOWED_TYPES = ['task', 'bug', 'defect', 'story'];
const SENT_FIELDS = ['project', 'issuetype', 'summary', 'description', 'labels'];
const SEARCH_PAGE_LIMIT = 5;
const COMMENT_PAGE_LIMIT = 100;
const MAX_COMMENT_PAGES = 20;

const binLabel = (binId) => `es-bin-${String(binId).trim().toLowerCase()}`;
const attemptLabel = (token) => `es-req-${String(token).trim().toLowerCase()}`;
const commentMarker = (token) => `es-res-${String(token).trim().toLowerCase()}`;
const jsonHeaders = { Accept: 'application/json', 'Content-Type': 'application/json' };

const SETTLE_SECONDS = Math.round(UNCERTAIN_SETTLE_MS / 1000);
const RUN_OVER_MINUTES = Math.round(RUN_OVER_MS / 60000);

const RUNNING_MSG =
  `Another count request for this bin is currently syncing or was cut off. Nothing new was sent. ` +
  `Refresh in a moment or wait for the ${RUN_OVER_MINUTES}-minute lock window before retrying.`;
const SETTLING_MSG =
  `An earlier count request for this bin received an ambiguous Jira response, so an issue may already exist. ` +
  `No automatic retry was sent. Wait for the ${SETTLE_SECONDS}-second server-side settling window before checking Jira and confirming a manual retry ` +
  `(true Jira search index lag can still delay visibility).`;
const UNRESOLVED_MSG =
  'An earlier count request for this bin has no verified Jira response after the settling period, so an issue may still exist ' +
  '(true Jira search index lag or restricted permissions can hide an already-created ticket). ' +
  'Nothing new was sent. Check Jira manually, then confirm retry bound to this attempt and cycle only if no count request exists.';
const CHECK_JIRA_MSG =
  `The Jira count request may or may not have been created. No automatic retry was sent; wait ${SETTLE_SECONDS} seconds for Jira indexing to settle and check Jira before confirming a manual retry.`;
const POSSIBLE_DUPLICATE = 'possible duplicate, check Jira';
const STALE_STATE_MSG = 'This bin moved to a different count cycle in another session. Refreshed to current state.';
const SHELF_CHANGED_MSG = 'The shelf was changed in another session. Refreshed to current bins.';
const SHELF_MOVED_MSG = 'The shelf changed since this screen loaded it. Nothing was saved. Refresh and try again.';
const NOT_ADMIN_MSG = 'Only an administrator of this project can change its shelf. Nothing was saved.';
const IN_PROGRESS_MSG =
  `Another update for this bin is currently syncing with Jira or did not finish saving to Forge storage. ` +
  `Wait a moment and refresh (locks expire after ${RUN_OVER_MINUTES} minutes for safe retry without duplicating comments).`;
const OWNERSHIP_MISMATCH_MSG =
  'The linked Jira count request was moved, renamed, or had its labels changed; Empty Shelf will not modify it.';

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR';

const retryAnswer = (attemptRecord, cycle) => {
  const boundCycle = Number.isInteger(attemptRecord?.cycle) ? attemptRecord.cycle : cycle;
  if (overridable(attemptRecord)) {
    return {
      retryAllowed: true,
      unresolvedAttempt: attemptRecord.attempt,
      ...(Number.isInteger(boundCycle) ? { unresolvedCycle: boundCycle } : {}),
    };
  }
  return {
    retryAllowed: false,
    retryAt: new Date(retryOpensAt(attemptRecord)).toISOString(),
    activeAttempt: attemptRecord.attempt,
    ...(Number.isInteger(boundCycle) ? { activeCycle: boundCycle } : {}),
  };
};

const unresolvedDetails = (attemptRecord, cycle) => {
  const canRetry = overridable(attemptRecord);
  const error =
    attemptRecord?.state === 'uncertain'
      ? canRetry
        ? UNRESOLVED_MSG
        : SETTLING_MSG
      : canRetry
        ? UNRESOLVED_MSG
        : RUNNING_MSG;
  return {
    error,
    ...retryAnswer(attemptRecord, cycle),
  };
};

const validateProjectKey = (projectKey) => {
  if (typeof projectKey !== 'string' || !PROJECT_KEY.test(projectKey)) {
    throw new InputError('Open Empty Shelf inside a Jira project to sync count requests.');
  }
  return projectKey;
};

const validateExpectedCycle = (expectedCycle) => {
  if (!Number.isInteger(expectedCycle) || expectedCycle < 0) {
    throw new InputError('expectedCycle must be a non-negative integer.');
  }
  return expectedCycle;
};

const validateOptionalBoolean = (value, name) => {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throw new InputError(`${name} must be a boolean.`);
  }
  return value;
};

const normalizeLang = (lang) => (lang === 'es' ? 'es' : 'en');

const extractAdfText = (node) => {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(extractAdfText).join(' ');
  if (typeof node !== 'object') return '';
  const own = typeof node.text === 'string' ? node.text : '';
  const nested = Array.isArray(node.content) ? node.content.map(extractAdfText).join(' ') : '';
  return own && nested ? `${own} ${nested}` : own || nested;
};

const safeAudit = async (projectId, entry) => {
  try {
    await appendAudit(projectId, entry);
    return true;
  } catch {
    console.warn('Empty Shelf audit update failed');
    return false;
  }
};

const findProjectId = async (projectKey) => {
  let response;
  try {
    response = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, {
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    if (isConsentError(error)) throw error;
    throw new InputError('Could not connect to Jira to load the project. Refresh and try again.');
  }
  if (!response.ok) {
    throw new InputError(`Could not load Jira project ${projectKey} (HTTP ${response.status}).`);
  }
  const body = await response.json().catch(() => null);
  if (!body?.id) {
    throw new InputError(`Project ${projectKey} returned no valid id.`);
  }
  return String(body.id);
};

const readAll = async (pageAt, pick) => {
  const entries = [];
  for (;;) {
    let response;
    try {
      response = await api
        .asUser()
        .requestJira(pageAt(entries.length), { headers: { Accept: 'application/json' } });
    } catch (error) {
      if (isConsentError(error)) throw error;
      throw new InputError('Could not read Jira create metadata. Nothing was sent to Jira.');
    }
    if (!response.ok) {
      throw new InputError(`Could not read Jira create metadata (HTTP ${response.status}). Nothing was sent to Jira.`);
    }
    const body = await response.json().catch(() => ({}));
    const page = pick(body) ?? [];
    entries.push(...page);
    if (!page.length || entries.length >= (body.total ?? 0)) {
      return entries;
    }
  }
};

const pageOf = (startAt) => new URLSearchParams({ startAt, maxResults: 200 });

const findIssueTypes = async (projectKey) => {
  const types = await readAll(
    (startAt) => route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes?${pageOf(startAt)}`,
    (body) => body.issueTypes,
  );
  const standard = types.filter(
    (type) => !type.subtask && (type.hierarchyLevel === undefined || type.hierarchyLevel === null || type.hierarchyLevel === 0),
  );
  const allowed = ALLOWED_TYPES.flatMap((name) =>
    standard.filter((type) => String(type.name || '').toLowerCase() === name),
  );
  if (!allowed.length) {
    throw new InputError(
      `Project ${projectKey} has no standard Task, Bug, Defect or Story issue type. No count request was created.`,
    );
  }
  return allowed;
};

const screenProblems = async (projectKey, issueType) => {
  const fields = await readAll(
    (startAt) =>
      route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes/${issueType.id}?${pageOf(startAt)}`,
    (body) => body.fields ?? body.results,
  );
  const idOf = (field) => field.fieldId ?? field.key;
  const demanded = fields
    .filter((field) => field.required && !field.hasDefaultValue)
    .filter((field) => !SENT_FIELDS.includes(idOf(field)))
    .map((field) => field.name ?? idOf(field));
  const absent = ['labels', 'description'].filter(
    (name) => !fields.some((field) => idOf(field) === name),
  );
  return [
    demanded.length && `required fields Empty Shelf does not fill: ${demanded.join(', ')}`,
    absent.length && `not on the create screen: ${absent.join(', ')}`,
  ].filter(Boolean);
};

const chooseIssueType = async (projectKey) => {
  const refused = [];
  for (const issueType of await findIssueTypes(projectKey)) {
    const problems = await screenProblems(projectKey, issueType);
    if (!problems.length) {
      return issueType;
    }
    refused.push(`issue type ${issueType.name} cannot accept count requests: ${problems.join('; ')}`);
  }
  throw new InputError(`Project ${projectKey}: ${refused.join('. Also ')}. No count request was created.`);
};

// Proves that stored KVS metadata describes a genuine app-created issue for this exact project, bin, and cycle.
const hasValidStoredOwnership = (filing, { projectId, binId, cycle }) =>
  Boolean(
    filing &&
      typeof filing === 'object' &&
      filing.createdByApp === true &&
      typeof filing.issueId === 'string' &&
      ISSUE_ID.test(filing.issueId) &&
      typeof filing.issueKey === 'string' &&
      ISSUE_KEY.test(filing.issueKey) &&
      filing.projectId === projectId &&
      filing.binId === binId &&
      filing.cycle === cycle &&
      typeof filing.attemptToken === 'string' &&
      ATTEMPT_TOKEN.test(filing.attemptToken),
  );

const matchesOwnedIssueData = (data, { projectId, projectKey, binId, attemptToken, expectedId }) => {
  const id = String(data?.id ?? '');
  if (!ISSUE_ID.test(id)) return false;
  if (expectedId && id !== String(expectedId)) return false;
  if (typeof data?.key !== 'string' || !ISSUE_KEY.test(data.key)) return false;
  const proj = data?.fields?.project;
  if (String(proj?.id ?? '') !== String(projectId) || proj?.key !== projectKey) return false;
  const labels = Array.isArray(data?.fields?.labels) ? data.fields.labels : [];
  if (!labels.includes(APP_LABEL)) return false;
  if (!labels.includes(binLabel(binId))) return false;
  if (!labels.includes(attemptLabel(attemptToken))) return false;
  return true;
};

// Fresh GET by immutable Jira issue ID verifying project, app+bin+attempt labels, and user visibility.
// Never echoes raw Jira response bodies or hidden issue keys/IDs.
const inspectOwnedIssue = async ({ filing, projectId, projectKey, binId }) => {
  let response;
  try {
    response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${filing.issueId}?fields=project,labels,status,summary`, {
        headers: { Accept: 'application/json' },
      });
  } catch (error) {
    if (isConsentError(error)) throw error;
    return { state: 'lookup_failed', error: 'Could not verify the Jira count request right now.' };
  }
  if (response.ok) {
    const data = await response.json().catch(() => null);
    if (
      !matchesOwnedIssueData(data, {
        projectId,
        projectKey,
        binId,
        attemptToken: filing.attemptToken,
        expectedId: filing.issueId,
      })
    ) {
      return { state: 'ownership_mismatch', reason: OWNERSHIP_MISMATCH_MSG };
    }
    return {
      state: 'visible',
      id: String(data.id),
      key: data.key,
      statusName: data?.fields?.status?.name ?? null,
      statusCategory: data?.fields?.status?.statusCategory?.key ?? null,
    };
  }
  if (response.status === 403 || response.status === 404) {
    return { state: 'hidden', reason: 'already filed (deleted or not visible to your account)' };
  }
  return {
    state: 'lookup_failed',
    error: `Jira returned HTTP ${response.status} while verifying the count request.`,
  };
};

// Strictly verifies whether a Jira issue was created by THIS app's exact attemptToken.
// Fails closed on unreadable, malformed, inconsistent, paginated, or hidden/unverifiable 200 searches.
// Never trusts generic labels without the unique app-generated attemptToken.
const findOwnedAttemptIssue = async ({ projectKey, projectId, binId, attemptToken }) => {
  if (typeof attemptToken !== 'string' || !ATTEMPT_TOKEN.test(attemptToken)) {
    return { ok: false, error: 'Stored attempt identity is malformed; refusing to retry without manual Jira verification.' };
  }
  const requiredLabels = [APP_LABEL, binLabel(binId), attemptLabel(attemptToken)];
  const jql =
    `project = "${projectKey}" AND labels = "${APP_LABEL}" AND labels = "${binLabel(binId)}" ` +
    `AND labels = "${attemptLabel(attemptToken)}" ORDER BY created ASC`;

  let response;
  try {
    response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        jql,
        maxResults: SEARCH_PAGE_LIMIT,
        fields: ['project', 'labels', 'status', 'summary'],
      }),
    });
  } catch (error) {
    if (isConsentError(error)) throw error;
    return { ok: false, error: 'Could not query Jira to check the earlier count request.' };
  }
  if (!response.ok) {
    return { ok: false, error: `Jira search failed (HTTP ${response.status}).` };
  }

  let body;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      error: 'Jira search returned an unreadable 200 response. Refusing to retry automatically; check Jira manually.',
    };
  }

  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.issues)) {
    return {
      ok: false,
      error: 'Jira search returned a malformed 200 response without a valid issues list. Refusing to retry automatically.',
    };
  }
  if (Array.isArray(body.errorMessages) && body.errorMessages.length > 0) {
    return {
      ok: false,
      error: 'Jira search returned error messages on HTTP 200. Refusing to retry automatically; check Jira manually.',
    };
  }
  if (body.errors && typeof body.errors === 'object' && Object.keys(body.errors).length > 0) {
    return {
      ok: false,
      error: 'Jira search returned field errors on HTTP 200. Refusing to retry automatically; check Jira manually.',
    };
  }
  if (body.warningMessages !== undefined && body.warningMessages !== null) {
    if (!Array.isArray(body.warningMessages) || body.warningMessages.length > 0) {
      return {
        ok: false,
        error:
          'Jira search returned warning messages on HTTP 200 (results may be partial). Refusing to retry automatically; check Jira manually.',
      };
    }
  }
  if (body.isLast !== undefined && typeof body.isLast !== 'boolean') {
    return {
      ok: false,
      error: 'Jira search returned a malformed pagination flag. Refusing to retry automatically.',
    };
  }
  if (body.nextPageToken !== undefined && body.nextPageToken !== null && typeof body.nextPageToken !== 'string') {
    return {
      ok: false,
      error: 'Jira search returned a malformed pagination token. Refusing to retry automatically.',
    };
  }
  if (body.total !== undefined && (!Number.isInteger(body.total) || body.total < 0)) {
    return {
      ok: false,
      error: 'Jira search returned an invalid total count. Refusing to retry automatically.',
    };
  }
  if (
    body.isLast === false ||
    (typeof body.nextPageToken === 'string' && body.nextPageToken.length > 0) ||
    (Number.isInteger(body.total) && body.total !== body.issues.length) ||
    (body.issues.length >= SEARCH_PAGE_LIMIT && body.isLast !== true)
  ) {
    return {
      ok: false,
      error:
        'Jira search returned paginated, truncated, or inconsistent results while checking an earlier attempt. ' +
        'Refusing to retry automatically; verify in Jira manually.',
    };
  }

  const verified = [];
  for (const candidate of body.issues) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return {
        ok: false,
        error: 'Jira search returned a malformed issue entry. Refusing to retry automatically.',
      };
    }
    const cid = String(candidate.id ?? '');
    const ckey = candidate.key;
    if (!ISSUE_ID.test(cid) || typeof ckey !== 'string' || !ISSUE_KEY.test(ckey)) {
      return {
        ok: false,
        error: 'Jira search returned an issue candidate with missing or malformed id/key. Refusing to retry automatically.',
      };
    }
    if (candidate.fields !== undefined) {
      if (!candidate.fields || typeof candidate.fields !== 'object' || Array.isArray(candidate.fields)) {
        return {
          ok: false,
          error: 'Jira search returned malformed candidate fields. Refusing to retry automatically.',
        };
      }
      if (candidate.fields.project !== undefined) {
        const proj = candidate.fields.project;
        if (
          !proj ||
          proj.key !== projectKey ||
          (proj.id !== undefined && String(proj.id) !== String(projectId))
        ) {
          return {
            ok: false,
            error: 'Jira search returned a candidate from an inconsistent project. Refusing to retry automatically.',
          };
        }
      }
      if (candidate.fields.labels !== undefined) {
        if (
          !Array.isArray(candidate.fields.labels) ||
          requiredLabels.some((lbl) => !candidate.fields.labels.includes(lbl))
        ) {
          return {
            ok: false,
            error: 'Jira search returned a candidate missing required app/bin/attempt labels. Refusing to retry automatically.',
          };
        }
      }
    }

    const vis = await inspectOwnedIssue({
      filing: { issueId: cid, attemptToken },
      projectId,
      projectKey,
      binId,
    });
    if (vis.state === 'visible') {
      if (vis.key !== ckey) {
        return {
          ok: false,
          error: 'Jira search candidate did not match the fresh issue lookup. Refusing to retry automatically.',
        };
      }
      verified.push({ ...vis, attemptToken });
    } else if (vis.state === 'hidden') {
      return {
        ok: false,
        error:
          'A matching count request candidate was found in Jira search but is not visible or verifiable to your account (HTTP 403/404). ' +
          'Nothing new was sent; check Jira with an authorized account.',
      };
    } else if (vis.state === 'ownership_mismatch') {
      return {
        ok: false,
        error:
          'A Jira search candidate failed ownership verification (project or app/bin/attempt labels did not match). ' +
          'Nothing new was sent.',
      };
    } else {
      return { ok: false, error: vis.error };
    }
  }

  return { ok: true, issues: verified };
};

// Positively verifies via GET /rest/api/3/issue/{id}/comment whether our exact resolution comment
// (tagged with es-res-<commentToken>) already exists on the verified Jira issue. Fails closed on
// any error, unreadable JSON, malformed payload, or incomplete pagination.
const findOwnedResolutionComment = async ({ issueId, commentToken }) => {
  if (typeof commentToken !== 'string' || !ATTEMPT_TOKEN.test(commentToken)) {
    return { ok: false, error: 'Stored resolution reference is malformed; check Jira comments manually.' };
  }
  const needle = commentMarker(commentToken);
  let startAt = 0;

  for (let pageNum = 0; pageNum < MAX_COMMENT_PAGES; pageNum += 1) {
    const query = new URLSearchParams({ startAt: String(startAt), maxResults: String(COMMENT_PAGE_LIMIT) });
    let response;
    try {
      response = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${issueId}/comment?${query}`, {
          headers: { Accept: 'application/json' },
        });
    } catch (error) {
      if (isConsentError(error)) throw error;
      return { ok: false, error: 'Could not read Jira comments to verify the earlier resolution attempt.' };
    }
    if (!response.ok) {
      return {
        ok: false,
        error: `Could not read Jira comments to verify the earlier resolution attempt (HTTP ${response.status}).`,
      };
    }
    let body;
    try {
      body = await response.json();
    } catch {
      return {
        ok: false,
        error: 'Jira returned an unreadable comment list. Refusing to repost or mark resolved.',
      };
    }
    if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.comments)) {
      return {
        ok: false,
        error: 'Jira returned a malformed comment list. Refusing to repost or mark resolved.',
      };
    }
    if (!Number.isInteger(body.total) || body.total < 0) {
      return {
        ok: false,
        error: 'Jira returned a comment list without a valid total count. Refusing to repost or mark resolved.',
      };
    }
    for (const comment of body.comments) {
      if (!comment || typeof comment !== 'object') {
        return {
          ok: false,
          error: 'Jira returned a malformed comment entry. Refusing to repost or mark resolved.',
        };
      }
      if (extractAdfText(comment.body).includes(needle)) {
        return { ok: true, found: true };
      }
    }
    startAt += body.comments.length;
    if (startAt >= body.total) {
      return { ok: true, found: false };
    }
    if (body.comments.length === 0) {
      return {
        ok: false,
        error: 'Jira returned an incomplete comment page. Refusing to repost or mark resolved.',
      };
    }
  }

  return {
    ok: false,
    error: 'Jira issue has more comments than Empty Shelf can safely scan; verify comments in Jira manually.',
  };
};

const reportFiledIssue = async ({ filing, projectId, projectKey, binId }) => {
  const vis = await inspectOwnedIssue({ filing, projectId, projectKey, binId });
  if (vis.state === 'visible') {
    return {
      outcome: 'already_open',
      issueKey: vis.key,
      issueVisible: true,
      jiraStatus: vis.statusName,
      jiraStatusCategory: vis.statusCategory,
      reason: vis.statusCategory === 'done' ? 'already filed (closed in Jira — verify count or restock)' : 'already filed',
      ...(vis.statusCategory === 'done'
        ? { warning: 'This Jira count request is already Done in Jira; confirm physical count (0) or restock this bin.' }
        : {}),
    };
  }
  if (vis.state === 'hidden') {
    return {
      outcome: 'already_open',
      issueKey: null,
      issueVisible: false,
      reason: vis.reason,
    };
  }
  if (vis.state === 'ownership_mismatch') {
    return {
      outcome: 'already_open',
      issueKey: null,
      issueVisible: false,
      warning: vis.reason,
      reason: vis.reason,
    };
  }
  return {
    outcome: 'already_open',
    issueKey: null,
    issueVisible: false,
    warning: vis.error,
    reason: 'already filed (could not check whether you can see it)',
  };
};

const buildIssueBody = ({ bin, projectKey, issueType, recordedAtFlag, attemptToken, impactSummary, demo }) =>
  JSON.stringify({
    fields: {
      project: { key: projectKey },
      issuetype: { id: issueType.id },
      summary: summaryFor(bin),
      labels: [APP_LABEL, binLabel(bin.binId), attemptLabel(attemptToken)],
      description: descriptionFor({ bin, recordedAtFlag, impactSummary, demo }),
    },
  });

const getShelfStateSafe = async (projectKey) => {
  try {
    return await getShelfState({ projectKey });
  } catch (error) {
    if (isConsentError(error)) throw error;
    return null;
  }
};

const collectCycleAttemptTokens = (cur) => {
  const tokens = [];
  const seen = new Set();
  const add = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    const entryCycle = Number.isInteger(entry.cycle) ? entry.cycle : cur.cycle;
    if (entryCycle !== cur.cycle) return;
    const token = entry.attemptToken;
    if (typeof token === 'string' && !seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  };
  for (const prior of cur.data.priorAttempts ?? []) {
    add(prior);
  }
  add(cur.data.createAttempt);
  return tokens;
};

const appendPriorAttempt = (priorAttempts, attempt, cycle) => {
  const existing = Array.isArray(priorAttempts) ? priorAttempts.slice() : [];
  if (!attempt || typeof attempt !== 'object' || typeof attempt.attemptToken !== 'string') {
    return existing;
  }
  if (existing.some((entry) => entry.attemptToken === attempt.attemptToken)) {
    return existing;
  }
  existing.push({
    attempt: attempt.attempt,
    attemptToken: attempt.attemptToken,
    cycle: Number.isInteger(attempt.cycle) ? attempt.cycle : cycle,
    at: attempt.at,
  });
  return existing;
};

const describePendingResolution = (resolution, fallbackError = null) => {
  const stale = resolution.state === 'in_progress' && isStalePending(resolution);
  const inProgress = resolution.state === 'in_progress' && !stale;
  const commentPosted = Boolean(resolution.commentPosted);
  const commentUncertain = Boolean(resolution.commentUncertain || (stale && !commentPosted));
  const settled = !commentUncertain || isCommentRetrySettled(resolution);
  const lockExpiresAt = new Date((Number(resolution.at) || Date.now()) + RUN_OVER_MS).toISOString();
  const commentRetryAt = commentUncertain ? new Date(commentRetryOpensAt(resolution)).toISOString() : null;

  let error = resolution.error || fallbackError || null;
  if (inProgress && !error) {
    error =
      `A "${resolution.outcome}" resolution is in progress or failed to save to Forge storage. ` +
      `Refresh to check status; if it timed out, retry "${resolution.outcome}" after the ${RUN_OVER_MINUTES}-minute lock expires ` +
      `(already-posted Jira comments and Done status are reused without duplication).`;
  } else if (stale && !error) {
    error =
      `An earlier "${resolution.outcome}" resolution did not finish cleanly. ` +
      `Resume "${resolution.outcome}" to verify Jira comments/status and complete without duplicating comments.`;
  }

  return {
    outcome: resolution.outcome,
    state: inProgress ? 'in_progress' : 'pending_sync',
    commentPosted,
    commentUncertain,
    transitionDone: Boolean(resolution.transitionDone),
    retryAllowed: inProgress ? false : settled,
    ...(inProgress ? { retryAt: lockExpiresAt } : !settled && commentRetryAt ? { retryAt: commentRetryAt } : {}),
    error,
  };
};

// Read-only shared shelf hydration + fresh-GET verification of app-owned Jira tickets.
// Never adopts external matching Jira tickets and never conceals sync failures, hidden/indeterminate
// states, resolving locks, or stored jiraSynced: false records.
const getShelfState = async ({ projectKey }) => {
  const key = validateProjectKey(projectKey);
  const projectId = await findProjectId(key);
  const shelf = await readShelf(projectId);
  const [binRecords, audit] = await Promise.all([readAllBinRecords(projectId, shelf.bins), readAudit(projectId)]);

  let jiraSyncOk = true;
  const syncWarnings = [];

  const bins = await Promise.all(
    shelf.bins.map(async (catalogBin, index) => {
      const stored = binRecords[index];
      const filing = hasValidStoredOwnership(stored.data.filing, {
        projectId,
        binId: catalogBin.binId,
        cycle: stored.cycle,
      })
        ? stored.data.filing
        : null;
      const attempt = stored.data.createAttempt;
      const resolution = stored.data.resolution;
      const hasPriorAttempts = (stored.data.priorAttempts ?? []).some(
        (p) => (Number.isInteger(p.cycle) ? p.cycle : stored.cycle) === stored.cycle,
      );

      let jira = null;

      if (filing) {
        const vis = await inspectOwnedIssue({
          filing,
          projectId,
          projectKey: key,
          binId: catalogBin.binId,
        });
        if (vis.state === 'visible') {
          const closed = vis.statusCategory === 'done';
          const resInProgress = resolution?.state === 'in_progress' && !isStalePending(resolution);
          const resPending =
            resolution?.state === 'pending_sync' ||
            (resolution?.state === 'in_progress' && isStalePending(resolution));

          let syncState = 'filed';
          let pendingResolution = null;
          let extraError = null;

          if (resInProgress) {
            syncState = 'resolving';
            jiraSyncOk = false;
            pendingResolution = describePendingResolution(resolution);
            syncWarnings.push(pendingResolution.error);
          } else if (resPending) {
            syncState = 'pending_sync';
            jiraSyncOk = false;
            pendingResolution = describePendingResolution(resolution);
            if (pendingResolution.error) syncWarnings.push(pendingResolution.error);
          } else if (stored.pendingOwner !== IDLE_OWNER) {
            syncState = 'indeterminate';
            jiraSyncOk = false;
            extraError = IN_PROGRESS_MSG;
            syncWarnings.push(extraError);
          } else if (stored.observedStatus === 'verified_out') {
            if (closed) {
              syncState = 'resolved';
            } else {
              syncState = 'verified_out_jira_open';
              jiraSyncOk = false;
              extraError = 'Bin is verified out locally, but the linked Jira count request is still open.';
              syncWarnings.push(extraError);
            }
          } else if (closed) {
            syncState = 'jira_done_unverified';
            jiraSyncOk = false;
            extraError = 'Closed in Jira — confirm physical count (0) or restock this bin in Empty Shelf.';
            syncWarnings.push(extraError);
          }

          jira = {
            syncState,
            issueKey: vis.key,
            issueVisible: true,
            statusName: vis.statusName,
            statusCategory: vis.statusCategory,
            jiraClosedExternally: closed && stored.observedStatus === 'empty_unverified' && !resPending && !resInProgress,
            ...(extraError ? { error: extraError } : {}),
            ...(pendingResolution ? { pendingResolution } : {}),
          };
        } else if (vis.state === 'hidden') {
          jiraSyncOk = false;
          const resInProgress = resolution?.state === 'in_progress' && !isStalePending(resolution);
          const resPending =
            resolution?.state === 'pending_sync' ||
            (resolution?.state === 'in_progress' && isStalePending(resolution));
          if (resInProgress || resPending) {
            const pendingResolution = describePendingResolution(resolution, vis.reason);
            syncWarnings.push(pendingResolution.error || vis.reason);
            jira = {
              syncState: resInProgress ? 'resolving' : 'pending_sync',
              issueKey: null,
              issueVisible: false,
              reason: vis.reason,
              error: pendingResolution.error || vis.reason,
              pendingResolution,
            };
          } else {
            const hiddenWarn = `Bin ${catalogBin.binId}: linked Jira count request is deleted or not visible to your account.`;
            syncWarnings.push(hiddenWarn);
            jira = {
              syncState: 'filed_hidden',
              issueKey: null,
              issueVisible: false,
              reason: vis.reason,
              error: hiddenWarn,
            };
          }
        } else if (vis.state === 'ownership_mismatch') {
          jiraSyncOk = false;
          syncWarnings.push(vis.reason);
          jira = {
            syncState: 'ownership_mismatch',
            issueKey: null,
            issueVisible: false,
            error: vis.reason,
          };
        } else {
          jiraSyncOk = false;
          syncWarnings.push(vis.error);
          jira = {
            syncState: 'lookup_failed',
            issueKey: null,
            issueVisible: false,
            error: vis.error,
          };
        }
      } else if (attempt || hasPriorAttempts) {
        jiraSyncOk = false;
        const effectiveAttempt = attempt || {
          attempt: stored.data.priorAttempts.length - 1,
          state: 'uncertain',
          cycle: stored.cycle,
          attemptToken: stored.data.priorAttempts[stored.data.priorAttempts.length - 1].attemptToken,
          at: stored.data.priorAttempts[stored.data.priorAttempts.length - 1].at,
          uncertainAt: stored.data.priorAttempts[stored.data.priorAttempts.length - 1].at,
        };
        const details = unresolvedDetails(effectiveAttempt, stored.cycle);
        const combinedError = stored.data.createError
          ? `${stored.data.createError} ${details.error}`
          : details.error;
        syncWarnings.push(combinedError);
        jira = {
          syncState: 'uncertain',
          issueKey: null,
          issueVisible: false,
          ...details,
          error: combinedError,
        };
      } else if (stored.pendingOwner !== IDLE_OWNER) {
        jiraSyncOk = false;
        syncWarnings.push(IN_PROGRESS_MSG);
        jira = {
          syncState: 'indeterminate',
          issueKey: null,
          issueVisible: false,
          error: IN_PROGRESS_MSG,
        };
      } else if (stored.observedStatus === 'empty_unverified') {
        jiraSyncOk = false;
        const errMsg = stored.data.createError || 'Jira count request has not synced yet. Retry Jira sync.';
        syncWarnings.push(errMsg);
        jira = {
          syncState: 'failed',
          issueKey: null,
          issueVisible: false,
          error: errMsg,
        };
      }

      if (stored.data.lastResolution && stored.data.lastResolution.jiraSynced === false) {
        jiraSyncOk = false;
        const unsyncedNote =
          stored.data.lastResolution.jiraNote ||
          `Last recorded resolution for bin ${catalogBin.binId} was not confirmed synced with Jira. Verify in Jira.`;
        syncWarnings.push(unsyncedNote);
        if (!jira) {
          jira = {
            syncState: 'indeterminate',
            issueKey: null,
            issueVisible: false,
            error: unsyncedNote,
          };
        }
      }

      return {
        ...catalogBin,
        initialRecordedStock: catalogBin.recordedStock,
        recordedStock: stored.recordedStock,
        observedStatus: stored.observedStatus,
        cycle: stored.cycle,
        flaggedAt: stored.data.flaggedAt,
        flaggedLang: stored.data.flaggedLang,
        lastResolution: stored.data.lastResolution,
        jira,
      };
    }),
  );

  return {
    mode: 'jira',
    projectKey: key,
    projectId,
    shelfVersion: shelf.version,
    loaded: !shelf.demo,
    jiraSyncOk,
    syncWarnings,
    refreshedAt: new Date().toISOString(),
    bins,
    audit,
  };
};

// Reconcile ALL own attemptTokens for the current cycle (active attempt + priorAttempts)
// against Jira. Fails closed on any search error, malformed/paginated response, or hidden candidate.
const tryReconcileOwnAttempts = async ({ projectId, projectKey, catalogBin, cur }) => {
  const tokens = collectCycleAttemptTokens(cur);
  if (!tokens.length) return { status: 'none' };

  const foundById = new Map();
  for (const token of tokens) {
    const found = await findOwnedAttemptIssue({
      projectKey,
      projectId,
      binId: catalogBin.binId,
      attemptToken: token,
    });
    if (!found.ok) {
      return { status: 'search_failed', error: found.error };
    }
    for (const issue of found.issues) {
      if (!foundById.has(issue.id)) {
        foundById.set(issue.id, issue);
      }
    }
  }

  const verifiedIssues = [...foundById.values()];
  if (!verifiedIssues.length) {
    return { status: 'none' };
  }

  const primary = verifiedIssues[0];
  const warnings = [];
  if (verifiedIssues.length > 1) {
    warnings.push(
      `Multiple app-created Jira count requests (${verifiedIssues.map((i) => i.key).join(', ')}) exist for this bin cycle; review Jira for duplicates.`,
    );
  }
  if (primary.statusCategory === 'done') {
    warnings.push(
      `Recovered Jira count request ${primary.key} is already Done in Jira; confirm physical count (0) or restock this bin.`,
    );
  }

  const filing = {
    createdByApp: true,
    projectId,
    projectKey,
    binId: catalogBin.binId,
    cycle: cur.cycle,
    issueId: primary.id,
    issueKey: primary.key,
    attemptToken: primary.attemptToken,
    filedAt: new Date().toISOString(),
  };

  try {
    const cas = await casBinRecord(projectId, catalogBin, cur, {
      cycle: cur.cycle,
      observedStatus: cur.observedStatus === 'stocked' ? 'empty_unverified' : cur.observedStatus,
      recordedStock: cur.recordedStock,
      pendingOwner: IDLE_OWNER,
      data: {
        ...cur.data,
        createAttempt: null,
        createError: null,
        filing,
      },
    });
    if (cas.ok) {
      return {
        status: 'recovered',
        issue: primary,
        warning: warnings.length ? warnings.join(' ') : undefined,
        record: cas.record,
      };
    }
    return { status: 'conflict', current: cas.current, issue: primary };
  } catch (error) {
    if (error instanceof StorageError) {
      return {
        status: 'recovered_unsaved',
        issue: primary,
        warning: [...warnings, `The recovered Jira key could not be stored (${POSSIBLE_DUPLICATE}).`].join(' '),
      };
    }
    throw error;
  }
};

// Flag a physical bin empty:
// 1. Atomically persists empty_unverified and acquires per-bin CAS ownership BEFORE any Jira write.
// 2. Ensures at most ONE real Jira count request per (projectId, binId, cycle) across concurrent callers.
// 3. Enforces a real server-side settling window for ambiguous creates, preserves prior attempt identities,
//    rejects unreadable/paginated/inconsistent/hidden searches, and never adopts unrelated Jira tickets.
const flagBinEmpty = async ({ projectKey, binId, rev, lang, targetN16, expectedCycle, confirmedAttempt }) => {
  const key = validateProjectKey(projectKey);
  const cycle = validateExpectedCycle(expectedCycle);
  if (confirmedAttempt !== undefined && (!Number.isInteger(confirmedAttempt) || confirmedAttempt < 0)) {
    throw new InputError('confirmedAttempt must be a non-negative integer.');
  }
  const safeLang = normalizeLang(lang);
  const projectId = await findProjectId(key);
  const shelf = await readShelf(projectId);
  const catalogBin = requireShelfBin(shelf, binId);
  const cur = catalogBin && (await readBinRecord(projectId, catalogBin));
  if (!cur || (rev ?? 0) !== catalogBin.rev || cur.data.retired) {
    return {
      binId,
      outcome: 'stale_state',
      issueKey: null,
      issueVisible: false,
      error: SHELF_CHANGED_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  if (cur.cycle !== cycle) {
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'stale_state',
      issueKey: null,
      issueVisible: false,
      error: STALE_STATE_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  if (cur.observedStatus === 'verified_out') {
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'already_verified_out',
      issueKey: null,
      issueVisible: false,
      shelf: await getShelfStateSafe(key),
    };
  }

  if (hasValidStoredOwnership(cur.data.filing, { projectId, binId: catalogBin.binId, cycle })) {
    const result = await reportFiledIssue({
      filing: cur.data.filing,
      projectId,
      projectKey: key,
      binId: catalogBin.binId,
    });
    await safeAudit(projectId, {
      kind: 'duplicate_tap',
      binId: catalogBin.binId,
      label: catalogBin.label,
      cycle,
      lang: safeLang,
      outcome: result.outcome,
    });
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      ...result,
      shelf: await getShelfStateSafe(key),
    };
  }

  if (cur.pendingOwner !== IDLE_OWNER && cur.data.resolution?.state === 'in_progress') {
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: isStalePending(cur.data.resolution) ? 'uncertain' : 'in_progress',
      issueKey: null,
      issueVisible: false,
      error: isStalePending(cur.data.resolution)
        ? 'An earlier resolution for this bin did not finish cleanly. Check Jira before retrying.'
        : IN_PROGRESS_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  const cycleTokens = collectCycleAttemptTokens(cur);

  // If there is an existing unresolved/pending create attempt (or prior attempt identities for this cycle),
  // reconcile ALL own attemptTokens first and fail closed on any unreadable/hidden/inconsistent search.
  if (cur.data.createAttempt || cycleTokens.length > 0) {
    const attempt = cur.data.createAttempt || {
      attempt: Math.max(0, (cur.data.priorAttempts?.length ?? 1) - 1),
      state: 'uncertain',
      cycle,
      attemptToken: cycleTokens[cycleTokens.length - 1],
      at: cur.data.priorAttempts?.[cur.data.priorAttempts.length - 1]?.at ?? Date.now(),
      uncertainAt: cur.data.priorAttempts?.[cur.data.priorAttempts.length - 1]?.at ?? Date.now(),
    };
    const rec = await tryReconcileOwnAttempts({ projectId, projectKey: key, catalogBin, cur });
    if (rec.status === 'recovered' || rec.status === 'recovered_unsaved') {
      await safeAudit(projectId, {
        kind: 'duplicate_tap',
        binId: catalogBin.binId,
        label: catalogBin.label,
        cycle,
        lang: safeLang,
        outcome: 'already_open',
      });
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'already_open',
        issueKey: rec.issue.key,
        issueVisible: true,
        jiraStatus: rec.issue.statusName,
        jiraStatusCategory: rec.issue.statusCategory,
        reason: 'already filed',
        ...(rec.warning ? { warning: rec.warning } : {}),
        shelf: await getShelfStateSafe(key),
      };
    }
    if (rec.status === 'conflict') {
      if (rec.current.cycle !== cycle) {
        return {
          binId: catalogBin.binId,
          label: catalogBin.label,
          outcome: 'stale_state',
          issueKey: null,
          issueVisible: false,
          error: STALE_STATE_MSG,
          shelf: await getShelfStateSafe(key),
        };
      }
      if (hasValidStoredOwnership(rec.current.data.filing, { projectId, binId: catalogBin.binId, cycle })) {
        const result = await reportFiledIssue({
          filing: rec.current.data.filing,
          projectId,
          projectKey: key,
          binId: catalogBin.binId,
        });
        return {
          binId: catalogBin.binId,
          label: catalogBin.label,
          ...result,
          shelf: await getShelfStateSafe(key),
        };
      }
    }
    if (rec.status === 'search_failed') {
      const held = unresolvedDetails(attempt, cycle);
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'uncertain',
        issueKey: null,
        issueVisible: false,
        ...held,
        retryAllowed: false,
        error: `${rec.error} ${held.error}`,
        shelf: await getShelfStateSafe(key),
      };
    }

    const attemptCycle = Number.isInteger(attempt.cycle) ? attempt.cycle : cycle;
    const canOverride =
      attemptCycle === cycle && confirmedAttempt === attempt.attempt && overridable(attempt);
    if (!canOverride) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'uncertain',
        issueKey: null,
        issueVisible: false,
        ...unresolvedDetails(attempt, cycle),
        shelf: await getShelfStateSafe(key),
      };
    }
  }

  // Atomically persist empty_unverified + pending create attempt BEFORE any Jira write,
  // preserving every prior unresolved attempt identity for this cycle.
  const owner = newOwnerId();
  const attemptToken = newAttemptToken();
  const nextAttemptNum = cur.data.createAttempt ? cur.data.createAttempt.attempt + 1 : 0;
  const wasStocked = cur.observedStatus === 'stocked';
  const nextPriorAttempts = appendPriorAttempt(cur.data.priorAttempts, cur.data.createAttempt, cycle);
  const now = Date.now();

  const acquireCas = await casBinRecord(projectId, catalogBin, cur, {
    cycle,
    observedStatus: 'empty_unverified',
    recordedStock: cur.recordedStock,
    pendingOwner: owner,
    data: {
      ...cur.data,
      flaggedAt: cur.data.flaggedAt || new Date(now).toISOString(),
      flaggedLang: cur.data.flaggedLang || safeLang,
      createError: null,
      priorAttempts: nextPriorAttempts,
      createAttempt: {
        attempt: nextAttemptNum,
        cycle,
        state: 'pending',
        attemptToken,
        owner,
        at: now,
      },
    },
  });

  if (acquireCas.conflict) {
    const fresh = acquireCas.current;
    if (fresh.cycle !== cycle || fresh.data.retired) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'stale_state',
        issueKey: null,
        issueVisible: false,
        error: fresh.data.retired ? SHELF_CHANGED_MSG : STALE_STATE_MSG,
        shelf: await getShelfStateSafe(key),
      };
    }
    if (hasValidStoredOwnership(fresh.data.filing, { projectId, binId: catalogBin.binId, cycle })) {
      const result = await reportFiledIssue({
        filing: fresh.data.filing,
        projectId,
        projectKey: key,
        binId: catalogBin.binId,
      });
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        ...result,
        shelf: await getShelfStateSafe(key),
      };
    }
    if (fresh.data.createAttempt) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'uncertain',
        issueKey: null,
        issueVisible: false,
        ...unresolvedDetails(fresh.data.createAttempt, cycle),
        shelf: await getShelfStateSafe(key),
      };
    }
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'in_progress',
      issueKey: null,
      issueVisible: false,
      error: IN_PROGRESS_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  const acquired = acquireCas.record;

  const revertOnConsentError = async () => {
    try {
      await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: wasStocked ? 'stocked' : acquired.observedStatus,
        recordedStock: acquired.recordedStock,
        pendingOwner: IDLE_OWNER,
        data: {
          ...acquired.data,
          flaggedAt: wasStocked ? null : acquired.data.flaggedAt,
          flaggedLang: wasStocked ? null : acquired.data.flaggedLang,
          createAttempt: cur.data.createAttempt ?? null,
          priorAttempts: cur.data.priorAttempts ?? [],
          createError: cur.data.createError ?? null,
        },
      });
    } catch {
      console.warn('Empty Shelf could not revert tentative flag on consent error');
    }
  };

  const persistDeterministicFailure = async (safeError) => {
    // If earlier uncertain attempt identities exist in this cycle, NEVER silently discard them.
    // Keep the bin in uncertain state (preserving all prior attempt tokens) while surfacing safeError.
    const hasUncertainPrior = nextPriorAttempts.length > 0;
    if (hasUncertainPrior) {
      const heldAttempt = {
        ...acquired.data.createAttempt,
        state: 'uncertain',
        uncertainAt: Date.now(),
      };
      try {
        await casBinRecord(projectId, catalogBin, acquired, {
          cycle,
          observedStatus: 'empty_unverified',
          recordedStock: acquired.recordedStock,
          pendingOwner: IDLE_OWNER,
          data: {
            ...acquired.data,
            priorAttempts: nextPriorAttempts,
            createAttempt: heldAttempt,
            createError: safeError,
          },
        });
      } catch {
        console.warn('Empty Shelf could not save retry failure while preserving prior attempts');
      }
      await safeAudit(projectId, {
        kind: 'flag_uncertain',
        binId: catalogBin.binId,
        label: catalogBin.label,
        cycle,
        lang: safeLang,
        outcome: 'uncertain',
      });
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'uncertain',
        issueKey: null,
        issueVisible: false,
        error: `${safeError} Earlier ambiguous attempt identity was preserved so it can still be reconciled.`,
        ...retryAnswer(heldAttempt, cycle),
        shelf: await getShelfStateSafe(key),
      };
    }

    try {
      await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: 'empty_unverified',
        recordedStock: acquired.recordedStock,
        pendingOwner: IDLE_OWNER,
        data: {
          ...acquired.data,
          createAttempt: null,
          priorAttempts: [],
          createError: safeError,
        },
      });
    } catch {
      console.warn('Empty Shelf could not save create failure detail');
    }
    await safeAudit(projectId, {
      kind: 'flag_failed',
      binId: catalogBin.binId,
      label: catalogBin.label,
      cycle,
      lang: safeLang,
      outcome: 'failed',
    });
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'failed',
      issueKey: null,
      issueVisible: false,
      error: safeError,
      shelf: await getShelfStateSafe(key),
    };
  };

  const persistUncertainCreate = async (safeError) => {
    const uncertainAttempt = {
      ...acquired.data.createAttempt,
      state: 'uncertain',
      uncertainAt: Date.now(),
    };
    try {
      const cas = await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: 'empty_unverified',
        recordedStock: acquired.recordedStock,
        pendingOwner: IDLE_OWNER,
        data: {
          ...acquired.data,
          createError: null,
          priorAttempts: nextPriorAttempts,
          createAttempt: uncertainAttempt,
        },
      });
      if (cas.conflict) {
        if (cas.current.cycle !== cycle) {
          return {
            binId: catalogBin.binId,
            label: catalogBin.label,
            outcome: 'stale_state',
            issueKey: null,
            issueVisible: false,
            error: STALE_STATE_MSG,
            shelf: await getShelfStateSafe(key),
          };
        }
        if (hasValidStoredOwnership(cas.current.data.filing, { projectId, binId: catalogBin.binId, cycle })) {
          const result = await reportFiledIssue({
            filing: cas.current.data.filing,
            projectId,
            projectKey: key,
            binId: catalogBin.binId,
          });
          return {
            binId: catalogBin.binId,
            label: catalogBin.label,
            ...result,
            shelf: await getShelfStateSafe(key),
          };
        }
      }
    } catch {
      console.warn('Empty Shelf could not mark uncertain create in storage');
    }
    await safeAudit(projectId, {
      kind: 'flag_uncertain',
      binId: catalogBin.binId,
      label: catalogBin.label,
      cycle,
      lang: safeLang,
      outcome: 'uncertain',
    });
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'uncertain',
      issueKey: null,
      issueVisible: false,
      error: safeError,
      ...retryAnswer(uncertainAttempt, cycle),
      shelf: await getShelfStateSafe(key),
    };
  };

  // Validate create screen before sending POST /rest/api/3/issue.
  let issueType;
  try {
    issueType = await chooseIssueType(key);
  } catch (error) {
    if (isConsentError(error)) {
      await revertOnConsentError();
      throw error;
    }
    const reason =
      error instanceof InputError
        ? error.message
        : 'Could not verify Jira create metadata. Nothing was sent to Jira.';
    return persistDeterministicFailure(reason);
  }

  // Compute deterministic impact summary using persisted bin states (no raw free text).
  let impactSummary = null;
  try {
    const allRecords = await readAllBinRecords(projectId, shelf.bins);
    const simulatedBins = shelf.bins.map((c, idx) => ({
      ...c,
      initialRecordedStock: c.recordedStock,
      recordedStock: allRecords[idx].recordedStock,
      observedStatus: c.binId === catalogBin.binId ? 'empty_unverified' : allRecords[idx].observedStatus,
    }));
    impactSummary = catalogBin.item ? null : describeTargetImpact(simulatedBins, targetN16);
  } catch {
    impactSummary = null;
  }

  const body = buildIssueBody({
    bin: catalogBin,
    projectKey: key,
    issueType,
    recordedAtFlag: acquired.recordedStock,
    attemptToken,
    impactSummary,
    demo: shelf.demo || Boolean(catalogBin.item),
  });

  let response;
  let createdId = null;
  let createdKey = null;
  try {
    response = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: jsonHeaders, body });
    if (response.ok) {
      const data = await response.json().catch(() => null);
      createdId = data?.id != null ? String(data.id) : null;
      createdKey = typeof data?.key === 'string' ? data.key : null;
    }
  } catch (error) {
    if (isConsentError(error)) {
      await revertOnConsentError();
      throw error;
    }
    return persistUncertainCreate(`The Jira create request did not receive a response. ${CHECK_JIRA_MSG}`);
  }

  if (response.ok && createdId && ISSUE_ID.test(createdId) && createdKey && ISSUE_KEY.test(createdKey)) {
    const filing = {
      createdByApp: true,
      projectId,
      projectKey: key,
      binId: catalogBin.binId,
      cycle,
      issueId: createdId,
      issueKey: createdKey,
      attemptToken,
      filedAt: new Date().toISOString(),
    };
    let warning;
    try {
      const saveCas = await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: 'empty_unverified',
        recordedStock: acquired.recordedStock,
        pendingOwner: IDLE_OWNER,
        data: {
          ...acquired.data,
          createAttempt: null,
          createError: null,
          priorAttempts: nextPriorAttempts,
          filing,
        },
      });
      if (saveCas.conflict) {
        if (saveCas.current.cycle !== cycle) {
          return {
            binId: catalogBin.binId,
            label: catalogBin.label,
            outcome: 'stale_state',
            issueKey: createdKey,
            issueVisible: true,
            warning: 'This bin moved to a new cycle while Jira was creating the ticket. Review the ticket in Jira.',
            error: STALE_STATE_MSG,
            shelf: await getShelfStateSafe(key),
          };
        }
        warning = `The new Jira key could not be saved because bin state changed concurrently (${POSSIBLE_DUPLICATE}).`;
      }
    } catch (error) {
      if (error instanceof StorageError) {
        warning = `The new Jira key could not be stored (${POSSIBLE_DUPLICATE}).`;
      } else {
        throw error;
      }
    }
    await safeAudit(projectId, {
      kind: 'flag_empty',
      binId: catalogBin.binId,
      label: catalogBin.label,
      cycle,
      lang: safeLang,
      outcome: 'created',
    });
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'created',
      issueKey: createdKey,
      issueVisible: true,
      ...(warning ? { warning } : {}),
      shelf: await getShelfStateSafe(key),
    };
  }

  // Deterministic 4xx (excluding 408 timeout) guarantees Jira did not create the issue for THIS attempt.
  const rejected = response.status >= 400 && response.status < 500 && response.status !== 408;
  if (rejected) {
    return persistDeterministicFailure(
      `Jira rejected the count request (HTTP ${response.status}). Check project permissions or create screen configuration, then retry.`,
    );
  }

  const uncertainReason = response.ok
    ? `Jira returned an incomplete issue response. ${CHECK_JIRA_MSG}`
    : `Jira returned HTTP ${response.status} while creating the count request. ${CHECK_JIRA_MSG}`;
  return persistUncertainCreate(uncertainReason);
};

// Jira refused the ticket, so there is nothing to close there. Puts the bin back and starts a new cycle.
const clearUnfiledFlag = async ({ projectId, projectKey, catalogBin, cur, cycle, lang }) => {
  const cas = await casBinRecord(projectId, catalogBin, cur, {
    cycle: cycle + 1,
    observedStatus: 'stocked',
    recordedStock: cur.recordedStock,
    pendingOwner: IDLE_OWNER,
    data: {
      flaggedAt: null,
      flaggedLang: null,
      createAttempt: null,
      priorAttempts: [],
      createError: null,
      filing: null,
      resolution: null,
      lastResolution: null,
    },
  });
  const base = { binId: catalogBin.binId, label: catalogBin.label, issueKey: null, issueVisible: false, jiraSynced: false };
  if (cas.conflict) {
    return { ...base, outcome: 'stale_state', warnings: [], error: STALE_STATE_MSG, shelf: await getShelfStateSafe(projectKey) };
  }
  await safeAudit(projectId, {
    kind: 'restock',
    binId: catalogBin.binId,
    label: catalogBin.label,
    cycle,
    lang,
    outcome: 'restocked',
  });
  return {
    ...base,
    outcome: 'restocked',
    warnings: ['The bin is back in use. No ticket was open for it, so nothing changed in Jira.'],
    shelf: await getShelfStateSafe(projectKey),
  };
};

// Verified human resolution: either confirmed_zero (recordedStock -> 0, stays excluded) or restocked (re-enabled, cycle + 1).
// Enforces:
// 1. Strict integer expectedCycle and strict boolean ackUncertain.
// 2. Requires flagged/verified-out bin AND positively verified app-owned Jira issue. One exception: a flag Jira refused to
//    file has no ticket, so it can be put back (never confirmed as zero).
// 3. Pins pending resolution outcome until Jira sync completes; refuses switching outcome mid-pending.
// 4. Positively verifies uncertain comments via GET /comment (unique es-res-<token>); acknowledge alone never counts as synced.
// 5. Never updates local stock or advances cycle until BOTH commentPosted AND transitionDone are positively proven.
const resolveBinCount = async ({ projectKey, binId, rev, outcome, lang, expectedCycle, ackUncertain }) => {
  const key = validateProjectKey(projectKey);
  if (outcome !== 'confirmed_zero' && outcome !== 'restocked') {
    throw new InputError('Resolution outcome must be "confirmed_zero" or "restocked".');
  }
  const cycle = validateExpectedCycle(expectedCycle);
  const ack = validateOptionalBoolean(ackUncertain, 'ackUncertain');
  const safeLang = normalizeLang(lang);

  const projectId = await findProjectId(key);
  const shelf = await readShelf(projectId);
  const catalogBin = requireShelfBin(shelf, binId);
  let cur = catalogBin && (await readBinRecord(projectId, catalogBin));
  if (!cur || (rev ?? 0) !== catalogBin.rev || cur.data.retired) {
    return {
      binId,
      outcome: 'stale_state',
      issueKey: null,
      issueVisible: false,
      jiraSynced: false,
      warnings: [],
      error: SHELF_CHANGED_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  if (cur.cycle !== cycle) {
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'stale_state',
      issueKey: null,
      issueVisible: false,
      jiraSynced: false,
      warnings: [],
      error: STALE_STATE_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  if (cur.observedStatus === 'stocked') {
    throw new InputError(
      outcome === 'confirmed_zero'
        ? 'Flag this bin empty first before confirming a zero count.'
        : 'Only a flagged or verified-out bin can be restocked.',
    );
  }

  // Idempotent return when confirmed_zero already completed cleanly and was verified synced for this cycle.
  if (
    outcome === 'confirmed_zero' &&
    cur.observedStatus === 'verified_out' &&
    cur.pendingOwner === IDLE_OWNER &&
    cur.data.resolution?.state !== 'pending_sync' &&
    cur.data.resolution?.state !== 'in_progress' &&
    cur.data.lastResolution?.cycle === cycle &&
    cur.data.lastResolution?.outcome === 'confirmed_zero' &&
    cur.data.lastResolution?.jiraSynced === true
  ) {
    const filing = hasValidStoredOwnership(cur.data.filing, {
      projectId,
      binId: catalogBin.binId,
      cycle,
    })
      ? cur.data.filing
      : null;
    const vis = filing
      ? await inspectOwnedIssue({ filing, projectId, projectKey: key, binId: catalogBin.binId })
      : null;
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'already_resolved',
      issueKey: vis?.state === 'visible' ? vis.key : null,
      issueVisible: vis?.state === 'visible',
      jiraSynced: true,
      warnings: [],
      shelf: await getShelfStateSafe(key),
    };
  }

  // Block while an active in-flight operation is running on this bin.
  if (cur.pendingOwner !== IDLE_OWNER) {
    if (cur.data.createAttempt && !overridable(cur.data.createAttempt)) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'blocked_in_flight',
        issueKey: null,
        issueVisible: false,
        jiraSynced: false,
        warnings: [],
        error: RUNNING_MSG,
        ...retryAnswer(cur.data.createAttempt, cycle),
        shelf: await getShelfStateSafe(key),
      };
    }
    if (cur.data.resolution?.state === 'in_progress' && !isStalePending(cur.data.resolution)) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'in_progress',
        pendingOutcome: cur.data.resolution.outcome,
        issueKey: null,
        issueVisible: false,
        jiraSynced: false,
        retryAt: new Date((Number(cur.data.resolution.at) || Date.now()) + RUN_OVER_MS).toISOString(),
        warnings: [],
        error: IN_PROGRESS_MSG,
        shelf: await getShelfStateSafe(key),
      };
    }
  }

  let filing = hasValidStoredOwnership(cur.data.filing, {
    projectId,
    binId: catalogBin.binId,
    cycle,
  })
    ? cur.data.filing
    : null;

  // No stored app-owned ticket yet: attempt to reconcile our own attemptTokens first.
  // Never allow local-only resolution without a positively verified Jira ticket (even with ackUncertain: true).
  if (!filing) {
    const attempt = cur.data.createAttempt;
    const cycleTokens = collectCycleAttemptTokens(cur);
    if (!attempt && !cycleTokens.length) {
      // Jira refused the ticket, so none exists. Anyone can put the bin back; a zero count still needs a ticket.
      if (outcome === 'restocked' && cur.data.createError && !cur.data.filing && cur.pendingOwner === IDLE_OWNER) {
        return clearUnfiledFlag({ projectId, projectKey: key, catalogBin, cur, cycle, lang: safeLang });
      }
      throw new InputError('This bin has no synced Jira count request yet. Retry Jira sync before resolving.');
    }
    if (attempt && attempt.state === 'pending' && !overridable(attempt)) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'blocked_in_flight',
        issueKey: null,
        issueVisible: false,
        jiraSynced: false,
        warnings: [],
        error: RUNNING_MSG,
        ...retryAnswer(attempt, cycle),
        shelf: await getShelfStateSafe(key),
      };
    }

    const rec = await tryReconcileOwnAttempts({ projectId, projectKey: key, catalogBin, cur });
    if (rec.status === 'search_failed') {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'blocked_uncertain',
        issueKey: null,
        issueVisible: false,
        jiraSynced: false,
        warnings: [rec.error],
        error: `${rec.error} Check Jira before resolving so an open ticket is not orphaned.`,
        ...(attempt ? retryAnswer(attempt, cycle) : { retryAllowed: false }),
        shelf: await getShelfStateSafe(key),
      };
    }
    if (rec.status === 'conflict') {
      if (rec.current.cycle !== cycle) {
        return {
          binId: catalogBin.binId,
          label: catalogBin.label,
          outcome: 'stale_state',
          issueKey: null,
          issueVisible: false,
          jiraSynced: false,
          warnings: [],
          error: STALE_STATE_MSG,
          shelf: await getShelfStateSafe(key),
        };
      }
      cur = rec.current;
      filing = hasValidStoredOwnership(cur.data.filing, { projectId, binId: catalogBin.binId, cycle })
        ? cur.data.filing
        : null;
    } else if (rec.status === 'recovered') {
      cur = rec.record;
      filing = cur.data.filing;
    } else if (rec.status === 'recovered_unsaved') {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'pending_sync',
        requestedOutcome: outcome,
        issueKey: rec.issue.key,
        issueVisible: true,
        jiraSynced: false,
        warnings: [rec.warning],
        error: rec.warning,
        shelf: await getShelfStateSafe(key),
      };
    }

    if (!filing) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'blocked_uncertain',
        issueKey: null,
        issueVisible: false,
        jiraSynced: false,
        warnings: [],
        error:
          'This bin has no verified Jira count request yet. Acknowledge alone cannot resolve an unverified create — ' +
          'wait for the settling window, check Jira, and recover or retry creating the Jira count request first.',
        ...(attempt ? retryAnswer(attempt, cycle) : { retryAllowed: false }),
        shelf: await getShelfStateSafe(key),
      };
    }
  }

  // Enforce pinned pending outcome: if a resolution is already pending_sync or stale in_progress,
  // ONLY the matching outcome may resume so switching outcomes can never post multiple comments or resolve the wrong state.
  const activeRes =
    cur.data.resolution &&
    (cur.data.resolution.state === 'pending_sync' || cur.data.resolution.state === 'in_progress')
      ? cur.data.resolution
      : null;

  if (activeRes && activeRes.outcome !== outcome) {
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'pending_sync',
      requestedOutcome: outcome,
      pendingOutcome: activeRes.outcome,
      issueKey: null,
      issueVisible: false,
      jiraCommented: Boolean(activeRes.commentPosted),
      jiraTransitioned: Boolean(activeRes.transitionDone),
      jiraSynced: false,
      warnings: [],
      error:
        `A pending "${activeRes.outcome}" resolution is already pinned for this bin. ` +
        `Resume "${activeRes.outcome}" until Jira sync completes before selecting a different outcome.`,
      shelf: await getShelfStateSafe(key),
    };
  }

  const prevRes = activeRes;
  const stalePrevInProgress = Boolean(prevRes && prevRes.state === 'in_progress' && isStalePending(prevRes));
  const commentToken =
    prevRes && typeof prevRes.commentToken === 'string' && ATTEMPT_TOKEN.test(prevRes.commentToken)
      ? prevRes.commentToken
      : newAttemptToken();
  let commentPosted = Boolean(prevRes?.commentPosted);
  let commentUncertain = Boolean(prevRes?.commentUncertain || (stalePrevInProgress && !commentPosted));
  let commentUncertainAt = prevRes?.commentUncertainAt ?? (commentUncertain ? prevRes?.at ?? Date.now() : null);
  let transitionDone = Boolean(prevRes?.transitionDone);
  let transitionUncertain = false;

  // Atomically claim per-bin resolution execution via CAS BEFORE any Jira write.
  const owner = newOwnerId();
  const claimAt = Date.now();
  const claimCas = await casBinRecord(projectId, catalogBin, cur, {
    cycle,
    observedStatus: cur.observedStatus,
    recordedStock: cur.recordedStock,
    pendingOwner: owner,
    data: {
      ...cur.data,
      resolution: {
        outcome,
        state: 'in_progress',
        owner,
        at: claimAt,
        commentToken,
        commentPosted,
        commentUncertain,
        commentUncertainAt,
        transitionDone,
        transitionUncertain: false,
        error: null,
      },
    },
  });

  if (claimCas.conflict) {
    const fresh = claimCas.current;
    if (fresh.cycle !== cycle) {
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'stale_state',
        issueKey: null,
        issueVisible: false,
        jiraSynced: false,
        warnings: [],
        error: STALE_STATE_MSG,
        shelf: await getShelfStateSafe(key),
      };
    }
    if (
      outcome === 'confirmed_zero' &&
      fresh.observedStatus === 'verified_out' &&
      fresh.pendingOwner === IDLE_OWNER &&
      fresh.data.resolution?.state !== 'pending_sync' &&
      fresh.data.resolution?.state !== 'in_progress' &&
      fresh.data.lastResolution?.jiraSynced === true
    ) {
      const vis = hasValidStoredOwnership(fresh.data.filing, { projectId, binId: catalogBin.binId, cycle })
        ? await inspectOwnedIssue({ filing: fresh.data.filing, projectId, projectKey: key, binId: catalogBin.binId })
        : null;
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'already_resolved',
        issueKey: vis?.state === 'visible' ? vis.key : null,
        issueVisible: vis?.state === 'visible',
        jiraSynced: true,
        warnings: [],
        shelf: await getShelfStateSafe(key),
      };
    }
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'in_progress',
      pendingOutcome: fresh.data.resolution?.outcome ?? null,
      issueKey: null,
      issueVisible: false,
      jiraSynced: false,
      warnings: [],
      error: IN_PROGRESS_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  let acquired = claimCas.record;

  const releaseOnConsentError = async () => {
    try {
      await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: acquired.observedStatus,
        recordedStock: acquired.recordedStock,
        pendingOwner: IDLE_OWNER,
        data: {
          ...acquired.data,
          resolution: prevRes
            ? {
                ...prevRes,
                commentToken,
                commentPosted,
                commentUncertain,
                commentUncertainAt,
                transitionDone,
                owner: null,
              }
            : null,
        },
      });
    } catch {
      console.warn('Empty Shelf could not release resolution lock on consent error');
    }
  };

  const keepPending = async ({ warnings, issueVisible, shownKey, returnOutcome = 'pending_sync', retryMeta = {} }) => {
    // Nothing reached Jira on this or an earlier try, so the next person starts clean instead of inheriting a lock.
    const untouched = !prevRes && !commentPosted && !commentUncertain && !transitionUncertain;
    const errMsg = untouched
      ? `${warnings.join(' ').replace(/ ?Resolution remains pending\.|, so the resolution was kept pending and Jira was not updated/g, '')} Nothing was saved, so someone with access can still finish this count.`
      : warnings.join(' ') || 'Jira resolution sync did not complete. Resolution remains pending.';
    let saveFailed = false;
    try {
      await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: acquired.observedStatus,
        recordedStock: acquired.recordedStock,
        pendingOwner: IDLE_OWNER,
        data: {
          ...acquired.data,
          resolution: untouched
            ? null
            : {
                outcome,
                state: 'pending_sync',
                owner: null,
                at: Date.now(),
                commentToken,
                commentPosted,
                commentUncertain,
                commentUncertainAt,
                transitionDone,
                transitionUncertain,
                error: errMsg,
              },
        },
      });
    } catch {
      saveFailed = true;
      warnings.push(
        `Could not save pending resolution state to Forge storage. Lock clears after ${RUN_OVER_MINUTES} minutes; refresh and retry "${outcome}" once unlocked.`,
      );
    }
    const finalError = saveFailed ? warnings.join(' ') : errMsg;
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: saveFailed ? 'pending_sync' : returnOutcome,
      requestedOutcome: outcome,
      pendingOutcome: untouched && !saveFailed ? null : outcome,
      issueKey: issueVisible ? shownKey : null,
      issueVisible,
      jiraCommented: commentPosted,
      jiraTransitioned: transitionDone,
      jiraSynced: false,
      ...(saveFailed ? { retryAt: new Date(claimAt + RUN_OVER_MS).toISOString() } : retryMeta),
      warnings,
      error: finalError,
      shelf: await getShelfStateSafe(key),
    };
  };

  // Fresh GET proving ownership (id, project, app+bin+attempt labels) and visibility before any write.
  let vis;
  try {
    vis = await inspectOwnedIssue({ filing, projectId, projectKey: key, binId: catalogBin.binId });
  } catch (error) {
    if (isConsentError(error)) {
      await releaseOnConsentError();
      throw error;
    }
    throw error;
  }

  if (vis.state !== 'visible') {
    const safeReason =
      vis.state === 'hidden'
        ? 'The linked Jira count request was deleted or is not visible to your account, so the resolution was kept pending and Jira was not updated.'
        : vis.state === 'ownership_mismatch'
          ? vis.reason
          : `${vis.error} Resolution remains pending.`;
    return keepPending({ warnings: [safeReason], issueVisible: false, shownKey: null });
  }

  const warnings = [];
  if (vis.statusCategory === 'done') {
    transitionDone = true;
  }

  const checkpointCommentPosted = async () => {
    try {
      const midCas = await casBinRecord(projectId, catalogBin, acquired, {
        cycle,
        observedStatus: acquired.observedStatus,
        recordedStock: acquired.recordedStock,
        pendingOwner: owner,
        data: {
          ...acquired.data,
          resolution: {
            ...acquired.data.resolution,
            commentPosted: true,
            commentUncertain: false,
            commentUncertainAt: null,
          },
        },
      });
      if (midCas.ok) {
        acquired = midCas.record;
      }
    } catch {
      console.warn('Empty Shelf could not checkpoint posted comment state');
    }
  };

  // Step 1A: If a prior comment POST was uncertain, positively check Jira comments via GET first.
  // - If our exact es-res-<commentToken> comment IS found: positively verified (0 duplicate comments!).
  // - If GET fails/unreadable/incomplete: fail closed.
  // - If genuinely absent: enforce settling window + explicit ackUncertain before re-sending POST.
  //   Acknowledge alone NEVER counts as commentPosted!
  if (!commentPosted && commentUncertain) {
    let commentCheck;
    try {
      commentCheck = await findOwnedResolutionComment({ issueId: vis.id, commentToken });
    } catch (error) {
      if (isConsentError(error)) {
        await releaseOnConsentError();
        throw error;
      }
      throw error;
    }

    if (!commentCheck.ok) {
      warnings.push(commentCheck.error);
      return keepPending({ warnings, issueVisible: true, shownKey: vis.key });
    }

    if (commentCheck.found) {
      commentPosted = true;
      commentUncertain = false;
      commentUncertainAt = null;
      await checkpointCommentPosted();
    } else {
      const settled = isCommentRetrySettled({ commentUncertainAt, at: acquired.data.resolution?.at });
      if (!settled) {
        const retryAt = new Date(
          commentRetryOpensAt({ commentUncertainAt, at: acquired.data.resolution?.at }),
        ).toISOString();
        warnings.push(
          `The earlier Jira verification comment was not found yet and is still inside the ${SETTLE_SECONDS}-second settling window. ` +
            'Wait for settling to finish and check Jira before retrying so comments are not duplicated.',
        );
        return keepPending({
          warnings,
          issueVisible: true,
          shownKey: vis.key,
          returnOutcome: 'blocked_uncertain',
          retryMeta: { retryAllowed: false, retryAt },
        });
      }
      if (!ack) {
        warnings.push(
          'An earlier resolution comment had an uncertain Jira response and was not found on the issue. ' +
            'Check Jira first and explicitly confirm retry to post the verification comment.',
        );
        return keepPending({
          warnings,
          issueVisible: true,
          shownKey: vis.key,
          returnOutcome: 'blocked_uncertain',
          retryMeta: { retryAllowed: true },
        });
      }
      // Settled + positively verified absent via GET + explicitly confirmed -> allow real POST below.
      commentUncertain = false;
      commentUncertainAt = null;
    }
  }

  // Step 1B: Post verification comment if not yet positively verified on Jira.
  if (!commentPosted) {
    const commentDoc = resolutionCommentFor({
      bin: { ...catalogBin, initialRecordedStock: catalogBin.recordedStock },
      outcome,
      commentToken,
      demo: shelf.demo || Boolean(catalogBin.item),
    });
    let commentRes;
    try {
      commentRes = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${vis.id}/comment`, {
          method: 'POST',
          headers: jsonHeaders,
          body: JSON.stringify({ body: commentDoc }),
        });
    } catch (error) {
      if (isConsentError(error)) {
        await releaseOnConsentError();
        throw error;
      }
      commentUncertain = true;
      commentUncertainAt = Date.now();
      warnings.push(
        `The Jira verification comment did not receive a confirmed response. Wait ${SETTLE_SECONDS} seconds, check Jira, and retry to verify or post without duplicating comments.`,
      );
    }

    if (commentRes) {
      if (commentRes.ok) {
        commentPosted = true;
        commentUncertain = false;
        commentUncertainAt = null;
        await checkpointCommentPosted();
      } else if (commentRes.status >= 400 && commentRes.status < 500 && commentRes.status !== 408) {
        warnings.push(
          `Could not post the verification comment to Jira (HTTP ${commentRes.status}). Resolution remains pending.`,
        );
      } else {
        commentUncertain = true;
        commentUncertainAt = Date.now();
        warnings.push(
          `Jira returned HTTP ${commentRes.status} while posting the verification comment. Wait ${SETTLE_SECONDS} seconds, check Jira, and retry to verify or post without duplicating comments.`,
        );
      }
    }
  }

  // Do NOT transition the Jira ticket to Done until the verification comment is positively confirmed.
  if (!commentPosted) {
    const retryMeta = commentUncertain
      ? {
          retryAllowed: false,
          retryAt: new Date(commentRetryOpensAt({ commentUncertainAt })).toISOString(),
        }
      : {};
    return keepPending({ warnings, issueVisible: true, shownKey: vis.key, retryMeta });
  }

  // Step 2: Transition to Done ONLY after verification comment is positively posted (and if not already Done).
  if (!transitionDone) {
    let transRes;
    try {
      transRes = await api
        .asUser()
        .requestJira(route`/rest/api/3/issue/${vis.id}/transitions`, {
          headers: { Accept: 'application/json' },
        });
    } catch (error) {
      if (isConsentError(error)) {
        await releaseOnConsentError();
        throw error;
      }
      warnings.push('Could not read Jira transitions. Resolution remains pending.');
    }

    if (transRes) {
      if (!transRes.ok) {
        warnings.push(
          `Could not read Jira transitions (HTTP ${transRes.status}). Resolution remains pending.`,
        );
      } else {
        const transBody = await transRes.json().catch(() => ({}));
        const transitions = Array.isArray(transBody.transitions) ? transBody.transitions : [];
        const doneTransition = transitions.find((t) => t?.to?.statusCategory?.key === 'done');
        if (!doneTransition?.id) {
          warnings.push(
            'No "Done" transition was available on this Jira workflow; close the issue in Jira and retry.',
          );
        } else {
          let applyRes;
          try {
            applyRes = await api
              .asUser()
              .requestJira(route`/rest/api/3/issue/${vis.id}/transitions`, {
                method: 'POST',
                headers: jsonHeaders,
                body: JSON.stringify({ transition: { id: String(doneTransition.id) } }),
              });
          } catch (error) {
            if (isConsentError(error)) {
              await releaseOnConsentError();
              throw error;
            }
            transitionUncertain = true;
            warnings.push(
              'The Jira transition to Done did not receive a confirmed response. Refresh and retry after checking Jira.',
            );
          }
          if (applyRes) {
            if (applyRes.ok) {
              transitionDone = true;
            } else if (applyRes.status >= 400 && applyRes.status < 500 && applyRes.status !== 408) {
              warnings.push(
                `Jira transition to Done failed (HTTP ${applyRes.status}). Resolution remains pending.`,
              );
            } else {
              transitionUncertain = true;
              warnings.push(
                `Jira returned HTTP ${applyRes.status} while transitioning the issue to Done. Resolution remains pending.`,
              );
            }
          }
        }
      }
    }
  }

  // Resolution completes ONLY when BOTH comment AND Done transition are positively verified.
  if (!commentPosted || !transitionDone) {
    return keepPending({ warnings, issueVisible: true, shownKey: vis.key });
  }

  // Jira resolution proven complete -> atomically commit local shelf update (and increment cycle on restock).
  const nextCycle = outcome === 'restocked' ? cycle + 1 : cycle;
  const nextState =
    outcome === 'confirmed_zero'
      ? {
          cycle: nextCycle,
          observedStatus: 'verified_out',
          recordedStock: 0,
          pendingOwner: IDLE_OWNER,
          data: {
            ...acquired.data,
            resolution: {
              outcome,
              state: 'completed',
              owner: null,
              at: Date.now(),
              commentToken,
              commentPosted: true,
              commentUncertain: false,
              commentUncertainAt: null,
              transitionDone: true,
              transitionUncertain: false,
              error: null,
            },
            lastResolution: {
              cycle,
              outcome,
              resolvedAt: new Date().toISOString(),
              jiraCommented: true,
              jiraTransitioned: true,
              jiraSynced: true,
              jiraNote: warnings.length ? warnings.join(' ') : null,
            },
          },
        }
      : {
          cycle: nextCycle,
          observedStatus: 'stocked',
          recordedStock: catalogBin.recordedStock,
          pendingOwner: IDLE_OWNER,
          data: {
            flaggedAt: null,
            flaggedLang: null,
            createAttempt: null,
            priorAttempts: [],
            createError: null,
            filing: null,
            resolution: null,
            lastResolution: {
              cycle,
              outcome,
              resolvedAt: new Date().toISOString(),
              jiraCommented: true,
              jiraTransitioned: true,
              jiraSynced: true,
              jiraNote: warnings.length ? warnings.join(' ') : null,
            },
          },
        };

  let commitCas;
  try {
    commitCas = await casBinRecord(projectId, catalogBin, acquired, nextState);
  } catch (error) {
    if (error instanceof StorageError) {
      const storageWarn =
        `Jira was updated, but final shelf state could not be saved to Forge storage. ` +
        `The bin stays locked as resolving until the ${RUN_OVER_MINUTES}-minute timeout expires; refresh to check state and retry "${outcome}" once unlocked (Jira comments and Done status will not be duplicated).`;
      return {
        binId: catalogBin.binId,
        label: catalogBin.label,
        outcome: 'pending_sync',
        requestedOutcome: outcome,
        pendingOutcome: outcome,
        issueKey: vis.key,
        issueVisible: true,
        jiraCommented: true,
        jiraTransitioned: true,
        jiraSynced: false,
        retryAt: new Date(claimAt + RUN_OVER_MS).toISOString(),
        warnings: [...warnings, storageWarn],
        error: storageWarn,
        shelf: await getShelfStateSafe(key),
      };
    }
    throw error;
  }

  if (commitCas.conflict) {
    return {
      binId: catalogBin.binId,
      label: catalogBin.label,
      outcome: 'stale_state',
      issueKey: vis.key,
      issueVisible: true,
      jiraCommented: true,
      jiraTransitioned: true,
      jiraSynced: false,
      warnings: [...warnings, STALE_STATE_MSG],
      error: STALE_STATE_MSG,
      shelf: await getShelfStateSafe(key),
    };
  }

  await safeAudit(projectId, {
    kind: outcome === 'confirmed_zero' ? 'confirm_zero' : 'restock',
    binId: catalogBin.binId,
    label: catalogBin.label,
    cycle,
    lang: safeLang,
    outcome,
  });

  return {
    binId: catalogBin.binId,
    label: catalogBin.label,
    outcome,
    issueKey: vis.key,
    issueVisible: true,
    jiraCommented: true,
    jiraTransitioned: true,
    jiraSynced: true,
    warnings,
    shelf: await getShelfStateSafe(key),
  };
};

// Unknown names are an error until a shelf has been saved; after that a stale screen may hold one.
const requireShelfBin = (shelf, binId) => {
  const bin = typeof binId === 'string' ? shelf.bins.find((b) => b.binId === binId.trim().toUpperCase()) : null;
  const found = bin ?? findCatalogBin(binId, shelf.bins);
  if (!found && (!shelf.version || typeof binId !== 'string')) {
    throw new InputError(`Unknown bin "${String(binId ?? '').slice(0, 40)}".`);
  }
  return found;
};

const requireProjectAdmin = async (projectKey) => {
  let response;
  try {
    response = await api
      .asUser()
      .requestJira(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=ADMINISTER_PROJECTS,ADMINISTER`, {
        headers: { Accept: 'application/json' },
      });
  } catch (error) {
    if (isConsentError(error)) throw error;
    throw new InputError('Could not check your Jira permissions. Nothing was saved.');
  }
  if (!response.ok) {
    throw new InputError(`Could not check your Jira permissions (HTTP ${response.status}). Nothing was saved.`);
  }
  const body = await response.json().catch(() => null);
  // A Jira admin who was never added to this project's admins still runs the site.
  const has = (name) => body?.permissions?.[name]?.havePermission === true;
  if (!has('ADMINISTER_PROJECTS') && !has('ADMINISTER')) {
    throw new InputError(NOT_ADMIN_MSG);
  }
};

// A count that is open, unsent, in flight or half resolved. Such a bin must stay as it is.
const holdsCount = (record) =>
  record.observedStatus === 'empty_unverified' ||
  record.pendingOwner !== IDLE_OWNER ||
  record.data.resolution?.state === 'pending_sync' ||
  record.data.resolution?.state === 'in_progress' ||
  (record.observedStatus === 'stocked' && Boolean(record.data.createAttempt || record.data.priorAttempts.length));

// bins = null puts the demo shelf back.
const changeShelf = async ({ projectKey, expectedVersion, bins, onlyFromDemo = false }) => {
  const key = validateProjectKey(projectKey);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    throw new InputError('expectedVersion must be a non-negative integer.');
  }
  const projectId = await findProjectId(key);
  await requireProjectAdmin(key);
  const current = await readShelf(projectId);
  const refuse = async (extra) => ({ ...extra, shelf: await getShelfStateSafe(key) });
  if (current.version !== expectedVersion) return refuse({ error: SHELF_MOVED_MSG, code: 'moved' });
  if (onlyFromDemo && !current.demo) return refuse({ error: CLOSET_REFUSED_MSG, code: 'not_demo' });

  const demo = !bins;
  const nextBins = (bins ?? SYNTHETIC_CATALOG).map((bin) => {
    const same = current.bins.find((old) => isSameBin(old, bin));
    return { ...bin, rev: same ? same.rev : current.version + 1 };
  });
  const leavingBins = current.bins.filter(
    (old) => !nextBins.some((bin) => bin.binId === old.binId && bin.rev === old.rev),
  );
  const records = await readAllBinRecords(projectId, leavingBins);
  const leaving = leavingBins.map((bin, i) => ({ bin, record: records[i] }));
  const heldBins = leaving.filter(({ record }) => holdsCount(record)).map(({ bin }) => bin.binId);
  if (heldBins.length) {
    return refuse({
      error:
        `Nothing was saved. Bin ${heldBins.join(', ')} has an open or unfinished count request, so it cannot be ` +
        'removed or changed. Finish its count first, or keep its line as it is.',
      code: 'held',
      heldBins,
    });
  }
  const saved = await casShelf(projectId, current, { demo, bins: nextBins }, leaving);
  if (!saved.ok) return refuse({ error: SHELF_MOVED_MSG, code: 'moved' });
  return { saved: true, shelf: await getShelfStateSafe(key) };
};

const saveShelf = async ({ projectKey, text, expectedVersion }) => {
  const parsed = parseShelfText(text);
  if (parsed.errors) {
    return { error: describeLineErrors(parsed.errors), code: 'lines', lineErrors: parsed.errors };
  }
  return changeShelf({ projectKey, expectedVersion, bins: parsed.bins });
};

// Only from the demo shelf, so a project's own saved bins are never thrown away.
const CLOSET_REFUSED_MSG =
  'Nothing was changed. This project has its own saved bins. Go back to the demo shelf first to try the IT closet.';
const loadCloset = async ({ projectKey, expectedVersion }) =>
  changeShelf({ projectKey, expectedVersion, bins: CLOSET_BINS, onlyFromDemo: true });

const resetShelf = async ({ projectKey, expectedVersion }) =>
  changeShelf({ projectKey, expectedVersion, bins: null });

module.exports = {
  APP_LABEL,
  findProjectId,
  hasValidStoredOwnership,
  matchesOwnedIssueData,
  validateProjectKey,
  ALLOWED_TYPES,
  InputError,
  attemptLabel,
  binLabel,
  commentMarker,
  flagBinEmpty,
  getShelfState,
  loadCloset,
  resetShelf,
  resolveBinCount,
  saveShelf,
};
