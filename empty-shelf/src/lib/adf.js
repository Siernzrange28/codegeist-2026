'use strict';

// Atlassian Document Format (ADF v1) builders for Empty Shelf Jira count requests and comments.
// Contains only shelf fields and counting steps:
// never raw free-text input, secrets, user contact details, or employer branding.
const { PIPE_SIZE, fmt16 } = require('./solver');

const text = (value, ...marks) => ({
  type: 'text',
  text: String(value),
  ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}),
});

const paragraph = (...content) => ({ type: 'paragraph', content });

const heading = (value) => ({ type: 'heading', attrs: { level: 3 }, content: [text(value)] });

const list = (type, items) => ({
  type,
  content: items.map((item) => ({ type: 'listItem', content: [paragraph(text(item))] })),
});

const partName = (bin) => {
  if (bin.item) return bin.label;
  return bin.close
    ? `Close pipe nipple (${fmt16(bin.n16)}", ${PIPE_SIZE}" nominal)`
    : `${bin.label}" pipe nipple (${PIPE_SIZE}" nominal)`;
};

const summaryFor = (bin) =>
  bin.item ? `Count bin ${bin.binId}: ${bin.label.toLowerCase()}` : `Count bin ${bin.binId}: ${bin.close ? 'close' : `${bin.label}"`} nipple, ${PIPE_SIZE}" pipe`;

// Read by someone walking to the shelf: what is wrong, what the customer needed, what to press.
const descriptionFor = ({ bin, recordedAtFlag, impactSummary, demo = true }) => ({
  type: 'doc',
  version: 1,
  content: [
    paragraph(text(`The shelf is empty. The system says ${recordedAtFlag}.`, 'strong')),
    ...(impactSummary ? [paragraph(text(impactSummary))] : []),
    list('bulletList', [
      `Bin ${bin.binId}`,
      partName(bin),
      `Stock stays at ${recordedAtFlag} until a person counts it`,
    ]),
    heading('Count it'),
    list('orderedList', [
      bin.item ? `Look in bin ${bin.binId} and around it.` : `Look in bin ${bin.binId} and in overstock.`,
      'None there? Press "Counted: 0" in Empty Shelf. Stock goes to 0 and this ticket closes.',
      `Back to ${recordedAtFlag} in the bin? Press "Restock to ${recordedAtFlag}". The bin is used again and this ticket closes.`,
    ]),
    paragraph(
      text(
        bin.item
          ? 'Demo closet: the stock is made up. No external inventory system was changed.'
          : `${demo ? 'Demo shelf: stock and prices are synthetic. ' : ''}No external inventory system was changed. ` +
            'Coupling and close nipple lengths are assumed, so physically verify one joint before cutting or selling the new build.',
        'em',
      ),
    ),
  ],
});

const resolutionCommentFor = ({ bin, outcome, commentToken, demo = true }) => {
  const isZero = outcome === 'confirmed_zero';
  return {
    type: 'doc',
    version: 1,
    content: [
      paragraph(text(isZero ? `Counted: 0 in bin ${bin.binId}.` : `Bin ${bin.binId} is restocked.`, 'strong')),
      paragraph(
        text(
          isZero
            ? 'A person checked the bin. Empty Shelf set its stock to 0 and skips it until it is restocked.'
            : `A person checked the bin. Empty Shelf set its stock back to ${bin.initialRecordedStock} and uses it again.`,
        ),
      ),
      list('bulletList', [
        `Outcome: ${outcome}`,
        ...(commentToken ? [`Reference: es-res-${commentToken}`] : []),
        `No external inventory system was changed${demo ? ' (synthetic demo shelf)' : ''}`,
      ]),
    ],
  };
};

module.exports = {
  descriptionFor,
  partName,
  resolutionCommentFor,
  summaryFor,
};
