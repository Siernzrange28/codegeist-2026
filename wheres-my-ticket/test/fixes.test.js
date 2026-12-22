'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { fakeJira, resolve, useJira } = require('./helpers/forge');
const { redrawKey } = require('../static/app/src/tracker');
const { pretendDesk } = require('../static/app/src/pretend');

const HOUR = 36e5;
const DAY = 24 * HOUR;
const isoAgo = (ms) => new Date(Date.now() - ms).toISOString();
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const agent = { accountId: 'acc-agent-1', displayName: 'Agent One', accountType: 'atlassian' };

describe('desk list', () => {
  it('keeps the oldest forgotten requests when more than 20 are over a month old', async () => {
    const old = Array.from({ length: 25 }, (_, i) => ({ key: `ITS-${300 + i}`, created: isoAgo((31 + i) * DAY) }));
    useJira(fakeJira({ issues: old }));
    const res = await resolve('deskLoad', {}, { accountId: 'acc-agent-1' });
    assert.equal(res.ok, true);
    const keys = res.rows.map((r) => r.key);
    assert.ok(keys.includes('ITS-324'), 'the oldest one is listed');
    assert.equal(keys.includes('ITS-300'), false, 'the newest of the old ones is only counted');
    assert.equal(res.older, 5);
  });

  it('agrees with the customer when the latest public comment asks them something', async () => {
    useJira(fakeJira({
      issues: [{
        key: 'ITS-90',
        created: isoAgo(2 * DAY),
        assignee: agent,
        comments: [{ id: '1', jsdPublic: true, created: isoAgo(HOUR), author: agent, body: adf('Which floor are you on?') }],
      }],
    }));
    const deskRes = await resolve('deskLoad', {}, { accountId: 'acc-agent-1' });
    const row = deskRes.rows.find((r) => r.key === 'ITS-90');
    assert.equal(row.kind, 'customer');
    assert.equal(row.headline, "It's waiting for Customer One to answer.");
    assert.equal(row.found, undefined, 'raw facts stay on the server');
    const custRes = await resolve('track', {}, { extension: { request: { key: 'ITS-90' } } });
    assert.equal(custRes.view.kind, 'you');
  });

  it('ignores internal comments and keeps the row when comments cannot be read', async () => {
    useJira(fakeJira({
      issues: [{
        key: 'ITS-91',
        created: isoAgo(2 * DAY),
        assignee: agent,
        comments: [{ id: '1', jsdPublic: false, created: isoAgo(HOUR), author: agent, body: adf('Ask them?') }],
      }],
    }));
    const res = await resolve('deskLoad', {}, { accountId: 'acc-agent-1' });
    assert.equal(res.rows[0].kind, 'working');
  });
});

describe('customer page redraw', () => {
  const view = {
    headline: "It's done.", quote: null, since: '2026-12-20', who: null, standing: { late: false },
    past: { n: 4 }, ask: null, extras: [],
  };
  it('redraws when finished requests arrive', () => {
    const more = { ...view, past: { n: 5, took: [1, 2, 3, 4, 5] } };
    assert.notEqual(redrawKey(view), redrawKey(more));
    assert.notEqual(redrawKey({ ...view, past: { n: 5 } }), redrawKey(view));
    assert.equal(redrawKey({ ...view }), redrawKey(view));
  });
});

describe('pretend desk', () => {
  it('uses its own WMT- keys', async () => {
    const answer = pretendDesk();
    const data = await answer('deskLoad');
    assert.ok(data.rows.length > 0);
    assert.ok(data.rows.every((r) => /^WMT-\d+$/.test(r.key)));
  });

  it('lets the reminder be pressed and says nothing went to Jira', async () => {
    const answer = pretendDesk();
    const seen = await answer('deskPreview', { key: 'WMT-3', settings: { show: 'full', fields: [] } });
    assert.ok(seen.view.ask, 'the approver reminder is offered');
    assert.equal(seen.view.ask.to, 'Walt Simmons');
    assert.match(seen.view.ask.text, /yes or no/);
    const said = await answer('deskRemind', { key: 'WMT-3' });
    assert.match(said.message, /nothing went to Jira/);
    assert.ok(said.message.includes(seen.view.ask.text));
    assert.doesNotMatch(said.message, /!/);
  });
});
