'use strict';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]*-\d+$/;
const VALID_KINDS = new Set(['approve', 'answer', 'unblock', 'reply']);
const VALID_ACTIONS = new Set(['approve', 'decline', 'reply', 'done', 'later', 'notme', 'undo']);
const ITEM_ID_RE = /^[a-zA-Z0-9:._-]{1,180}$/;

class InputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InputError';
  }
}

const isValidIssueKey = (value) => typeof value === 'string' && ISSUE_KEY_RE.test(value);

const requireIssueKey = (value) => {
  if (!isValidIssueKey(value)) {
    throw new InputError('That ticket key is not valid. Refresh the page and try again.');
  }
  return value;
};

const requireItemId = (value) => {
  if (typeof value !== 'string' || !ITEM_ID_RE.test(value)) {
    throw new InputError('That item could not be identified. Refresh the page and try again.');
  }
  return value;
};

const requireKind = (value) => {
  if (!VALID_KINDS.has(value)) {
    throw new InputError('That waiting item type is not supported. Refresh and try again.');
  }
  return value;
};

const requireAction = (value) => {
  if (!VALID_ACTIONS.has(value)) {
    throw new InputError('That action is not supported. Refresh the page and try again.');
  }
  return value;
};

const requireReplyText = (value, maxLength = 2000) => {
  if (typeof value !== 'string') {
    throw new InputError('Write a short message before sending your reply.');
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new InputError('Write a short message before sending your reply.');
  }
  if (trimmed.length > maxLength) {
    throw new InputError(`Keep your reply under ${maxLength} characters and try again.`);
  }
  return trimmed;
};

// "Who should have it?" is optional. Plain words, one line, at most 80 characters.
const optionalWho = (value) => {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
};

const quoteJql = (value) => {
  const escaped = String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
};

const firstName = (displayName) => {
  if (typeof displayName !== 'string') return 'Someone';
  const cleaned = displayName.trim();
  if (!cleaned) return 'Someone';
  return cleaned.split(/\s+/)[0];
};

const toIsoString = (value, fallback = null) => {
  if (value === null || value === undefined) return fallback;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallback : value.toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
  }
  return fallback;
};

const isBotUser = (user) => user?.accountType === 'app';

const pickAvatar = (user) => {
  // The help desk part of Jira keeps them one level down.
  const urls = user?.avatarUrls ?? user?._links?.avatarUrls;
  if (!urls || typeof urls !== 'object') return null;
  return urls['48x48'] || urls['32x32'] || urls['24x24'] || urls['16x16'] || null;
};

const normalizePerson = (user) => {
  if (!user || typeof user.accountId !== 'string' || !user.accountId) return null;
  if (isBotUser(user)) return null;
  const name =
    typeof user.displayName === 'string' && user.displayName.trim()
      ? user.displayName.trim()
      : 'Someone';
  return {
    id: user.accountId,
    name,
    first: firstName(name),
    avatar: pickAvatar(user),
  };
};

module.exports = {
  ISSUE_KEY_RE,
  InputError,
  VALID_ACTIONS,
  VALID_KINDS,
  firstName,
  isBotUser,
  isValidIssueKey,
  normalizePerson,
  optionalWho,
  pickAvatar,
  quoteJql,
  requireAction,
  requireIssueKey,
  requireItemId,
  requireKind,
  requireReplyText,
  toIsoString,
};
