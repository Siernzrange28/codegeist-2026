'use strict';

const { createHash } = require('node:crypto');
const { kvs } = require('@forge/kvs');

const MAX_SENT_LIST = 200;
const FULL_TEXTS = 30;
const MAX_LIST_CHARS = 200000;
const SAME_REPLY_MS = 10 * 60 * 1000;

const rulesKey = (projectKey) => `rules:${projectKey}`;
const sentListKey = (projectKey) => `sent:${projectKey}`;
const attemptKey = (projectKey, attemptId) => `attempt:${projectKey}:${attemptId}`;

async function getRules(projectKey) {
  const data = await kvs.get(rulesKey(projectKey));
  return {
    keepApart: Array.isArray(data?.keepApart) ? data.keepApart : [],
    putTogether: Array.isArray(data?.putTogether) ? data.putTogether : [],
  };
}

async function saveRules(projectKey, rules) {
  await kvs.set(rulesKey(projectKey), rules);
  return rules;
}

async function getSentList(projectKey) {
  const data = await kvs.get(sentListKey(projectKey));
  return Array.isArray(data) ? data : [];
}

// Storage takes about 240 KB per entry, so old replies lose their wording before they lose their place.
async function saveSentList(projectKey, list) {
  const kept = list
    .slice(0, MAX_SENT_LIST)
    .map((item, i) => (i < FULL_TEXTS ? item : { ...item, text: '' }));
  while (kept.length > 1 && JSON.stringify(kept).length > MAX_LIST_CHARS) kept.pop();
  await kvs.set(sentListKey(projectKey), kept);
  return kept;
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

// One holder at a time, across every person and tab. A holder that died lets go by itself.
async function claim(name, holdMs, tries = 1) {
  const key = `busy:${name}`;
  for (let i = 0; i < tries; i += 1) {
    if (i) await pause(150);
    try {
      await kvs.set(
        key,
        { until: Date.now() + holdMs },
        { ttl: { value: 1, unit: 'HOURS' }, keyPolicy: 'FAIL_IF_EXISTS' },
      );
      return () => kvs.delete(key).catch(() => {});
    } catch (error) {
      const held = await kvs.get(key);
      if (!held && i === tries - 1) throw error;
      if (held && held.until <= Date.now()) {
        await kvs.delete(key);
        if (i === tries - 1) i -= 1;
      }
    }
  }
  return null;
}

const toldKey = (ticketKey, text) =>
  `told:${ticketKey}:${createHash('sha256').update(text).digest('hex').slice(0, 24)}`;

const TOLD_FOR = { ttl: { value: 1, unit: 'HOURS' } };

// mine: this attempt may post this reply here. landed: another one's reply is on the ticket.
async function claimReply(ticketKey, text, attemptId) {
  const key = toldKey(ticketKey, text);
  const value = { attempt: attemptId, at: Date.now() };
  try {
    await kvs.set(key, value, { ...TOLD_FOR, keyPolicy: 'FAIL_IF_EXISTS' });
    return { mine: true };
  } catch (error) {
    const held = await kvs.get(key);
    if (!held) throw error;
    if (held.attempt === attemptId) return { mine: true };
    if (Date.now() - held.at < SAME_REPLY_MS) return { mine: false, landed: Boolean(held.landed) };
    await kvs.set(key, value, TOLD_FOR);
    return { mine: true };
  }
}

// Jira took the comment. Only now may another send count on it.
async function replyLanded(ticketKey, text, attemptId) {
  await kvs.set(toldKey(ticketKey, text), { attempt: attemptId, at: Date.now(), landed: true }, TOLD_FOR)
    .catch(() => {});
}

async function releaseReply(ticketKey, text) {
  await kvs.delete(toldKey(ticketKey, text)).catch(() => {});
}

async function getAttempt(projectKey, id) {
  return (await kvs.get(attemptKey(projectKey, id))) || null;
}

async function saveAttempt(projectKey, record) {
  await kvs.set(attemptKey(projectKey, record.id), record);
  return record;
}

// False when the list was busy. The caller tries again; writing anyway would drop someone's send.
async function upsertSentSummary(projectKey, summary) {
  const release = await claim(`list:${projectKey}`, 5000, 20);
  if (!release) return false;
  try {
    const list = await getSentList(projectKey);
    const idx = list.findIndex((item) => item.id === summary.id);
    if (idx >= 0) list[idx] = summary;
    else list.unshift(summary);
    await saveSentList(projectKey, list);
    return true;
  } finally {
    await release();
  }
}

module.exports = {
  claim,
  claimReply,
  getAttempt,
  getRules,
  getSentList,
  releaseReply,
  replyLanded,
  saveAttempt,
  saveRules,
  saveSentList,
  upsertSentSummary,
};
