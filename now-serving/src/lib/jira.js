'use strict';

const api = require('@forge/api').default;
const { route } = require('@forge/api');
const {
  buildNotMeAdf,
  buildReplyAdf,
  asksSomething,
  endsWithQuestion,
  extractQuote,
  plainWords,
  hasMention,
} = require('./adf');
const { MENTIONED, groupByPerson, howLong, nextMorningIso, summarizePeople } = require('./people');
const {
  claimAction,
  deleteApplied,
  deleteUndo,
  getApplied,
  getClearedToday,
  getUndo,
  getUserState,
  incrementCleared,
  isItemHidden,
  mutateUserState,
  pruneSnoozed,
  releaseClaim,
  saveUndo,
  setApplied,
} = require('./store');
const {
  InputError,
  firstName,
  isBotUser,
  normalizePerson,
  optionalWho,
  pickAvatar,
  requireAction,
  requireIssueKey,
  requireItemId,
  requireKind,
  requireReplyText,
  toIsoString,
} = require('./validate');

const isConsentError = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR';

const IN_FLIGHT_MESSAGE = 'This is already being sent to Jira. Refresh in a moment.';

const userClient = () => api.asUser();

const requestJson = async (path, options = {}, label = 'Jira') => {
  const res = await userClient().requestJira(path, options);
  if (!res.ok) {
    const err = new Error(`${label} returned status ${res.status}.`);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const mapWithConcurrency = async (items, limit, worker) => {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
};

const searchIssues = async (jql, fields, maxResults = 100) => {
  const collected = [];
  let nextPageToken = undefined;
  while (collected.length < maxResults) {
    const remaining = maxResults - collected.length;
    const body = { jql, fields, maxResults: Math.min(remaining, 100) };
    if (nextPageToken) body.nextPageToken = nextPageToken;
    const data = await requestJson(
      route`/rest/api/3/search/jql`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      },
      'Jira search',
    );
    const page = Array.isArray(data?.issues) ? data.issues : [];
    collected.push(...page);
    if (!data?.nextPageToken || page.length === 0) break;
    nextPageToken = data.nextPageToken;
  }
  return collected.slice(0, maxResults);
};

const fetchComments = async (issueKey) => {
  const data = await requestJson(
    route`/rest/api/3/issue/${issueKey}/comment?orderBy=-created&maxResults=100`,
    { headers: { Accept: 'application/json' } },
    'Jira comments',
  );
  return Array.isArray(data?.comments) ? data.comments : [];
};

const getMe = async () => {
  const raw = await requestJson(
    route`/rest/api/3/myself`,
    { headers: { Accept: 'application/json' } },
    'Jira profile',
  );
  if (!raw?.accountId) {
    throw new InputError('Could not load your Jira profile. Refresh and try again.');
  }
  const name =
    typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : 'You';
  return {
    id: raw.accountId,
    name,
    first: firstName(name),
    avatar: pickAvatar(raw),
    timeZone: typeof raw.timeZone === 'string' && raw.timeZone.trim() ? raw.timeZone : 'UTC',
  };
};

const sortByCreated = (comments) =>
  [...comments].sort((a, b) => (Date.parse(a?.created || '') || 0) - (Date.parse(b?.created || '') || 0));

const userReactedToComment = (comment, userId) => {
  if (!comment || !userId) return false;
  if (comment.reactedByMe === true) return true;
  if (Array.isArray(comment.reactions)) {
    return comment.reactions.some(
      (r) =>
        r?.reactedByMe === true ||
        r?.userHasReacted === true ||
        (Array.isArray(r?.users) && r.users.some((u) => u === userId || u?.accountId === userId)),
    );
  }
  if (Array.isArray(comment.reactionUsers)) {
    return comment.reactionUsers.some((u) => u === userId || u?.accountId === userId);
  }
  return false;
};

const requestSummary = (req) => {
  const fields = Array.isArray(req?.requestFieldValues) ? req.requestFieldValues : [];
  const summaryField = fields.find((f) => f?.fieldId === 'summary');
  if (typeof summaryField?.value === 'string' && summaryField.value.trim()) {
    return summaryField.value.trim();
  }
  if (typeof req?.summary === 'string' && req.summary.trim()) return req.summary.trim();
  return req?.requestType?.name || req?.issueKey || 'Approval request';
};

// Source 1: Pending service desk approvals assigned to the current user.
const fetchApprove = async (me) => {
  const listData = await requestJson(
    route`/rest/servicedeskapi/request?requestOwnership=APPROVER&approvalStatus=MY_PENDING_APPROVAL&requestStatus=OPEN_REQUESTS&expand=requestType`,
    { headers: { Accept: 'application/json' } },
    'Service Desk approvals',
  );
  const requests = Array.isArray(listData?.values) ? listData.values : [];
  let failed = false;
  const results = await mapWithConcurrency(requests, 5, async (req) => {
    const key = req?.issueKey;
    if (!key) return null;
    const person = normalizePerson(req?.reporter);
    if (!person || person.id === me.id) return null;
    try {
      const approvalData = await requestJson(
        route`/rest/servicedeskapi/request/${key}/approval`,
        { headers: { Accept: 'application/json' } },
        'Approval details',
      );
      const approvals = Array.isArray(approvalData?.values) ? approvalData.values : [];
      const pending = approvals.find((a) => {
        if (a?.finalDecision && a.finalDecision !== 'pending') return false;
        return (
          Array.isArray(a?.approvers) &&
          a.approvers.some(
            (ap) => ap?.approver?.accountId === me.id && ap?.approverDecision === 'pending',
          )
        );
      });
      if (!pending?.id) return null;
      const since = toIsoString(
        pending.createdDate?.iso8601 || pending.createdDate || req.createdDate?.iso8601 || req.createdDate,
        new Date().toISOString(),
      );
      const title = requestSummary(req);
      return {
        person,
        item: {
          id: `approve:${key}:${pending.id}`,
          kind: 'approve',
          key,
          title,
          since,
          line: 'needs your yes or no',
          quote: title,
          theirKey: null,
          can: ['approve', 'decline', 'reply', 'later'],
        },
      };
    } catch (error) {
      if (isConsentError(error)) throw error;
      failed = true;
      return null;
    }
  });
  const entries = results.filter(Boolean);
  if (failed) entries.partial = true;
  return entries;
};

// Source 2: Recent comments mentioning me where I haven't commented or reacted after.
const fetchAnswer = async (me) => {
  let issues;
  try {
    issues = await searchIssues(
      'comment ~ currentUser() AND updated >= -30d',
      ['summary', 'assignee', 'reporter', 'status'],
      100,
    );
  } catch (error) {
    if (isConsentError(error)) throw error;
    issues = await searchIssues(
      '(assignee = currentUser() OR reporter = currentUser() OR watcher = currentUser()) AND updated >= -30d',
      ['summary', 'assignee', 'reporter', 'status'],
      100,
    );
  }
  let failed = false;
  const perIssue = await mapWithConcurrency(issues.slice(0, 100), 5, async (issue) => {
    const key = issue?.key;
    if (!key) return [];
    try {
      const comments = sortByCreated(await fetchComments(key));
      if (!comments.length) return [];

      let lastMyCommentMs = -1;
      for (const c of comments) {
        if (c?.author?.accountId === me.id) {
          const ms = Date.parse(c.created || '') || 0;
          if (ms > lastMyCommentMs) lastMyCommentMs = ms;
        }
      }

      // Keep only the newest unanswered mention from each person on this issue.
      const latestByAuthor = new Map();
      for (const c of comments) {
        if (!c?.author || isBotUser(c.author)) continue;
        if (c.author.accountId === me.id) continue;
        if (!hasMention(c.body, me.id)) continue;
        const ms = Date.parse(c.created || '') || 0;
        if (lastMyCommentMs >= ms && lastMyCommentMs >= 0) continue;
        if (userReactedToComment(c, me.id)) continue;
        const person = normalizePerson(c.author);
        if (!person) continue;
        const prev = latestByAuthor.get(person.id);
        if (!prev || ms >= prev.ms) {
          latestByAuthor.set(person.id, { person, comment: c, ms });
        }
      }

      const title = issue?.fields?.summary || key;
      return [...latestByAuthor.values()].map(({ person, comment }) => ({
        person,
        item: {
          id: `answer:${key}:${comment.id}`,
          kind: 'answer',
          key,
          title,
          since: toIsoString(comment.created, new Date().toISOString()),
          line: asksSomething(comment.body) ? 'asked you a question' : MENTIONED,
          quote: comment.jsdPublic === false ? null : extractQuote(comment.body),
          theirKey: null,
          can: ['reply', 'later', 'notme'],
        },
      }));
    } catch (error) {
      if (isConsentError(error)) throw error;
      failed = true;
      return [];
    }
  });
  const entries = perIssue.flat();
  if (failed) entries.partial = true;
  return entries;
};

// Source 3: Open issues assigned to me that block another person's open issue.
const fetchUnblock = async (me) => {
  const issues = await searchIssues(
    'assignee = currentUser() AND statusCategory != Done',
    ['summary', 'issuelinks', 'status', 'updated', 'created'],
    100,
  );
  const issueCache = new Map();
  const entries = [];
  let failed = false;
  for (const issue of issues) {
    const key = issue?.key;
    const links = Array.isArray(issue?.fields?.issuelinks) ? issue.fields.issuelinks : [];
    for (const link of links) {
      const outward = link?.outwardIssue;
      if (!outward?.key) continue;
      const isBlocks =
        link?.type?.outward?.toLowerCase() === 'blocks' ||
        link?.type?.name?.toLowerCase() === 'blocks';
      if (!isBlocks) continue;
      if (outward.fields?.status?.statusCategory?.key === 'done') continue;

      let target = outward;
      const needsFetch =
        !target.fields?.status ||
        (!target.fields?.assignee && !target.fields?.reporter) ||
        !target.fields?.created;
      if (needsFetch) {
        if (!issueCache.has(outward.key)) {
          try {
            const fetched = await requestJson(
              route`/rest/api/3/issue/${outward.key}?fields=summary,status,assignee,reporter,created`,
              { headers: { Accept: 'application/json' } },
              'Linked ticket',
            );
            issueCache.set(outward.key, fetched);
          } catch (error) {
            if (isConsentError(error)) throw error;
            failed = true;
            issueCache.set(outward.key, null);
          }
        }
        target = issueCache.get(outward.key) || target;
      }

      if (target?.fields?.status?.statusCategory?.key === 'done') continue;
      const owner = target?.fields?.assignee || target?.fields?.reporter;
      const person = normalizePerson(owner);
      if (!person || person.id === me.id) continue;

      // Nobody waited before both tickets were there.
      const since = toIsoString(
        [target?.fields?.created, issue?.fields?.created].filter(Boolean)
          .sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1),
        new Date().toISOString(),
      );
      entries.push({
        person,
        item: {
          id: `unblock:${key}:${outward.key}`,
          kind: 'unblock',
          key,
          title: issue?.fields?.summary || key,
          since,
          line: `can't start until you finish ${key}`,
          quote: null,
          theirKey: outward.key,
          can: ['done', 'reply', 'later', 'notme'],
        },
      });
    }
  }
  if (failed) entries.partial = true;
  return entries;
};

const isWaitingOnRequesterStatus = (statusName) => {
  if (typeof statusName !== 'string') return false;
  return /\b(waiting|pending)\b/i.test(statusName) && /\b(customer|reporter|requester)\b/i.test(statusName);
};

// Source 4: Open tickets I filed waiting on customer/reporter/requester or ending with a question.
const fetchReply = async (me) => {
  const issues = await searchIssues(
    'reporter = currentUser() AND statusCategory != Done',
    ['summary', 'status', 'updated', 'created', 'assignee', 'comment'],
    100,
  );
  let failed = false;
  const results = await mapWithConcurrency(issues, 5, async (issue) => {
    const key = issue?.key;
    if (!key) return null;
    try {
      const embedded = issue?.fields?.comment;
      let rawComments;
      if (embedded && Array.isArray(embedded.comments) && embedded.comments.length === embedded.total) {
        rawComments = embedded.comments;
      } else {
        rawComments = await fetchComments(key);
      }
      const publicComments = sortByCreated(rawComments.filter((c) => c?.jsdPublic !== false));
      const last = publicComments[publicComments.length - 1] || null;
      const statusWaiting = isWaitingOnRequesterStatus(issue?.fields?.status?.name);
      const lastByOther = last?.author && !isBotUser(last.author) && last.author.accountId !== me.id;
      const endsQuestion = Boolean(lastByOther && endsWithQuestion(last.body));

      if (!statusWaiting && !endsQuestion) return null;
      if (last?.author?.accountId === me.id) return null;

      const person = lastByOther
        ? normalizePerson(last.author)
        : normalizePerson(issue?.fields?.assignee);
      if (!person || person.id === me.id) return null;

      const since = toIsoString(
        last?.created || issue?.fields?.updated || issue?.fields?.created,
        new Date().toISOString(),
      );
      return {
        person,
        item: {
          id: `reply:${key}:${last?.id || 'status'}`,
          kind: 'reply',
          key,
          title: issue?.fields?.summary || key,
          since,
          line: 'is waiting for your answer on the ticket you filed',
          quote: lastByOther ? extractQuote(last.body) : null,
          theirKey: null,
          can: ['reply', 'later', 'notme'],
        },
      };
    } catch (error) {
      if (isConsentError(error)) throw error;
      failed = true;
      return null;
    }
  });
  const entries = results.filter(Boolean);
  if (failed) entries.partial = true;
  return entries;
};

// Source 5: tickets given to me where the person who filed them has heard nothing back from me.
const fetchSilent = async (me) => {
  // Only help desk requests. A teammate's task sitting with me isn't someone left without an answer.
  const issues = await searchIssues(
    'assignee = currentUser() AND statusCategory != Done AND reporter != currentUser() ' +
      'AND "Request Type" IS NOT EMPTY ORDER BY created ASC',
    ['summary', 'reporter', 'created', 'description', 'comment'],
    100,
  ).catch((error) => {
    // Jira without a help desk doesn't know the field, so nobody can be waiting there.
    if (error?.status === 400) return [];
    throw error;
  });
  let failed = false;
  const entries = await mapWithConcurrency(issues, 5, async (issue) => {
    const person = normalizePerson(issue?.fields?.reporter);
    if (!issue?.key || !person || person.id === me.id) return null;
    if (isBotUser(issue.fields.reporter)) return null;
    try {
      const embedded = issue.fields.comment;
      const complete =
        Array.isArray(embedded?.comments) && embedded.comments.length === embedded.total;
      const all = sortByCreated(
        (complete ? embedded.comments : await fetchComments(issue.key)).filter(
          (c) => c?.jsdPublic !== false && !isBotUser(c?.author),
        ),
      );
      // I answered, or somebody else here did. A coworker who asks something on the request is
      // waiting too, so that one stays visible.
      const isStaff = (c) => {
        const author = c?.author;
        if (!author || isBotUser(author)) return false;
        if (author.accountId === me.id) return true;
        if (author.accountType !== 'atlassian' || author.accountId === person.id) return false;
        return !asksSomething(c.body);
      };
      let lastStaffIdx = -1;
      all.forEach((c, index) => {
        if (isStaff(c)) lastStaffIdx = index;
      });
      // Anyone on the request can ask again, not only whoever filed it. If nobody has since the
      // last answer from staff, the ball isn't with me.
      const after = all.slice(lastStaffIdx + 1);
      const first =
        after.find((c) => c?.author?.accountId === person.id || c?.author?.accountType !== 'atlassian') ??
        after[0] ??
        null;
      if (lastStaffIdx >= 0 && !first) return null;
      const asking = normalizePerson(first?.author) ?? person;
      if (asking.id === me.id) return null;
      return {
        person: asking,
        item: {
          id: `silent:${issue.key}:${first?.id ?? 'new'}`,
          kind: 'answer',
          key: issue.key,
          title: issue.fields.summary || issue.key,
          since: toIsoString(first?.created ?? issue.fields.created, new Date().toISOString()),
          line: lastStaffIdx >= 0
            ? 'wrote back and is waiting for you'
            : "asked for help and hasn't heard from you",
          quote: extractQuote(first?.body ?? issue.fields.description) || issue.fields.summary,
          theirKey: null,
          can: ['reply', 'later', 'notme'],
        },
      };
    } catch (error) {
      if (isConsentError(error)) throw error;
      failed = true;
      return null;
    }
  });
  const out = entries.filter(Boolean);
  if (failed) out.partial = true;
  return out;
};

const load = async ({ now = new Date() } = {}) => {
  const nowDate = now instanceof Date ? now : new Date(now);
  const checkedAt = toIsoString(nowDate, new Date().toISOString());
  const me = await getMe();
  const state = await getUserState(me.id);
  if (pruneSnoozed(state, checkedAt)) {
    await mutateUserState(
      me.id,
      (fresh) => {
        pruneSnoozed(fresh, checkedAt);
        return true;
      },
      nowDate.getTime(),
    );
  }

  const sources = [
    fetchApprove(me),
    fetchAnswer(me),
    fetchUnblock(me),
    fetchReply(me),
    fetchSilent(me),
  ];
  const settled = await Promise.allSettled(sources);

  let partial = false;
  const rawEntries = [];
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      if (result.value?.partial) partial = true;
      rawEntries.push(...result.value);
    } else {
      if (isConsentError(result.reason)) throw result.reason;
      partial = true;
    }
  }

  const visibleEntries = rawEntries.filter((entry) => !isItemHidden(state, entry.item.id, checkedAt));
  // The same ticket can turn up twice (they mentioned me on a ticket I hold). Once is enough.
  const spoken = new Set(
    visibleEntries
      .filter((e) => e.item.kind !== 'unblock' && !e.item.id.startsWith('silent:'))
      .map((e) => `${e.person.id} ${e.item.key}`),
  );
  const people = groupByPerson(
    visibleEntries.filter(
      (e) => !e.item.id.startsWith('silent:') || !spoken.has(`${e.person.id} ${e.item.key}`),
    ),
  );

  return {
    me: {
      id: me.id,
      name: me.name,
      first: me.first,
      avatar: me.avatar,
    },
    people,
    cleared: { today: getClearedToday(state, new Date(checkedAt), me.timeZone) },
    checkedAt,
    partial,
  };
};

const parseApprovalId = (itemId) => {
  const parts = String(itemId || '').split(':');
  if (parts.length >= 3 && parts[0] === 'approve' && parts[2]) return parts[2];
  return null;
};

// Who to answer, and whether their note was between staff. An answer to an internal note stays
// internal, so if the comments can't be read nothing is sent.
const findTarget = async (key, itemId, kind, me) => {
  let internal = kind === 'unblock'; // about a coworker's ticket, on a ticket a customer may read
  let comments = [];
  if (kind === 'answer' || kind === 'reply') {
    comments = await fetchComments(key);
  }
  try {
    if (comments.length) {
      const parts = String(itemId || '').split(':');
      const commentId = parts.length >= 3 ? parts[2] : null;
      const match =
        (commentId && commentId !== 'status'
          ? comments.find((c) => String(c?.id) === String(commentId))
          : null) ||
        sortByCreated(comments)
          .reverse()
          .find((c) => c?.author && !isBotUser(c.author) && c.author.accountId !== me.id);
      internal = match?.jsdPublic === false;
      const person = normalizePerson(match?.author);
      if (person && person.id !== me.id) return { person, internal };
    }
    const issue = await requestJson(
      route`/rest/api/3/issue/${key}?fields=assignee,reporter`,
      { headers: { Accept: 'application/json' } },
      'Ticket details',
    );
    const candidate = normalizePerson(issue?.fields?.assignee) || normalizePerson(issue?.fields?.reporter);
    return { person: candidate && candidate.id !== me.id ? candidate : null, internal };
  } catch (error) {
    if (isConsentError(error)) throw error;
    return { person: null, internal };
  }
};

const postComment = async (key, adfBody, { internal = false } = {}) => {
  return requestJson(
    route`/rest/api/3/issue/${key}/comment`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        body: adfBody,
        // On a help desk request this keeps the note between staff. Elsewhere Jira ignores it.
        ...(internal
          ? { properties: [{ key: 'sd.public.comment', value: { internal: true } }] }
          : {}),
      }),
    },
    'Comment',
  );
};

// My own comment with these words, if Jira has it.
const findMine = async (key, me, adf, sinceIso) => {
  const want = plainWords(adf);
  const since = Date.parse(sinceIso) - 10000; // the two clocks differ a little
  const comments = await fetchComments(key);
  return comments.find((c) => c?.author?.accountId === me.id
    && Date.parse(c.created) >= since && plainWords(c.body) === want) ?? null;
};

const UNSURE = "Jira didn't say whether that went out. Look at the ticket before you send it again.";

// Posts at most once. The marker is saved before posting. When Jira breaks without saying whether
// it took the comment, the ticket is read before anything is sent again.
const postOnce = async ({ me, key, markId, action, adf, internal, nowIso, repeatAfterMs = Infinity }) => {
  const prior = await getApplied(me.id, markId, action);
  const old = prior && Date.parse(nowIso) - Date.parse(prior.at) > repeatAfterMs;
  if (prior && !prior.pending && !old) return { already: true };
  if (prior?.pending) {
    const found = await findMine(key, me, adf, prior.at);
    if (found) {
      await setApplied(me.id, markId, action, { at: prior.at, commentId: found.id });
      return { created: found };
    }
  }
  await setApplied(me.id, markId, action, { at: nowIso, pending: true });
  let created;
  try {
    created = await postComment(key, adf, { internal });
  } catch (error) {
    if (isConsentError(error) || (error?.status >= 400 && error.status < 500)) {
      await deleteApplied(me.id, markId, action);
      throw error;
    }
    created = await findMine(key, me, adf, nowIso).catch(() => null);
    if (!created) throw new InputError(UNSURE);
  }
  await setApplied(me.id, markId, action, { at: nowIso, commentId: created?.id || null });
  return { created };
};

const deleteComment = async (key, commentId) => {
  await requestJson(
    route`/rest/api/3/issue/${key}/comment/${commentId}`,
    { method: 'DELETE' },
    'Delete comment',
  ).catch((error) => {
    // Already gone is what we wanted.
    if (error?.status !== 404) throw error;
  });
};

const handleUndo = async ({ token, me, now }) => {
  const nowMs = now.getTime();
  if (typeof token !== 'string' || !token) {
    return { ok: false, message: 'Nothing to undo. It may have already been undone.', undo: null };
  }
  const claim = await claimAction(me.id, `undo:${token}`, 'undo', nowMs);
  if (!claim) {
    return { ok: false, message: 'Nothing to undo. It may have already been undone.', undo: null };
  }
  try {
    const record = await getUndo(token);
    if (!record || record.userId !== me.id) {
      return { ok: false, message: 'Nothing to undo. It may have already been undone.', undo: null };
    }

    let message = 'Undone.';
    if (record.type === 'reply') {
      if (record.commentId) await deleteComment(record.key, record.commentId);
      if (record.dedupeKey) await deleteApplied(me.id, record.dedupeKey, 'reply');
    } else if (record.type === 'notme') {
      if (record.commentId) await deleteComment(record.key, record.commentId);
      await deleteApplied(me.id, record.itemId, 'notme');
    } else if (record.type === 'done') {
      const transData = await requestJson(
        route`/rest/api/3/issue/${record.key}/transitions`,
        { headers: { Accept: 'application/json' } },
        'Transitions',
      );
      const transitions = Array.isArray(transData?.transitions) ? transData.transitions : [];
      const match =
        transitions.find(
          (t) =>
            record.prevStatusName &&
            t?.to?.name?.toLowerCase() === record.prevStatusName.toLowerCase(),
        ) || transitions.find((t) => t?.to?.statusCategory?.key !== 'done');
      if (!match) {
        return {
          ok: false,
          message: 'Could not move this ticket back automatically. Update it in Jira instead.',
          undo: null,
        };
      }
      await requestJson(
        route`/rest/api/3/issue/${record.key}/transitions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ transition: { id: match.id } }),
        },
        'Transition',
      );
      // Some workflows have no way straight back. Say where it really is.
      const now = match.to?.name;
      if (record.prevStatusName && now?.toLowerCase() !== record.prevStatusName.toLowerCase()) {
        message = `Opened again, but in “${now}”. It was in “${record.prevStatusName}” before.`;
      }
      await deleteApplied(me.id, record.itemId, 'done');
    }

    await mutateUserState(
      me.id,
      (fresh) => {
        if (record.type === 'notme' && record.itemId) delete fresh.hidden[record.itemId];
        if (record.type === 'later' && record.itemId) delete fresh.snoozed[record.itemId];
        if (record.dateKey && Number.isInteger(fresh.cleared[record.dateKey])) {
          fresh.cleared[record.dateKey] = Math.max(0, fresh.cleared[record.dateKey] - 1);
        }
        return true;
      },
      nowMs,
    );
    await deleteUndo(token);
    return { ok: true, message, undo: null };
  } finally {
    await releaseClaim(claim);
  }
};

const act = async ({ itemId, key, kind, action, text, now = new Date() } = {}) => {
  const checkedAction = requireAction(action);
  const me = await getMe();
  const state = await getUserState(me.id);
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = toIsoString(nowDate, new Date().toISOString());

  if (checkedAction === 'undo') {
    return handleUndo({ token: text, me, now: nowDate });
  }

  const checkedItemId = requireItemId(itemId);
  const checkedKey = requireIssueKey(key);
  const checkedKind = requireKind(kind);
  const nowMs = nowDate.getTime();

  if (checkedAction === 'approve' || checkedAction === 'decline') {
    const decision = checkedAction === 'approve' ? 'approve' : 'decline';
    const alreadyMessage =
      decision === 'approve' ? 'You already approved this.' : 'You already declined this.';
    const prior = await getApplied(me.id, checkedItemId, decision);
    if (prior) {
      return { ok: false, message: alreadyMessage, undo: null };
    }

    const approvalId = parseApprovalId(checkedItemId);
    if (!approvalId) {
      return {
        ok: false,
        message: 'That approval could not be identified. Refresh the page and try again.',
        undo: null,
      };
    }
    const approvalData = await requestJson(
      route`/rest/servicedeskapi/request/${checkedKey}/approval`,
      { headers: { Accept: 'application/json' } },
      'Approval check',
    );
    const approvals = Array.isArray(approvalData?.values) ? approvalData.values : [];
    const target = approvals.find((a) => String(a?.id) === String(approvalId));

    if (!target) {
      return {
        ok: false,
        message: 'This approval is no longer waiting on you. Refresh to update the list.',
        undo: null,
      };
    }
    if (target.finalDecision && target.finalDecision !== 'pending') {
      const verb = target.finalDecision === 'approved' ? 'approved' : 'declined';
      return {
        ok: false,
        message: `Someone else already ${verb} this.`,
        undo: null,
      };
    }
    const myApprover = Array.isArray(target.approvers)
      ? target.approvers.find((ap) => ap?.approver?.accountId === me.id)
      : null;
    if (!myApprover) {
      return {
        ok: false,
        message: 'This approval is no longer waiting on you. Refresh to update the list.',
        undo: null,
      };
    }
    if (myApprover.approverDecision && myApprover.approverDecision !== 'pending') {
      return {
        ok: false,
        message: `You already ${myApprover.approverDecision} this.`,
        undo: null,
      };
    }

    const claim = await claimAction(me.id, checkedItemId, decision, nowMs);
    if (!claim) {
      const priorNow = await getApplied(me.id, checkedItemId, decision);
      return { ok: false, message: priorNow ? alreadyMessage : IN_FLIGHT_MESSAGE, undo: null };
    }
    try {
      if (await getApplied(me.id, checkedItemId, decision)) {
        return { ok: false, message: alreadyMessage, undo: null };
      }
      await setApplied(me.id, checkedItemId, decision, { at: nowIso });
      try {
        await requestJson(
          route`/rest/servicedeskapi/request/${checkedKey}/approval/${target.id}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ decision }),
          },
          'Approval decision',
        );
      } catch (error) {
        await deleteApplied(me.id, checkedItemId, decision);
        throw error;
      }

      await mutateUserState(
        me.id,
        (fresh) => {
          incrementCleared(fresh, nowDate, me.timeZone, 1);
          return true;
        },
        nowMs,
      );
      return {
        ok: true,
        message: decision === 'approve' ? `Approved ${checkedKey}.` : `Declined ${checkedKey}.`,
        undo: null,
      };
    } finally {
      await releaseClaim(claim);
    }
  }

  if (checkedAction === 'reply') {
    const replyText = requireReplyText(text);
    const dedupeKey = `reply:${checkedItemId}:${replyText}`;
    const alreadyMessage = 'That reply was already sent.';
    const target = await findTarget(checkedKey, checkedItemId, checkedKind, me);
    const claim = await claimAction(me.id, checkedItemId, 'reply', nowMs);
    if (!claim) {
      const priorNow = await getApplied(me.id, dedupeKey, 'reply');
      const sent = priorNow && !priorNow.pending;
      return { ok: false, message: sent ? alreadyMessage : IN_FLIGHT_MESSAGE, undo: null };
    }
    try {
      const { already, created } = await postOnce({
        me, key: checkedKey, markId: dedupeKey, action: 'reply', nowIso,
        adf: buildReplyAdf(replyText, target.person), internal: target.internal,
      });
      if (already) return { ok: false, message: alreadyMessage, undo: null };
      let dateKey = null;
      await mutateUserState(
        me.id,
        (fresh) => {
          dateKey = incrementCleared(fresh, nowDate, me.timeZone, 1);
          return true;
        },
        nowMs,
      );
      const undo = await saveUndo({
        type: 'reply',
        userId: me.id,
        itemId: checkedItemId,
        key: checkedKey,
        commentId: created?.id || null,
        dateKey,
        dedupeKey,
      });
      return {
        ok: true,
        message: target.internal
          ? `Sent your reply on ${checkedKey}. Only staff can see it.`
          : `Sent your reply on ${checkedKey}.`,
        undo,
      };
    } finally {
      await releaseClaim(claim);
    }
  }

  if (checkedAction === 'done') {
    const issue = await requestJson(
      route`/rest/api/3/issue/${checkedKey}?fields=status`,
      { headers: { Accept: 'application/json' } },
      'Ticket status',
    );
    if (issue?.fields?.status?.statusCategory?.key === 'done') {
      return { ok: false, message: `${checkedKey} is already done.`, undo: null };
    }
    const alreadyMessage = `You already marked ${checkedKey} done.`;
    // Jira just said it's open. An older marker means somebody opened it again since.
    const justDone = async () => {
      const mark = await getApplied(me.id, checkedItemId, 'done');
      return Boolean(mark) && nowMs - Date.parse(mark.at) < 60000;
    };
    if (await justDone()) {
      return { ok: false, message: alreadyMessage, undo: null };
    }

    const transData = await requestJson(
      route`/rest/api/3/issue/${checkedKey}/transitions`,
      { headers: { Accept: 'application/json' } },
      'Transitions',
    );
    const transitions = Array.isArray(transData?.transitions) ? transData.transitions : [];
    // "Canceled" and "Declined" also count as done in Jira. Finishing must never pick those.
    const finished = transitions.filter(
      (t) =>
        t?.to?.statusCategory?.key === 'done' &&
        !/cancel|declin|reject|won'?t|duplicate|withdraw/i.test(`${t.name} ${t.to.name}`),
    );
    const doneTransition =
      finished.find((t) => /^(done|resolved?|completed?)$/i.test(t.to.name)) ?? finished[0];
    if (!doneTransition) {
      return {
        ok: false,
        message: `There is no Done step available on ${checkedKey}. Open it in Jira to update it.`,
        undo: null,
      };
    }

    const claim = await claimAction(me.id, checkedItemId, 'done', nowMs);
    if (!claim) {
      return { ok: false, message: (await justDone()) ? alreadyMessage : IN_FLIGHT_MESSAGE, undo: null };
    }
    try {
      if (await justDone()) {
        return { ok: false, message: alreadyMessage, undo: null };
      }
      const prevStatusName = issue?.fields?.status?.name || null;
      await requestJson(
        route`/rest/api/3/issue/${checkedKey}/transitions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ transition: { id: doneTransition.id } }),
        },
        'Transition',
      );
      await setApplied(me.id, checkedItemId, 'done', { at: nowIso });
      let dateKey = null;
      await mutateUserState(
        me.id,
        (fresh) => {
          dateKey = incrementCleared(fresh, nowDate, me.timeZone, 1);
          return true;
        },
        nowMs,
      );
      const undo = await saveUndo({
        type: 'done',
        userId: me.id,
        itemId: checkedItemId,
        key: checkedKey,
        prevStatusName,
        dateKey,
      });
      return {
        ok: true,
        message: `Marked ${checkedKey} done.`,
        undo,
      };
    } finally {
      await releaseClaim(claim);
    }
  }

  if (checkedAction === 'notme') {
    const alreadyMessage = 'You already flagged this as not yours.';
    const flagged = await getApplied(me.id, checkedItemId, 'notme');
    if (state.hidden[checkedItemId] || (flagged && !flagged.pending)) {
      return { ok: false, message: alreadyMessage, undo: null };
    }
    const issue = await requestJson(
      route`/rest/api/3/issue/${checkedKey}?fields=assignee,reporter`,
      { headers: { Accept: 'application/json' } },
      'Ticket details',
    );
    const teammates = [issue?.fields?.assignee, issue?.fields?.reporter]
      .filter((user, i, all) => user?.accountType === 'atlassian' && user.accountId !== me.id &&
        all.findIndex((other) => other?.accountId === user.accountId) === i)
      .map(normalizePerson);
    const claim = await claimAction(me.id, checkedItemId, 'notme', nowMs);
    if (!claim) {
      const priorNow = await getApplied(me.id, checkedItemId, 'notme');
      const sent = priorNow && !priorNow.pending;
      return { ok: false, message: sent ? alreadyMessage : IN_FLIGHT_MESSAGE, undo: null };
    }
    try {
      const { already, created } = await postOnce({
        me, key: checkedKey, markId: checkedItemId, action: 'notme', nowIso,
        adf: buildNotMeAdf(teammates, optionalWho(text)), internal: true,
      });
      if (already) return { ok: false, message: alreadyMessage, undo: null };
      let dateKey = null;
      await mutateUserState(
        me.id,
        (fresh) => {
          fresh.hidden[checkedItemId] = { at: nowIso };
          dateKey = incrementCleared(fresh, nowDate, me.timeZone, 1);
          return true;
        },
        nowMs,
      );
      const undo = await saveUndo({
        type: 'notme',
        userId: me.id,
        itemId: checkedItemId,
        key: checkedKey,
        commentId: created?.id || null,
        dateKey,
      });
      return {
        ok: true,
        message: `Flagged ${checkedKey} as not yours and hid it.`,
        undo,
      };
    } finally {
      await releaseClaim(claim);
    }
  }

  // action === 'later'
  const until = nextMorningIso(nowDate, me.timeZone);
  let alreadySaved = false;
  let dateKey = null;
  await mutateUserState(
    me.id,
    (fresh) => {
      const existingSnooze = fresh.snoozed[checkedItemId];
      if (existingSnooze?.until && Date.parse(existingSnooze.until) > Date.parse(nowIso)) {
        alreadySaved = true;
        return false;
      }
      fresh.snoozed[checkedItemId] = { until };
      dateKey = incrementCleared(fresh, nowDate, me.timeZone, 1);
      return true;
    },
    nowMs,
  );
  if (alreadySaved) {
    return { ok: false, message: 'This item is already saved for tomorrow morning.', undo: null };
  }
  const undo = await saveUndo({
    type: 'later',
    userId: me.id,
    itemId: checkedItemId,
    key: checkedKey,
    dateKey,
  });
  return {
    ok: true,
    message: 'Hidden until tomorrow at 8:00.',
    undo,
  };
};

const whoIsWaitingOnMe = async () => {
  const result = await load();
  return {
    summary: summarizePeople(result.people),
    ...result,
    people: result.people.map(({ waitingSince, ...person }) => ({
      ...person,
      waited: howLong(waitingSince),
      items: person.items.map(({ since, ...item }) => ({ ...item, waited: howLong(since) })),
    })),
  };
};

const answerSomeone = async ({ issueKey, text } = {}) => {
  const checkedKey = requireIssueKey(issueKey);
  const replyText = requireReplyText(text);
  const me = await getMe();
  const nowMs = Date.now();
  const markId = `rovo:${checkedKey}:${replyText}`;
  const claim = await claimAction(me.id, markId, 'reply', nowMs);
  if (!claim) return { ok: false, message: IN_FLIGHT_MESSAGE };
  let posted;
  let internal;
  try {
    // The newest thing anyone else said. If that was a note between staff, so is the answer.
    ({ internal } = await findTarget(checkedKey, null, 'answer', me));
    posted = await postOnce({
      me, key: checkedKey, markId, action: 'reply', nowIso: new Date(nowMs).toISOString(),
      adf: buildReplyAdf(replyText, null), internal, repeatAfterMs: 10 * 60000,
    });
  } finally {
    await releaseClaim(claim);
  }
  if (posted.already) {
    return { ok: false, message: `That same reply is already on ${checkedKey}.` };
  }
  const { created } = posted;
  return {
    ok: true,
    issueKey: checkedKey,
    commentId: created?.id || null,
    postedAt: new Date().toISOString(),
    postedBy: me.name,
    message: internal
      ? `Posted your reply on ${checkedKey} as an internal note.`
      : `Posted your reply on ${checkedKey}.`,
  };
};

module.exports = {
  answerSomeone,
  act,
  fetchAnswer,
  fetchApprove,
  fetchComments,
  fetchReply,
  fetchUnblock,
  getMe,
  isConsentError,
  load,
  mapWithConcurrency,
  requestJson,
  sortByCreated,
  whoIsWaitingOnMe,
};
