// One Jira work item per thing people ask for. Storage holds the asks; this writes them out.
'use strict';

const { route } = require('@forge/api');

const adf = require('./adf');
const { Plain } = require('./plain');

const LABEL = 'they-keep-asking';
const MILESTONES = [25, 10, 5, 3];
const STALE_MS = 2 * 60e3;
const KIND = { carry: "We don't carry it", out: "We're out", find: "Couldn't find it" };
const DID = { left: 'left', bought: 'bought something else', back: 'will come back' };
const HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

const day = (at) =>
  new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const labelOf = (id) => `tka-${id}`;

// "This week: 4. Last week: 7." Weeks with none are left out.
function byWeek(weeks) {
  const when = (ago) => ['This week', 'Last week'][ago] ?? `${ago} weeks ago`;
  return weeks.map((n, i) => [n, when(weeks.length - 1 - i)]).reverse()
    .filter(([n]) => n > 0).map(([n, name]) => `${name}: ${n}.`).join(' ');
}

// Each way of saying it once, with how often and when it was last said.
function phrases(asks) {
  const seen = new Map();
  for (const a of asks) {
    const key = a.quote.toLowerCase();
    seen.set(key, { quote: a.quote, n: (seen.get(key)?.n ?? 0) + 1, at: a.at });
  }
  return [...seen.values()].reverse().slice(0, 50)
    .map((p) => `"${p.quote}" (${p.n > 1 ? `${p.n} times, last ` : ''}${day(p.at)})`);
}

function description(item, sum, asks) {
  const content = [adf.para(`${KIND[item.kind]}. Asked ${sum.count} times.`)];
  if (sum.answer) content.push(adf.para(sum.answer));
  content.push(
    adf.para(byWeek(sum.weeks) || 'Nobody in the last 8 weeks.'),
    adf.heading('What customers did'),
    adf.bullets(Object.entries(DID).map(([k, words]) =>
      `${asks.filter((a) => a.did === k).length} ${words}`)),
  );
  if (sum.money) {
    content.push(adf.para(
      `About $${sum.money.total} walked out: ${sum.money.left} who left × $${sum.money.price}.`));
  }
  if (asks.length) {
    content.push(
      adf.heading('How people asked'),
      adf.bullets(phrases(asks)),
    );
  }
  return adf.doc(content);
}

const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

function tickets({ api, db, project, now = Date.now, wait = pause }) {
  const send = (path, method = 'GET', body) =>
    api.asUser().requestJira(path, {
      method, headers: HEADERS, ...(body ? { body: JSON.stringify(body) } : {}),
    });

  async function read(path) {
    const response = await send(path);
    if (!response.ok) {
      console.warn(`Jira read failed (${response.status}).`);
      throw new Plain("Saved, but Jira didn't answer. The ticket catches up next time.");
    }
    return response.json();
  }

  async function search(jql, fields) {
    const issues = [];
    let nextPageToken;
    for (let page = 0; page < 10; page += 1) {
      const found = await send(route`/rest/api/3/search/jql`, 'POST', {
        jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}),
      });
      if (!found.ok) throw new Error(`search ${found.status}`);
      const data = await found.json();
      issues.push(...(data.issues ?? []));
      nextPageToken = data.nextPageToken;
      if (!nextPageToken) return issues;
    }
    throw new Error('search too long');
  }

  async function mayDecide() {
    const response = await send(
      route`/rest/api/3/mypermissions?projectKey=${project}&permissions=TRANSITION_ISSUES`);
    // Asked before anything is saved, so it must not say "Saved".
    if (!response.ok) throw new Plain("Jira didn't answer, so nothing was saved. Try again in a moment.");
    const mine = await response.json();
    return mine?.permissions?.TRANSITION_ISSUES?.havePermission === true;
  }

  const comment = async (key, text) => {
    const response = await send(route`/rest/api/3/issue/${key}/comment`, 'POST', {
      body: adf.doc([adf.para(text)]),
    });
    if (!response.ok) console.warn(`Comment failed (${response.status}).`);
    return response.ok;
  };

  const fieldsFor = (item, sum, asks) => ({
    summary: `They keep asking: ${item.name} (${sum.count})`.slice(0, 250),
    description: description(item, sum, asks),
  });
  const labelsFor = (item) => [LABEL, item.kind, labelOf(item.id)];

  // Creates the ticket, or adopts the one another request or an unanswered try already made.
  // The hold remembers the key, so a lost write on the item can't lead to a second ticket.
  async function ticketFor(item, sum, asks) {
    const hold = `issue:${project}:${item.id}`;
    const made = async () => (await search(
      `project = "${project}" AND labels = "${labelOf(item.id)}"`, ['summary']))[0]?.key ?? null;
    const keep = async (key) => {
      await db.set(hold, { at: now(), key });
      return { key };
    };
    if (!(await db.add(hold, { at: now() }))) {
      // Somebody else is making it right now: give them a moment.
      for (let i = 0; i < 5; i += 1) {
        const held = await db.get(hold);
        if (held?.key) return { key: held.key, stale: true };
        if (!held || now() - held.at >= STALE_MS) break;
        await wait(700);
      }
      const key = await made();
      if (key) return { ...(await keep(key)), stale: true };
      const held = await db.get(hold);
      if (!held || held.key || now() - held.at < STALE_MS) return null;
      await db.del(hold);
      if (!(await db.add(hold, { at: now() }))) return null;
    }
    let type;
    try {
      const data = await read(route`/rest/api/3/issue/createmeta/${project}/issuetypes`);
      type = (data.issueTypes ?? data.values ?? [])
        .find((t) => !t.subtask && t.hierarchyLevel !== 1 && !/^epic$/i.test(t.name));
      if (!type) throw new Plain('Saved, but this project has no issue type for it.');
    } catch (error) {
      await db.del(hold);
      throw error;
    }
    const response = await send(route`/rest/api/3/issue`, 'POST', {
      fields: {
        project: { key: project },
        issuetype: { id: type.id },
        labels: labelsFor(item),
        ...fieldsFor(item, sum, asks),
      },
    });
    if (response.status >= 400 && response.status < 500) {
      await db.del(hold);
      console.warn(`Create refused (${response.status}).`);
      throw new Plain("Saved, but Jira wouldn't make the ticket. It may require extra fields.");
    }
    if (!response.ok) throw new Error(`create ${response.status}`);
    return keep((await response.json()).key);
  }

  async function milestone(item, sum, key) {
    const crossed = MILESTONES.filter((n) => sum.count >= n);
    if (!crossed.length) return;
    const claim = `mile:${project}:${item.id}:${crossed[0]}`;
    if (!(await db.add(claim, true))) return;
    // Lower marks passed at the same time are not announced afterwards.
    for (const n of crossed.slice(1)) await db.add(`mile:${project}:${item.id}:${n}`, true);
    if (!(await comment(key, `${sum.count} people have asked for this.`))) await db.del(claim);
  }

  async function move(key, category) {
    const data = await read(route`/rest/api/3/issue/${key}/transitions`);
    const to = (data.transitions ?? []).find((t) => t.to?.statusCategory?.key === category);
    if (!to) throw new Plain(`Answer saved. Move ${key} yourself: no step leads there.`);
    const response = await send(route`/rest/api/3/issue/${key}/transitions`, 'POST', {
      transition: { id: to.id },
    });
    if (!response.ok) throw new Plain(`Answer saved, but ${key} didn't move.`);
  }

  async function sync(item, sum, asks, event) {
    let key = item.issueKey;
    let write = Boolean(key);
    if (!key) {
      const got = await ticketFor(item, sum, asks);
      if (!got) return;
      key = got.key;
      write = Boolean(got.stale);
      const fresh = await db.get(`item:${project}:${item.id}`);
      if (fresh) await db.set(`item:${project}:${item.id}`, { ...fresh, issueKey: key });
    }
    if (write) {
      const response = await send(route`/rest/api/3/issue/${key}`, 'PUT', {
        fields: fieldsFor(item, sum, asks),
        // Added, never replaced, so labels people put on by hand stay.
        update: { labels: labelsFor(item).map((label) => ({ add: label })) },
      });
      if (response.status === 404) {
        // Deleted in Jira: forget it, and the next ask makes a new one.
        await db.del(`issue:${project}:${item.id}`);
        const fresh = await db.get(`item:${project}:${item.id}`);
        if (fresh) await db.set(`item:${project}:${item.id}`, { ...fresh, issueKey: null });
        return;
      }
      if (!response.ok) throw new Error(`update ${response.status}`);
    }
    await milestone(item, sum, key);
    if (event === 'decided') {
      await comment(key, sum.answer);
      // One that was closed in Jira is already where it belongs.
      if (sum.decision?.type !== 'closed') {
        await move(key, ['no', 'here'].includes(sum.decision?.type) ? 'done' : 'indeterminate');
      }
    }
  }

  // With no body this adds the person calling, and only them.
  async function watch(key) {
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/watchers`, {
      method: 'POST', headers: HEADERS,
    });
    if (!response.ok) console.warn(`Watch failed (${response.status}).`);
  }

  async function closed() {
    const found = await search(
      `project = "${project}" AND labels = "${LABEL}" AND statusCategory = Done ` +
      'ORDER BY updated DESC', ['summary']);
    return new Set(found.map((i) => i.key));
  }

  return { closed, mayDecide, sync, watch };
}

module.exports = { LABEL, description, tickets };
