// In-memory registry of live MCP transport sessions, each owned by the user
// who created it. Sessions are keyed by the transport's session id, but a
// lookup also requires the requesting user's id to match: a valid bearer
// token for one user must not be able to drive another user's session (and so
// reach another user's AnyList account) by presenting their Mcp-Session-Id.
//
// A session unused for `idleMs` is closed. Its client gets a 404 for the old
// id and starts a new session. The time counts from when its last request
// ended, so a long tool call (one waiting on the user, say) isn't cut off. An entry with `stream: true` (legacy SSE) is
// left open: its socket ends it.
export function createSessionStore({ idleMs } = {}) {
  const sessions = new Map();
  const timers = new Map();
  // Session id → requests on it still running.
  const active = new Map();

  function touch(id) {
    if (!idleMs || sessions.get(id).stream || active.has(id)) return;
    clearTimeout(timers.get(id));
    const timer = setTimeout(() => {
      const entry = sessions.get(id);
      sessions.delete(id);
      timers.delete(id);
      entry?.server.close().catch((err) => console.error(`Closing idle MCP session: ${err.message}`));
    }, idleMs);
    timer.unref();
    timers.set(id, timer);
  }

  return {
    set(id, entry) {
      sessions.set(id, entry);
      touch(id);
    },
    delete(id) {
      sessions.delete(id);
      active.delete(id);
      clearTimeout(timers.get(id));
      timers.delete(id);
    },
    // Return the session only if it exists and belongs to userId; otherwise
    // null, which callers treat the same as an unknown session. With `res`,
    // the session stays open until that response closes.
    get(id, userId, res) {
      const entry = sessions.get(id);
      if (!entry || entry.userId !== userId) return null;
      if (res) {
        active.set(id, (active.get(id) || 0) + 1);
        clearTimeout(timers.get(id));
        timers.delete(id);
        res.once("close", () => {
          const left = active.get(id) - 1;
          if (left > 0) return active.set(id, left);
          active.delete(id);
          if (sessions.has(id)) touch(id);
        });
      } else {
        touch(id);
      }
      return entry;
    },
  };
}
