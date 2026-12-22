'use strict';

const crypto = require('node:crypto');
const { kvs } = require('@forge/kvs');
const { dateKeyInZone } = require('./people');

const STATE_PREFIX = 'wom:state:';
const UNDO_PREFIX = 'wom:undo:';
const APPLIED_PREFIX = 'wom:applied:';
const CLAIM_PREFIX = 'wom:claim:';
const LOCK_PREFIX = 'wom:lock:';
const CLAIM_STALE_MS = 60000;
const LOCK_STALE_MS = 10000;
const CLAIM_OPTIONS = { ttl: { value: 1, unit: 'DAYS' }, keyPolicy: 'FAIL_IF_EXISTS' };
// Long enough to undo or to catch a repeat, and nobody's words stay behind.
const KEEP = { ttl: { value: 7, unit: 'DAYS' } };
const LOCK_OPTIONS = { ttl: { value: 1, unit: 'MINUTES' }, keyPolicy: 'FAIL_IF_EXISTS' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const defaultState = () => ({
  snoozed: {},
  hidden: {},
  cleared: {},
});

const getUserState = async (userId) => {
  const saved = await kvs.get(`${STATE_PREFIX}${userId}`);
  if (!saved || typeof saved !== 'object') return defaultState();
  return {
    snoozed: saved.snoozed && typeof saved.snoozed === 'object' ? { ...saved.snoozed } : {},
    hidden: saved.hidden && typeof saved.hidden === 'object' ? { ...saved.hidden } : {},
    cleared: saved.cleared && typeof saved.cleared === 'object' ? { ...saved.cleared } : {},
  };
};

const saveUserState = async (userId, state) => {
  await kvs.set(`${STATE_PREFIX}${userId}`, state);
};

const pruneSnoozed = (state, nowIso) => {
  const nowMs = Date.parse(nowIso);
  let changed = false;
  for (const [itemId, entry] of Object.entries(state.snoozed)) {
    const untilMs = Date.parse(entry?.until || '');
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) {
      delete state.snoozed[itemId];
      changed = true;
    }
  }
  return changed;
};

const isItemHidden = (state, itemId, nowIso) => {
  if (state.hidden[itemId]) return true;
  const snooze = state.snoozed[itemId];
  if (!snooze?.until) return false;
  return Date.parse(snooze.until) > Date.parse(nowIso);
};

const incrementCleared = (state, now, timeZone, delta = 1) => {
  const day = dateKeyInZone(now, timeZone);
  const current = Number.isInteger(state.cleared[day]) ? state.cleared[day] : 0;
  state.cleared[day] = Math.max(0, current + delta);
  // Keep only the last 14 days so state stays small.
  const keys = Object.keys(state.cleared).sort();
  while (keys.length > 14) {
    delete state.cleared[keys.shift()];
  }
  return day;
};

const getClearedToday = (state, now, timeZone) => {
  const day = dateKeyInZone(now, timeZone);
  return Number.isInteger(state.cleared[day]) ? state.cleared[day] : 0;
};

const makeToken = () => crypto.randomBytes(12).toString('hex');

const saveUndo = async (record) => {
  const token = makeToken();
  await kvs.set(`${UNDO_PREFIX}${token}`, record, KEEP);
  return token;
};

const getUndo = async (token) => {
  if (typeof token !== 'string' || !token) return null;
  return (await kvs.get(`${UNDO_PREFIX}${token}`)) || null;
};

const deleteUndo = async (token) => {
  if (typeof token !== 'string' || !token) return;
  await kvs.delete(`${UNDO_PREFIX}${token}`);
};

const digestOf = (userId, itemId, action) =>
  crypto.createHash('sha256').update(`${userId}|${itemId}|${action}`).digest('hex').slice(0, 24);

const appliedKey = (userId, itemId, action) => `${APPLIED_PREFIX}${digestOf(userId, itemId, action)}`;

const claimKey = (userId, itemId, action) => `${CLAIM_PREFIX}${digestOf(userId, itemId, action)}`;

// Sets a FAIL_IF_EXISTS key. A value older than staleMs may be taken over.
const acquireAtomic = async (key, nowMs, options, staleMs) => {
  const value = { at: new Date(nowMs).toISOString() };
  try {
    await kvs.set(key, value, options);
    return true;
  } catch (error) {
    if (error?.name === 'NEEDS_AUTHENTICATION_ERR') throw error;
    const existing = await kvs.get(key).catch(() => null);
    if (!existing) {
      try {
        await kvs.set(key, value, options);
        return true;
      } catch {
        return false;
      }
    }
    const atMs = Date.parse(existing?.at || '');
    if (!Number.isFinite(atMs) || nowMs - atMs > staleMs) {
      await kvs.delete(key).catch(() => {});
      try {
        await kvs.set(key, value, options);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
};

// Holds the claim until released (or until its 1 day ttl ends).
const claimAction = async (userId, itemId, action, nowMs) => {
  const key = claimKey(userId, itemId, action);
  const acquired = await acquireAtomic(key, nowMs, CLAIM_OPTIONS, CLAIM_STALE_MS);
  return acquired ? key : null;
};

const releaseClaim = async (key) => {
  if (!key) return;
  await kvs.delete(key).catch(() => {});
};

// Re-reads the saved state under a short per-user lock, applies one change, saves it back.
const mutateUserState = async (userId, apply, nowMs) => {
  const key = `${LOCK_PREFIX}${userId}`;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    if (await acquireAtomic(key, nowMs, LOCK_OPTIONS, LOCK_STALE_MS)) {
      try {
        const fresh = await getUserState(userId);
        const shouldSave = await apply(fresh);
        if (shouldSave !== false) await saveUserState(userId, fresh);
        return true;
      } finally {
        await kvs.delete(key).catch(() => {});
      }
    }
    await sleep(20 + attempt * 20);
  }
  throw new Error('Could not save your change right now. Try again.');
};

const getApplied = async (userId, itemId, action) => {
  return (await kvs.get(appliedKey(userId, itemId, action))) || null;
};

const setApplied = async (userId, itemId, action, meta) => {
  await kvs.set(appliedKey(userId, itemId, action), meta, KEEP);
};

const deleteApplied = async (userId, itemId, action) => {
  await kvs.delete(appliedKey(userId, itemId, action));
};

module.exports = {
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
  saveUserState,
  setApplied,
};
