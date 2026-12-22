'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  app,
  createFakeJira,
  jira,
  mentionAdf,
  reply,
  resolve,
  store,
  textAdf,
  useJira,
} = require('./helpers/forge');
const { nextMorningIso } = require('../src/lib/people');
const { extractText, buildReplyAdf } = require('../src/lib/adf');

const ME = {
  accountId: 'acc-me',
  displayName: 'Sam Owner',
  accountType: 'atlassian',
  timeZone: 'America/Chicago',
  avatarUrls: { '48x48': 'https://example.invalid/me.png' },
};

const PERSON_A = {
  accountId: 'acc-p1',
  displayName: 'Pat One',
  accountType: 'atlassian',
  avatarUrls: { '48x48': 'https://example.invalid/p1.png' },
};

const PERSON_B = {
  accountId: 'acc-p2',
  displayName: 'Jordan Two',
  accountType: 'atlassian',
  avatarUrls: { '48x48': 'https://example.invalid/p2.png' },
};

const BOT = {
  accountId: 'acc-bot',
  displayName: 'Automation Bot',
  accountType: 'app',
};

test('one person with 3 items appears once and waits since the oldest', async () => {
  const fake = createFakeJira({
    me: ME,
    requests: [
      {
        issueKey: 'REQ-1',
        reporter: PERSON_A,
        requestType: { name: 'New hardware' },
        requestFieldValues: [{ fieldId: 'summary', value: 'Laptop request' }],
        createdDate: { iso8601: '2026-12-17T10:00:00.000Z' },
      },
    ],
    approvalsByKey: {
      'REQ-1': [
        {
          id: '101',
          finalDecision: 'pending',
          createdDate: { iso8601: '2026-12-17T10:00:00.000Z' },
          approvers: [{ approver: ME, approverDecision: 'pending' }],
        },
      ],
    },
    issues: [
      {
        key: 'WORK-1',
        fields: {
          summary: 'Finish setup',
          assignee: ME,
          reporter: PERSON_B,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          updated: '2026-12-19T12:00:00.000Z',
          issuelinks: [
            {
              type: { name: 'Blocks', outward: 'blocks' },
              outwardIssue: {
                key: 'WORK-2',
                fields: {
                  summary: 'Follow-up task',
                  assignee: PERSON_A,
                  reporter: PERSON_A,
                  status: { name: 'To Do', statusCategory: { key: 'new' } },
                  created: '2026-12-19T12:00:00.000Z',
                },
              },
            },
          ],
        },
      },
      {
        key: 'Q-1',
        fields: {
          summary: 'Budget question',
          assignee: PERSON_B,
          reporter: PERSON_B,
          status: { name: 'Open', statusCategory: { key: 'new' } },
          updated: '2026-12-20T09:00:00.000Z',
        },
      },
    ],
    commentsByKey: {
      'Q-1': [
        {
          id: 'c1',
          author: PERSON_A,
          body: mentionAdf(ME, 'Can we lock this scope?'),
          created: '2026-12-20T09:00:00.000Z',
          jsdPublic: true,
        },
      ],
    },
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.partial, false);
  assert.equal(res.people.length, 1);
  assert.equal(res.people[0].id, PERSON_A.accountId);
  assert.equal(res.people[0].items.length, 3);
  assert.equal(res.people[0].waitingSince, '2026-12-17T10:00:00.000Z');
  assert.deepEqual(
    res.people[0].items.map((i) => i.kind),
    ['approve', 'unblock', 'answer'],
  );
});

test('a question I already answered or reacted to is gone', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'ANS-1',
        fields: {
          summary: 'Answered thread',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
      {
        key: 'ANS-2',
        fields: {
          summary: 'Reacted thread',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    commentsByKey: {
      'ANS-1': [
        {
          id: 'c1',
          author: PERSON_A,
          body: mentionAdf(ME, 'Need your sign-off'),
          created: '2026-12-18T10:00:00.000Z',
        },
        {
          id: 'c2',
          author: ME,
          body: textAdf('Looks good to me.'),
          created: '2026-12-18T11:00:00.000Z',
        },
      ],
      'ANS-2': [
        {
          id: 'c3',
          author: PERSON_A,
          body: mentionAdf(ME, 'Ack this when you see it'),
          created: '2026-12-18T12:00:00.000Z',
          reactedByMe: true,
        },
      ],
    },
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.people.length, 0);
});

test('self mention and bot mention are both skipped', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'SKIP-1',
        fields: {
          summary: 'Mentions to ignore',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    commentsByKey: {
      'SKIP-1': [
        {
          id: 'c1',
          author: ME,
          body: mentionAdf(ME, 'Reminder to myself'),
          created: '2026-12-19T10:00:00.000Z',
        },
        {
          id: 'c2',
          author: BOT,
          body: mentionAdf(ME, 'Automated ping'),
          created: '2026-12-19T11:00:00.000Z',
        },
      ],
    },
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.people.length, 0);
});

test('approval already decided by someone else returns plain message and does not increment cleared', async () => {
  const fake = createFakeJira({
    me: ME,
    requests: [
      {
        issueKey: 'REQ-9',
        reporter: PERSON_A,
        requestType: { name: 'Access' },
        createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
      },
    ],
    approvalsByKey: {
      'REQ-9': [
        {
          id: '55',
          finalDecision: 'approved',
          createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
          approvers: [{ approver: ME, approverDecision: 'pending' }],
        },
      ],
    },
  });
  const calls = useJira(fake);

  const res = await resolve('act', {
    itemId: 'approve:REQ-9:55',
    key: 'REQ-9',
    kind: 'approve',
    action: 'approve',
  });
  assert.equal(res.ok, false);
  assert.equal(res.message, 'Someone else already approved this.');
  assert.equal(res.undo, null);
  assert.equal(
    calls.some((c) => c.method === 'POST' && c.path.includes('/approval/')),
    false,
  );

  const loaded = await resolve('load');
  assert.equal(loaded.cleared.today, 0);
});

test('one source returns 500 -> partial is true and other sources still return', async () => {
  const fake = createFakeJira({
    me: ME,
    sourceStatus: { approve: 500 },
    issues: [
      {
        key: 'BLK-1',
        fields: {
          summary: 'My task',
          assignee: ME,
          reporter: PERSON_B,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          updated: '2026-12-19T10:00:00.000Z',
          issuelinks: [
            {
              type: { name: 'Blocks', outward: 'blocks' },
              outwardIssue: {
                key: 'BLK-2',
                fields: {
                  summary: 'Blocked task',
                  assignee: PERSON_A,
                  status: { name: 'To Do', statusCategory: { key: 'new' } },
                  created: '2026-12-18T12:00:00.000Z',
                },
              },
            },
          ],
        },
      },
    ],
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.partial, true);
  assert.equal(res.people.length, 1);
  assert.equal(res.people[0].items[0].kind, 'unblock');
});

test('blocked ticket already done or assigned to me is skipped', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'MY-1',
        fields: {
          summary: 'Open blocker',
          assignee: ME,
          reporter: PERSON_B,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          issuelinks: [
            {
              type: { name: 'Blocks', outward: 'blocks' },
              outwardIssue: {
                key: 'DONE-1',
                fields: {
                  assignee: PERSON_A,
                  status: { name: 'Done', statusCategory: { key: 'done' } },
                  created: '2026-12-18T12:00:00.000Z',
                },
              },
            },
            {
              type: { name: 'Blocks', outward: 'blocks' },
              outwardIssue: {
                key: 'SELF-1',
                fields: {
                  assignee: ME,
                  status: { name: 'To Do', statusCategory: { key: 'new' } },
                  created: '2026-12-18T12:00:00.000Z',
                },
              },
            },
          ],
        },
      },
    ],
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.people.length, 0);
});

test('later hides until tomorrow 08:00 in user timezone and comes back the next day', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'LAT-1',
        fields: {
          summary: 'Question for tomorrow',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    commentsByKey: {
      'LAT-1': [
        {
          id: 'c1',
          author: PERSON_A,
          body: mentionAdf(ME, 'Can you check this?'),
          created: '2026-12-21T15:00:00.000Z',
        },
      ],
    },
  });
  useJira(fake);

  const now = new Date('2026-12-21T20:00:00.000Z'); // 14:00 America/Chicago
  const acted = await jira.act({
    itemId: 'answer:LAT-1:c1',
    key: 'LAT-1',
    kind: 'answer',
    action: 'later',
    now,
  });
  assert.equal(acted.ok, true);
  assert.ok(acted.undo);

  const beforeMorning = await jira.load({ now: new Date('2026-12-22T13:59:00.000Z') }); // 07:59 CST
  assert.equal(beforeMorning.people.length, 0);

  const expectedUntil = nextMorningIso(now, ME.timeZone);
  assert.equal(expectedUntil, '2026-12-22T14:00:00.000Z');

  const atMorning = await jira.load({ now: new Date('2026-12-22T14:00:00.000Z') }); // 08:00 CST
  assert.equal(atMorning.people.length, 1);
  assert.equal(atMorning.people[0].items[0].id, 'answer:LAT-1:c1');
});

test('double click on approve never writes twice and counts cleared once', async () => {
  const fake = createFakeJira({
    me: ME,
    requests: [
      {
        issueKey: 'REQ-2',
        reporter: PERSON_A,
        requestType: { name: 'Software' },
        createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
      },
    ],
    approvalsByKey: {
      'REQ-2': [
        {
          id: '77',
          finalDecision: 'pending',
          createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
          approvers: [{ approver: ME, approverDecision: 'pending' }],
        },
      ],
    },
  });
  const calls = useJira(fake);

  const first = await resolve('act', {
    itemId: 'approve:REQ-2:77',
    key: 'REQ-2',
    kind: 'approve',
    action: 'approve',
  });
  const second = await resolve('act', {
    itemId: 'approve:REQ-2:77',
    key: 'REQ-2',
    kind: 'approve',
    action: 'approve',
  });

  assert.equal(first.ok, true);
  assert.equal(first.undo, null);
  assert.equal(second.ok, false);
  const approvalPosts = calls.filter((c) => c.method === 'POST' && c.path.includes('/approval/'));
  assert.equal(approvalPosts.length, 1);

  const loaded = await resolve('load');
  assert.equal(loaded.cleared.today, 1);
});

test('0 people waiting returns clean empty shape', async () => {
  useJira(createFakeJira({ me: ME }));

  const res = await resolve('load');
  assert.equal(res.partial, false);
  assert.deepEqual(res.people, []);
  assert.equal(res.cleared.today, 0);
  assert.ok(Number.isFinite(Date.parse(res.checkedAt)));
  assert.equal(res.me.id, ME.accountId);
});

test('text with quotes and script tags survives as plain text in ADF', async () => {
  const tricky = 'Check "this" & <script>alert(1)</script> \'now\'';
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'TXT-1',
        fields: {
          summary: 'Plain text check',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    commentsByKey: {
      'TXT-1': [
        {
          id: 'c1',
          author: PERSON_A,
          body: mentionAdf(ME, tricky),
          created: '2026-12-20T10:00:00.000Z',
        },
      ],
    },
  });
  useJira(fake);

  const loaded = await resolve('load');
  assert.ok(loaded.people[0].items[0].quote.includes(tricky));

  const replyText = 'Use "plain" text <script>alert(2)</script>';
  const acted = await resolve('act', {
    itemId: 'answer:TXT-1:c1',
    key: 'TXT-1',
    kind: 'answer',
    action: 'reply',
    text: replyText,
  });
  assert.equal(acted.ok, true);
  assert.ok(acted.undo);

  const posted = fake.comments.get('TXT-1').at(-1);
  assert.ok(extractText(posted.body).includes(replyText));
  const textNodes = posted.body.content[0].content.filter((n) => n.type === 'text');
  assert.ok(textNodes.some((n) => n.text === replyText));
  assert.deepEqual(
    buildReplyAdf(replyText, null).content[0].content[0],
    { type: 'text', text: replyText },
  );
});

test('answer source falls back to watcher/assignee/reporter JQL when comment search fails', async () => {
  const fake = createFakeJira({
    me: ME,
    searchCommentFails: true,
    issues: [
      {
        key: 'FB-1',
        watchers: [ME.accountId],
        fields: {
          summary: 'Fallback issue',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    commentsByKey: {
      'FB-1': [
        {
          id: 'c1',
          author: PERSON_A,
          body: mentionAdf(ME, 'Older mention'),
          created: '2026-12-18T10:00:00.000Z',
        },
        {
          id: 'c2',
          author: PERSON_A,
          body: mentionAdf(ME, 'Newest mention'),
          created: '2026-12-19T10:00:00.000Z',
        },
      ],
    },
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.partial, false);
  assert.equal(res.people.length, 1);
  assert.equal(res.people[0].items.length, 1);
  assert.equal(res.people[0].items[0].id, 'answer:FB-1:c2');
});

test('reply source picks up tickets I filed waiting on customer or ending in a question', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'SUP-1',
        fields: {
          summary: 'Printer ticket',
          assignee: PERSON_A,
          reporter: ME,
          status: { name: 'Waiting for customer', statusCategory: { key: 'indeterminate' } },
          updated: '2026-12-19T08:00:00.000Z',
        },
      },
      {
        key: 'SUP-2',
        fields: {
          summary: 'Account ticket',
          assignee: PERSON_B,
          reporter: ME,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          updated: '2026-12-20T08:00:00.000Z',
        },
      },
    ],
    commentsByKey: {
      'SUP-1': [
        {
          id: 's1',
          author: PERSON_A,
          body: textAdf('Please confirm the serial number.'),
          created: '2026-12-19T08:00:00.000Z',
          jsdPublic: true,
        },
      ],
      'SUP-2': [
        {
          id: 's2',
          author: PERSON_B,
          body: textAdf('Which region should we enable?'),
          created: '2026-12-20T08:00:00.000Z',
          jsdPublic: true,
        },
        {
          id: 's3',
          author: PERSON_A,
          body: textAdf('Internal note only'),
          created: '2026-12-20T09:00:00.000Z',
          jsdPublic: false,
        },
      ],
    },
  });
  useJira(fake);

  const res = await resolve('load');
  assert.equal(res.people.length, 2);
  assert.equal(res.people[0].items[0].kind, 'reply');
  assert.equal(res.people[0].items[0].key, 'SUP-1');
  assert.equal(res.people[1].items[0].kind, 'reply');
  assert.equal(res.people[1].items[0].key, 'SUP-2');
});

test('undo reverses reply, done, notme, and later actions', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'UNDO-1',
        fields: {
          summary: 'Unblock task',
          assignee: ME,
          reporter: PERSON_A,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          issuelinks: [
            {
              type: { name: 'Blocks', outward: 'blocks' },
              outwardIssue: {
                key: 'UNDO-2',
                fields: {
                  assignee: PERSON_B,
                  status: { name: 'To Do', statusCategory: { key: 'new' } },
                  created: '2026-12-18T12:00:00.000Z',
                },
              },
            },
          ],
        },
      },
    ],
    commentsByKey: { 'UNDO-1': [] },
  });
  useJira(fake);

  const doneRes = await resolve('act', {
    itemId: 'unblock:UNDO-1:UNDO-2',
    key: 'UNDO-1',
    kind: 'unblock',
    action: 'done',
  });
  assert.equal(doneRes.ok, true);
  assert.ok(doneRes.undo);
  assert.equal(fake.issues.get('UNDO-1').fields.status.statusCategory.key, 'done');

  const undoneDone = await resolve('act', { action: 'undo', text: doneRes.undo });
  assert.equal(undoneDone.ok, true);
  assert.equal(fake.issues.get('UNDO-1').fields.status.name, 'In Progress');

  const notMeRes = await resolve('act', {
    itemId: 'unblock:UNDO-1:UNDO-2',
    key: 'UNDO-1',
    kind: 'unblock',
    action: 'notme',
  });
  assert.equal(notMeRes.ok, true);
  assert.equal(fake.comments.get('UNDO-1').length, 1);

  const undoneNotMe = await resolve('act', { action: 'undo', text: notMeRes.undo });
  assert.equal(undoneNotMe.ok, true);
  assert.equal(fake.comments.get('UNDO-1').length, 0);

  const replyRes = await resolve('act', {
    itemId: 'unblock:UNDO-1:UNDO-2',
    key: 'UNDO-1',
    kind: 'unblock',
    action: 'reply',
    text: 'On it now',
  });
  assert.equal(replyRes.ok, true);
  assert.equal(fake.comments.get('UNDO-1').length, 1);

  const undoneReply = await resolve('act', { action: 'undo', text: replyRes.undo });
  assert.equal(undoneReply.ok, true);
  assert.equal(fake.comments.get('UNDO-1').length, 0);
  assert.equal((await resolve('load')).cleared.today, 0);
});

test('Rovo/MCP exports and input validation work as expected', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'MCP-1',
        fields: {
          summary: 'MCP ticket',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'Open', statusCategory: { key: 'new' } },
        },
      },
    ],
    commentsByKey: {
      'MCP-1': [
        {
          id: 'm1',
          author: PERSON_A,
          body: mentionAdf(ME, 'Quick check?'),
          created: '2026-12-20T10:00:00.000Z',
        },
      ],
    },
  });
  useJira(fake);

  const who = await app.whoIsWaitingOnMe();
  assert.equal(who.people.length, 1);
  assert.match(who.summary, /1 person is waiting on you/);
  // Rovo gets a length, never a UTC clock time it could read out as local.
  assert.match(who.people[0].waited, /^\d+ (minute|hour|day|month)s?$/);
  assert.doesNotMatch(JSON.stringify(who.people), /\d{4}-\d\d-\d\dT/);

  const badKey = await app.answerSomeone({ issueKey: 'bad key', text: 'hi' });
  assert.equal(badKey.ok, false);

  const okReply = await app.answerSomeone({ issueKey: 'MCP-1', text: 'Looking at this now.' });
  assert.equal(okReply.ok, true);
  assert.equal(fake.comments.get('MCP-1').length, 2);
});

test('NEEDS_AUTHENTICATION_ERR propagates through load and act', async () => {
  useJira(createFakeJira({ me: ME, consentError: true }));
  await assert.rejects(() => resolve('load'), { name: 'NEEDS_AUTHENTICATION_ERR' });
  await assert.rejects(
    () =>
      resolve('act', {
        itemId: 'approve:REQ-1:1',
        key: 'REQ-1',
        kind: 'approve',
        action: 'approve',
      }),
    { name: 'NEEDS_AUTHENTICATION_ERR' },
  );
});

const open = { name: 'Open', statusCategory: { key: 'new' } };
const words = (text) => ({
  type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const said = (id, author, text, created, extra = {}) => ({
  id, author, created, jsdPublic: true, body: words(text), ...extra,
});

test('a help desk ticket given to me with no answer yet shows its person and their words', async () => {
  const request = (key, fields, more = {}) => ({
    key, isRequest: true, ...more,
    fields: {
      summary: key, assignee: ME, reporter: PERSON_A, status: open,
      created: '2026-12-18T10:00:00.000Z', description: words('My badge stopped working.'), ...fields,
    },
  });
  const fake = createFakeJira({
    me: ME,
    issues: [
      request('ITS-1'),
      request('ITS-2', { reporter: PERSON_B }),
      // A plain task given to me isn't a person left without an answer.
      { ...request('DEV-3'), isRequest: false },
    ],
    commentsByKey: {
      'ITS-2': [
        said('1', ME, 'Try turning it off and on.', '2026-12-18T11:00:00.000Z'),
      ],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  assert.deepEqual(res.people.map((p) => p.id), [PERSON_A.accountId]);
  assert.equal(res.people[0].items.length, 1);
  assert.equal(res.people[0].items[0].quote, 'My badge stopped working.');
  assert.equal(res.people[0].waitingSince, '2026-12-18T10:00:00.000Z');
});


const OTHER_STAFF = {
  accountId: 'acc-other',
  displayName: 'Other Staff',
  accountType: 'atlassian',
  avatarUrls: { '48x48': 'https://example.invalid/other.png' },
};

const pendingApprovalFixture = () => createFakeJira({
  me: ME,
  requests: [{
    issueKey: 'REQ-2',
    reporter: PERSON_A,
    requestType: { name: 'Software' },
    createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
  }],
  approvalsByKey: {
    'REQ-2': [{
      id: '77',
      finalDecision: 'pending',
      createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
      approvers: [{ approver: ME, approverDecision: 'pending' }],
    }],
  },
  issues: [{ key: 'Q-1', fields: { summary: 'Q', assignee: PERSON_A, reporter: PERSON_A, status: open } }],
  commentsByKey: {
    'Q-1': [{ id: 'c1', author: PERSON_A, body: mentionAdf(ME, 'Can you check?'), created: '2026-12-20T10:00:00.000Z' }],
  },
});

test('concurrent approve writes one decision and counts cleared once', async () => {
  const fake = pendingApprovalFixture();
  const calls = useJira(fake);
  const payload = { itemId: 'approve:REQ-2:77', key: 'REQ-2', kind: 'approve', action: 'approve' };
  const results = await Promise.all([resolve('act', payload), resolve('act', payload)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.equal(calls.filter((c) => c.method === 'POST' && c.path.includes('/approval/')).length, 1);
  assert.equal((await resolve('load')).cleared.today, 1);
});

test('concurrent reply, done and notme each write once', async () => {
  const fakeReply = pendingApprovalFixture();
  useJira(fakeReply);
  const replyPayload = { itemId: 'answer:Q-1:c1', key: 'Q-1', kind: 'answer', action: 'reply', text: 'On it' };
  const replies = await Promise.all([resolve('act', replyPayload), resolve('act', replyPayload)]);
  assert.equal(replies.filter((r) => r.ok).length, 1);
  assert.equal(fakeReply.comments.get('Q-1').length, 2);

  const fakeDone = createFakeJira({
    me: ME,
    issues: [{
      key: 'MY-1',
      fields: {
        summary: 'Mine',
        assignee: ME,
        reporter: PERSON_A,
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        updated: '2026-12-19T00:00:00.000Z',
      },
    }],
  });
  const doneCalls = useJira(fakeDone);
  const donePayload = { itemId: 'unblock:MY-1:BLK-1', key: 'MY-1', kind: 'unblock', action: 'done' };
  const dones = await Promise.all([resolve('act', donePayload), resolve('act', donePayload)]);
  assert.equal(dones.filter((r) => r.ok).length, 1);
  assert.equal(doneCalls.filter((c) => c.method === 'POST' && c.path.includes('/transitions')).length, 1);

  const fakeNotMe = pendingApprovalFixture();
  useJira(fakeNotMe);
  const notMePayload = { itemId: 'answer:Q-1:c1', key: 'Q-1', kind: 'answer', action: 'notme' };
  const notMes = await Promise.all([resolve('act', notMePayload), resolve('act', notMePayload)]);
  assert.equal(notMes.filter((r) => r.ok).length, 1);
  assert.equal(fakeNotMe.comments.get('Q-1').length, 2);
});

test('a failed Jira write releases the claim, and a stale claim can be taken over', async () => {
  let failOnce = true;
  const fake = createFakeJira({
    me: ME,
    requests: [{
      issueKey: 'REQ-2',
      reporter: PERSON_A,
      requestType: { name: 'Software' },
      createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
    }],
    approvalsByKey: {
      'REQ-2': [{
        id: '77',
        finalDecision: 'pending',
        createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
        approvers: [{ approver: ME, approverDecision: 'pending' }],
      }],
    },
    onPostApproval: () => {
      if (!failOnce) return null;
      failOnce = false;
      return reply(500, { error: 'INTERNAL_BODY' });
    },
  });
  useJira(fake);
  const payload = { itemId: 'approve:REQ-2:77', key: 'REQ-2', kind: 'approve', action: 'approve' };
  const first = await resolve('act', payload);
  assert.equal(first.ok, false);
  assert.ok(!first.message.includes('INTERNAL_BODY'));
  const second = await resolve('act', payload);
  assert.equal(second.ok, true);

  const { claimAction } = require('../src/lib/store');
  useJira(pendingApprovalFixture());
  await claimAction(ME.accountId, 'approve:REQ-2:77', 'approve', Date.now() - 120000);
  const stale = await resolve('act', payload);
  assert.equal(stale.ok, true);

  useJira(pendingApprovalFixture());
  await claimAction(ME.accountId, 'approve:REQ-2:77', 'approve', Date.now());
  const fresh = await resolve('act', payload);
  assert.equal(fresh.ok, false);
  assert.match(fresh.message, /already being sent/);
});

test('undoing a reply frees its marker so the same reply can be sent again', async () => {
  const fake = pendingApprovalFixture();
  useJira(fake);
  const payload = { itemId: 'answer:Q-1:c1', key: 'Q-1', kind: 'answer', action: 'reply', text: 'On it' };
  const first = await resolve('act', payload);
  assert.equal(first.ok, true);
  const undone = await resolve('act', { action: 'undo', text: first.undo });
  assert.equal(undone.ok, true);
  const again = await resolve('act', payload);
  assert.equal(again.ok, true);
  assert.equal(fake.comments.get('Q-1').length, 2);
});

test('two actions at once both keep their state and cleared count', async () => {
  useJira(createFakeJira({ me: ME }));
  const [a, b] = await Promise.all([
    resolve('act', { itemId: 'answer:Q-1:c1', key: 'Q-1', kind: 'answer', action: 'later' }),
    resolve('act', { itemId: 'answer:Q-2:c2', key: 'Q-2', kind: 'answer', action: 'later' }),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const saved = store.get(`wom:state:${ME.accountId}`);
  assert.deepEqual(Object.keys(saved.snoozed).sort(), ['answer:Q-1:c1', 'answer:Q-2:c2']);
  assert.equal(Object.values(saved.cleared)[0], 2);
});

test('approve and decline require me as a pending approver and a parseable id', async () => {
  const notMine = createFakeJira({
    me: ME,
    requests: [{
      issueKey: 'REQ-3',
      reporter: PERSON_A,
      requestType: { name: 'Access' },
      createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
    }],
    approvalsByKey: {
      'REQ-3': [{
        id: '88',
        finalDecision: 'pending',
        createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
        approvers: [{ approver: OTHER_STAFF, approverDecision: 'pending' }],
      }],
    },
  });
  const calls = useJira(notMine);
  const acted = await resolve('act', { itemId: 'approve:REQ-3:88', key: 'REQ-3', kind: 'approve', action: 'approve' });
  assert.equal(acted.ok, false);
  assert.match(acted.message, /no longer waiting on you/);
  assert.equal(calls.some((c) => c.method === 'POST' && c.path.includes('/approval/')), false);
  assert.equal((await resolve('load')).people.length, 0);

  const fake = pendingApprovalFixture();
  const fakeCalls = useJira(fake);
  const badId = await resolve('act', { itemId: 'not-an-approval', key: 'REQ-2', kind: 'approve', action: 'approve' });
  assert.equal(badId.ok, false);
  assert.match(badId.message, /could not be identified/);
  assert.equal(fakeCalls.some((c) => c.method === 'POST' && c.path.includes('/approval/')), false);

  fake.approvals.get('REQ-2')[0].approvers = [{ approver: ME, approverDecision: 'approved' }];
  const decided = await resolve('act', { itemId: 'approve:REQ-2:77', key: 'REQ-2', kind: 'approve', action: 'approve' });
  assert.equal(decided.ok, false);
  assert.equal(decided.message, 'You already approved this.');
});

test('the newest 100 comments are read on issues with more than 100 comments', async () => {
  const many = [];
  for (let i = 1; i <= 150; i += 1) {
    const author = i === 150 ? PERSON_B : PERSON_A;
    many.push({
      id: `k${i}`,
      author,
      body: words(i === 150 ? 'Can you confirm the serial number?' : `note ${i}`),
      created: new Date(Date.parse('2026-12-01T00:00:00.000Z') + i * 60000).toISOString(),
      jsdPublic: true,
    });
  }
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'SUP-9',
        fields: {
          summary: 'Printer',
          assignee: PERSON_A,
          reporter: ME,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          updated: '2026-12-20T08:00:00.000Z',
          created: '2026-12-01T00:00:00.000Z',
          comment: { total: 150, comments: many.slice(0, 20) },
        },
      },
      {
        key: 'ANS-9',
        fields: {
          summary: 'Mention at the end',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: open,
        },
      },
    ],
    commentsByKey: {
      'SUP-9': many,
      'ANS-9': [
        ...Array.from({ length: 100 }, (_, i) => ({
          id: `old${i}`,
          author: PERSON_A,
          body: words('older note'),
          created: new Date(Date.parse('2026-12-01T00:00:00.000Z') + i * 60000).toISOString(),
          jsdPublic: true,
        })),
        {
          id: 'm150',
          author: PERSON_A,
          body: mentionAdf(ME, 'ping?'),
          created: '2026-12-20T10:00:00.000Z',
          jsdPublic: true,
        },
      ],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  const replyItem = res.people.flatMap((p) => p.items).find((i) => i.key === 'SUP-9');
  assert.ok(replyItem);
  assert.equal(replyItem.quote, 'Can you confirm the serial number?');
  const answerItem = res.people.flatMap((p) => p.items).find((i) => i.key === 'ANS-9');
  assert.ok(answerItem);
  assert.equal(answerItem.id, 'answer:ANS-9:m150');
});

test('silent source: an answer from any staff member clears the customer', async () => {
  const request = (key, reporter) => ({
    key,
    isRequest: true,
    fields: {
      summary: key,
      assignee: ME,
      reporter,
      status: open,
      created: '2026-12-18T10:00:00.000Z',
      description: words('Please help.'),
    },
  });
  const fake = createFakeJira({
    me: ME,
    issues: [request('ITS-5', PERSON_A), request('ITS-6', PERSON_B)],
    commentsByKey: {
      'ITS-5': [
        said('a1', PERSON_A, 'Any news?', '2026-12-18T11:00:00.000Z'),
        said('a2', OTHER_STAFF, 'We are on it.', '2026-12-18T12:00:00.000Z'),
      ],
      'ITS-6': [
        said('b1', OTHER_STAFF, 'We are looking.', '2026-12-18T11:00:00.000Z'),
        said('b2', PERSON_B, 'Any update?', '2026-12-18T12:00:00.000Z'),
      ],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  assert.deepEqual(res.people.map((p) => p.id), [PERSON_B.accountId]);
  const item = res.people[0].items[0];
  assert.equal(item.id, 'silent:ITS-6:b2');
  assert.equal(item.line, 'wrote back and is waiting for you');
  assert.equal(item.quote, 'Any update?');
  assert.equal(item.since, '2026-12-18T12:00:00.000Z');
});

test('silent source: a coworker following up as the customer keeps the request visible', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [{ key: 'ITS-8', isRequest: true, fields: {
      summary: 'ITS-8', assignee: ME, reporter: PERSON_A, status: open,
      created: '2026-12-18T10:00:00.000Z', description: words('Please help.'),
    } }],
    commentsByKey: { 'ITS-8': [
      said('c1', ME, 'Looking now.', '2026-12-18T11:00:00.000Z'),
      said('c2', OTHER_STAFF, 'Same thing happens on my desk, any news?', '2026-12-18T12:00:00.000Z'),
    ] },
  });
  useJira(fake);
  const res = await resolve('load');
  const item = res.people.flatMap((p) => p.items).find((i) => i.key === 'ITS-8');
  assert.ok(item, 'still on my page');
  assert.equal(item.line, 'wrote back and is waiting for you');
  assert.equal(item.quote, 'Same thing happens on my desk, any news?');
});

test('silent source: somebody else on the request asking again counts too', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [{ key: 'ITS-7', isRequest: true, fields: {
      summary: 'ITS-7', assignee: ME, reporter: PERSON_A, status: open,
      created: '2026-12-18T10:00:00.000Z', description: words('Please help.'),
    } }],
    commentsByKey: { 'ITS-7': [
      said('a1', OTHER_STAFF, 'We are on it.', '2026-12-18T11:00:00.000Z'),
      said('a2', { ...PERSON_B, accountType: 'customer' }, 'Still broken here.', '2026-12-18T12:00:00.000Z'),
    ] },
  });
  useJira(fake);
  const res = await resolve('load');
  assert.deepEqual(res.people.map((p) => p.id), [PERSON_B.accountId]);
  assert.equal(res.people[0].items[0].quote, 'Still broken here.');
});

test('unblock wait starts when the blocked ticket was created, not at my ticket edit', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      {
        key: 'MY-1',
        fields: {
          summary: 'My task',
          assignee: ME,
          reporter: PERSON_B,
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          updated: '2026-12-21T09:00:00.000Z',
          created: '2026-11-01T09:00:00.000Z',
          issuelinks: [{
            type: { name: 'Blocks', outward: 'blocks' },
            outwardIssue: { key: 'BLK-9', fields: { summary: 'Blocked task', status: { name: 'To Do', statusCategory: { key: 'new' } } } },
          }],
        },
      },
      {
        key: 'BLK-9',
        fields: {
          summary: 'Blocked task',
          assignee: PERSON_A,
          reporter: PERSON_A,
          status: { name: 'To Do', statusCategory: { key: 'new' } },
          created: '2026-12-10T09:00:00.000Z',
        },
      },
    ],
  });
  useJira(fake);
  const res = await resolve('load');
  assert.equal(res.people.length, 1);
  assert.equal(res.people[0].items[0].kind, 'unblock');
  assert.equal(res.people[0].waitingSince, '2026-12-10T09:00:00.000Z');
});

test('one ticket failing to load keeps the rest of its source and sets partial', async () => {
  const fake = createFakeJira({
    me: ME,
    onRequest: (call) => {
      if (call.method === 'GET' && call.path.includes('/issue/ANS-BAD/comment')) {
        return reply(500, { error: 'INTERNAL_BODY' });
      }
      return null;
    },
    issues: [
      { key: 'ANS-A', fields: { summary: 'Good', assignee: PERSON_A, reporter: PERSON_A, status: open } },
      { key: 'ANS-BAD', fields: { summary: 'Bad', assignee: PERSON_B, reporter: PERSON_B, status: open } },
    ],
    commentsByKey: {
      'ANS-A': [{
        id: 'c1',
        author: PERSON_A,
        body: mentionAdf(ME, 'Good question?'),
        created: '2026-12-20T10:00:00.000Z',
      }],
      'ANS-BAD': [{
        id: 'c2',
        author: PERSON_B,
        body: mentionAdf(ME, 'Other question?'),
        created: '2026-12-20T11:00:00.000Z',
      }],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  assert.equal(res.partial, true);
  const ids = res.people.flatMap((p) => p.items.map((i) => i.id));
  assert.deepEqual(ids, ['answer:ANS-A:c1']);
});

test('an internal note mention is not quoted', async () => {
  const fake = createFakeJira({
    me: ME,
    issues: [
      { key: 'INT-1', fields: { summary: 'Internal', assignee: PERSON_A, reporter: PERSON_A, status: open } },
      { key: 'INT-2', fields: { summary: 'Public', assignee: PERSON_A, reporter: PERSON_A, status: open } },
    ],
    commentsByKey: {
      'INT-1': [{
        id: 'c1',
        author: PERSON_A,
        body: mentionAdf(ME, 'Secret internal note'),
        created: '2026-12-20T10:00:00.000Z',
        jsdPublic: false,
      }],
      'INT-2': [{
        id: 'c2',
        author: PERSON_A,
        body: mentionAdf(ME, 'Public note'),
        created: '2026-12-20T11:00:00.000Z',
        jsdPublic: true,
      }],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  const items = res.people.flatMap((p) => p.items);
  const internal = items.find((i) => i.key === 'INT-1');
  const publicOne = items.find((i) => i.key === 'INT-2');
  assert.equal(internal.quote, null);
  assert.ok(publicOne.quote.includes('Public note'));
});

test('several approvals and reply tickets load together', async () => {
  const fake = createFakeJira({
    me: ME,
    requests: ['REQ-A', 'REQ-B', 'REQ-C'].map((key) => ({
      issueKey: key,
      reporter: PERSON_A,
      requestType: { name: 'Hardware' },
      createdDate: { iso8601: '2026-12-18T10:00:00.000Z' },
    })),
    approvalsByKey: {
      'REQ-A': [{ id: '1', finalDecision: 'pending', createdDate: { iso8601: '2026-12-18T10:00:00.000Z' }, approvers: [{ approver: ME, approverDecision: 'pending' }] }],
      'REQ-B': [{ id: '2', finalDecision: 'pending', createdDate: { iso8601: '2026-12-18T10:00:00.000Z' }, approvers: [{ approver: ME, approverDecision: 'pending' }] }],
      'REQ-C': [{ id: '3', finalDecision: 'pending', createdDate: { iso8601: '2026-12-18T10:00:00.000Z' }, approvers: [{ approver: ME, approverDecision: 'pending' }] }],
    },
    issues: ['T-1', 'T-2', 'T-3'].map((key) => ({
      key,
      fields: {
        summary: key,
        assignee: PERSON_A,
        reporter: ME,
        status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
        updated: '2026-12-20T10:00:00.000Z',
      },
    })),
    commentsByKey: {
      'T-1': [said('r1', PERSON_A, 'Question one?', '2026-12-20T10:00:00.000Z')],
      'T-2': [said('r2', PERSON_A, 'Question two?', '2026-12-20T10:00:00.000Z')],
      'T-3': [said('r3', PERSON_A, 'Question three?', '2026-12-20T10:00:00.000Z')],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  const kinds = res.people.flatMap((p) => p.items.map((i) => i.kind));
  assert.equal(kinds.filter((k) => k === 'approve').length, 3);
  assert.equal(kinds.filter((k) => k === 'reply').length, 3);
});

test('"Not mine" is a note between staff and never names the customer', async () => {
  const { buildNotMeAdf } = require('../src/lib/adf');
  const words = (adf) => JSON.stringify(adf);
  assert.match(words(buildNotMeAdf()), /Can someone give it to the right person/);
  assert.match(words(buildNotMeAdf([{ id: 'u1', name: 'Alex' }])), /"id":"u1"/);
});

// ---- Who can see an answer, and never sending it twice ----

const noted = (over = {}) => createFakeJira({
  me: ME,
  issues: [{ key: 'INT-1', fields: { summary: 'Laptop', assignee: PERSON_A, reporter: PERSON_B, status: open } }],
  commentsByKey: { 'INT-1': [{ id: 'c1', author: PERSON_A, body: mentionAdf(ME, 'Is it stolen?'),
    created: '2026-12-20T10:00:00.000Z', jsdPublic: false }] },
  ...over,
});
const answering = (extra = {}) => ({ itemId: 'answer:INT-1:c1', key: 'INT-1', kind: 'answer', action: 'reply', text: 'Yes, call them', ...extra });
const posts = (calls) => calls.filter((c) => c.method === 'POST' && /\/comment$/.test(c.path));
const isInternal = (call) => Boolean(call.body.properties?.some((p) => p.key === 'sd.public.comment' && p.value.internal));

test('an answer to an internal note stays internal, from the page and from Rovo', async () => {
  let calls = useJira(noted());
  const said = await resolve('act', answering());
  assert.equal(said.ok, true);
  assert.match(said.message, /Only staff can see it/);
  assert.ok(isInternal(posts(calls)[0]));

  calls = useJira(noted());
  const rovo = await app.answerSomeone({ issueKey: 'INT-1', text: 'Yes' });
  assert.match(rovo.message, /internal note/);
  assert.ok(isInternal(posts(calls)[0]));
});

test('an answer to a public comment stays public', async () => {
  const fake = noted({ commentsByKey: { 'INT-1': [{ id: 'c1', author: PERSON_A, body: mentionAdf(ME, 'When?'),
    created: '2026-12-20T10:00:00.000Z', jsdPublic: true }] } });
  const calls = useJira(fake);
  await resolve('act', answering());
  assert.equal(isInternal(posts(calls)[0]), false);
});

test('nothing is sent when the ticket cannot say who may read it', async () => {
  const calls = useJira(noted({ onRequest: (c) => (c.method === 'GET' && /\/comment/.test(c.path) ? reply(503, {}) : null) }));
  const said = await resolve('act', answering());
  assert.equal(said.ok, false);
  assert.equal(posts(calls).length, 0);
});

test('Jira breaking after it took the answer is not a second answer', async () => {
  let fake;
  let broken = true;
  fake = noted({ onRequest: (c) => {
    if (!broken || c.method !== 'POST' || !/\/comment$/.test(c.path)) return null;
    broken = false;
    fake.comments.get('INT-1').push({ id: 'n1', author: ME, body: c.body.body, created: new Date().toISOString(), jsdPublic: false });
    return reply(504, {});
  } });
  const calls = useJira(fake);
  const first = await resolve('act', answering());
  assert.equal(first.ok, true, 'found on the ticket');
  const again = await resolve('act', answering());
  assert.match(again.message, /already sent/);
  assert.equal(posts(calls).length, 1);
});

test('when Jira cannot say, the next try looks before it sends', async () => {
  let fake;
  let down = false;
  fake = noted({ onRequest: (c) => {
    if (c.method === 'POST' && /\/comment$/.test(c.path) && !down) {
      down = true;
      fake.comments.get('INT-1').push({ id: 'n1', author: ME, body: c.body.body, created: new Date().toISOString(), jsdPublic: false });
      throw new Error('connection reset');
    }
    return down === true && c.method === 'GET' && /\/comment/.test(c.path) ? reply(503, {}) : null;
  } });
  const calls = useJira(fake);
  const first = await resolve('act', answering());
  assert.match(first.message, /didn't say whether/);
  down = 'over';
  const again = await resolve('act', answering());
  assert.equal(again.ok, true);
  assert.equal(posts(calls).length, 1);
  assert.equal(fake.comments.get('INT-1').length, 2);
});

test('Rovo cannot post the same reply twice in a row', async () => {
  const calls = useJira(noted());
  assert.equal((await app.answerSomeone({ issueKey: 'INT-1', text: 'Yes' })).ok, true);
  assert.equal((await app.answerSomeone({ issueKey: 'INT-1', text: 'Yes' })).ok, false);
  assert.equal(posts(calls).length, 1);
});

test('a finished ticket somebody opened again can be finished again', async () => {
  const fake = createFakeJira({ me: ME, issues: [{ key: 'MY-1', fields: { summary: 'Mine', assignee: ME, reporter: PERSON_A,
    status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } }] });
  useJira(fake);
  const { setApplied } = require('../src/lib/store');
  await setApplied(ME.accountId, 'unblock:MY-1:B-1', 'done', { at: new Date(Date.now() - 3 * 864e5).toISOString() });
  const said = await resolve('act', { itemId: 'unblock:MY-1:B-1', key: 'MY-1', kind: 'unblock', action: 'done' });
  assert.equal(said.ok, true);
});

test('a mention that asks nothing says "mentioned you" and waits below the questions', async () => {
  const issue = (key) => ({
    key,
    fields: {
      summary: key, assignee: PERSON_B, reporter: PERSON_B,
      status: { name: 'Open', statusCategory: { key: 'new' } }, updated: '2026-12-20T09:00:00.000Z',
    },
  });
  const fake = createFakeJira({
    me: ME,
    issues: [issue('M-1'), issue('M-2'), issue('M-3')],
    commentsByKey: {
      'M-1': [{ id: 'c1', author: PERSON_A, body: mentionAdf(ME, 'FYI the vendor shipped it.'), created: '2026-12-10T09:00:00.000Z', jsdPublic: true }],
      'M-2': [{ id: 'c2', author: PERSON_B, body: mentionAdf(ME, 'Please sign the form when you can.'), created: '2026-12-19T09:00:00.000Z', jsdPublic: true }],
      'M-3': [{ id: 'c3', author: PERSON_A, body: mentionAdf(ME, 'Is the 26th a holiday'), created: '2026-12-20T09:00:00.000Z', jsdPublic: true }],
    },
  });
  useJira(fake);
  const res = await resolve('load');
  const items = res.people.flatMap((p) => p.items);
  assert.equal(items.find((i) => i.key === 'M-1').line, 'mentioned you');
  assert.equal(items.find((i) => i.key === 'M-2').line, 'asked you a question');
  assert.equal(items.find((i) => i.key === 'M-3').line, 'mentioned you', 'no question mark and no request words');
  // Pat's FYI is the oldest, but Pat also has nothing real waiting, so Jordan's request comes first.
  assert.equal(res.people[0].id, PERSON_B.accountId);
  assert.deepEqual(res.people[1].items.map((i) => i.key), ['M-1', 'M-3']);
  const rovo = await app.whoIsWaitingOnMe();
  assert.match(rovo.summary, /asked you a question/);
});
