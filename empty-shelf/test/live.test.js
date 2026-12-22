'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { fromElsewhere, hearOthers, tellOthers } = require('../static/empty-shelf/src/bridge');

test('only a real nudge from another window makes the page look again', () => {
  assert.equal(fromElsewhere({ from: 'abc' }), true);
  assert.equal(fromElsewhere('{"from":"abc"}'), true);
  for (const junk of [null, undefined, '', '{', 4, {}, { from: 7 }]) assert.equal(fromElsewhere(junk), false);
});

test('outside Jira there is nobody to tell and nothing breaks', async () => {
  await tellOthers();
  await hearOthers(() => assert.fail('nobody is there'));
});
