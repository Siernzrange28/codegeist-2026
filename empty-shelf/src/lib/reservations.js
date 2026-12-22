'use strict';

// Shared Forge KVS coordination for Empty Shelf.
// Uses a declared Forge Custom Entity ("bin-state") with atomic FAIL_IF_EXISTS initial creation
// and kvs.transact() conditional compare-and-swap on (version, cycle, pendingOwner) across all
// Forge runtime instances. Never performs unsafe read-then-write check-and-set.
const { randomBytes, randomUUID } = require('node:crypto');
const { Filter, FilterConditions, kvs } = require('@forge/kvs');

const { SYNTHETIC_CATALOG } = require('./solver');

const BIN_ENTITY = 'bin-state';
// Non-empty idle sentinel for the bin-state Custom Entity pendingOwner attribute so neither
// entity writes nor FilterConditions.equalTo ever rely on an empty string.
const IDLE_OWNER = 'IDLE';
// Far longer than a single Forge function invocation. A pending op older than this is no longer running.
const RUN_OVER_MS = 5 * 60 * 1000;
// Server-side settling period for ambiguous Jira writes (5xx/408/network drop) before any explicit
// manual retry or comment repost can proceed, reducing duplicate risk during Jira index lag.
const UNCERTAIN_SETTLE_MS = 60 * 1000;
const MAX_AUDIT_ENTRIES = 16;
const VALID_STATUSES = new Set(['stocked', 'empty_unverified', 'verified_out']);

class StorageError extends Error {
  constructor(message = 'Could not access Forge storage.') {
    super(message);
    this.name = 'StorageError';
  }
}

// rev is the shelf version that introduced a bin, so a later shelf reusing its name starts clean.
const binEntityKeyFor = (projectId, binId, rev = 0) => `bin:${projectId}:${binId}${rev ? `:r${rev}` : ''}`;
const shelfKeyFor = (projectId) => `catalog:${projectId}`;
const auditKeyFor = (projectId) => `shelf:${projectId}:audit`;

const newOwnerId = () => randomUUID();
const newAttemptToken = () => randomBytes(8).toString('hex');

const defaultData = () => ({
  lastOpId: '',
  flaggedAt: null,
  flaggedLang: null,
  createAttempt: null,
  priorAttempts: [],
  filing: null,
  createError: null,
  resolution: null,
  lastResolution: null,
});

const normalizePendingOwner = (value) =>
  typeof value === 'string' && value.length > 0 ? value : IDLE_OWNER;

const defaultBinRecord = (catalogBin) => ({
  version: 0,
  cycle: 0,
  observedStatus: 'stocked',
  recordedStock: catalogBin.recordedStock,
  pendingOwner: IDLE_OWNER,
  data: defaultData(),
});

const normalizeBinRecord = (catalogBin, stored) => {
  const base = defaultBinRecord(catalogBin);
  if (!stored || typeof stored !== 'object') return base;
  const rawData = stored.data && typeof stored.data === 'object' && !Array.isArray(stored.data) ? stored.data : {};
  const priorAttempts = Array.isArray(rawData.priorAttempts)
    ? rawData.priorAttempts.filter(
        (entry) =>
          entry &&
          typeof entry === 'object' &&
          typeof entry.attemptToken === 'string' &&
          entry.attemptToken.length > 0,
      )
    : [];
  return {
    version: Number.isInteger(stored.version) && stored.version >= 0 ? stored.version : 0,
    cycle: Number.isInteger(stored.cycle) && stored.cycle >= 0 ? stored.cycle : 0,
    observedStatus: VALID_STATUSES.has(stored.observedStatus) ? stored.observedStatus : 'stocked',
    recordedStock:
      Number.isInteger(stored.recordedStock) && stored.recordedStock >= 0
        ? stored.recordedStock
        : catalogBin.recordedStock,
    pendingOwner: normalizePendingOwner(stored.pendingOwner),
    data: {
      ...defaultData(),
      ...rawData,
      priorAttempts,
    },
  };
};

const readBinRecord = async (projectId, catalogBin) => {
  let stored;
  try {
    stored = await kvs.entity(BIN_ENTITY).get(binEntityKeyFor(projectId, catalogBin.binId, catalogBin.rev));
  } catch {
    throw new StorageError('Could not read shelf state from Forge storage.');
  }
  return normalizeBinRecord(catalogBin, stored);
};

const readAllBinRecords = (projectId, catalog) =>
  Promise.all(catalog.map((catalogBin) => readBinRecord(projectId, catalogBin)));

const demoBins = () => SYNTHETIC_CATALOG.map((bin) => ({ ...bin, rev: 0 }));

// The project's shelf. Nothing saved means the demo catalog. It shares the bin-state entity so a
// shelf change and the bins it retires can commit in one conditional transaction.
const readShelf = async (projectId) => {
  let stored;
  try {
    stored = await kvs.entity(BIN_ENTITY).get(shelfKeyFor(projectId));
  } catch {
    throw new StorageError('Could not read the saved shelf from Forge storage.');
  }
  if (!stored) return { version: 0, demo: true, bins: demoBins() };
  if (!Number.isInteger(stored.version) || !Array.isArray(stored.data?.bins)) {
    throw new StorageError('The saved shelf in Forge storage is unreadable.');
  }
  return {
    version: stored.version,
    demo: Boolean(stored.data.demo),
    bins: stored.data.bins,
    lastOpId: stored.data.lastOpId,
  };
};

const shelfRecord = (version, demo, bins, lastOpId) => ({
  version,
  cycle: 0,
  observedStatus: 'stocked',
  recordedStock: 0,
  pendingOwner: IDLE_OWNER,
  data: { demo, bins, lastOpId },
});

// Saves the next shelf only if neither the shelf nor any leaving bin changed since it was read.
// Each leaving bin is marked retired in the same transaction, so a tap racing this save loses.
const casShelf = async (projectId, current, { demo, bins }, leaving) => {
  const key = shelfKeyFor(projectId);
  const opId = randomUUID();
  const versionIs = (version) => new Filter().and('version', FilterConditions.equalTo(version));
  try {
    // A transaction condition needs an item to test, so create version 0 first.
    if (current.version === 0) {
      try {
        await kvs
          .entity(BIN_ENTITY)
          .set(key, shelfRecord(0, true, demoBins(), ''), { keyPolicy: 'FAIL_IF_EXISTS' });
      } catch {
        // Already there; the version condition below decides.
      }
    }
    const transaction = kvs.transact().set(key, shelfRecord(current.version + 1, demo, bins, opId), {
      entityName: BIN_ENTITY,
      conditions: versionIs(current.version),
    });
    for (const { bin, record } of leaving) {
      let held = record;
      if (held.version === 0) {
        const created = await casBinRecord(projectId, bin, held, held);
        if (!created.ok) return { ok: false };
        held = created.record;
      }
      transaction.set(
        binEntityKeyFor(projectId, bin.binId, bin.rev),
        { ...held, version: held.version + 1, data: { ...held.data, retired: true, lastOpId: opId } },
        { entityName: BIN_ENTITY, conditions: versionIs(held.version) },
      );
    }
    await transaction.execute();
    return { ok: true };
  } catch (error) {
    // Lost reply, lost race, or outage: read back and see which.
    const held = await readShelf(projectId);
    if (held.lastOpId === opId) return { ok: true };
    if (held.version !== current.version) return { ok: false };
    for (const { bin, record } of leaving) {
      const now = await readBinRecord(projectId, bin);
      if (now.version > Math.max(1, record.version)) return { ok: false };
    }
    throw new StorageError('Could not save the shelf to Forge storage.');
  }
};

// Atomic server-side compare-and-swap on the bin-state Custom Entity.
// Guarantees strict per-bin write ordering across concurrent Forge instances.
const casBinRecord = async (projectId, catalogBin, expected, nextFields) => {
  const key = binEntityKeyFor(projectId, catalogBin.binId, catalogBin.rev);
  const opId = randomUUID();
  const expectedPendingOwner = normalizePendingOwner(expected.pendingOwner);
  const nextPendingOwner = normalizePendingOwner(nextFields.pendingOwner);
  const nextRecord = {
    version: expected.version + 1,
    cycle: nextFields.cycle,
    observedStatus: nextFields.observedStatus,
    recordedStock: nextFields.recordedStock,
    pendingOwner: nextPendingOwner,
    data: {
      ...defaultData(),
      ...nextFields.data,
      priorAttempts: Array.isArray(nextFields.data?.priorAttempts) ? nextFields.data.priorAttempts : [],
      lastOpId: opId,
    },
  };

  try {
    if (expected.version === 0) {
      await kvs.entity(BIN_ENTITY).set(key, nextRecord, { keyPolicy: 'FAIL_IF_EXISTS' });
    } else {
      await kvs
        .transact()
        .set(key, nextRecord, {
          entityName: BIN_ENTITY,
          conditions: new Filter()
            .and('version', FilterConditions.equalTo(expected.version))
            .and('cycle', FilterConditions.equalTo(expected.cycle))
            .and('pendingOwner', FilterConditions.equalTo(expectedPendingOwner)),
        })
        .execute();
    }
    return { ok: true, conflict: false, record: nextRecord };
  } catch {
    // Disambiguate lost reply vs concurrent CAS conflict vs genuine KVS outage.
    let heldRaw;
    try {
      heldRaw = await kvs.entity(BIN_ENTITY).get(key);
    } catch {
      throw new StorageError('Could not save shelf state to Forge storage.');
    }
    if (heldRaw && typeof heldRaw === 'object') {
      const held = normalizeBinRecord(catalogBin, heldRaw);
      if (held.version === nextRecord.version && held.data.lastOpId === opId) {
        return { ok: true, conflict: false, record: held };
      }
      if (
        expected.version === 0 ||
        held.version !== expected.version ||
        held.cycle !== expected.cycle ||
        held.pendingOwner !== expectedPendingOwner
      ) {
        return { ok: false, conflict: true, current: held };
      }
    }
    throw new StorageError('Could not save shelf state to Forge storage.');
  }
};

const retryOpensAt = (attempt) => {
  if (!attempt || typeof attempt !== 'object') return 0;
  if (attempt.state === 'uncertain') {
    const base = Number(attempt.uncertainAt ?? attempt.at) || 0;
    return base + UNCERTAIN_SETTLE_MS;
  }
  return (Number(attempt.at) || 0) + RUN_OVER_MS;
};
const overridable = (attempt) => Date.now() >= retryOpensAt(attempt);
const commentRetryOpensAt = (resolution) => {
  if (!resolution || typeof resolution !== 'object') return 0;
  const base = Number(resolution.commentUncertainAt ?? resolution.at) || 0;
  return base + UNCERTAIN_SETTLE_MS;
};
const isCommentRetrySettled = (resolution) => Date.now() >= commentRetryOpensAt(resolution);
const isStalePending = (op) => Date.now() >= (Number(op?.at) || 0) + RUN_OVER_MS;

const readAudit = async (projectId) => {
  try {
    const stored = await kvs.get(auditKeyFor(projectId));
    return Array.isArray(stored?.events) ? stored.events : [];
  } catch {
    return [];
  }
};

// Audit events deliberately exclude Jira issue keys, issue IDs, raw error text, and personal
// details so a restricted user never learns a hidden issue key through the shared audit trail.
// One writer at a time, and never on top of a history that couldn't be read: both would drop events.
const AUDIT_HOLD_MS = 10 * 1000;
const auditTurn = async (key) => {
  for (let tries = 0; tries < 20; tries += 1) {
    if (tries) await new Promise((done) => setTimeout(done, 100));
    try {
      await kvs.set(key, { at: Date.now() }, { ttl: { value: 1, unit: 'MINUTES' }, keyPolicy: 'FAIL_IF_EXISTS' });
      return true;
    } catch {
      const held = await kvs.get(key);
      // Whoever held it was cut off.
      if (held && Date.now() - Number(held.at) > AUDIT_HOLD_MS) await kvs.delete(key);
    }
  }
  return false;
};

const appendAudit = async (projectId, entry) => {
  const busyKey = `${auditKeyFor(projectId)}:busy`;
  if (!(await auditTurn(busyKey))) throw new StorageError('The shelf history is busy.');
  try {
    return await addAudit(projectId, entry);
  } finally {
    await kvs.delete(busyKey).catch(() => {});
  }
};

const addAudit = async (projectId, entry) => {
  const stored = await kvs.get(auditKeyFor(projectId));
  const existing = Array.isArray(stored?.events) ? stored.events : [];
  const sanitized = {
    kind: String(entry.kind || 'event'),
    binId: entry.binId ? String(entry.binId) : null,
    label: entry.label ? String(entry.label) : null,
    cycle: Number.isInteger(entry.cycle) ? entry.cycle : 0,
    lang: entry.lang === 'es' || entry.lang === 'en' ? entry.lang : null,
    outcome: entry.outcome ? String(entry.outcome) : null,
    at: entry.at || new Date().toISOString(),
  };
  const next = [sanitized, ...existing].slice(0, MAX_AUDIT_ENTRIES);
  await kvs.set(auditKeyFor(projectId), { events: next });
  return next;
};

module.exports = {
  BIN_ENTITY,
  IDLE_OWNER,
  MAX_AUDIT_ENTRIES,
  RUN_OVER_MS,
  StorageError,
  UNCERTAIN_SETTLE_MS,
  appendAudit,
  auditKeyFor,
  binEntityKeyFor,
  casBinRecord,
  casShelf,
  commentRetryOpensAt,
  defaultBinRecord,
  isCommentRetrySettled,
  isStalePending,
  newAttemptToken,
  newOwnerId,
  normalizeBinRecord,
  normalizePendingOwner,
  overridable,
  readAllBinRecords,
  readAudit,
  readBinRecord,
  readShelf,
  retryOpensAt,
  shelfKeyFor,
};
