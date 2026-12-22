'use strict';

// Converts Jira v3 ADF nodes (or plain strings) to readable plain text.
function adfToPlainText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (typeof node !== 'object') return '';

  const { type, text, content } = node;
  if (type === 'text' && typeof text === 'string') return text;
  if (type === 'hardBreak') return '\n';
  if (type === 'mention' && node.attrs?.text) return String(node.attrs.text);
  if (type === 'emoji' && node.attrs?.shortName) return String(node.attrs.shortName);
  if (type === 'inlineCard' && node.attrs?.url) return String(node.attrs.url);

  if (!Array.isArray(content)) return '';
  const parts = content.map((child) => adfToPlainText(child));
  if (
    type === 'doc' ||
    type === 'blockquote' ||
    type === 'bulletList' ||
    type === 'orderedList' ||
    type === 'listItem'
  ) {
    return parts.filter(Boolean).join('\n');
  }
  if (type === 'paragraph' || type === 'heading' || type === 'codeBlock') {
    return parts.join('');
  }
  return parts.join(' ');
}

function normalizeText(value) {
  return adfToPlainText(value).replace(/\s+/g, ' ').trim();
}

function makeSnippet(value, maxLen = 140) {
  const clean = normalizeText(value);
  if (clean.length <= maxLen) return clean;
  const cut = clean.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const base = lastSpace >= Math.floor(maxLen * 0.6) ? cut.slice(0, lastSpace) : cut;
  return `${base.trimEnd()}…`;
}

function plainTextToAdf(text) {
  const normalized = String(text ?? '').replace(/\r\n/g, '\n');
  const paragraphs = normalized.split(/\n{2,}/);
  const content = paragraphs.map((block) => {
    const lines = block.split('\n');
    const inline = [];
    lines.forEach((line, index) => {
      if (line.length > 0) {
        inline.push({ type: 'text', text: line });
      }
      if (index < lines.length - 1) {
        inline.push({ type: 'hardBreak' });
      }
    });
    return {
      type: 'paragraph',
      content: inline.length > 0 ? inline : [{ type: 'text', text: '' }],
    };
  });
  return {
    version: 1,
    type: 'doc',
    content,
  };
}

module.exports = {
  adfToPlainText,
  makeSnippet,
  normalizeText,
  plainTextToAdf,
};
