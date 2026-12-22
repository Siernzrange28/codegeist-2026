'use strict';

// Pure helpers for Atlassian Document Format (ADF). All extracted and built text is plain text.

const extractText = (node) => {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (typeof node !== 'object') return '';
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : '';
  if (node.type === 'mention') {
    const label = node.attrs?.text || '';
    return label.startsWith('@') ? label : `@${label}`.trim();
  }
  if (node.type === 'hardBreak') return '\n';
  if (!Array.isArray(node.content)) return '';
  const parts = node.content.map(extractText);
  if (node.type === 'doc') return parts.filter(Boolean).join('\n').trim();
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'blockquote') {
    return parts.join('');
  }
  return parts.join(' ');
};

// The words without the @names, spaces evened out. For telling two comments apart.
const plainWords = (node) => {
  const strip = (n) => (Array.isArray(n?.content)
    ? { ...n, content: n.content.filter((c) => c?.type !== 'mention').map(strip) } : n);
  return extractText(strip(node)).replace(/\s+/g, ' ').trim();
};

const extractQuote = (node, maxLength = 240) => {
  const flat = extractText(node).replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  if (flat.length <= maxLength) return flat;
  return `${flat.slice(0, maxLength - 3).trimEnd()}...`;
};

const hasMention = (node, accountId) => {
  if (!node || !accountId || typeof node !== 'object') return false;
  if (node.type === 'mention' && node.attrs?.id === accountId) return true;
  if (!Array.isArray(node.content)) return false;
  return node.content.some((child) => hasMention(child, accountId));
};

const endsWithQuestion = (node) => {
  const text = extractText(node).trim();
  return text.endsWith('?');
};

// A mention that asks for something, not one that only keeps someone in the loop.
const ASKING = /\b(?:please|can you|could you|need you to|waiting on you)\b/i;
const asksSomething = (node) => {
  const text = plainWords(node).replace(/https?:\/\/\S+/gi, '');
  return /[?¿]/.test(text) || ASKING.test(text);
};

const mentionNode = (user) => ({
  type: 'mention',
  attrs: {
    id: user.id,
    text: `@${user.name}`,
  },
});

const textNode = (text) => ({
  type: 'text',
  text: String(text),
});

const makeParagraph = (content) => ({
  type: 'doc',
  version: 1,
  content: [
    {
      type: 'paragraph',
      content,
    },
  ],
});

const buildReplyAdf = (text, mentionUser = null) => {
  const content = [];
  if (mentionUser?.id) {
    content.push(mentionNode(mentionUser));
    content.push(textNode(' '));
  }
  content.push(textNode(text));
  return makeParagraph(content);
};

// people: teammates who can move it on. Never the customer.
const buildNotMeAdf = (people = [], who = '') => {
  // Typed by staff, so it goes in as plain words, never as a mention or a link.
  const hint = who ? [textNode(` Who should have it: ${who}`)] : [];
  if (!people.length) {
    return makeParagraph([textNode("This one isn't mine. Can someone give it to the right person?"), ...hint]);
  }
  const names = people.flatMap((person, i) => (i ? [textNode(' '), mentionNode(person)] : [mentionNode(person)]));
  return makeParagraph([...names, textNode(" this one isn't mine. Can you give it to the right person?"), ...hint]);
};

module.exports = {
  asksSomething,
  buildNotMeAdf,
  buildReplyAdf,
  endsWithQuestion,
  extractQuote,
  extractText,
  hasMention,
  plainWords,
};
