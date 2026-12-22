// Everything the app does, over a db and (optionally) Jira. No Forge imports, so the pretend
// warehouse runs exactly this in the browser.
'use strict';

const { Plain } = require('./plain');
const {
  DAY, OURS, PROBLEMS, duration, message, nameKey, nearName, oneLine, rate, shortDate,
} = require('./words');

const ID = /^[a-z0-9]{1,24}$/;
const UNDO_MS = 10 * 60e3;
const MINUTES = 1.5;
const PHOTO_MAX = 300 * 1024;
const THUMB_MAX = 20 * 1024;
// A shipper has stopped when a week or more has passed and this little is left.
const STOPPED_AT = 0.2;
// Records past the undo window are added up per day, a transaction of 25 operations at a time.
const FOLD_AFTER = UNDO_MS + 60e3;
const FOLD_SIZE = 24;
const FOLD_ROUNDS = 3;
const KEEP_DAYS = 120;
const HOLD_STALE = 2 * 60e3;
const NEEDS_AUTH = ['NEEDS_AUTHENTICATION_ERR', 'NeedsAuthenticationError'];
// Boxes that are on us hang under this id. No shipper record ever has it.
const US = 'us';
const SAID_MAX = 200;
const NUMBER_MAX = 40;
const NUMBERS_KEPT = 3;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const isOurs = (item) => item?.shipper === US;
const labelOf = (problem) => (OURS[problem] ?? PROBLEMS[problem])[0];

const shipperKey = (p, id) => `shipper:${p}:${id}`;
const itemKey = (p, id) => `item:${p}:${id}`;
const askKey = (p, id, askId) => `ask:${p}:${id}:${askId}`;
const thumbKey = (p, id) => `thumb:${p}:${id}`;
const foldKey = (p, id) => `fold:${p}:${id}`;
const dayNo = (at) => Math.floor(at / DAY);
const dayKey = (at) => new Date(at).toISOString().slice(0, 10);

// Storage keeps UTC days. Weekdays are read in the desk's own timezone.
const zones = new Map();
function zoneOf(tz) {
  if (!zones.has(tz)) {
    let format;
    try {
      format = new Intl.DateTimeFormat('en-US',
        { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' });
    } catch {
      format = zoneOf('UTC');
    }
    zones.set(tz, format);
  }
  return zones.get(tz);
}
function localDay(at, tz) {
  const p = Object.fromEntries(zoneOf(tz).formatToParts(at).map((x) => [x.type, x.value]));
  return Math.floor(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)) / DAY);
}
const weekdayOf = (localDayNo) => WEEKDAYS[new Date(localDayNo * DAY).getUTCDay()];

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

// One id per shipper and cause, so two people at once land on the same one.
const causeId = (shipperId, problem) => hash(`${shipperId}|${problem}`);

const needId = (value) => {
  if (!ID.test(String(value ?? ''))) throw new Plain('Pick one from the list first.');
  return value;
};

const total = (asks) => asks.reduce((n, a) => n + a.n, 0);

async function getItem(env, id) {
  const item = await env.db.get(itemKey(env.project, needId(id)));
  if (!item) throw new Plain("That one isn't on the list anymore.");
  return item;
}
async function getShipper(env, id) {
  const shipper = await env.db.get(shipperKey(env.project, needId(id)));
  if (!shipper) throw new Plain("That shipper isn't on the list anymore.");
  return shipper;
}
// Reads again right before writing, so two people changing one thing don't undo each other.
async function patch(env, key, fields) {
  const now = await env.db.get(key);
  if (now) await env.db.set(key, { ...now, ...fields });
}

// Boxes come as events (which cause, which day, how many): from the records still on their own
// and from the per-day sums of older ones.
async function everything(env) {
  // Records first, sums after: a record folded in between is then named in the sum and skipped.
  const asks = await env.db.list(`ask:${env.project}:`);
  const folds = await env.db.list(`fold:${env.project}:`);
  const [shippers, items, settings] = await Promise.all([
    env.db.list(`shipper:${env.project}:`),
    env.db.list(`item:${env.project}:`),
    env.db.get(`settings:${env.project}`),
  ]);
  const tally = new Map();
  const events = [];
  const add = (id, count, first, last) => {
    const t = tally.get(id) ?? { count: 0, first: Infinity, last: 0 };
    tally.set(id, {
      count: t.count + count, first: Math.min(t.first, first), last: Math.max(t.last, last),
    });
  };
  // The same boxes by the desk's own day, for weekdays. Sums made before that was kept only
  // have UTC days, which then stand in.
  const local = [];
  const tz = env.tz ?? 'UTC';
  const gone = new Set();
  for (const f of folds) {
    f.gone.forEach((id) => gone.add(`${f.item}|${id}`));
    add(f.item, f.total, f.first, f.last);
    for (const [key, n] of Object.entries(f.days)) {
      events.push({ item: f.item, day: dayNo(Date.parse(key)), n });
    }
    for (const [key, n] of Object.entries(f.local ?? f.days)) {
      local.push({ item: f.item, day: dayNo(Date.parse(key)), n });
    }
  }
  for (const a of asks) {
    if (gone.has(`${a.item}|${a.id}`)) continue;
    add(a.item, a.n, a.at, a.at);
    events.push({ item: a.item, day: dayNo(a.at), n: a.n });
    local.push({ item: a.item, day: localDay(a.at, tz), n: a.n });
  }
  return { shippers, items, events, local, tally, minutes: settings?.minutes ?? MINUTES, tz };
}

// One person folds at a time. A hold left by a crash is taken over by one person only.
async function hold(env) {
  const key = `folding:${env.project}`;
  if (await env.db.add(key, { at: env.now() })) return key;
  const held = await env.db.get(key);
  if (!held || env.now() - held.at < HOLD_STALE) return null;
  if (!(await env.db.add(`${key}:${held.at}`, true))) return null;
  await env.db.set(key, { at: env.now() });
  return key;
}

async function foldSome(env) {
  const key = await hold(env);
  if (!key) return;
  try {
    const old = (await env.db.first(`ask:${env.project}:`, 300))
      .filter((e) => env.now() - e.value.at > FOLD_AFTER);
    const byItem = new Map();
    for (const e of old) byItem.set(e.value.item, [...(byItem.get(e.value.item) ?? []), e.key]);
    const chunks = [...byItem].flatMap(([item, keys]) =>
      Array.from({ length: Math.ceil(keys.length / FOLD_SIZE) },
        (_, i) => [item, keys.slice(i * FOLD_SIZE, (i + 1) * FOLD_SIZE)]));
    for (const [item, keys] of chunks.slice(0, FOLD_ROUNDS)) {
      const sumKey = foldKey(env.project, item);
      // A new sum also keeps local days. One made before that keeps only UTC days.
      const sum = (await env.db.get(sumKey)) ??
        { item, total: 0, days: {}, local: {}, first: null, last: null, gone: [] };
      const tz = env.tz ?? 'UTC';
      const done = [];
      for (const k of keys) {
        const record = await env.db.get(k);
        if (!record || sum.gone.includes(record.id)) continue;
        const day = dayKey(record.at);
        sum.total += record.n;
        sum.days[day] = (sum.days[day] ?? 0) + record.n;
        if (sum.local) {
          const mine = dayKey(localDay(record.at, tz) * DAY);
          sum.local[mine] = (sum.local[mine] ?? 0) + record.n;
        }
        sum.first = Math.min(sum.first ?? record.at, record.at);
        sum.last = Math.max(sum.last ?? record.at, record.at);
        done.push(record.id);
      }
      if (!done.length) continue;
      const oldest = dayKey(env.now() - KEEP_DAYS * DAY);
      sum.days = Object.fromEntries(Object.entries(sum.days).filter(([d]) => d >= oldest));
      if (sum.local) {
        sum.local = Object.fromEntries(Object.entries(sum.local).filter(([d]) => d >= oldest));
      }
      sum.gone = [...sum.gone, ...done].slice(-200);
      await env.db.transact([{ key: sumKey, value: sum }], keys);
    }
  } finally {
    await env.db.del(key);
  }
}

// Housekeeping never gets in the way: whatever isn't folded now is folded next time.
async function fold(env) {
  try {
    await foldSome(env);
  } catch (error) {
    if (NEEDS_AUTH.includes(error?.name)) throw error;
    console.warn(`Fold skipped (${error?.name}).`);
  }
}

const inDays = (events, from, to) => total(events.filter((e) => e.day >= from && e.day <= to));

// Boxes a week before telling them: four weeks, or less if the desk only just started counting.
// The window is the shipper's, so the causes add up to the shipper.
const windowDays = (firstAt, at) => Math.min(28, Math.max(7, dayNo(at) - dayNo(firstAt)));
const before = (events, at, span) => inDays(events, dayNo(at) - span, dayNo(at)) / (span / 7);

// After: the days since the telling day, two weeks at most.
function after(events, at, now) {
  const from = Math.max(dayNo(at), dayNo(now) - 14);
  return inDays(events, from + 1, dayNo(now)) / Math.max(1, (dayNo(now) - from) / 7);
}

function hasStopped(told, events, now) {
  const since = dayNo(told.cameBack ?? told.at);
  if (dayNo(now) - since < 7 || !told.before) return false;
  const from = Math.max(since, dayNo(now) - 14);
  // The box that started it again counts; the ones on the telling day were before.
  const start = told.cameBack && from === since ? from : from + 1;
  const weekly = inDays(events, start, dayNo(now)) / Math.max(1, (dayNo(now) - from) / 7);
  return weekly <= told.before * STOPPED_AT;
}

function stateOf(told, events, now) {
  if (!told) return { code: 'new', text: 'Nobody told them yet' };
  if (told.stoppedAt) {
    // A few still coming is much better, not over. Stopped means none for a week.
    return { code: 'stopped', text: month(events, now, 7)
      ? `Much better. Was ${rate(told.before)} a week, now ${rate(after(events, told.at, now))}`
      : 'Stopped' };
  }
  const day = shortDate(told.at);
  if (told.cameBack) return { code: 'back', text: `It started again. Told ${day}` };
  if (dayNo(now) - dayNo(told.at) < 7) {
    return { code: 'wait', text: `Told ${day}. Give it a week.` };
  }
  return {
    code: 'told',
    text: `Told ${day}. Was ${rate(told.before)} a week, now ${rate(after(events, told.at, now))}`,
  };
}

function weekCounts(events, now) {
  const weeks = Array(8).fill(0);
  for (const e of events) {
    const ago = Math.floor((dayNo(now) - e.day) / 7);
    if (ago >= 0 && ago < 8) weeks[7 - ago] += e.n;
  }
  return weeks;
}
const month = (events, now, days = 30) => inDays(events, dayNo(now) - days + 1, dayNo(now));
const tallyOf = (all, itemId) => all.tally.get(itemId) ?? { count: 0, first: null, last: null };
const eventsOf = (all, items) => {
  const ids = new Set(items.map((i) => i.id));
  return all.events.filter((e) => ids.has(e.item));
};
const firstOf = (all, items) => Math.min(...items.map((i) => all.tally.get(i.id)?.first ?? Infinity));

// On how many different days boxes came in the last 30.
const daysSeen = (events, now, span = 30) =>
  new Set(events.filter((e) => e.n > 0 && e.day > dayNo(now) - span && e.day <= dayNo(now))
    .map((e) => e.day)).size;

// "Mostly on Mondays": 40% or more of at least 10 boxes in the last 8 weeks, on 2 or more Mondays.
// One bad day is not a habit.
function mostlyOn(local, now, tz) {
  const today = localDay(now, tz);
  const recent = local.filter((e) => e.day > today - 56 && e.day <= today);
  const all = total(recent);
  if (all < 10) return null;
  const by = new Map();
  for (const e of recent) by.set(weekdayOf(e.day), (by.get(weekdayOf(e.day)) ?? 0) + e.n);
  const [day, n] = [...by].sort((a, b) => b[1] - a[1])[0];
  const days = new Set(recent.filter((e) => weekdayOf(e.day) === day).map((e) => e.day)).size;
  return n / all >= 0.4 && days > 1 ? `Mostly on ${day}s.` : null;
}

// Told a week or more ago, not Stopped, and per week now is not below before.
function isFirm(told, events, now) {
  if (!told || told.stoppedAt || dayNo(now) - dayNo(told.at) < 7) return false;
  return after(events, told.at, now) >= told.before;
}

const saidLine = (said) => (said?.text ? `Said ${shortDate(said.at)}: ${said.text}` : null);

// The newest tracking or PO numbers somebody typed, so the shipper can find those boxes.
const numbersOf = (item, fromDay) =>
  [...new Set((item?.numbers ?? []).filter((x) => dayNo(x.at) > fromDay).map((x) => x.text))];

// Everything the screen shows about one shipper, counted from the logged boxes.
function summarise(all, shipper, now) {
  const items = all.items.filter((i) => i.shipper === shipper.id);
  const events = eventsOf(all, items);
  const causes = items.map((item) => {
    const mine = events.filter((e) => e.item === item.id);
    return {
      id: item.id,
      problem: item.problem,
      label: PROBLEMS[item.problem][0],
      count: tallyOf(all, item.id).count,
      month: month(mine, now),
      weeks: weekCounts(mine, now),
      numbers: numbersOf(item, dayNo(now) - 30),
      issueKey: item.issueKey,
    };
  }).filter((c) => c.count).sort((a, b) => b.month - a.month || b.count - a.count);
  const inMonth = month(events, now);
  const told = shipper.told;
  const days = daysSeen(events, now);
  const firm = isFirm(told, events, now) && {
    day: shortDate(told.at), before: rate(told.before), after: rate(after(events, told.at, now)),
  };
  // Once they were told, the next message only counts boxes from after that.
  const again = told && dayNo(now) - dayNo(told.at) >= 7;
  const span = again ? Math.min(30, dayNo(now) - dayNo(told.at)) : 30;
  const sent = causes.map((c) => ({
    ...c,
    month: again ? month(events.filter((e) => e.item === c.id), now, span) : c.month,
    numbers: numbersOf(items.find((i) => i.id === c.id), dayNo(now) - span),
  }));
  const wording = {
    days: again ? daysSeen(events, now, span) : days,
    since: again ? shortDate(told.at) : null,
    firm,
  };
  return {
    id: shipper.id,
    name: shipper.name,
    count: causes.reduce((n, c) => n + c.count, 0),
    month: inMonth,
    days,
    mostly: mostlyOn(eventsOf({ events: all.local }, items), now, all.tz),
    said: saidLine(shipper.said),
    firm: Boolean(firm),
    weeks: weekCounts(events, now),
    last: Math.max(0, ...items.map((i) => all.tally.get(i.id)?.last ?? 0)),
    time: `${duration(inMonth * all.minutes)} fixing`,
    state: stateOf(told, events, now),
    // With nothing to measure against, telling them could never show a change.
    lately: month(events, now, 29) > 0,
    told: told && {
      at: new Date(told.at).toISOString(),
      day: shortDate(told.at),
      ready: dayNo(now) - dayNo(told.at) >= 7,
      before: rate(told.before),
      after: rate(after(events, told.at, now)),
      noteMissing: Boolean(told.missed?.length) && dayNo(now) - dayNo(told.at) < 7,
    },
    causes,
    message: message(shipper.name, sent, wording),
    // The same message with the line saying we may send the next ones back.
    messageBack: firm ? message(shipper.name, sent, { ...wording, back: true }) : null,
  };
}

// What a ticket for one of our own reasons says: how many, and on which days.
function ourSum(all, item, now) {
  const mine = all.events.filter((e) => e.item === item.id);
  const { count: boxes, first, last } = tallyOf(all, item.id);
  const byDay = new Map();
  for (const e of mine) {
    if (e.day > dayNo(now) - 30) byDay.set(e.day, (byDay.get(e.day) ?? 0) + e.n);
  }
  return {
    side: US,
    problem: item.problem,
    count: boxes,
    weeks: weekCounts(mine, now),
    minutes: Math.round(boxes * all.minutes),
    first,
    last,
    days: [...byDay].sort((a, b) => a[0] - b[0]).map(([day, n]) => [shortDate(day * DAY), n]),
  };
}

// The three reasons that are on us, each with its count for the last 30 days.
function ours(all, now) {
  return Object.keys(OURS).map((problem) => {
    const item = all.items.find((i) => isOurs(i) && i.problem === problem);
    const mine = item ? all.events.filter((e) => e.item === item.id) : [];
    return {
      problem, label: OURS[problem][0], month: month(mine, now), issueKey: item?.issueKey ?? null,
    };
  });
}

// "Mondays usually bring about 14." From the same weekday in the last 4 full weeks.
function coming(all, now) {
  const local = all.local.filter((e) => e.n > 0);
  if (!local.length) return null;
  const today = localDay(now, all.tz);
  const weeks = Math.min(4, Math.floor((today - Math.min(...local.map((e) => e.day))) / 7));
  if (weeks < 2) return null;
  const wanted = new Set(Array.from({ length: weeks }, (_, i) => today - 7 * (i + 1)));
  const hits = local.filter((e) => wanted.has(e.day));
  const usual = Math.round(total(hits) / weeks);
  if (total(hits) / weeks < 3) return null;
  const from = new Map();
  for (const e of hits) {
    const item = all.items.find((i) => i.id === e.item);
    if (item && !isOurs(item)) from.set(item.shipper, (from.get(item.shipper) ?? 0) + e.n);
  }
  const top = [...from].sort((a, b) => b[1] - a[1])[0];
  const name = top && all.shippers.find((s) => s.id === top[0])?.name;
  return `${weekdayOf(today)}s usually bring about ${usual}.${name ? ` Most from ${name}.` : ''}`;
}

// What one Jira ticket says.
function ticketSum(all, item, now) {
  if (isOurs(item)) return ourSum(all, item, now);
  const shipper = all.shippers.find((s) => s.id === item.shipper);
  if (!shipper) return null;
  const whole = summarise(all, shipper, now);
  const mine = all.events.filter((e) => e.item === item.id);
  const { count: boxes, first, last } = tallyOf(all, item.id);
  const told = shipper.told;
  return {
    shipper: shipper.name,
    problem: item.problem,
    count: boxes,
    weeks: weekCounts(mine, now),
    minutes: Math.round(boxes * all.minutes),
    first,
    last,
    message: whole.message,
    state: whole.state.text,
    told: told && {
      day: shortDate(told.at),
      before: rate(told.causes?.[item.problem] ?? 0),
      after: dayNo(now) - dayNo(told.at) >= 7 ? rate(after(mine, told.at, now)) : null,
    },
  };
}

// Jira follows storage. A Jira problem is reported, and never loses a box.
async function sync(env, id) {
  if (!env.jira) return null;
  try {
    const all = await everything(env);
    const item = await getItem(env, id);
    const sum = ticketSum(all, item, env.now());
    if (!sum) return null;
    await env.jira.sync(item, sum);
    // Somebody may have logged one while the ticket was being made.
    const since = await everything(env);
    const fresh = ticketSum(since, await getItem(env, id), env.now());
    if (fresh && fresh.count !== sum.count) await env.jira.sync(await getItem(env, id), fresh);
    return null;
  } catch (error) {
    if (NEEDS_AUTH.includes(error?.name)) throw error;
    return error instanceof Plain ? error.message : "Saved, but the Jira ticket didn't update.";
  }
}

// Stopped tickets sit in done, the rest don't. Tried again next time if Jira says no.
async function settle(env, shipperId) {
  if (!env.jira || shipperId === US) return null;
  try {
    const shipper = await getShipper(env, shipperId);
    const done = Boolean(shipper.told?.stoppedAt);
    const items = (await env.db.list(`item:${env.project}:`))
      .filter((i) => i.shipper === shipperId && i.issueKey && Boolean(i.done) !== done);
    if (!items.length || !(await env.jira.allowed('TRANSITION_ISSUES'))) return null;
    for (const item of items) {
      await env.jira.move(item.issueKey, done);
      await patch(env, itemKey(env.project, item.id), { done });
      await env.jira.comment(item.issueKey,
        done ? `${shipper.name} stopped. Closed.` : 'More came in after it stopped. Reopened.');
    }
    return null;
  } catch (error) {
    if (NEEDS_AUTH.includes(error?.name)) throw error;
    return error instanceof Plain ? error.message : "Saved, but the Jira ticket didn't move.";
  }
}

// A shipper or cause with no boxes left is removed, unless Jira already has a ticket for it.
async function tidy(env, itemId, shipperId) {
  const item = await env.db.get(itemKey(env.project, itemId));
  if (item && !item.issueKey && !(await env.db.list(`ask:${env.project}:${itemId}:`)).length &&
    !(await env.db.get(foldKey(env.project, itemId)))) {
    await env.db.del(itemKey(env.project, itemId));
    await env.db.del(thumbKey(env.project, itemId));
  }
  const left = (await env.db.list(`item:${env.project}:`)).some((i) => i.shipper === shipperId);
  if (!left) await env.db.del(shipperKey(env.project, shipperId));
}

const count = (value) => {
  const n = value === undefined || value === null || value === '' ? 1 : Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 200) throw new Plain('Pick a number from 1 to 200.');
  return n;
};

async function view(env, shipperId, itemId) {
  const all = await everything(env);
  const shipper = all.shippers.find((s) => s.id === shipperId);
  const item = all.items.find((i) => i.id === itemId);
  if ((!shipper && shipperId !== US) || !item) {
    throw new Plain("That one isn't on the list anymore.");
  }
  const mine = all.events.filter((e) => e.item === itemId);
  return {
    // A photo goes on the ticket, so it is offered once there is one (the pretend one has none).
    photoOk: !env.jira || Boolean(item.issueKey),
    shipper: shipper?.name ?? null,
    shipperId,
    itemId,
    ours: isOurs(item),
    problem: item.problem,
    label: labelOf(item.problem),
    month: month(mine, env.now()),
    issueKey: item.issueKey,
  };
}

// Which shipper this is. A near name is a question, never a silent merge.
async function who(env, payload) {
  const name = oneLine(payload.shipper);
  if (!nameKey(name)) throw new Plain('Who sent it? Type the name.');
  if (name.length > 60) throw new Plain('Keep the name short.');
  const shippers = await env.db.list(`shipper:${env.project}:`);
  if (payload.shipperId) return { shipper: await getShipper(env, payload.shipperId) };
  const exact = shippers.find((s) => nameKey(s.name) === nameKey(name));
  if (exact) return { shipper: exact };
  if (payload.isNew !== true) {
    const near = nearName(name, shippers);
    if (near) return { maybe: { id: near.id, name: near.name } };
  }
  // The same name at the same second lands on one shipper, because the id comes from it.
  return { shipper: { id: hash(nameKey(name)), name, created: env.now(), told: null } };
}

// Not on them: no shipper, one item per reason, the same record, undo and fold as the rest.
async function logOurs(env, payload) {
  if (!Object.hasOwn(OURS, payload.problem)) throw new Plain('Tap one of the pictures.');
  const n = count(payload.howMany);
  const now = env.now();
  const id = causeId(US, payload.problem);
  const item = {
    id, shipper: US, problem: payload.problem, created: now, issueKey: null, done: false,
  };
  await env.db.add(itemKey(env.project, id), item);
  const record = { id: newId(now), item: id, at: now, n, by: env.who };
  await env.db.set(askKey(env.project, id, record.id), record);
  await env.db.add(itemKey(env.project, id), item);
  const jiraProblem = await sync(env, id);
  await fold(env);
  return { saved: true, askId: record.id, howMany: n, reopened: false, jiraProblem,
    ...(await view(env, US, id)) };
}

async function log(env, payload) {
  if (payload.side === US) return logOurs(env, payload);
  if (!Object.hasOwn(PROBLEMS, payload.problem)) throw new Plain('Tap one of the pictures.');
  const n = count(payload.howMany);
  const found = await who(env, payload);
  if (found.maybe) return { saved: false, maybe: found.maybe };
  let shipper = found.shipper;
  // Who had stopped before this box came in, so it can say it started again.
  await check(env, shipper.id);
  const now = env.now();
  await env.db.add(shipperKey(env.project, shipper.id), shipper);
  shipper = await getShipper(env, shipper.id);
  const id = causeId(shipper.id, payload.problem);
  const item = {
    id, shipper: shipper.id, problem: payload.problem, created: now, issueKey: null, done: false,
  };
  await env.db.add(itemKey(env.project, id), item);
  const record = { id: newId(now), item: id, at: now, n, by: env.who };
  let reopened = false;
  if (shipper.told?.stoppedAt) {
    record.reopened = { stoppedAt: shipper.told.stoppedAt, toldAt: shipper.told.at, cameBack: now };
    reopened = true;
    await patch(env, shipperKey(env.project, shipper.id), {
      told: { ...shipper.told, stoppedAt: null, cameBack: now },
    });
  }
  await env.db.set(askKey(env.project, id, record.id), record);
  // Both can be emptied and removed by an undo between the check and the save. Put them back.
  await env.db.add(shipperKey(env.project, shipper.id), shipper);
  await env.db.add(itemKey(env.project, id), item);
  const jiraProblem = (await sync(env, id)) ?? (await settle(env, shipper.id));
  await fold(env);
  return { saved: true, askId: record.id, howMany: n, reopened, jiraProblem,
    ...(await view(env, shipper.id, id)) };
}

// Only the person who logged it, and only just after.
async function myAsk(env, payload) {
  const record = await env.db.get(
    askKey(env.project, needId(payload.itemId), needId(payload.askId)));
  if (!record) throw new Plain('That one was already changed. Reload the page.');
  if (record.by !== env.who || env.now() - record.at > UNDO_MS) {
    throw new Plain('Too late to change that one.');
  }
  return record;
}

async function howMany(env, payload) {
  const record = await myAsk(env, payload);
  const n = count(payload.howMany);
  await env.db.set(askKey(env.project, record.item, record.id), { ...record, n });
  const item = await getItem(env, record.item);
  const jiraProblem = await sync(env, item.id);
  return { howMany: n, askId: record.id, jiraProblem, ...(await view(env, item.shipper, item.id)) };
}

// One number off the label for this tap. The message names the last few.
async function track(env, payload) {
  const record = await myAsk(env, payload);
  const text = oneLine(payload.number);
  if (!text) throw new Plain('Type the number on the label.');
  if (text.length > NUMBER_MAX || !/^[\p{L}\p{N} .#/_-]+$/u.test(text)) {
    throw new Plain('Use letters and numbers, 40 at most.');
  }
  const item = await getItem(env, record.item);
  const others = (item.numbers ?? []).filter((x) => x.ask !== record.id);
  await patch(env, itemKey(env.project, item.id), {
    numbers: [...others, { ask: record.id, text, at: record.at }].slice(-NUMBERS_KEPT),
  });
  return { number: text, jiraProblem: await sync(env, item.id) };
}

// Undoing the box that started it again closes it, unless something happened since.
async function closeAgain(env, shipperId, record) {
  const { told } = await getShipper(env, shipperId);
  const { stoppedAt, toldAt, cameBack } = record.reopened;
  if (!told || told.at !== toldAt || told.cameBack !== cameBack) return;
  const ids = new Set((await env.db.list(`item:${env.project}:`))
    .filter((i) => i.shipper === shipperId).map((i) => i.id));
  const since = (await env.db.list(`ask:${env.project}:`))
    .some((a) => a.id !== record.id && ids.has(a.item) && a.at >= record.at);
  if (since) return;
  await patch(env, shipperKey(env.project, shipperId), {
    told: { ...told, stoppedAt, cameBack: null },
  });
}

async function undo(env, payload) {
  const record = await myAsk(env, payload);
  const item = await getItem(env, record.item);
  await env.db.del(askKey(env.project, record.item, record.id));
  if (record.reopened) await closeAgain(env, item.shipper, record);
  if (item.numbers?.some((x) => x.ask === record.id)) {
    await patch(env, itemKey(env.project, item.id), {
      numbers: item.numbers.filter((x) => x.ask !== record.id),
    });
  }
  let jiraProblem = null;
  if (item.issueKey) {
    jiraProblem = (await sync(env, item.id)) ?? (await settle(env, item.shipper));
  }
  await tidy(env, item.id, item.shipper);
  return { jiraProblem };
}

// The page sends a small JPEG. It is checked here, whatever the page says.
function jpeg(value, max) {
  const text = typeof value === 'string' ? value : '';
  if (text.length > Math.ceil(max / 3) * 4) throw new Plain('That photo is too big.');
  if (!text.startsWith('/9j/') || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    throw new Plain("That isn't a photo we can use.");
  }
  if ((text.length / 4) * 3 - (text.match(/=*$/)[0].length) > max) {
    throw new Plain('That photo is too big.');
  }
  return text;
}

async function photo(env, payload) {
  const item = await getItem(env, payload.itemId);
  if (payload.type !== 'image/jpeg') throw new Plain("That isn't a photo we can use.");
  const full = jpeg(payload.photo, PHOTO_MAX);
  const thumb = jpeg(payload.thumb, THUMB_MAX);
  if (env.jira) {
    const failed = "The photo didn't save. The count did.";
    if (!item.issueKey) throw new Plain(failed);
    try {
      await env.jira.attach(item.issueKey, full, `label-${env.now()}.jpg`);
    } catch (error) {
      if (NEEDS_AUTH.includes(error?.name)) throw error;
      throw new Plain(failed);
    }
  }
  await env.db.set(thumbKey(env.project, item.id), `data:image/jpeg;base64,${thumb}`);
  return {};
}

// Marks who has stopped since the last look. Run before anything that shows or uses the state.
async function check(env, only) {
  const all = await everything(env);
  const now = env.now();
  for (const shipper of all.shippers) {
    if (only && shipper.id !== only) continue;
    if (!shipper.told || shipper.told.stoppedAt) continue;
    const items = all.items.filter((i) => i.shipper === shipper.id);
    if (!hasStopped(shipper.told, eventsOf(all, items), now)) continue;
    const fresh = await getShipper(env, shipper.id);
    // Told again, or one came in, in the meantime: leave it.
    if (fresh.told?.at !== shipper.told.at || fresh.told.cameBack !== shipper.told.cameBack) continue;
    await patch(env, shipperKey(env.project, shipper.id), {
      told: { ...fresh.told, stoppedAt: now },
    });
  }
}

// At most a few Jira repairs per look: tickets never made, and ones in the wrong column.
async function catchUp(env) {
  // Someone who may only look neither makes tickets nor hears that one failed.
  if (!env.jira || !(await env.jira.allowed('CREATE_ISSUES').catch(() => false))) return null;
  const all = await everything(env);
  let problem = null;
  const missing = all.items.filter((i) => !i.issueKey && tallyOf(all, i.id).count &&
    env.now() - tallyOf(all, i.id).last > 2 * 60e3);
  for (const item of missing.slice(0, 3)) problem = (await sync(env, item.id)) ?? problem;
  const wrong = new Set(all.items.filter((i) => {
    const s = all.shippers.find((x) => x.id === i.shipper);
    return s && i.issueKey && Boolean(i.done) !== Boolean(s.told?.stoppedAt);
  }).map((i) => i.shipper));
  for (const id of [...wrong].slice(0, 3)) {
    problem = (await settle(env, id)) ?? problem;
    for (const item of all.items.filter((i) => i.shipper === id && i.issueKey)) {
      problem = (await sync(env, item.id)) ?? problem;
    }
  }
  return problem;
}

async function load(env) {
  await fold(env);
  await check(env);
  const jiraProblem = await catchUp(env);
  const all = await everything(env);
  const shippers = all.shippers
    .map((s) => summarise(all, s, env.now()))
    .filter((s) => s.count)
    .sort((a, b) => b.month - a.month || b.last - a.last || a.name.localeCompare(b.name));
  const mayEdit = env.jira ? await env.jira.allowed('EDIT_ISSUES').catch(() => false) : true;
  return {
    shippers, minutes: all.minutes, mayEdit, jiraProblem,
    ours: ours(all, env.now()), coming: coming(all, env.now()),
  };
}

async function shipper(env, payload) {
  await check(env, needId(payload.shipperId));
  const found = await getShipper(env, payload.shipperId);
  const sum = summarise(await everything(env), found, env.now());
  for (const cause of sum.causes) {
    cause.photo = (await env.db.get(thumbKey(env.project, cause.id))) ?? null;
  }
  return { shipper: sum };
}

async function told(env, payload) {
  await check(env, needId(payload.shipperId));
  const found = await getShipper(env, payload.shipperId);
  const all = await everything(env);
  const items = all.items.filter((i) => i.shipper === found.id);
  const events = eventsOf(all, items);
  const now = env.now();
  // Told in the last week is the same telling. Only notes that didn't post are tried again.
  if (found.told && dayNo(now) - dayNo(found.told.at) < 7) {
    const jiraProblem = found.told.missed?.length ? await notes(env, found, items) : null;
    return { ...(await shipper(env, payload)), jiraProblem };
  }
  if (!summarise(all, found, now).lately) throw new Plain('Nothing lately.');
  // Two people pressing it, or one pressing twice, is one telling.
  const claim = `told:${env.project}:${found.id}:${new Date(now).toISOString().slice(0, 10)}`;
  if (!(await env.db.add(claim, true))) return { ...(await shipper(env, payload)), jiraProblem: null };
  const span = windowDays(firstOf(all, items), now);
  const record = {
    at: now,
    before: before(events, now, span),
    causes: Object.fromEntries(items.map((i) =>
      [i.problem, before(events.filter((e) => e.item === i.id), now, span)])),
    cameBack: null,
    stoppedAt: null,
    missed: env.jira ? items.map((i) => i.id) : [],
  };
  await patch(env, shipperKey(env.project, found.id), { told: record });
  let jiraProblem = await settle(env, found.id);
  if (env.jira) jiraProblem = (await notes(env, { ...found, told: record }, items)) ?? jiraProblem;
  else for (const item of items) await sync(env, item.id);
  return { ...(await shipper(env, payload)), jiraProblem };
}

// "We told them" on every ticket that doesn't have it yet, once each.
async function notes(env, found, items) {
  const { told: record } = found;
  let jiraProblem = null;
  const over = new Set();
  const week = { value: 7, unit: 'DAYS' };
  for (const item of items.filter((i) => record.missed.includes(i.id))) {
    const problem = await sync(env, item.id);
    jiraProblem = problem ?? jiraProblem;
    const { issueKey } = await getItem(env, item.id);
    if (!issueKey) {
      // No ticket and no problem means this person may only look, so there's nothing to post on.
      if (!problem) over.add(item.id);
      continue;
    }
    const turn = `note:${env.project}:${item.id}:${record.at}`;
    if (!(await env.db.add(turn, { posted: false }, week))) {
      if ((await env.db.get(turn))?.posted) over.add(item.id);
      continue;
    }
    const said = await env.jira.comment(issueKey,
      `We told ${found.name} on ${shortDate(record.at)}. Before that: ${rate(record.causes[item.problem])} a week.`)
      .catch(() => false);
    if (said) {
      await env.db.set(turn, { posted: true }, week);
      over.add(item.id);
    } else {
      await env.db.del(turn);
      jiraProblem = `Saved, but the note on ${issueKey} didn't post.`;
    }
  }
  const key = shipperKey(env.project, found.id);
  const fresh = await env.db.get(key);
  if (fresh?.told?.at === record.at) {
    const missed = (fresh.told.missed ?? []).filter((id) => !over.has(id));
    await env.db.set(key, { ...fresh, told: { ...fresh.told, missed } });
  }
  return jiraProblem;
}

async function minutes(env, payload) {
  const value = Number(payload.minutes);
  if (!(value > 0 && value <= 60)) throw new Plain('Type minutes, like 1.5.');
  if (env.jira && !(await env.jira.allowed('EDIT_ISSUES'))) {
    throw new Plain('You need permission to edit tickets in this project to change that.');
  }
  await env.db.set(`settings:${env.project}`, { minutes: Math.round(value * 10) / 10 });
  return {};
}

// What the shipper said back. Kept with its date and put on their open tickets.
async function said(env, payload) {
  const found = await getShipper(env, payload.shipperId);
  const text = oneLine(payload.text);
  if (!text) throw new Plain('Type what they said.');
  if (text.length > SAID_MAX) throw new Plain(`Keep it under ${SAID_MAX} letters.`);
  if (!found.told) throw new Plain('Press I told them first.');
  const at = env.now();
  await patch(env, shipperKey(env.project, found.id), { said: { text, at } });
  let jiraProblem = null;
  if (env.jira) {
    const open = (await env.db.list(`item:${env.project}:`))
      .filter((i) => i.shipper === found.id && i.issueKey && !i.done);
    for (const item of open) {
      const posted = await env.jira.comment(item.issueKey,
        `${found.name} said on ${shortDate(at)}: ${text}`).catch(() => false);
      if (!posted) jiraProblem = `Saved, but the note on ${item.issueKey} didn't post.`;
    }
  }
  return { ...(await shipper(env, payload)), jiraProblem };
}

const handlers = { load, log, howMany, track, undo, photo, shipper, told, said, minutes };

module.exports = {
  PHOTO_MAX, THUMB_MAX, US, causeId, check, everything, handlers, ours, summarise,
};
