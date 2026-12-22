'use strict';

const WORD = /[\p{L}\p{M}\p{N}]/u;

// Folded text plus, for every folded character, where it came from. Only spaces and curly quotes
// are forgiven: any other difference means the words were not said.
const fold = (value) => {
  let text = '';
  const starts = [];
  const ends = [];
  for (let i = 0; i < value.length; i += 1) {
    let char = value[i];
    if (/\s/.test(char)) {
      if (text.endsWith(' ')) {
        ends[ends.length - 1] = i + 1;
        continue;
      }
      char = ' ';
    } else if (/[\u2018\u2019\u201a\u201b]/.test(char)) char = "'";
    else if (/[\u201c\u201d\u201e\u201f]/.test(char)) char = '"';
    text += char;
    starts.push(i);
    ends.push(i + 1);
  }
  return { text, starts, ends };
};

// The quote as it stands in `source`, or null. It has to start and end on whole words.
function locate(source, quote) {
  if (typeof source !== 'string' || typeof quote !== 'string') return null;
  const needle = fold(quote.trim()).text;
  if (needle.length < 4 || needle.length > 600 || !WORD.test(needle)) return null;
  const hay = fold(source);
  for (let at = hay.text.indexOf(needle); at >= 0; at = hay.text.indexOf(needle, at + 1)) {
    const start = hay.starts[at];
    const end = hay.ends[at + needle.length - 1];
    const cutStart = WORD.test(source[start - 1] ?? '') && WORD.test(source[start]);
    const cutEnd = WORD.test(source[end - 1]) && WORD.test(source[end] ?? '');
    if (!cutStart && !cutEnd) return source.slice(start, end);
  }
  return null;
}

const wordCount = (text) => (String(text).match(/[\p{L}\p{N}']+/gu) ?? []).length;
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

module.exports = { locate, oneLine, wordCount };
