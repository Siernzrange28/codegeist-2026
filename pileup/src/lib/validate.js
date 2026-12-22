'use strict';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,19}$/;
const ATTEMPT_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}

function jqlQuote(value) {
  const str = String(value ?? '');
  return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function requireProjectKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!PROJECT_KEY_RE.test(key)) {
    throw new InputError('Open this app from a Jira project to see its tickets.');
  }
  return key;
}

function requireIssueKey(value, label = 'ticket key') {
  const key = typeof value === 'string' ? value.trim() : '';
  if (!ISSUE_KEY_RE.test(key)) {
    throw new InputError(`That ${label} does not look valid. Refresh and try again.`);
  }
  return key;
}

function optionalIssueKey(value) {
  if (value == null || value === '') return null;
  return requireIssueKey(value, 'ticket key');
}

function requireKeys(keys, { min = 1, max = 100 } = {}) {
  if (!Array.isArray(keys)) {
    throw new InputError('Select at least one ticket first.');
  }
  const seen = new Set();
  const clean = [];
  for (const raw of keys) {
    const key = requireIssueKey(raw);
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(key);
    }
  }
  if (clean.length < min) {
    throw new InputError(
      min === 1
        ? 'Select at least one ticket first.'
        : `Select at least ${min} tickets to continue.`,
    );
  }
  if (clean.length > max) {
    throw new InputError(`You can only update up to ${max} tickets at a time.`);
  }
  return clean;
}

function requireSendText(value, maxLen = 3000) {
  if (typeof value !== 'string') {
    throw new InputError('Write a reply before sending.');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new InputError('Write a reply before sending.');
  }
  if (trimmed.length > maxLen) {
    throw new InputError(`Keep your reply under ${maxLen} characters.`);
  }
  return trimmed;
}

function requireAttempt(value) {
  const id = typeof value === 'string' ? value.trim() : '';
  if (!ATTEMPT_ID_RE.test(id)) {
    throw new InputError('This send request is missing a valid attempt id. Try sending again.');
  }
  return id;
}

function cleanPileTitle(value) {
  if (typeof value !== 'string') return 'Untitled pile';
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return 'Untitled pile';
  return trimmed.slice(0, 200);
}

module.exports = {
  ATTEMPT_ID_RE,
  ISSUE_KEY_RE,
  InputError,
  PROJECT_KEY_RE,
  cleanPileTitle,
  jqlQuote,
  optionalIssueKey,
  requireAttempt,
  requireIssueKey,
  requireKeys,
  requireProjectKey,
  requireSendText,
};
