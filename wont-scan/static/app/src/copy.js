'use strict';

// Called straight from the click: the browser only lets a tap write to the clipboard.
function copy(area, { clipboard = globalThis.navigator?.clipboard, doc = globalThis.document } = {}) {
  const byHand = () => {
    area.focus();
    area.setSelectionRange(0, area.value.length);
    return doc.execCommand('copy');
  };
  if (!clipboard?.writeText) return Promise.resolve(byHand());
  return clipboard.writeText(area.value).then(() => true, byHand);
}

module.exports = { copy };
