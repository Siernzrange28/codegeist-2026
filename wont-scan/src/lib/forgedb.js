'use strict';

const { kvs, WhereConditions } = require('@forge/kvs');

const { ownWrites } = require('./db');
const { Plain } = require('./plain');

const MAX_PAGES = 40;

async function pages(prefix, limit) {
  const out = [];
  let cursor;
  for (let page = 0; page < limit; page += 1) {
    let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const found = await query.getMany();
    out.push(...found.results);
    cursor = found.nextCursor;
    if (!cursor) break;
  }
  return { out, more: Boolean(cursor) };
}

const raw = () => ({
  get: (key) => kvs.get(key),
  set: (key, value, ttl) => kvs.set(key, value, ttl ? { ttl } : undefined),
  // True only for the one writer that got there first.
  add: async (key, value, ttl) => {
    try {
      await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS', ...(ttl ? { ttl } : {}) });
      return true;
    } catch (error) {
      if (await kvs.get(key)) return false;
      throw error;
    }
  },
  del: (key) => kvs.delete(key),
  // Forge allows 25 operations in one transaction.
  transact: async (sets, deletes) => {
    let tx = kvs.transact();
    for (const { key, value } of sets) tx = tx.set(key, value);
    for (const key of deletes) tx = tx.delete(key);
    await tx.execute();
  },
  first: async (prefix, limit) => (await pages(prefix, Math.ceil(limit / 100))).out.slice(0, limit),
  // Everything or an error. A count from part of the records would be wrong.
  entries: async (prefix) => {
    const { out, more } = await pages(prefix, MAX_PAGES);
    if (more) throw new Plain('Too much to count right now. Try again in a few minutes.');
    return out;
  },
});

const forgeDb = () => ownWrites(raw());

module.exports = { forgeDb };
