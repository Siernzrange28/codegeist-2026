'use strict';

const {
  addComment,
  closeTicket,
  deleteComment,
  fetchCreated,
  fetchIssueMeta,
  fetchOpenTickets,
  findCommentSince,
  getMyself,
  getProject,
  isProjectAdmin,
  reopenTicket,
  stripInternalTicketFields,
} = require('./jira');
const { buildHistory, recent } = require('./history');
const { applyKeepApart, applyPutTogether, enrichPilesWithSent, pileTickets } = require('./pile');
const {
  claim,
  claimReply,
  getAttempt,
  getRules,
  getSentList,
  releaseReply,
  replyLanded,
  saveAttempt,
  saveRules,
  upsertSentSummary,
} = require('./store');
const {
  InputError,
  cleanPileTitle,
  optionalIssueKey,
  requireAttempt,
  requireKeys,
  requireProjectKey,
  requireSendText,
} = require('./validate');

const BATCH_SIZE = 5;
const MAX_HISTORY_KEYS = 1000;
const TIME_BUDGET_MS = 16000;
const HOLD_MS = 40000; // longer than Forge lets one call live
const CANT_TELL = "Couldn't check whether the reply arrived. Look at the ticket before sending again.";
const NOT_SENT = 'Taken back before it went out.';

function renderReplyText(template, first) {
  const safeFirst = first && String(first).trim() ? String(first).trim() : 'there';
  return String(template).replace(/\{first\}/g, safeFirst);
}

// Something of this send is still in Jira: a comment, or a ticket it closed.
const canTakeBack = (item) =>
  Boolean(item && ((item.commentId && !item.undone) || (item.closed && item.prevStatus)));

function toPublicSent(record, viewerAccountId = null, viewerIsAdmin = false) {
  const done = [];
  const failed = [];
  for (const key of record.keys || []) {
    const item = record.items?.[key];
    if (!item) continue;
    if (item.status === 'done') {
      done.push(key);
    } else if (item.status === 'failed') {
      failed.push({ key, why: item.why || 'Could not update this ticket.' });
    }
  }
  const canUndoByUser =
    Boolean(viewerAccountId && record.byAccountId === viewerAccountId) || Boolean(viewerIsAdmin);
  const hasUndoableComment = Object.values(record.items || {}).some(canTakeBack);

  return {
    id: record.id,
    pileTitle: record.pileTitle || 'Untitled pile',
    text: record.text || '',
    at: record.at,
    closing: Boolean(record.close),
    done,
    failed,
    undoable: !record.undone && hasUndoableComment && canUndoByUser,
  };
}

function toStoredSummary(record) {
  const done = [];
  const failed = [];
  for (const key of record.keys || []) {
    const item = record.items?.[key];
    if (!item) continue;
    if (item.status === 'done') done.push(key);
    else if (item.status === 'failed') failed.push({ key, why: item.why || 'Could not update this ticket.' });
  }
  const hasUndoableComment = Object.values(record.items || {}).some(canTakeBack);
  return {
    id: record.id,
    pileTitle: record.pileTitle || 'Untitled pile',
    text: record.text || '',
    at: record.at,
    byAccountId: record.byAccountId || '',
    closing: Boolean(record.close),
    done,
    told: (record.keys || []).filter((key) => {
      const item = record.items?.[key];
      return item && !item.undone && (item.commentId || item.status === 'done');
    }),
    failed,
    left: (record.keys || []).length - done.length - failed.length,
    undone: Boolean(record.undone),
    undoable: !record.undone && hasUndoableComment,
  };
}

async function loadDesk({ projectKey: rawProjectKey }) {
  const projectKey = requireProjectKey(rawProjectKey);
  const [project, rawTickets, rules, sentSummaries, me, admin] = await Promise.all([
    getProject(projectKey),
    fetchOpenTickets(projectKey),
    getRules(projectKey),
    getSentList(projectKey),
    getMyself(),
    isProjectAdmin(projectKey),
  ]);

  const rawPiles = pileTickets(rawTickets, rules);
  const piles = enrichPilesWithSent(rawPiles, rawTickets, sentSummaries);
  const tickets = rawTickets.map(stripInternalTicketFields);
  // Someone else's reply shows only beside a ticket this person can open.
  const visible = new Set(rawTickets.map((t) => t.key));
  const mine = (s) => Boolean(me.accountId && s.byAccountId === me.accountId);
  const sent = sentSummaries.filter((s) => mine(s) || (s.done || []).some((k) => visible.has(k))).map((s) => ({
    id: s.id,
    pileTitle: s.pileTitle || 'Untitled pile',
    text: s.text || '',
    at: s.at,
    closing: Boolean(s.closing),
    done: Array.isArray(s.done) ? s.done : [],
    failed: Array.isArray(s.failed) ? s.failed : [],
    undoable:
      Boolean(s.undoable) &&
      !s.undone &&
      ((me.accountId && s.byAccountId === me.accountId) || admin),
  }));

  return { project, tickets, piles, sent, me: me.displayName };
}

async function sendReply({
  projectKey: rawProjectKey,
  keys: rawKeys,
  text: rawText,
  close = false,
  pileTitle: rawPileTitle,
  attempt: rawAttempt,
  _budgetMs = TIME_BUDGET_MS,
  _now = () => Date.now(),
}) {
  const projectKey = requireProjectKey(rawProjectKey);
  const keys = requireKeys(rawKeys, { min: 1, max: 100 });
  if (keys.some((key) => !key.startsWith(`${projectKey}-`))) {
    throw new InputError("Some of those tickets aren't in this project. Reload the page.");
  }
  const text = requireSendText(rawText, 3000);
  const attemptId = requireAttempt(rawAttempt);
  const pileTitle = cleanPileTitle(rawPileTitle);
  const shouldClose = Boolean(close);

  const me = await getMyself();
  const send = { projectKey, keys, text, attemptId, pileTitle, shouldClose, me, _budgetMs, _now };

  // One call at a time per send, so a retry can't run beside the call it's retrying.
  const release = await claim(`send:${attemptId}`, HOLD_MS);
  if (!release) {
    const record = await getAttempt(projectKey, attemptId);
    return { sent: record ? toPublicSent(record, me.accountId, false) : null, more: true };
  }
  try {
    return await runSend(send);
  } finally {
    await release();
  }
}

async function runSend({
  projectKey, keys, text, attemptId, pileTitle, shouldClose, me, _budgetMs, _now,
}) {
  const startMs = _now();

  let record = await getAttempt(projectKey, attemptId);
  if (record && record.completed) {
    const admin = record.byAccountId === me.accountId ? true : await isProjectAdmin(projectKey);
    return { sent: toPublicSent(record, me.accountId, admin) };
  }

  if (!record) {
    const items = {};
    for (const key of keys) {
      items[key] = {
        status: 'pending',
        commentId: null,
        prevStatus: null,
        closed: false,
        isServiceRequest: null,
        why: null,
        startedAt: null,
        finishedAt: null,
        undone: false,
      };
    }
    record = {
      id: attemptId,
      projectKey,
      pileTitle,
      text,
      close: shouldClose,
      byAccountId: me.accountId,
      at: new Date(startMs).toISOString(),
      keys,
      items,
      completed: false,
      undone: false,
    };
    await saveAttempt(projectKey, record);
    await upsertSentSummary(projectKey, toStoredSummary(record));
  }

  // Every save writes the whole record, so saves asked for while one is running share the next one.
  let running = null;
  let queued = null;
  const write = () => {
    running = saveAttempt(projectKey, record).finally(() => {
      running = null;
    });
    return running;
  };
  const persist = () => {
    if (!running) return write();
    queued ??= running.catch(() => {}).then(() => {
      queued = null;
      return write();
    });
    return queued;
  };
  const finish = (item, status, why = null) => {
    item.status = status;
    item.why = why;
    item.finishedAt = new Date(_now()).toISOString();
    return persist();
  };
  // The reply is on the ticket. Close it if that was asked, unless it's closed already.
  const wrapUp = async (key, item) => {
    if (!record.close || item.closed) return finish(item, 'done');
    const meta = await fetchIssueMeta(key);
    if (meta.ok && meta.statusCategory === 'done') {
      item.closed = item.prevCategory !== 'done';
      return finish(item, 'done');
    }
    const closed = await closeTicket(key);
    item.closed = closed.closed;
    return closed.closed ? finish(item, 'done') : finish(item, 'failed', closed.why);
  };

  const pendingKeys = (record.keys || []).filter((key) => {
    const status = record.items?.[key]?.status;
    return status !== 'done' && status !== 'failed';
  });

  const landed = async (key, item, commentId) => {
    item.commentId = commentId;
    await persist();
    await replyLanded(key, record.text, record.id);
    return wrapUp(key, item);
  };

  const processOne = async (key) => {
    const item = record.items[key];
    if (!item || item.status === 'done' || item.status === 'failed') return null;

    if (item.status === 'sending') {
      // The last call was cut off here. Look in Jira before sending anything again.
      if (item.commentId) return wrapUp(key, item);
      const { ok, found } = await lookForReply(record, key);
      if (!ok) return finish(item, 'failed', CANT_TELL);
      if (found) return landed(key, item, found.id);
    }

    const meta = await fetchIssueMeta(key);
    if (!meta.ok) return finish(item, 'failed', meta.why);

    item.prevStatus = meta.prevStatus;
    item.prevCategory = meta.statusCategory;
    // Two people answering the same pile at once: the customer still gets it once, and a ticket
    // is only closed on the strength of a reply that Jira took.
    const turn = await claimReply(key, record.text, record.id);
    if (!turn.mine) {
      if (record.close && turn.landed) return wrapUp(key, item);
      return finish(item, 'failed', turn.landed
        ? 'Someone just sent this same reply here.'
        : 'Someone else is sending this same reply right now. Look at the ticket.');
    }

    item.status = 'sending';
    item.startedAt = new Date(_now()).toISOString();
    await persist();

    const commentRes = await addComment(key, renderReplyText(record.text, meta.first));
    if (commentRes.unsure) {
      // Jira broke while answering. The comment may be there anyway.
      const { ok, found } = await lookForReply(record, key);
      if (!ok) return finish(item, 'failed', CANT_TELL);
      if (found) return landed(key, item, found.id);
    }
    if (!commentRes.ok) {
      await releaseReply(key, record.text);
      return finish(item, 'failed', commentRes.why);
    }
    item.isServiceRequest = commentRes.isServiceRequest;
    return landed(key, item, commentRes.commentId);
  };

  let hitBudget = false;
  for (let i = 0; i < pendingKeys.length; i += BATCH_SIZE) {
    if (_now() - startMs >= _budgetMs) {
      hitBudget = true;
      break;
    }
    const batch = pendingKeys.slice(i, i + BATCH_SIZE);
    // Let the whole batch land before reporting a problem, so nothing keeps running unseen.
    const ended = await Promise.allSettled(batch.map((key) => processOne(key)));
    await upsertSentSummary(projectKey, toStoredSummary(record));
    const broke = ended.find((r) => r.status === 'rejected');
    if (broke) throw broke.reason;
  }

  const remaining = (record.keys || []).some((key) => {
    const status = record.items?.[key]?.status;
    return status !== 'done' && status !== 'failed';
  });

  // Finished only once the list has it too, so a retry can still put it there.
  const listed = await upsertSentSummary(projectKey, toStoredSummary(record));
  if (!remaining && listed) record.completed = true;
  await persist();

  const admin = record.byAccountId === me.accountId ? true : await isProjectAdmin(projectKey);
  const response = { sent: toPublicSent(record, me.accountId, admin) };
  if (remaining || hitBudget || !listed) {
    response.more = true;
  }
  return response;
}

// Names are never saved, so the customer's first name is read again.
async function lookForReply(record, key) {
  const meta = await fetchIssueMeta(key);
  if (!meta.ok) return { ok: false, found: null };
  return findCommentSince(key, {
    text: renderReplyText(record.text, meta.first),
    authorId: record.byAccountId,
    sinceIso: record.items[key].startedAt || record.at,
  });
}

async function undoSend({
  projectKey: rawProjectKey, id: rawId, skip: rawSkip = [], _budgetMs = TIME_BUDGET_MS, _now = () => Date.now(),
}) {
  const projectKey = requireProjectKey(rawProjectKey);
  const id = requireAttempt(rawId);
  // Tickets that already said no in this round, so they don't hold up the ones behind them.
  const skip = new Set(Array.isArray(rawSkip) ? rawSkip.slice(0, 100).map(String) : []);

  // The same lock the send holds, so nothing goes out while it's being taken back.
  const release = await claim(`send:${id}`, HOLD_MS, 10);
  if (!release) throw new InputError("It's still sending. Try again in a few seconds.");
  try {
    return await runUndo({ projectKey, id, skip, _budgetMs, _now });
  } finally {
    await release();
  }
}

async function runUndo({ projectKey, id, skip, _budgetMs, _now }) {
  const startMs = _now();
  const record = await getAttempt(projectKey, id);
  if (!record) {
    throw new InputError('That send record could not be found.');
  }

  const me = await getMyself();
  const isOwner = Boolean(me.accountId && record.byAccountId === me.accountId);
  const admin = isOwner ? false : await isProjectAdmin(projectKey);
  if (!isOwner && !admin) {
    throw new InputError('Only the person who sent this reply or a project admin can undo it.');
  }

  const done = [];
  const failed = [];

  // Whatever hasn't gone out yet never will, even if the sender's own tab asks to carry on.
  for (const item of Object.values(record.items || {})) {
    if (item.status === 'pending') Object.assign(item, { status: 'failed', why: NOT_SENT });
  }
  record.completed = true;
  await saveAttempt(projectKey, record);

  const takeBack = async (key) => {
    const item = record.items[key];
    if (item.status === 'sending' && !item.commentId) {
      const { ok, found } = await lookForReply(record, key);
      if (!ok) return failed.push({ key, why: CANT_TELL });
      Object.assign(item, { status: 'failed', why: NOT_SENT });
      if (!found) return null;
      item.commentId = found.id;
    }
    if (item.commentId && !item.undone) {
      const delRes = await deleteComment(key, item.commentId);
      if (!delRes.deleted) return failed.push({ key, why: delRes.why });
      item.undone = true;
      await releaseReply(key, record.text);
    }
    if (item.closed && item.prevStatus) {
      const reopenRes = await reopenTicket(key, item.prevStatus);
      if (!reopenRes.reopened) {
        return failed.push({ key, why: `The reply is gone, but the ticket is still closed. ${reopenRes.why}` });
      }
      item.closed = false;
    }
    item.undone = true;
    return done.push(key);
  };

  const unsure = (item) => item.status === 'sending' && !item.commentId;
  const keys = (record.keys || []).filter((key) => {
    const item = record.items?.[key];
    return item && !skip.has(key) && (canTakeBack(item) || unsure(item));
  });
  let more = false;
  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    if (_now() - startMs >= _budgetMs) {
      more = true;
      break;
    }
    const ended = await Promise.allSettled(keys.slice(i, i + BATCH_SIZE).map(takeBack));
    // Saved as it goes, so a call that's cut off is carried on by the next one.
    await saveAttempt(projectKey, record);
    const broke = ended.find((r) => r.status === 'rejected');
    if (broke) throw broke.reason;
  }

  if (!Object.values(record.items || {}).some((item) => canTakeBack(item) || unsure(item))) {
    record.undone = true;
  }
  await saveAttempt(projectKey, record);
  if (!(await upsertSentSummary(projectKey, toStoredSummary(record)))) more = true;
  if (more) return { done, failed, emailNote: true, more };

  return { done, failed, emailNote: true };
}

// Two people sorting piles at once both keep their change.
async function changeRules(projectKey, apply) {
  const release = await claim(`rules:${projectKey}`, 5000, 20);
  if (!release) throw new InputError('Someone else is sorting piles right now. Try again.');
  try {
    return await saveRules(projectKey, apply(await getRules(projectKey)));
  } finally {
    await release();
  }
}

async function keepApart({ projectKey: rawProjectKey, keys: rawKeys }) {
  const projectKey = requireProjectKey(rawProjectKey);
  const keys = requireKeys(rawKeys, { min: 2, max: 100 });
  if (keys.some((key) => !key.startsWith(`${projectKey}-`))) {
    throw new InputError("Some of those tickets aren't in this project. Reload the page.");
  }
  const next = await changeRules(projectKey, (current) => applyKeepApart(current, keys));

  const [rawTickets, sentSummaries] = await Promise.all([
    fetchOpenTickets(projectKey),
    getSentList(projectKey),
  ]);
  const piles = enrichPilesWithSent(pileTickets(rawTickets, next), rawTickets, sentSummaries);
  return { ok: true, rules: next, piles };
}

async function putTogether({ projectKey: rawProjectKey, keys: rawKeys }) {
  const projectKey = requireProjectKey(rawProjectKey);
  const keys = requireKeys(rawKeys, { min: 2, max: 100 });
  if (keys.some((key) => !key.startsWith(`${projectKey}-`))) {
    throw new InputError("Some of those tickets aren't in this project. Reload the page.");
  }
  const next = await changeRules(projectKey, (current) => applyPutTogether(current, keys));

  const [rawTickets, sentSummaries] = await Promise.all([
    fetchOpenTickets(projectKey),
    getSentList(projectKey),
  ]);
  const piles = enrichPilesWithSent(pileTickets(rawTickets, next), rawTickets, sentSummaries);
  return { ok: true, rules: next, piles };
}

// Read only: the kept replies, plus when their tickets came in.
async function loadHistory({ projectKey: rawProjectKey }) {
  const projectKey = requireProjectKey(rawProjectKey);
  const records = await getSentList(projectKey);
  // Newest outages first, so the cap drops the oldest times.
  const keys = [...new Set(recent(records).reverse().flatMap((o) => [...o.keys]))]
    .filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/.test(key));
  const { created, who, requests, missed } = await fetchCreated(keys.slice(0, MAX_HISTORY_KEYS));
  return {
    problems: buildHistory(records, created, who, Date.now(), requests),
    any: records.length > 0,
    missed,
    capped: keys.length > MAX_HISTORY_KEYS,
  };
}

async function findSameProblem({ projectKey: rawProjectKey, requestKey: rawRequestKey }) {
  const projectKey = requireProjectKey(rawProjectKey);
  const requestKey = optionalIssueKey(rawRequestKey);

  const [rawTickets, rules, sentSummaries] = await Promise.all([
    fetchOpenTickets(projectKey),
    getRules(projectKey),
    getSentList(projectKey),
  ]);
  const piles = enrichPilesWithSent(pileTickets(rawTickets, rules), rawTickets, sentSummaries);

  if (requestKey) {
    const matching = piles.filter((pile) => pile.keys.includes(requestKey));
    return {
      projectKey,
      requestKey,
      piles: matching,
    };
  }
  return { projectKey, piles };
}

module.exports = {
  BATCH_SIZE,
  TIME_BUDGET_MS,
  findSameProblem,
  keepApart,
  loadDesk,
  loadHistory,
  putTogether,
  renderReplyText,
  sendReply,
  toPublicSent,
  undoSend,
};
