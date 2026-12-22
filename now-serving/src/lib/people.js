'use strict';

const { toIsoString } = require('./validate');

const safeTimeZone = (timeZone) => {
  if (typeof timeZone !== 'string' || !timeZone.trim()) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(new Date(0));
    return timeZone;
  } catch {
    return 'UTC';
  }
};

const getLocalParts = (date, timeZone) => {
  const tz = safeTimeZone(timeZone);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') map[part.type] = Number.parseInt(part.value, 10);
  }
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour,
    minute: map.minute,
    second: map.second,
  };
};

const dateKeyInZone = (date, timeZone) => {
  const p = getLocalParts(date, timeZone);
  const pad = (n) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
};

// Returns tomorrow at 08:00 local time in the given IANA timeZone as an ISO string.
const nextMorningIso = (now, timeZone) => {
  const tz = safeTimeZone(timeZone);
  const current = now instanceof Date ? now : new Date(now);
  const local = getLocalParts(current, tz);
  const tomorrowUtcMidnight = Date.UTC(local.year, local.month - 1, local.day + 1, 8, 0, 0, 0);
  // Adjust for timezone offset at tomorrow 08:00 (two passes handles DST boundaries).
  let guess = tomorrowUtcMidnight;
  for (let i = 0; i < 2; i += 1) {
    const parts = getLocalParts(new Date(guess), tz);
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
    const offset = asUtc - guess;
    guess = tomorrowUtcMidnight - offset;
  }
  return new Date(guess).toISOString();
};

const compareIsoAsc = (a, b) => {
  const ta = Date.parse(a || '') || 0;
  const tb = Date.parse(b || '') || 0;
  return ta - tb;
};

const MENTIONED = 'mentioned you';

const groupByPerson = (entries) => {
  const byId = new Map();
  for (const entry of entries) {
    if (!entry?.person?.id || !entry?.item) continue;
    const { person, item } = entry;
    const since = toIsoString(item.since, new Date(0).toISOString());
    const normalizedItem = {
      id: item.id,
      kind: item.kind,
      key: item.key,
      title: item.title,
      since,
      line: item.line,
      quote: item.quote ?? null,
      theirKey: item.theirKey ?? null,
      can: Array.isArray(item.can) ? [...item.can] : [],
    };
    const existing = byId.get(person.id);
    if (!existing) {
      byId.set(person.id, {
        id: person.id,
        name: person.name,
        first: person.first,
        avatar: person.avatar ?? null,
        waitingSince: since,
        items: [normalizedItem],
      });
    } else {
      existing.items.push(normalizedItem);
      if (compareIsoAsc(since, existing.waitingSince) < 0) {
        existing.waitingSince = since;
      }
      if (!existing.avatar && person.avatar) {
        existing.avatar = person.avatar;
      }
    }
  }
  const people = [...byId.values()];
  // A mention that only keeps me in the loop waits below anything somebody actually asked for.
  const fyi = (item) => (item.line === MENTIONED ? 1 : 0);
  for (const person of people) {
    person.items.sort((a, b) => fyi(a) - fyi(b) || compareIsoAsc(a.since, b.since));
    person.waitingSince = person.items[0].since;
  }
  people.sort((a, b) => fyi(a.items[0]) - fyi(b.items[0]) || compareIsoAsc(a.waitingSince, b.waitingSince));
  return people;
};

// Said as a length, never a clock time: Jira's times are in UTC and the reader isn't.
const howLong = (iso) => {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60000));
  const say = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return say(Math.max(1, minutes), 'minute');
  if (minutes < 1440) return say(Math.floor(minutes / 60), 'hour');
  if (minutes < 1440 * 60) return say(Math.floor(minutes / 1440), 'day');
  return say(Math.floor(minutes / 1440 / 30), 'month');
};

const summarizePeople = (people) => {
  if (!people.length) return '0 people are waiting on you.';
  const oldest = people[0];
  const noun = people.length === 1 ? 'person is' : 'people are';
  const firstItem = oldest.items[0];
  return `${people.length} ${noun} waiting on you. ${oldest.first} has waited longest (${howLong(oldest.waitingSince)}): ${firstItem.line}.`;
};

module.exports = {
  MENTIONED,
  howLong,
  compareIsoAsc,
  dateKeyInZone,
  groupByPerson,
  nextMorningIso,
  safeTimeZone,
  summarizePeople,
};
