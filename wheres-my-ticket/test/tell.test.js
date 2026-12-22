'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { called, isQuestion, tell } = require('../src/lib/tell');

const baseFacts = (overrides = {}) => ({
  key: 'ITS-1',
  title: 'VPN broken',
  status: { name: 'In Progress', category: 'indeterminate' },
  statusSince: '2026-12-20T12:00:00.000Z',
  created: '2026-12-20T10:00:00.000Z',
  resolved: null,
  assignee: { id: 'acc-agent', name: 'Agent Alpha', avatar: 'https://example.test/a.png' },
  reporter: { id: 'acc-cust', name: 'Customer One', avatar: 'https://example.test/c.png' },
  approvals: [],
  lastComment: null,
  ...overrides,
});

describe('called() and isQuestion()', () => {
  it('formats names according to show mode and handles empty inputs', () => {
    const p = { id: '1', name: '  Agent Alpha Beta  ' };
    assert.equal(called(p, 'full'), '  Agent Alpha Beta  ');
    assert.equal(called(p, 'first'), 'Agent');
    assert.equal(called(p, 'team'), null);
    assert.equal(called(p, 'unknown'), 'Agent');
    assert.equal(called(null, 'full'), null);
    assert.equal(called({ id: '1', name: '' }, 'first'), null);
  });

  it('detects questions in English and Spanish within the last 600 chars', () => {
    assert.equal(isQuestion('Can you reboot?'), true);
    assert.equal(isQuestion('¿Puedes reiniciar?'), true);
    assert.equal(isQuestion('No question here.'), false);
    assert.equal(isQuestion(null), false);
    assert.equal(isQuestion(`Is this early? ${'x'.repeat(650)}`), false);
    assert.equal(isQuestion('Tracking at https://status.example.test/view?id=42&tab=1'), false);
  });
});

describe('tell() branches', () => {
  it('done: returns done with resolved date or statusSince fallback', () => {
    const r1 = tell(
      baseFacts({
        status: { name: 'Done', category: 'done' },
        resolved: '2026-12-21T08:00:00.000Z',
      }),
    );
    assert.deepEqual(r1, {
      kind: 'done',
      headline: "It's done.",
      since: '2026-12-21T08:00:00.000Z',
      ask: null,
    });

    const r2 = tell(
      baseFacts({
        status: { name: 'Done', category: 'done' },
        resolved: null,
      }),
    );
    assert.equal(r2.since, '2026-12-20T12:00:00.000Z');

    const cancelled = tell(
      baseFacts({
        status: { name: 'Cancelled', category: 'done' },
        resolution: 'Cancelled',
      }),
    );
    assert.equal(cancelled.kind, 'closed');
    assert.equal(cancelled.headline, 'Closed as "Cancelled".');
    assert.equal(cancelled.ask, null);

    const dupByRes = tell(
      baseFacts({
        status: { name: 'Closed', category: 'done' },
        resolution: 'Duplicado',
      }),
    );
    assert.equal(dupByRes.kind, 'closed');
    assert.equal(dupByRes.headline, 'Closed as "Duplicado".');
  });

  it('customer turn matches Spanish, Portuguese, French, and German status names', () => {
    for (const name of [
      'Esperando al cliente',
      'Aguardando o cliente',
      'En attente du client',
      'Warten auf Kunden',
      'Auf Kunde warten',
    ]) {
      const story = tell(baseFacts({ status: { name, category: 'indeterminate' } }), {
        viewer: 'acc-cust',
      });
      assert.equal(story.kind, 'you', name);
    }
  });

  it('approval: viewer is pending approver -> kind you, no ask', () => {
    const story = tell(
      baseFacts({
        approvals: [
          { finalDecision: 'approved', approvers: [] },
          {
            finalDecision: 'pending',
            created: '2026-12-20T13:00:00.000Z',
            approvers: [{ id: 'acc-app-1', name: 'Approver One', decision: 'pending' }],
          },
        ],
      }),
      { viewer: 'acc-app-1', show: 'full' },
    );
    assert.equal(story.kind, 'you');
    assert.equal(story.headline, "It's waiting for your yes or no.");
    assert.equal(story.since, '2026-12-20T13:00:00.000Z');
    assert.equal(story.ask, null);
  });

  it('approval: single approver respects full, first, and team modes', () => {
    const facts = baseFacts({
      approvals: [
        {
          finalDecision: 'pending',
          created: null,
          approvers: [
            { id: 'acc-app-0', name: 'Done Approver', decision: 'approved' },
            { id: 'acc-app-1', name: 'Approver One', decision: 'pending' },
          ],
        },
      ],
    });
    const full = tell(facts, { viewer: 'acc-cust', show: 'full' });
    assert.equal(full.kind, 'approval');
    assert.equal(full.headline, "It's waiting for Approver One to say yes.");
    assert.equal(full.who.id, 'acc-app-1');
    assert.equal(full.ask, 'approver');
    assert.equal(full.askWho.id, 'acc-app-1');

    const first = tell(facts, { viewer: 'acc-cust', show: 'first' });
    assert.equal(first.headline, "It's waiting for Approver to say yes.");

    const team = tell(facts, { viewer: 'acc-cust', show: 'team' });
    assert.equal(team.headline, "It's waiting for someone to say yes.");
    assert.equal(team.who, null);
  });

  it('approval: multiple pending approvers or zero pending approvers', () => {
    const multi = tell(
      baseFacts({
        approvals: [
          {
            finalDecision: 'pending',
            created: '2026-12-20T14:00:00.000Z',
            approvers: [
              { id: 'acc-a1', name: 'Approver One', decision: 'pending' },
              { id: 'acc-a2', name: 'Approver Two', decision: 'pending' },
            ],
          },
        ],
      }),
      { viewer: 'acc-cust', show: 'full' },
    );
    assert.equal(multi.headline, "It's waiting for one of 2 people to say yes.");
    assert.equal(multi.who, null);
    assert.equal(multi.askWho, null);

    const zero = tell(
      baseFacts({
        approvals: [{ finalDecision: 'pending', created: null, approvers: [] }],
      }),
      { viewer: 'acc-cust', show: 'full' },
    );
    assert.equal(zero.headline, "It's waiting for someone to say yes.");
  });

  it('customer turn via status name: viewer is reporter vs other viewer vs team mode', () => {
    const facts = baseFacts({
      status: { name: 'Waiting for customer', category: 'indeterminate' },
      lastComment: null,
    });
    const mine = tell(facts, { viewer: 'acc-cust', show: 'full' });
    assert.equal(mine.kind, 'you');
    assert.equal(mine.headline, 'Your turn. The team needs an answer from you.');
    assert.equal(mine.quote, null);
    assert.equal(mine.ask, null);

    const other = tell(facts, { viewer: 'acc-other', show: 'first' });
    assert.equal(other.kind, 'customer');
    assert.equal(other.headline, "It's waiting for Customer to answer.");

    const teamOther = tell(facts, { viewer: 'acc-other', show: 'team' });
    assert.equal(teamOther.headline, "It's waiting for the person who asked to answer.");
  });

  it('customer turn via non-robot question comment, truncates quote to 280 chars', () => {
    const longQ = `${'a'.repeat(300)}?`;
    const story = tell(
      baseFacts({
        lastComment: {
          author: { id: 'acc-agent', name: 'Agent Alpha' },
          robot: false,
          created: '2026-12-20T15:00:00.000Z',
          text: `  ${longQ}  `,
        },
      }),
      { viewer: 'acc-cust', show: 'first' },
    );
    assert.equal(story.kind, 'you');
    assert.equal(story.headline, 'Your turn. Agent asked you something.');
    assert.equal(story.quote.length, 280);
    assert.equal(story.since, '2026-12-20T15:00:00.000Z');
    assert.equal(story.ask, null);
  });

  it('ignores robot questions and reporter questions', () => {
    const robot = tell(
      baseFacts({
        lastComment: {
          author: { id: 'acc-bot', name: 'Bot Helper' },
          robot: true,
          created: '2026-12-20T15:00:00.000Z',
          text: 'Did this help?',
        },
      }),
      { viewer: 'acc-cust', show: 'first' },
    );
    assert.equal(robot.kind, 'working');

    const selfQ = tell(
      baseFacts({
        lastComment: {
          author: { id: 'acc-cust', name: 'Customer One' },
          robot: false,
          created: '2026-12-20T15:00:00.000Z',
          text: 'Any update?',
        },
      }),
      { viewer: 'acc-cust', show: 'first' },
    );
    assert.equal(selfQ.kind, 'working');
  });

  it('does not crash when lastComment.author is null (deleted/anonymized user)', () => {
    const story = tell(
      baseFacts({
        lastComment: {
          author: null,
          robot: false,
          created: '2026-12-20T15:00:00.000Z',
          text: 'Can you confirm the serial number?',
        },
      }),
      { viewer: 'acc-cust', show: 'first' },
    );
    assert.equal(story.kind, 'you');
  });

  it('nobody: unassigned request', () => {
    const story = tell(baseFacts({ assignee: null }));
    assert.deepEqual(story, {
      kind: 'nobody',
      headline: 'Nobody has picked it up yet.',
      since: '2026-12-20T10:00:00.000Z',
      ask: 'desk',
    });
  });

  it('working vs queued with full, first, and team show modes', () => {
    const working = tell(baseFacts(), { show: 'full' });
    assert.equal(working.kind, 'working');
    assert.equal(working.headline, 'Agent Alpha is working on it.');
    assert.equal(working.ask, 'assignee');

    const workingTeam = tell(baseFacts(), { show: 'team' });
    assert.equal(workingTeam.headline, 'Someone is working on it.');

    const queued = tell(
      baseFacts({ status: { name: 'Open', category: 'new' } }),
      { show: 'first' },
    );
    assert.equal(queued.kind, 'queued');
    assert.equal(queued.headline, "Agent has it but hasn't started.");

    const queuedTeam = tell(
      baseFacts({ status: { name: 'Open', category: 'new' } }),
      { show: 'team' },
    );
    assert.equal(queuedTeam.headline, "Someone has it but hasn't started.");
  });
});
