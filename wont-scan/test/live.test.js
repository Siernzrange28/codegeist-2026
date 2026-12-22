'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { fromElsewhere, soon, tell } = require('../static/app/src/live');

test('only a real nudge from another window counts', () => {
  assert.equal(fromElsewhere({ from: 'abc' }), true);
  assert.equal(fromElsewhere('{"from":"abc"}'), true);
  for (const junk of [null, undefined, '', '{', 4, {}, { from: 7 }]) assert.equal(fromElsewhere(junk), false);
});

test('ten nudges at once are one reload', async () => {
  let runs = 0;
  const later = soon(() => { runs += 1; }, 15);
  for (let i = 0; i < 10; i += 1) later();
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(runs, 1);
});

test('outside Jira nothing is sent and nothing breaks', async () => {
  await tell('log');
  await tell('load');
});
