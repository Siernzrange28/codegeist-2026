'use strict';

const { kvs, WhereConditions } = require('@forge/kvs');

const { ownWrites } = require('./db');

const MAX_PAGES = 40;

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
  entries: async (prefix) => {
    const out = [];
    let cursor;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) query = query.cursor(cursor);
      const found = await query.getMany();
      out.push(...found.results);
      cursor = found.nextCursor;
      if (!cursor) break;
    }
    return out;
  },
});

const forgeDb = () => ownWrites(raw());

module.exports = { forgeDb };
