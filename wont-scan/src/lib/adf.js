'use strict';

const text = (value) => ({ type: 'text', text: value });
const para = (value) => ({ type: 'paragraph', content: value ? [text(value)] : [] });
const heading = (value) => ({ type: 'heading', attrs: { level: 3 }, content: [text(value)] });
const bullets = (items) => ({
  type: 'bulletList',
  content: items.map((item) => ({ type: 'listItem', content: [para(item)] })),
});
const doc = (content) => ({ type: 'doc', version: 1, content });

function toText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return ' ';
  const inner = (node.content ?? []).map(toText).join('');
  return ['paragraph', 'heading'].includes(node.type) ? `${inner} ` : inner;
}

module.exports = { bullets, doc, heading, para, toText };
