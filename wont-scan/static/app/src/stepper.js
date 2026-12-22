// One thing at a time on the saved card, and one send after the tapping stops. No DOM.
'use strict';

const WAIT = 600;

function stepper({ start, send, show, timers = globalThis }) {
  let shown = start;
  let sent = start;
  let timer = null;
  let off = false;
  let chain = Promise.resolve();

  // Sends, the photo and undo run in the order they were asked for.
  const run = (work) => {
    const done = chain.then(work);
    chain = done.catch(() => {});
    return done;
  };
  const cancel = () => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
  };
  const flush = () => {
    cancel();
    if (shown === sent) return chain;
    const n = shown;
    sent = n;
    return run(() => send(n));
  };
  const schedule = () => {
    cancel();
    if (shown !== sent) timer = timers.setTimeout(flush, WAIT);
  };

  return {
    run,
    flush,
    step(by) {
      if (off) return;
      shown = Math.min(200, Math.max(1, shown + by));
      show(shown);
      schedule();
    },
    // For undo: what wasn't sent yet never is.
    stop() {
      off = true;
      cancel();
    },
    resume() {
      off = false;
      schedule();
    },
  };
}

// Keeps the quick-pick counts true, so the busiest shippers stay first.
function bump(list, id, by) {
  const known = list.find((s) => s.id === id);
  if (known) known.month += by;
}

module.exports = { WAIT, bump, stepper };
