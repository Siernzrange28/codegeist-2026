'use strict';

// The same five calls over Forge storage or over a Map (tests and the pretend store).
function memoryDb() {
  const store = new Map();
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  return {
    store,
    get: async (key) => copy(store.get(key)),
    set: async (key, value) => { store.set(key, copy(value)); },
    add: async (key, value) => {
      if (store.has(key)) return false;
      store.set(key, copy(value));
      return true;
    },
    del: async (key) => { store.delete(key); },
    // All of it or none of it.
    transact: async (sets, deletes) => {
      for (const { key, value } of sets) store.set(key, copy(value));
      for (const key of deletes) store.delete(key);
    },
    // Some of what's there, for work that goes a bit at a time.
    first: async (prefix, limit) =>
      [...store].filter(([k]) => k.startsWith(prefix)).slice(0, limit)
        .map(([key, v]) => ({ key, value: copy(v) })),
    entries: async (prefix) =>
      [...store].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, value: copy(v) })),
    list: async (prefix) =>
      [...store].filter(([k]) => k.startsWith(prefix)).map(([, v]) => copy(v)),
  };
}

// Queries may lag behind writes, so a request lays its own writes over what a query returns.
function ownWrites(db) {
  const mine = new Map();
  return {
    ...db,
    set: async (key, value, ttl) => {
      await db.set(key, value, ttl);
      mine.set(key, JSON.parse(JSON.stringify(value)));
    },
    add: async (key, value, ttl) => {
      const added = await db.add(key, value, ttl);
      if (added) mine.set(key, JSON.parse(JSON.stringify(value)));
      return added;
    },
    del: async (key) => {
      await db.del(key);
      mine.set(key, undefined);
    },
    transact: async (sets, deletes) => {
      await db.transact(sets, deletes);
      for (const { key, value } of sets) mine.set(key, JSON.parse(JSON.stringify(value)));
      for (const key of deletes) mine.set(key, undefined);
    },
    list: async (prefix) => {
      const found = new Map((await db.entries(prefix)).map((e) => [e.key, e.value]));
      for (const [key, value] of mine) {
        if (!key.startsWith(prefix)) continue;
        if (value === undefined) found.delete(key);
        else found.set(key, structuredClone(value));
      }
      return [...found.values()];
    },
  };
}

module.exports = { memoryDb, ownWrites };
