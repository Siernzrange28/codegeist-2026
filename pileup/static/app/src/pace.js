'use strict';

// Asks Jira often while somebody is using the page, and rarely when it's only left open.
const BUSY_FOR = 3 * 60000;
const IDLE_GAP = 2 * 60000;

function pace() {
  let used = Date.now();
  let asked = Date.now();
  const inUse = () => { used = Date.now(); };
  for (const kind of ['pointerdown', 'keydown']) window.addEventListener(kind, inUse);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) inUse(); });
  return () => {
    const now = Date.now();
    if (document.hidden || (now - used > BUSY_FOR && now - asked < IDLE_GAP)) return false;
    asked = now;
    return true;
  };
}

module.exports = { pace };
