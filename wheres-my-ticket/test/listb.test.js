'use strict';

// Fix list B: the try-it page, pretend keys, pretend people, and one label for the dot.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { fakePage } = require('./helpers/fakedom');

fakePage();
const { pretendDesk } = require('../static/app/src/pretend');
const { deskPage } = require('../static/app/src/deskpage');
const { marker } = require('../static/app/src/tracker');
const { isRealJira } = require('../static/app/src/bridge');

const settle = () => new Promise((r) => setTimeout(r, 30));
const OTHER_APPS = ['Rosa Lind', 'Owen Pike', 'Mai Tran', 'Theo Marsh', 'Inez Cole', 'Hugo Baird',
  'Lena Fox', 'Amos Reed'];

async function pretendPage(inJira) {
  const host = document.createElement('main');
  const call = pretendDesk();
  deskPage(host, await call('deskLoad'), call, () => {}, { pretend: true, onPretend: () => {}, inJira });
  await settle();
  return host;
}

describe('pretend desk on the try-it page', () => {
  it('has no pretend banner and no way back to a desk that is not there', async () => {
    const host = await pretendPage(false);
    assert.equal(host.querySelector('.pretend'), null);
    assert.ok(!host.querySelectorAll('button').some((b) => b.textContent === 'Back to my desk'));
  });

  it('inside Jira still says it is pretend and offers the way back', async () => {
    const host = await pretendPage(true);
    assert.ok(host.querySelector('.pretend'));
    assert.ok(host.querySelectorAll('button').some((b) => b.textContent === 'Back to my desk'));
  });

  it('shows pretend ticket keys as plain text, not buttons', async () => {
    const host = await pretendPage(true);
    const keys = host.querySelectorAll('.key');
    assert.ok(keys.length > 0);
    assert.ok(keys.every((k) => k.tagName === 'SPAN'));
  });

  it('counts the faked bridge on the public page as outside Jira', () => {
    globalThis.__bridge = { callBridge: async () => ({}) };
    try {
      assert.equal(isRealJira({ moduleKey: 'desk-page', extension: {} }), false);
      assert.equal(isRealJira({ moduleKey: 'desk-page', cloudId: 'abc-123' }), true);
    } finally {
      delete globalThis.__bridge;
    }
    assert.equal(isRealJira({ cloudId: 'abc-123' }), false, 'no bridge at all');
  });
});

describe('pretend people', () => {
  it('uses nobody from the other apps', async () => {
    const call = pretendDesk();
    const data = await call('deskLoad');
    const seen = await Promise.all(data.rows.map((r) =>
      call('deskPreview', { key: r.key, settings: { show: 'full', fields: [] } })));
    const text = JSON.stringify([data, seen]);
    for (const name of OTHER_APPS) assert.ok(!text.includes(name), name);
  });
});

describe('the dot for this request', () => {
  it('says the same words on the customer page and in the desk preview', () => {
    const elapsed = 548 * 864e5;
    const open = { kind: 'waiting', elapsed };
    assert.equal(marker({ ...open, mine: true }), marker({ ...open, mine: false }));
    assert.equal(marker({ ...open, mine: true }), 'This one, 18 months in');
    const done = { kind: 'done', elapsed: 3 * 864e5 };
    assert.equal(marker({ ...done, mine: true }), marker({ ...done, mine: false }));
  });
});
