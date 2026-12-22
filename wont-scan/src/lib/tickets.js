// One Jira work item per shipper and cause. Storage holds the boxes; this writes them out.
'use strict';

const { route } = require('@forge/api');

const adf = require('./adf');
const { Plain } = require('./plain');
const { OURS, PROBLEMS, boxes, shortDate } = require('./words');

const LABEL = 'wont-scan';
const STALE_MS = 2 * 60e3;
const CANT_MAKE = "Saved. Jira couldn't make a ticket here. Ask whoever runs Jira.";
const HEADERS = { Accept: 'application/json', 'Content-Type': 'application/json' };

const labelOf = (id) => `wsc-${id}`;

// "This week: 4. Last week: 7." Weeks with none are left out.
function byWeek(weeks) {
  const when = (ago) => ['This week', 'Last week'][ago] ?? `${ago} weeks ago`;
  return weeks.map((n, i) => [n, when(weeks.length - 1 - i)]).reverse()
    .filter(([n]) => n > 0).map(([n, name]) => `${name}: ${n}.`).join(' ');
}

// One of our own reasons: what happened and on which days. Never names a shipper.
function ourDescription(sum) {
  const content = [
    adf.para(OURS[sum.problem][2]),
    adf.para('This is on us, not on a shipper.'),
    adf.para(`${boxes(sum.count)} in all. About ${sum.minutes} minutes lost.`),
  ];
  if (sum.first) {
    content.push(adf.para(`First seen ${shortDate(sum.first)}. Last seen ${shortDate(sum.last)}.`));
  }
  content.push(
    adf.heading('By day, last 30 days'),
    adf.para(sum.days.map(([day, n]) => `${day}: ${n}.`).join(' ') || 'None in the last 30 days.'),
  );
  return adf.doc(content);
}

function description(sum) {
  if (sum.side === 'us') return ourDescription(sum);
  const content = [
    adf.para(`${boxes(sum.count)} fixed by hand. About ${sum.minutes} minutes lost.`),
    adf.para(sum.state),
  ];
  if (sum.first) {
    content.push(adf.para(`First seen ${shortDate(sum.first)}. Last seen ${shortDate(sum.last)}.`));
  }
  content.push(
    adf.para(byWeek(sum.weeks) || 'None in the last 8 weeks.'),
    adf.heading('Message for the shipper'),
    ...sum.message.split('\n').filter(Boolean).map((line) => adf.para(line)),
  );
  if (sum.told) {
    content.push(
      adf.heading('I told them'),
      adf.para(`Told ${sum.told.day}. Before: ${sum.told.before} a week. ` +
        (sum.told.after === null ? 'After: too soon to say.' : `After: ${sum.told.after} a week.`)),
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
    const found = await send(route`/rest/api/3/search/jql`, 'POST', { jql, fields, maxResults: 10 });
    if (!found.ok) throw new Error(`search ${found.status}`);
    return (await found.json()).issues ?? [];
  }

  async function allowed(permission) {
    const mine = await read(
      route`/rest/api/3/mypermissions?projectKey=${project}&permissions=${permission}`);
    return mine?.permissions?.[permission]?.havePermission === true;
  }

  const comment = async (key, text) => {
    const response = await send(route`/rest/api/3/issue/${key}/comment`, 'POST', {
      body: adf.doc([adf.para(text)]),
    });
    if (!response.ok) console.warn(`Comment failed (${response.status}).`);
    return response.ok;
  };

  const fieldsFor = (item, sum) => ({
    summary: sum.side === 'us' ? `${OURS[sum.problem][1]} (${sum.count})`
      : `${sum.shipper.slice(0, 200)}: ${PROBLEMS[sum.problem][1]} (${sum.count})`,
    description: description(sum),
  });
  const labelsFor = (item) => [LABEL, labelOf(item.id)];

  // Creates the ticket, or adopts the one another request or an unanswered try already made.
  // The hold remembers the key, so a lost write on the item can't lead to a second ticket.
  async function ticketFor(item, sum) {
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
      // Look before making: storage may have been lost while the ticket stayed.
      const there = await made();
      if (there) return { ...(await keep(there)), stale: true };
      const data = await read(route`/rest/api/3/issue/createmeta/${project}/issuetypes`);
      type = (data.issueTypes ?? data.values ?? [])
        .find((t) => !t.subtask && t.hierarchyLevel !== 1 && !/^epic$/i.test(t.name));
      if (!type) throw new Plain(CANT_MAKE);
    } catch (error) {
      await db.del(hold);
      throw error;
    }
    const response = await send(route`/rest/api/3/issue`, 'POST', {
      fields: {
        project: { key: project }, issuetype: { id: type.id }, labels: labelsFor(item), ...fieldsFor(item, sum),
      },
    });
    if (response.status >= 400 && response.status < 500) {
      await db.del(hold);
      console.warn(`Create refused (${response.status}).`);
      throw new Plain(CANT_MAKE);
    }
    if (!response.ok) throw new Error(`create ${response.status}`);
    return keep((await response.json()).key);
  }

  async function move(key, done) {
    const data = await read(route`/rest/api/3/issue/${key}/transitions`);
    const wanted = done ? ['done'] : ['new', 'indeterminate'];
    const to = wanted
      .map((c) => (data.transitions ?? []).find((t) => t.to?.statusCategory?.key === c))
      .find(Boolean);
    if (!to) throw new Plain(`Saved. Jira wouldn't move ${key}, so move it by hand.`);
    const response = await send(route`/rest/api/3/issue/${key}/transitions`, 'POST', {
      transition: { id: to.id },
    });
    if (!response.ok) throw new Plain(`Saved. Jira wouldn't move ${key}, so move it by hand.`);
  }

  async function sync(item, sum) {
    let key = item.issueKey;
    let write = Boolean(key);
    if (!key) {
      const got = await ticketFor(item, sum);
      if (!got) return;
      key = got.key;
      write = Boolean(got.stale);
      const fresh = await db.get(`item:${project}:${item.id}`);
      if (fresh) await db.set(`item:${project}:${item.id}`, { ...fresh, issueKey: key });
    }
    if (!write) return;
    const response = await send(route`/rest/api/3/issue/${key}`, 'PUT', {
      fields: fieldsFor(item, sum),
      // Added, never replaced, so labels people put on by hand stay.
      update: { labels: labelsFor(item).map((label) => ({ add: label })) },
    });
    if (response.status === 404) {
      // Deleted in Jira: forget it, and the next box makes a new one.
      await db.del(`issue:${project}:${item.id}`);
      const fresh = await db.get(`item:${project}:${item.id}`);
      if (fresh) {
        await db.set(`item:${project}:${item.id}`, { ...fresh, issueKey: null, done: false });
      }
      return;
    }
    // Not on this person's edit screen, or not theirs to edit: another try won't help.
    if ([400, 403].includes(response.status)) {
      throw new Plain(`Saved here. Jira won't let you edit ${key}, so its number is behind.`);
    }
    if (!response.ok) throw new Error(`update ${response.status}`);
  }

  async function attach(key, base64, name) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'image/jpeg' }), name);
    const response = await api.asUser().requestJira(route`/rest/api/3/issue/${key}/attachments`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-Atlassian-Token': 'no-check' },
      body: form,
    });
    if (!response.ok) throw new Error(`attach ${response.status}`);
  }

  return { allowed, attach, comment, move, sync };
}

module.exports = { LABEL, description, tickets };
