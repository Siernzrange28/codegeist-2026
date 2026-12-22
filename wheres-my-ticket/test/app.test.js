'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { app, fakeJira, reply, resolve, store, useJira } = require('./helpers/forge');

const HOUR = 36e5;
const DAY = 24 * HOUR;

const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();

const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

const finishedSeed = (count, { prefix = 'ITS', hours = 4, typeId = '10', typeName = 'Laptop Help' } = {}) =>
  Array.from({ length: count }, (_, i) => {
    const created = isoAgo((i + 5) * DAY);
    const resolved = new Date(Date.parse(created) + (hours + i) * HOUR).toISOString();
    return {
      key: `${prefix}-${100 + i}`,
      requestTypeId: typeId,
      requestTypeName: typeName,
      status: { name: 'Done', statusCategory: { key: 'done' } },
      resolution: { name: 'Done' },
      created,
      resolutiondate: resolved,
    };
  });

const portalCtx = (key, extra = {}) => ({
  accountId: 'acc-cust-1',
  accountType: 'customer',
  extension: { request: { key } },
  ...extra,
});

describe('permissions and privacy', () => {
  it('user who may not see the request gets nothing', async () => {
    useJira(
      fakeJira({
        deniedKeys: ['ITS-1'],
        issues: [{ key: 'ITS-1', summary: 'Secret payroll issue' }],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-1'));
    assert.equal(res.ok, false);
    assert.equal(res.view, undefined);
    assert.doesNotMatch(JSON.stringify(res), /Secret payroll/);
  });

  it('unlicensed account not on the request gets nothing', async () => {
    useJira(
      fakeJira({
        issues: [
          {
            key: 'ITS-2',
            summary: 'Private issue',
            reporter: { accountId: 'acc-cust-1', displayName: 'Customer One' },
            participants: [{ accountId: 'acc-part-1', displayName: 'Participant One' }],
          },
        ],
      }),
    );
    const denied = await resolve(
      'track',
      {},
      portalCtx('ITS-2', { accountId: 'acc-stranger', accountType: 'unlicensed' }),
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.view, undefined);

    const allowed = await resolve(
      'track',
      {},
      portalCtx('ITS-2', { accountId: 'acc-part-1', accountType: 'unlicensed' }),
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.view.ask, null);
  });

  it('unlicensed account with missing accountId cannot bypass check when reporter has no accountId', async () => {
    useJira(
      fakeJira({
        issues: [
          {
            key: 'ITS-3',
            summary: 'Orphan reporter issue',
            reporter: { displayName: 'Unknown' },
            participants: [],
          },
        ],
      }),
    );
    const res = await resolve(
      'track',
      {},
      portalCtx('ITS-3', { accountId: undefined, accountType: 'unlicensed' }),
    );
    assert.equal(res.ok, false);
    assert.equal(res.view, undefined);
  });

  it('no-names mode never leaks a name or avatar anywhere in track response', async () => {
    useJira(
      fakeJira({
        issues: [
          ...finishedSeed(6),
          {
            key: 'ITS-10',
            created: isoAgo(5 * DAY),
            assignee: {
              accountId: 'acc-agent-1',
              displayName: 'AgentSecret Surname',
              avatarUrls: { '48x48': 'https://example.test/secret-agent-face.png' },
            },
            reporter: {
              accountId: 'acc-cust-1',
              displayName: 'ReporterSecret Name',
              avatarUrls: { '48x48': 'https://example.test/secret-reporter-face.png' },
            },
            extraFields: {
              customfield_10010: { value: 'High' },
            },
            names: { customfield_10010: 'Urgency' },
          },
          {
            key: 'ITS-11',
            created: isoAgo(5 * DAY),
            approvals: [
              {
                finalDecision: 'pending',
                createdDate: { iso8601: isoAgo(10 * HOUR) },
                approvers: [
                  {
                    approverDecision: 'pending',
                    approver: {
                      accountId: 'acc-app-1',
                      displayName: 'ApproverSecret Person',
                      avatarUrls: { '48x48': 'https://example.test/secret-approver-face.png' },
                    },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    store.set('desk:1', { show: 'team', fields: [{ id: 'customfield_10010', name: 'Urgency' }] });

    const r1 = await resolve('track', {}, portalCtx('ITS-10'));
    assert.equal(r1.ok, true);
    assert.equal(r1.view.who, null);
    assert.equal(r1.view.ask.to, null);
    const dump1 = JSON.stringify(r1.view);
    assert.doesNotMatch(dump1, /AgentSecret|Surname|ReporterSecret|secret-agent-face|secret-reporter-face/);

    const r2 = await resolve('track', {}, portalCtx('ITS-11'));
    assert.equal(r2.ok, true);
    assert.equal(r2.view.who, null);
    assert.equal(r2.view.ask.to, null);
    const dump2 = JSON.stringify(r2.view);
    assert.doesNotMatch(dump2, /ApproverSecret|secret-approver-face/);
  });

  it('no-names mode does not leak assignee account mention when sending a reminder', async () => {
    const jira = fakeJira({
      issues: [
        ...finishedSeed(6),
        {
          key: 'ITS-12',
          created: isoAgo(5 * DAY),
          assignee: { accountId: 'acc-agent-secret', displayName: 'AgentSecret Surname' },
        },
      ],
    });
    useJira(jira);
    store.set('desk:1', { show: 'team', fields: [] });

    const res = await resolve('remind', {}, portalCtx('ITS-12'));
    assert.equal(res.ok, true);
    const posted = jira.postedComments.get('ITS-12');
    assert.equal(posted.length, 1);
    assert.doesNotMatch(posted[0].body, /acc-agent-secret|AgentSecret/);
  });

  it('first-name mode names whoever holds it without their full name; a yes still tags them', async () => {
    const jira = fakeJira({
      issues: [...finishedSeed(6), {
        key: 'ITS-13', created: isoAgo(5 * DAY), assignee: { accountId: 'acc-agent-9', displayName: 'Robin Surname' },
      }],
    });
    useJira(jira);
    store.set('desk:1', { show: 'first', fields: [] });
    assert.equal((await resolve('remind', {}, portalCtx('ITS-13'))).ok, true);
    const [{ body }] = jira.postedComments.get('ITS-13');
    assert.match(body, /^Robin: /);
    assert.doesNotMatch(body, /acc-agent-9|Surname/);
  });

  it('internal comments (jsdPublic false) never reach the customer', async () => {
    useJira(
      fakeJira({
        issues: [
          {
            key: 'ITS-20',
            created: isoAgo(1 * DAY),
            assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
            comments: [
              {
                id: '1',
                jsdPublic: false,
                created: isoAgo(1 * HOUR),
                author: { accountId: 'acc-agent-1', displayName: 'Agent One', accountType: 'atlassian' },
                body: adf('INTERNAL_SECRET: should we reject this user?'),
              },
            ],
          },
        ],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-20'));
    assert.equal(res.ok, true);
    assert.equal(res.view.quote, null);
    assert.equal(res.view.kind, 'working');
    assert.doesNotMatch(JSON.stringify(res.view), /INTERNAL_SECRET/);
  });

  it('comments with missing jsdPublic (e.g. role-restricted) do not reach the customer', async () => {
    useJira(
      fakeJira({
        issues: [
          {
            key: 'ITS-21',
            created: isoAgo(1 * DAY),
            assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
            comments: [
              {
                id: '1',
                visibility: { type: 'role', value: 'Administrators' },
                created: isoAgo(1 * HOUR),
                author: { accountId: 'acc-agent-1', displayName: 'Agent One', accountType: 'atlassian' },
                body: adf('ROLE_RESTRICTED_NOTE: is this user on probation?'),
              },
            ],
          },
        ],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-21'));
    assert.equal(res.ok, true);
    assert.equal(res.view.quote, null);
    assert.doesNotMatch(JSON.stringify(res.view), /ROLE_RESTRICTED_NOTE/);
  });
});

describe('reminders', () => {
  it('two reminders at the same second send only one comment', async () => {
    let searchCount = 0;
    const jira = fakeJira({
      issues: [
        ...finishedSeed(6),
        {
          key: 'ITS-30',
          created: isoAgo(5 * DAY),
          assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
        },
      ],
      onRequest: async (call) => {
        if (call.path === '/rest/api/3/search/jql') {
          searchCount += 1;
          if (searchCount === 2) {
            await new Promise((r) => setTimeout(r, 15));
          }
        }
        return null;
      },
    });
    useJira(jira);

    const [a, b] = await Promise.all([
      resolve('remind', {}, portalCtx('ITS-30')),
      resolve('remind', {}, portalCtx('ITS-30')),
    ]);
    const okCount = [a, b].filter((r) => r.ok).length;
    assert.equal(okCount, 1);
    assert.equal((jira.postedComments.get('ITS-30') ?? []).length, 1);
  });

  it('reminder comment failure (HTTP 500) clears lock and can be retried', async () => {
    const jira = fakeJira({
      commentStatus: 500,
      issues: [
        ...finishedSeed(6),
        {
          key: 'ITS-31',
          created: isoAgo(5 * DAY),
          assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
        },
      ],
    });
    useJira(jira);

    const first = await resolve('remind', {}, portalCtx('ITS-31'));
    assert.equal(first.ok, false);
    assert.equal((jira.postedComments.get('ITS-31') ?? []).length, 0);

    jira.commentStatus = 201;
    const retry = await resolve('remind', {}, portalCtx('ITS-31'));
    assert.equal(retry.ok, true);
    assert.equal((jira.postedComments.get('ITS-31') ?? []).length, 1);
  });

  it('reminder comment network throw clears lock and can be retried', async () => {
    let failOnce = true;
    const jira = fakeJira({
      issues: [
        ...finishedSeed(6),
        {
          key: 'ITS-32',
          created: isoAgo(5 * DAY),
          assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
        },
      ],
      onRequest: async (call) => {
        if (call.method === 'POST' && call.path.endsWith('/comment') && failOnce) {
          failOnce = false;
          throw new Error('ECONNRESET');
        }
        return null;
      },
    });
    useJira(jira);

    const first = await resolve('remind', {}, portalCtx('ITS-32'));
    assert.equal(first.ok, false);

    const retry = await resolve('remind', {}, portalCtx('ITS-32'));
    assert.equal(retry.ok, true);
    assert.equal((jira.postedComments.get('ITS-32') ?? []).length, 1);
  });

  for (const [name, breaks] of [['a dropped connection', () => { throw new Error('ECONNRESET'); }],
    ['a 504', () => ({ ok: false, status: 504, json: async () => ({}), text: async () => '' })]]) {
    it(`${name} after Jira took the reminder is not a second reminder`, async () => {
      let jira;
      let sent = 0;
      jira = fakeJira({
        issues: [...finishedSeed(6), { key: 'ITS-36', created: isoAgo(5 * DAY), assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' } }],
        onRequest: async (call) => {
          if (call.method === 'POST' && call.path.endsWith('/comment')) { sent += 1; return breaks(); }
          if (sent && /ITS-36\/comment\?orderBy/.test(call.path)) {
            const body = { comments: [{ id: '1', author: { accountId: portalCtx('ITS-36').accountId }, created: new Date().toISOString(), jsdPublic: true, body: '' }] };
            return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
          }
          return null;
        },
      });
      useJira(jira);
      assert.equal((await resolve('remind', {}, portalCtx('ITS-36'))).ok, true);
      assert.equal((await resolve('remind', {}, portalCtx('ITS-36'))).ok, false);
      assert.equal(sent, 1);
    });
  }

  it("keeps today's mark when Jira cannot say whether the reminder arrived", async () => {
    let sent = 0;
    const jira = fakeJira({
      issues: [...finishedSeed(6), { key: 'ITS-37', created: isoAgo(5 * DAY), assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' } }],
      onRequest: async (call) => {
        if (call.method === 'POST' && call.path.endsWith('/comment')) { sent += 1; throw new Error('ECONNRESET'); }
        if (sent === 1 && /\/comment\?orderBy/.test(call.path)) return { ok: false, status: 503, json: async () => ({}), text: async () => '' };
        return null;
      },
    });
    useJira(jira);
    assert.match((await resolve('remind', {}, portalCtx('ITS-37'))).message, /didn't say whether/);
    sent = 9;
    assert.match((await resolve('remind', {}, portalCtx('ITS-37'))).message, /already asked today/);
  });

  it('clears an expired (>24h) reminder claim and allows a new reminder', async () => {
    const jira = fakeJira({
      issues: [
        ...finishedSeed(6),
        {
          key: 'ITS-35',
          created: isoAgo(5 * DAY),
          assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
        },
      ],
    });
    useJira(jira);
    store.set('ask:ITS-35', { at: Date.now() - 25 * HOUR, by: 'acc-cust-1' });

    const res = await resolve('remind', {}, portalCtx('ITS-35'));
    assert.equal(res.ok, true);
    assert.equal((jira.postedComments.get('ITS-35') ?? []).length, 1);
  });

  it('reminder too early is refused on the server', async () => {
    const jira = fakeJira({
      issues: [
        ...finishedSeed(6, { hours: 10 }),
        {
          key: 'ITS-33',
          created: isoAgo(1 * HOUR),
          assignee: { accountId: 'acc-agent-1', displayName: 'Agent One' },
        },
        {
          key: 'ITS-34',
          created: isoAgo(5 * DAY),
          approvals: [
            {
              finalDecision: 'pending',
              createdDate: { iso8601: isoAgo(1 * HOUR) },
              approvers: [
                {
                  approverDecision: 'pending',
                  approver: { accountId: 'acc-app-1', displayName: 'Approver One' },
                },
              ],
            },
          ],
        },
      ],
    });
    useJira(jira);

    const r1 = await resolve('remind', {}, portalCtx('ITS-33'));
    assert.equal(r1.ok, false);
    assert.match(r1.message, /too soon/i);
    assert.equal((jira.postedComments.get('ITS-33') ?? []).length, 0);

    const r2 = await resolve('remind', {}, portalCtx('ITS-34'));
    assert.equal(r2.ok, false);
    assert.match(r2.message, /too soon/i);
    assert.equal((jira.postedComments.get('ITS-34') ?? []).length, 0);
  });
});

describe('admin settings and input validation', () => {
  it('only a project admin can save settings', async () => {
    const jira = fakeJira({ admin: false });
    useJira(jira);

    const denied = await resolve('deskSave', { settings: { show: 'team', fields: [] } });
    assert.equal(denied.ok, false);
    assert.match(denied.message, /admin/i);
    assert.equal(store.has('desk:1'), false);

    jira.admin = 'jira'; // runs the site, was never added to this project
    assert.equal((await resolve('deskSave', { settings: { show: 'team', fields: [] } })).ok, true);

    jira.admin = true;
    const saved = await resolve('deskSave', {
      settings: { show: 'team', fields: [{ id: 'priority', name: 'Priority' }] },
    });
    assert.equal(saved.ok, true);
    assert.deepEqual(store.get('desk:1'), {
      show: 'team',
      fields: [{ id: 'priority', name: 'Priority' }],
    });
  });

  it('refuses bad request keys on track, remind, deskFields, deskPreview, and whereIsRequest', async () => {
    useJira(fakeJira());
    for (const bad of ['', 'not-a-key', 'its-1', 'ITS-1 OR 1=1', '../secret']) {
      assert.equal((await resolve('track', {}, portalCtx(bad))).ok, false);
      assert.equal((await resolve('remind', {}, portalCtx(bad))).ok, false);
      assert.equal((await resolve('deskFields', { key: bad })).ok, false);
      assert.equal((await resolve('deskPreview', { key: bad, settings: {} })).ok, false);
      const rovo = await app.whereIsRequest({ requestKey: bad });
      assert.ok(rovo.error);
    }
    // Cross-project key refused on deskFields / deskPreview
    assert.equal((await resolve('deskFields', { key: 'OTHER-1' })).ok, false);
    assert.equal((await resolve('deskPreview', { key: 'OTHER-1', settings: {} })).ok, false);
  });

  it('refuses or strips bad field ids (including null/undefined) and caps at 4', async () => {
    useJira(fakeJira({ admin: true }));
    const res = await resolve('deskSave', {
      settings: {
        show: 'bogus',
        fields: [
          { id: '../evil', name: 'Evil' },
          { id: '123bad', name: 'Num' },
          { id: 'a;DROP', name: 'Sql' },
          { id: null, name: 'NullId' },
          { name: 'MissingId' },
          { id: 'customfield_1', name: 'One' },
          { id: 'customfield_2', name: 'Two' },
          { id: 'customfield_3', name: 'Three' },
          { id: 'customfield_4', name: 'Four' },
          { id: 'customfield_5', name: 'Five' },
        ],
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.settings.show, 'first');
    assert.deepEqual(
      res.settings.fields.map((f) => f.id),
      ['customfield_1', 'customfield_2', 'customfield_3', 'customfield_4'],
    );
  });
});

describe('past history, cancelled requests, and JQL/HTML safety', () => {
  it('handles fewer than 5 past requests without returning took or standing line', async () => {
    useJira(
      fakeJira({
        issues: [
          ...finishedSeed(4),
          { key: 'ITS-40', created: isoAgo(10 * HOUR) },
        ],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-40'));
    assert.equal(res.ok, true);
    assert.deepEqual(res.view.past, { n: 4 });
    assert.equal(res.view.standing.line, null);
  });

  it('excludes cancelled, declined, rejected, duplicate, and wont-do requests (including ES/PT/FR/DE) from past times', async () => {
    const cancelled = [
      'Cancelled',
      'Declined',
      'Rejected',
      'Withdrawn',
      'Duplicate',
      "Won't Do",
      'Rechazado',
      'Duplicado',
      'Recusado',
      'Annulé',
      'Abgelehnt',
    ].map((name, i) => ({
      key: `ITS-20${i}`,
      status: { name, statusCategory: { key: 'done' } },
      resolution: { name },
      created: isoAgo(10 * DAY),
      resolutiondate: isoAgo(9 * DAY),
    }));
    useJira(
      fakeJira({
        issues: [
          ...finishedSeed(3),
          ...cancelled,
          { key: 'ITS-41', created: isoAgo(10 * HOUR) },
        ],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-41'));
    assert.equal(res.ok, true);
    assert.deepEqual(res.view.past, { n: 3 });
  });

  it('looks again after a minute when there was too little history, and keeps a full history for hours', async () => {
    const open = { key: 'ITS-42', created: isoAgo(10 * HOUR) };
    const seen = async (count) => {
      useJira(fakeJira({ issues: [...finishedSeed(count), open] }), { keepStorage: true });
      return (await resolve('track', {}, portalCtx('ITS-42'))).view.past.n;
    };
    const age = (ms) => {
      const key = [...store.keys()].find((k) => k.startsWith('usual:'));
      store.set(key, { ...store.get(key), at: Date.now() - ms });
    };
    store.clear();
    assert.equal(await seen(2), 2);
    assert.equal(await seen(6), 2);
    age(61e3);
    assert.equal(await seen(6), 6);
    age(5 * HOUR);
    assert.equal(await seen(8), 6);
    age(7 * HOUR);
    assert.equal(await seen(8), 8);
  });

  it('escapes quotes, backslashes, script tags, and JQL characters in request type and ticket text', async () => {
    const weirdType = 'Laptop "Pro" \\ <script>alert(1)</script> OR project = SECRET';
    const calls = useJira(
      fakeJira({
        requestTypes: [{ id: '99', name: weirdType }],
        issues: [
          ...finishedSeed(5, { typeId: '99', typeName: weirdType }),
          {
            key: 'ITS-50',
            requestTypeId: '99',
            requestTypeName: weirdType,
            summary: '<script>alert("xss")</script> " OR 1=1',
            created: isoAgo(10 * HOUR),
            comments: [
              {
                id: '1',
                jsdPublic: true,
                created: isoAgo(1 * HOUR),
                author: { accountId: 'acc-agent-1', displayName: 'Agent One', accountType: 'atlassian' },
                body: adf('Did <img src=x onerror=alert(1)> fix "it"?'),
              },
            ],
          },
        ],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-50'));
    assert.equal(res.ok, true);
    assert.equal(res.view.past.n, 5);
    assert.equal(res.view.title, '<script>alert("xss")</script> " OR 1=1');
    const searchCall = calls.find((c) => c.path === '/rest/api/3/search/jql');
    assert.ok(searchCall);
    assert.match(searchCall.body.jql, /"Request Type" = "Laptop \\"Pro\\" \\\\ <script>alert\(1\)<\/script> OR project = SECRET"/);
  });

  it('deskLoad orders open requests by slowness, forgotten ones included, without per-ticket fetches', async () => {
    const calls = useJira(
      fakeJira({
        issues: [
          ...finishedSeed(6, { hours: 4 }),
          { key: 'ITS-60', created: isoAgo(1 * HOUR) },
          { key: 'ITS-61', created: isoAgo(30 * HOUR) },
          {
            key: 'ITS-62',
            created: isoAgo(15 * HOUR),
            status: { name: 'Waiting for approval', statusCategory: { key: 'indeterminate' } },
          },
          { key: 'ITS-63', created: isoAgo(45 * DAY) },
        ],
      }),
    );
    const res = await resolve('deskLoad');
    assert.equal(res.ok, true);
    assert.deepEqual(
      res.rows.map((r) => r.key),
      ['ITS-63', 'ITS-61', 'ITS-62', 'ITS-60'],
    );
    assert.equal(res.older, 0, 'the forgotten one is in the list, not just counted');
    assert.equal(
      calls.some((c) => /^\/rest\/servicedeskapi\/request\/ITS-6[01]$/.test(c.path)),
      false,
    );
    assert.equal(
      calls.filter((c) => c.path.endsWith('/approval')).length,
      1,
    );
  });

  it('deskPreview ignores payload.settings from non-admins and expect rejects zero/empty ids', async () => {
    useJira(
      fakeJira({
        admin: false,
        issues: [
          {
            key: 'ITS-70',
            created: isoAgo(5 * HOUR),
            extraFields: { customfield_secret: 'TOP_SECRET' },
            names: { customfield_secret: 'Secret' },
          },
        ],
      }),
    );
    const prev = await resolve('deskPreview', {
      key: 'ITS-70',
      settings: { show: 'full', fields: [{ id: 'customfield_secret', name: 'Secret' }] },
    });
    assert.equal(prev.ok, true);
    assert.deepEqual(prev.view.extras, []);

    const exp = await resolve(
      'expect',
      {},
      { extension: { portal: { id: '' }, request: { typeId: '' } } },
    );
    assert.equal(exp.ok, true);
    assert.deepEqual(exp.past, { n: 0 });
  });

  it('reads newest 50 comments to find public comment behind >10 internal comments', async () => {
    const internal = Array.from({ length: 12 }, (_, i) => ({
      id: String(i + 2),
      jsdPublic: false,
      created: isoAgo((i + 1) * 60_000),
      author: { accountId: 'acc-agent-1', displayName: 'Agent One', accountType: 'atlassian' },
      body: adf(`Internal note ${i}`),
    }));
    useJira(
      fakeJira({
        issues: [
          {
            key: 'ITS-71',
            created: isoAgo(1 * DAY),
            comments: [
              ...internal,
              {
                id: '1',
                jsdPublic: true,
                created: isoAgo(2 * HOUR),
                author: { accountId: 'acc-agent-1', displayName: 'Agent One', accountType: 'atlassian' },
                body: adf('Which laptop model do you have?'),
              },
            ],
          },
        ],
      }),
    );
    const res = await resolve('track', {}, portalCtx('ITS-71'));
    assert.equal(res.ok, true);
    assert.equal(res.view.quote, 'Which laptop model do you have?');
  });

  it('closed/cancelled ticket has no speed line, no reminder, and Rovo never marks finished tickets slow', async () => {
    useJira(
      fakeJira({
        issues: [
          ...finishedSeed(6, { hours: 2 }),
          {
            key: 'ITS-72',
            created: isoAgo(10 * DAY),
            status: { name: 'Rechazado', statusCategory: { key: 'done' } },
            resolution: { name: 'Rechazado' },
            resolutiondate: isoAgo(1 * DAY),
          },
          {
            key: 'ITS-73',
            created: isoAgo(10 * DAY),
            status: { name: 'Done', statusCategory: { key: 'done' } },
            resolution: { name: 'Done' },
            resolutiondate: isoAgo(1 * DAY),
          },
          {
            key: 'ITS-74',
            created: isoAgo(5 * DAY),
            statusSince: isoAgo(4 * DAY),
            status: { name: 'Done', statusCategory: { key: 'done' } },
            resolutiondate: null,
          },
        ],
      }),
    );
    const closed = await resolve('track', {}, portalCtx('ITS-72'));
    assert.equal(closed.ok, true);
    assert.equal(closed.view.kind, 'closed');
    assert.equal(closed.view.headline, 'Closed as "Rechazado".');
    assert.equal(closed.view.standing.line, null);
    assert.equal(closed.view.ask, null);

    const rovoDone = await app.whereIsRequest({ requestKey: 'ITS-73' });
    assert.equal(rovoDone.later_than_usual, false);
    assert.doesNotMatch(rovoDone.usual, /slow/i);

    const noResDate = await resolve('track', {}, portalCtx('ITS-74'));
    assert.equal(noResDate.ok, true);
    assert.ok(noResDate.view.elapsed <= 2 * DAY);
  });

  it('deskId and isAdmin let NeedsAuthenticationError propagate', async () => {
    const { NeedsAuthenticationError } = require('@forge/api');
    const authErr = new NeedsAuthenticationError('auth required');
    useJira(
      fakeJira({
        onRequest: async (call) => {
          if (call.path.startsWith('/rest/servicedeskapi/servicedesk/')) throw authErr;
          return null;
        },
      }),
    );
    await assert.rejects(() => resolve('deskLoad'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  });
});
