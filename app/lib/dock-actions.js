'use strict';

// Duplicate IPC/clicks share one intent. Never queue a second toggle behind an
// activation: its new foreground would turn an accidental double click into a minimize.
function createDockActionGate() {
  const actions = new Map();
  return function run(path, job) {
    const key = String(path || '').toLowerCase(), now = Date.now();
    const current = actions.get(key);
    if (current && (current.pending || now - current.started < 250)) return current.promise;
    const entry = { started: now, pending: true };
    entry.promise = Promise.resolve().then(job).finally(() => { entry.pending = false; });
    actions.set(key, entry);
    if (actions.size > 150) for (const [id, old] of actions) if (!old.pending && now - old.started > 1000) actions.delete(id);
    return entry.promise;
  };
}

module.exports = { createDockActionGate };
