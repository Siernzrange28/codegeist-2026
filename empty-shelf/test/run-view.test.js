'use strict';

// The drawing has to be true: the pipe ends where the tape says, and tags never cover each other.
const test = require('node:test');
const assert = require('node:assert/strict');

const { layoutTags, planRun, tapeSteps } = require('../static/empty-shelf/src/run-view');
const { binPicture } = require('../static/empty-shelf/src/bin-view');
const { COUPLING16, createInitialState, evaluateState, fmt16 } = require('../src/lib/solver');

const builds = [];
for (let n16 = 18; n16 <= 960; n16 += 1) {
  const state = createInitialState();
  const ev = evaluateState({ requestText: `${fmt16(n16)} inches`, bins: state.bins });
  if (ev.current?.best) builds.push({ n16, build: ev.current.best });
}

test('an exact pipe ends on the length asked for, at phone and desktop width', () => {
  assert.ok(builds.length > 100, `${builds.length} builds checked`);
  for (const width of [320, 390, 728, 1280]) {
    for (const { n16, build } of builds) {
      const plan = planRun({ build, target16: n16, coupling16: COUPLING16, width });
      assert.ok(Math.abs(plan.endX - plan.targetX) < 0.01, `${fmt16(n16)} at ${width}`);
      const last = plan.pieces.at(-1);
      assert.ok(Math.abs(last.x + last.w - plan.endX) < 0.01);
      assert.ok(plan.endX < width - 20);
      assert.equal(plan.joints.length, build.pieces.length - 1);
    }
  }
});

test('tags over short pieces are pushed apart and stay on the page', () => {
  for (const width of [320, 390, 1280]) {
    for (const { n16, build } of builds) {
      const plan = planRun({ build, target16: n16, coupling16: COUPLING16, width });
      const { tags, font } = layoutTags(plan, plan.pieces.map((p) => (p.close ? 'cerrado' : `${p.label}"`)));
      assert.ok(font >= 11, `${fmt16(n16)} at ${width} lettering ${font}px`);
      tags.forEach((t, i) => {
        assert.ok(t.x - t.w / 2 >= 1.5 && t.x + t.w / 2 <= width - 1.5, `${fmt16(n16)} at ${width} off the page`);
        if (i) assert.ok(t.x - t.w / 2 - (tags[i - 1].x + tags[i - 1].w / 2) > 0.5, `${fmt16(n16)} at ${width} overlap`);
      });
    }
  }
});

test('tape numbers keep their distance, and a bin picture shows its stock', () => {
  for (const ppi of [1, 3, 17, 58]) assert.ok(tapeSteps(ppi).number * ppi >= 26, `at ${ppi}`);
  assert.deepEqual(binPicture(192, 0), { x: '0%', y: '100%' });
  assert.deepEqual(binPicture(48, 6), { x: '50%', y: '50%' });
  assert.deepEqual(binPicture(18, 20), { x: '100%', y: '0%' });
});
