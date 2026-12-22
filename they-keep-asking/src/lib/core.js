// Everything the app does, over a db and (optionally) a model and Jira. No Forge imports, so the
// pretend store runs exactly this in the browser.
'use strict';

const { AiError, checkReply, fileAsk, takeSlot } = require('./ai');
const { Plain } = require('./plain');
const { locate, oneLine } = require('./text');
const { closest, compare, itemSizes, nameFrom, shared, sizes, tokens } = require('./words');

const KINDS = ['carry', 'out', 'find'];
const DID = ['left', 'bought', 'back'];
// Each kind of ask has its own fix: buy it, refill it, or say where it is.
const DECISIONS = { carry: ['yes', 'try', 'no'], out: ['more', 'no'], find: ['here', 'no'] };
const ID = /^[a-z0-9]{1,24}$/;
const DAY = 864e5;
const UNDO_MS = 60e3;
const NEEDS_AUTH = ['NEEDS_AUTHENTICATION_ERR', 'NeedsAuthenticationError'];

const itemKey = (p, id) => `item:${p}:${id}`;
const askKey = (p, id, askId) => `ask:${p}:${id}:${askId}`;

function hash(text) {
  let a = 2166136261;
  let b = 5381;
  for (const c of text) {
    a = Math.imul(a ^ c.codePointAt(0), 16777619) >>> 0;
    b = (Math.imul(b, 33) + c.codePointAt(0)) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}
const newId = (now) =>
  now.toString(36) + Math.floor(Math.random() * 36 ** 5).toString(36).padStart(5, '0');

const needId = (value) => {
  if (!ID.test(String(value ?? ''))) throw new Plain('Pick an item first.');
  return value;
};

async function getItem(env, id) {
  const item = await env.db.get(itemKey(env.project, needId(id)));
  if (!item) throw new Plain("That item isn't on the list anymore.");
  return item;
}
const saveItem = (env, item) => env.db.set(itemKey(env.project, item.id), item);
// Reads again right before writing, so two people changing one item don't undo each other.
async function patch(env, id, fields) {
  await saveItem(env, { ...(await getItem(env, id)), ...fields });
}
const asksOf = async (env, id) =>
  (await env.db.list(`ask:${env.project}:${id}:`)).sort((a, b) => a.at - b.at);

const longDate = (iso) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', timeZone: 'UTC',
  });

// A day that already went by isn't a promise anymore.
const passed = (iso, now) => new Date(`${iso}T23:59:59Z`).getTime() + 12 * 36e5 < now;

// "No" means something different for each kind, so the customer hears the one that fits.
const NO_LINE = {
  carry: 'They said no',
  out: "It's not coming back",
  find: "It's not here",
};

function answerLine(decision, now = Date.now(), kind = 'carry') {
  if (!decision) return null;
  if (['yes', 'try', 'more'].includes(decision.type) && passed(decision.date, now)) {
    return `It was due ${longDate(decision.date)}. Check if it came in before you promise it.`;
  }
  if (decision.type === 'yes') return `They said yes. Coming ${longDate(decision.date)}.`;
  if (decision.type === 'try') return `They're trying a few. Coming ${longDate(decision.date)}.`;
  if (decision.type === 'more') return `More is coming ${longDate(decision.date)}.`;
  if (decision.type === 'here') return `Look here: ${decision.reason}.`;
  if (decision.type === 'no') return `${NO_LINE[kind] ?? NO_LINE.carry}: “${decision.reason}”.`;
  return decision.reason ? `It was closed: “${decision.reason}”.` : 'It was closed in Jira.';
}

// Everything the screen shows about one item, counted from its asks.
function summarise(item, asks, now) {
  const weeks = Array(8).fill(0);
  for (const a of asks) {
    const ago = Math.floor((now - a.at) / (7 * DAY));
    if (ago >= 0 && ago < 8) weeks[7 - ago] += 1;
  }
  const left = asks.filter((a) => a.did === 'left').length;
  const lately = asks.filter((a) => a.did === 'left' && now - a.at < 30 * DAY).length;
  const price = item.price ?? null;
  return {
    id: item.id,
    name: item.name,
    kind: item.kind,
    count: asks.length,
    month: asks.filter((a) => now - a.at < 30 * DAY).length,
    weeks,
    left,
    leftMonth: lately,
    price,
    money: price && lately
      ? { left: lately, price, total: Math.round(lately * price * 100) / 100 }
      : null,
    answer: answerLine(item.decision, now, item.kind),
    decision: item.decision ?? null,
    issueKey: item.issueKey ?? null,
    said: asks.slice(-3).reverse().map((a) => a.quote),
  };
}

async function allItems(env) {
  const [items, asks] = await Promise.all([
    env.db.list(`item:${env.project}:`),
    env.db.list(`ask:${env.project}:`),
  ]);
  const byItem = new Map();
  for (const a of asks.sort((x, y) => x.at - y.at)) {
    if (!byItem.has(a.item)) byItem.set(a.item, []);
    byItem.get(a.item).push(a);
  }
  return items.map((item) => ({ item, asks: byItem.get(item.id) ?? [] }));
}

// What matching looks at: same kind only, since each kind is somebody else's job.
const candidates = (all, kind, not) =>
  all
    .filter(({ item, asks }) => item.kind === kind && item.id !== not && asks.length)
    .map(({ item, asks }) => ({
      id: item.id, name: item.name, count: asks.length, created: item.created,
      phrasings: [...new Set(asks.slice(-3).map((a) => a.quote))],
    }));

const view = async (env, id) => summarise(await getItem(env, id), await asksOf(env, id), env.now());

// Jira follows storage. A Jira problem is reported, and never loses an ask.
async function sync(env, id, event) {
  if (!env.jira) return null;
  try {
    const item = await getItem(env, id);
    const asks = await asksOf(env, id);
    await env.jira.sync(item, summarise(item, asks, env.now()), asks, event);
    // Somebody may have asked while the ticket was being made.
    const since = await asksOf(env, id);
    if (since.length > asks.length) {
      const fresh = await getItem(env, id);
      await env.jira.sync(fresh, summarise(fresh, since, env.now()), since);
    }
    return null;
  } catch (error) {
    if (NEEDS_AUTH.includes(error?.name)) throw error;
    return error instanceof Plain ? error.message : "Saved, but the Jira ticket didn't update.";
  }
}

// The person who logged it watches the ticket, so Jira tells them when it's answered.
async function watch(env, key) {
  if (key) await env.jira?.watch?.(key).catch(() => {});
}

// What this person asked about: answered ones first, newest answer first.
const cameBack = (env, all) =>
  all
    .map(({ item, asks }) => ({
      item, total: asks.length, yours: asks.filter((a) => a.by === env.who).length,
      last: asks.filter((a) => a.by === env.who).at(-1)?.at ?? 0,
    }))
    .filter((x) => x.yours)
    .sort((a, b) =>
      (b.item.decision?.at ?? 0) - (a.item.decision?.at ?? 0) || b.last - a.last)
    .map(({ item, total, yours }) => ({
      id: item.id, name: item.name, kind: item.kind, total, yours,
      answer: answerLine(item.decision, env.now(), item.kind), type: item.decision?.type ?? null,
    }));

// A ticket closed in Jira is an answer too, and a reopened one isn't answered anymore.
async function fromJira(env, items) {
  if (!env.jira) return;
  const keys = items.filter((i) => i.issueKey && (!i.decision || i.decision.type === 'closed'));
  if (!keys.length) return;
  const closed = await env.jira.closed(keys.map((i) => i.issueKey)).catch(() => null);
  if (!closed) return;
  for (const item of keys) {
    const done = closed.has(item.issueKey);
    if (done === Boolean(item.decision)) continue;
    const fresh = await env.db.get(itemKey(env.project, item.id));
    // An answer given in the meantime wins over "closed in Jira".
    if (!fresh || (fresh.decision && fresh.decision.type !== 'closed')) continue;
    item.decision = done ? { type: 'closed', at: env.now() } : null;
    await saveItem(env, { ...fresh, decision: item.decision });
  }
}

// One change to an ask at a time. Two at once would leave it on two items and count it twice.
async function change(env, ask, apply) {
  const hold = `move:${env.project}:${ask.id}`;
  const from = askKey(env.project, ask.item, ask.id);
  const take = () => env.db.add(hold, { at: env.now() }, { value: 1, unit: 'MINUTES' });
  let mine = await take();
  if (!mine) {
    const held = await env.db.get(hold);
    // Whoever held it was cut off: Forge never lets one call run this long.
    if (!held || env.now() - held.at > 60e3) {
      await env.db.del(hold);
      mine = await take();
    }
  }
  if (!mine) throw new Plain('That one is being moved right now. Try again.');
  try {
    if (!(await env.db.get(from))) throw new Plain('That one was already changed. Reload the page.');
    await apply(from);
  } finally {
    await env.db.del(hold);
  }
}

const move = (env, ask, toId) => change(env, ask, async (from) => {
  await env.db.set(askKey(env.project, toId, ask.id), { ...ask, item: toId });
  await env.db.del(from);
});

// An item nobody asked for is removed, unless Jira already has a ticket for it.
async function tidy(env, id) {
  const item = await env.db.get(itemKey(env.project, id));
  if (!item) return;
  if ((await asksOf(env, id)).length) return;
  if (item.issueKey) await sync(env, id);
  else await env.db.del(itemKey(env.project, id));
}

async function findAsk(env, payload) {
  const ask = await env.db.get(
    askKey(env.project, needId(payload.itemId), needId(payload.askId)));
  if (!ask) throw new Plain('That one was already changed. Reload the page.');
  return ask;
}

// Saved first, matched by words only. Nothing here waits for the model or for Jira.
async function ask(env, payload) {
  const text = oneLine(payload.text);
  if (text.length < 2) throw new Plain('Type or say what they asked for.');
  if (text.length > 200) throw new Plain('Keep it short, like the customer said it.');
  if (!KINDS.includes(payload.kind)) throw new Plain('Tap one of the three buttons.');
  const now = env.now();
  const all = await allItems(env);
  const near = closest(text, candidates(all, payload.kind));
  const askId = newId(now);
  let id = near?.level === 'sure' ? near.item.id : hash(`${payload.kind}|${[...tokens(text)].sort()}|${sizes(text)}`);
  if (near?.level !== 'sure') {
    const fresh = {
      id, name: nameFrom(text), kind: payload.kind, created: now, decision: null,
      issueKey: null, price: null,
    };
    // The same words at the same second land on one item, because the id comes from them.
    await env.db.add(itemKey(env.project, id), fresh);
  }
  const price = /\$\s*(\d{1,5}(\.\d\d?)?)/.exec(text)?.[1];
  const record = {
    id: askId, item: id, at: now, kind: payload.kind, quote: text, did: null, by: env.who,
  };
  await env.db.set(askKey(env.project, id, askId), record);
  // The item can be emptied and removed between the match and the save. Put it back.
  if (near?.level === 'sure') {
    await env.db.add(itemKey(env.project, id), all.find((x) => x.item.id === id).item);
  }
  if (price) await patch(env, id, { price: Number(price) });
  await fromJira(env, [await getItem(env, id)]);
  const shown = await view(env, id);
  return {
    askId,
    item: shown,
    matched: near?.level === 'sure',
    maybe: near?.level === 'maybe' ? { id: near.item.id, name: near.item.name } : null,
  };
}

// "+1" on a row: one more person asked for exactly this item. No matching and no model.
// The same person tapping twice within a second is one ask, even when both taps reach here.
const TAP_MS = 1000;
const tapKey = (env, id, second) => `tap:${env.project}:${id}:${env.who}:${second}`;

async function recentTap(env, id, now) {
  const second = Math.floor(now / TAP_MS);
  const fresh = { askId: newId(now), at: now };
  const ttl = { value: 1, unit: 'MINUTES' };
  if (!(await env.db.add(tapKey(env, id, second), fresh, ttl))) {
    return (await env.db.get(tapKey(env, id, second))) ?? fresh;
  }
  const before = await env.db.get(tapKey(env, id, second - 1));
  return before && now - before.at < TAP_MS ? before : fresh;
}

async function again(env, payload) {
  const found = await getItem(env, payload.itemId);
  const now = env.now();
  const tap = await recentTap(env, found.id, now);
  const key = askKey(env.project, found.id, tap.askId);
  await env.db.add(key, {
    id: tap.askId, item: found.id, at: tap.at, kind: found.kind, quote: found.name, did: null,
    by: env.who, tap: true,
  });
  // Emptied and removed between the read and the save: put it back, like a typed ask.
  await env.db.add(itemKey(env.project, found.id), found);
  const jiraProblem = await sync(env, found.id);
  await watch(env, (await getItem(env, found.id)).issueKey);
  return {
    askId: tap.askId, item: await view(env, found.id), matched: true, maybe: null, jiraProblem,
    final: true,
  };
}

// The one model call for this ask, after it is safe. Then the Jira ticket.
async function think(env, payload) {
  const record = await findAsk(env, payload);
  let id = record.item;
  const all = await allItems(env);
  // A query can lag behind the save, so the ask just read by its key stands in if need be.
  const mine = all.find((x) => x.item.id === id && x.asks.length) ??
    { item: await getItem(env, id), asks: [record] };
  const others = candidates(all, record.kind, id);
  const near = closest(record.quote, others);
  // Word-for-word matches and repeats need no model.
  const known = mine.asks.length > 1;
  let maybe = near?.level === 'maybe' && !known ? near.item : null;
  let how = 'words';
  let why = null;
  if (!known && env.llm) {
    try {
      await takeSlot(env.db);
      const list = others
        .sort((a, b) => (compare(record.quote, b)?.score ?? 0) - (compare(record.quote, a)?.score ?? 0)
          || b.count - a.count)
        .slice(0, 80)
        .map(({ id: i, name, phrasings }) => ({ id: i, name, last: phrasings }));
      const reply = checkReply(record.quote, list,
        await fileAsk(env.llm, { text: record.quote, items: list }));
      how = 'ai';
      const typed = tokens(record.quote);
      if (reply.quote && sizes(reply.quote) === sizes(record.quote)) {
        record.quote = reply.quote;
        // Somebody may have moved it while the model was reading. Then it isn't put back here.
        await change(env, record, (at) => env.db.set(at, record));
      }
      const other = others.find((o) => o.id === reply.match);
      const a = other ? itemSizes(other) : '';
      const b = sizes(record.quote);
      if (other && !(a && b && a !== b)) {
        // Merged without asking only when the words themselves also point there.
        const words = new Set([other.name, ...other.phrasings].flatMap((t) => [...tokens(t)]));
        const agree = shared(typed, words) >= Math.min(2, typed.size || 1);
        // Only into the older of two, so a pair logged at once can't each vanish into the other.
        const born = mine.item.created - other.created || (id < other.id ? -1 : 1);
        // Calling it by the listed item's own name is as good as saying it's sure.
        const twin = reply.name && String([...tokens(reply.name)].sort()) ===
          String([...tokens(other.name)].sort());
        if ((reply.sure || twin) && a === b && agree && born > 0) {
          await move(env, record, other.id);
          await tidy(env, id);
          id = other.id;
          maybe = null;
        } else maybe = { id: other.id, name: other.name };
      } else if (reply.sure) maybe = null;
      if (id === record.item && reply.name && !mine.item.issueKey && !maybe) {
        await patch(env, id, { name: reply.name });
      }
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      why = error.message;
    }
  }
  // While a question is open there is no ticket yet: a yes would leave it empty.
  const jiraProblem = maybe ? null : await sync(env, id);
  const item = await getItem(env, id);
  await watch(env, item.issueKey);
  await fromJira(env, [item]);
  return {
    askId: record.id,
    item: await view(env, id),
    maybe: maybe ? { id: maybe.id, name: maybe.name } : null,
    how, why, jiraProblem,
  };
}

async function same(env, payload) {
  const record = await findAsk(env, payload);
  let id = record.item;
  if (payload.yes === true) {
    // If the other one is gone by now, this ask keeps its own place.
    const into = await env.db.get(itemKey(env.project, needId(payload.into))) ??
      await getItem(env, id);
    if (into.kind !== record.kind) throw new Plain('Those are two different lists.');
    if (into.id !== id) {
      await move(env, record, into.id);
      await tidy(env, id);
      id = into.id;
    }
  }
  const jiraProblem = await sync(env, id);
  await watch(env, (await getItem(env, id)).issueKey);
  return { askId: record.id, item: await view(env, id), jiraProblem };
}

async function did(env, payload) {
  const record = await findAsk(env, payload);
  if (!DID.includes(payload.did)) throw new Plain('Pick one of the three, or skip it.');
  await env.db.set(askKey(env.project, record.item, record.id), { ...record, did: payload.did });
  // With no ticket yet, "same thing?" may still be open. The ticket comes after that answer.
  const { issueKey } = await getItem(env, record.item);
  const jiraProblem = issueKey ? await sync(env, record.item) : null;
  return { item: await view(env, record.item), jiraProblem };
}

async function undo(env, payload) {
  const record = await findAsk(env, payload);
  if (record.by !== env.who || env.now() - record.at > UNDO_MS) {
    throw new Plain('Too late to undo that one.');
  }
  await env.db.del(askKey(env.project, record.item, record.id));
  const item = await env.db.get(itemKey(env.project, record.item));
  if (item?.issueKey) await sync(env, record.item);
  await tidy(env, record.item);
  return {};
}

async function load(env) {
  const all = await allItems(env);
  await fromJira(env, all.map((x) => x.item));
  // Asks left on an open question still get their ticket, a few at a time.
  const waiting = all.filter((x) =>
    env.jira && !x.item.issueKey && x.asks.length && env.now() - x.asks.at(-1).at > 2 * 60e3);
  for (const x of waiting.slice(0, 3)) await sync(env, x.item.id);
  const items = all
    .filter((x) => x.asks.length)
    .map((x) => summarise(x.item, x.asks, env.now()))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { items, mine: cameBack(env, all) };
}

async function item(env, payload) {
  const found = await getItem(env, payload.itemId);
  await fromJira(env, [found]);
  const asks = await asksOf(env, found.id);
  return {
    item: summarise(found, asks, env.now()),
    asks: asks.reverse().map((a) => ({ id: a.id, quote: a.quote, at: a.at, did: a.did })),
  };
}

// "These aren't the same": the quote gets an item of its own.
async function moveOut(env, payload) {
  const record = await findAsk(env, payload);
  const from = await getItem(env, record.item);
  if ((await asksOf(env, from.id)).length < 2) throw new Plain("It's the only one here.");
  const id = hash(`out|${record.id}`);
  await env.db.add(itemKey(env.project, id), {
    ...from, id, name: nameFrom(record.quote), decision: null, issueKey: null, price: null,
    created: env.now(),
  });
  await move(env, record, id);
  const jiraProblem = (await sync(env, from.id)) ?? (await sync(env, id));
  return { ...(await item(env, { itemId: from.id })), jiraProblem };
}

async function price(env, payload) {
  const found = await getItem(env, payload.itemId);
  const value = Number(String(payload.price ?? '').replace(/[$,\s]/g, ''));
  if (!(value >= 0 && value < 100000)) throw new Plain('Type the price as a number, like 12.50.');
  await patch(env, found.id, { price: value ? Math.round(value * 100) / 100 : null });
  const jiraProblem = await sync(env, found.id);
  return { ...(await item(env, { itemId: found.id })), jiraProblem };
}

async function decide(env, payload) {
  const found = await getItem(env, payload.itemId);
  let decision;
  const reason = oneLine(payload.reason).slice(0, 140);
  if (payload.type === 'closed' && found.decision?.type === 'closed') {
    if (!reason) throw new Plain('Say why in one line.');
    decision = { type: 'closed', reason };
  } else if (!DECISIONS[found.kind].includes(payload.type)) {
    throw new Plain('Pick one of the answers first.');
  } else if (payload.type === 'no') {
    if (!reason) throw new Plain('Say why in one line. The next associate tells the customer.');
    decision = { type: 'no', reason };
  } else if (payload.type === 'here') {
    if (!reason) throw new Plain('Say where it is, like "aisle 12, bottom shelf".');
    decision = { type: 'here', reason: reason.replace(/[.\s]+$/, '') };
  } else {
    const date = String(payload.date ?? '');
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date))) {
      throw new Plain('Pick the date it is coming.');
    }
    decision = { type: payload.type, date };
  }
  if (env.jira && !(await env.jira.mayDecide())) {
    throw new Plain('You need permission to move tickets in this project to answer.');
  }
  await patch(env, found.id, { decision: { ...decision, at: env.now() } });
  const jiraProblem = await sync(env, found.id, 'decided');
  return { ...(await item(env, { itemId: found.id })), jiraProblem };
}

const handlers = { load, ask, again, think, same, did, undo, item, moveOut, price, decide };

module.exports = { DID, KINDS, answerLine, handlers, summarise };
