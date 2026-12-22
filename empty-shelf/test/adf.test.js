'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Ajv = require('ajv');

const adfSchema = require('@atlaskit/adf-schema/dist/json-schema/v1/full.json');
const { descriptionFor, resolutionCommentFor, summaryFor } = require('../src/lib/adf');
const { SYNTHETIC_CATALOG, describeTargetImpact } = require('../src/lib/solver');

const { $schema, ...schema } = adfSchema;
const validate = new Ajv({ strict: false }).compile(schema);

const textOf = (node) => (node.text ?? '') + (node.content ?? []).map(textOf).join('');

test('every catalog bin produces valid ADF count request descriptions and resolution comments', () => {
  const bins = SYNTHETIC_CATALOG.map((c) => ({
    ...c,
    initialRecordedStock: c.recordedStock,
    observedStatus: c.label === '3' ? 'empty_unverified' : 'stocked',
  }));
  const impactSummary = describeTargetImpact(bins, 320);

  for (const bin of SYNTHETIC_CATALOG) {
    assert.ok(summaryFor(bin).includes(bin.binId));
    {
      const desc = descriptionFor({
        bin,
        recordedAtFlag: bin.recordedStock,
        impactSummary,
      });
      assert.ok(validate(desc), `${bin.binId}: ${JSON.stringify(validate.errors?.slice(0, 2))}`);
      const fullText = textOf(desc);
      assert.ok(fullText.length < 32767);
      assert.match(fullText, /synthetic/i);
      assert.match(fullText, /No external inventory/i);
      assert.match(fullText, /physically verify/i);
      assert.ok(!/home\s*depot/i.test(fullText));
      assert.ok(!/astm/i.test(fullText), 'no unsupported ASTM claims in ADF');
      assert.ok(!/@[\w.-]+\.\w{2,}/.test(fullText), 'no email/contact addresses in ADF');

      for (const outcome of ['confirmed_zero', 'restocked']) {
        const comment = resolutionCommentFor({
          bin: { ...bin, initialRecordedStock: bin.recordedStock },
          outcome,
        });
        assert.ok(validate(comment), `${bin.binId}/${outcome}: ${JSON.stringify(validate.errors?.slice(0, 2))}`);
        assert.match(textOf(comment), new RegExp(outcome));
      }
    }
  }
});

test('ADF schema validator rejects malformed documents', () => {
  assert.equal(validate({ type: 'doc', version: 1, content: [{ type: 'invalidNode' }] }), false);
});
