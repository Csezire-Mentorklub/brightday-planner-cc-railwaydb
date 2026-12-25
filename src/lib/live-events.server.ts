// Tells a user's open pages that their planned blocks changed (e.g. a Google Calendar
// notification set a conflict flag), so the calendar and the bell refresh at once. This
// replaces Supabase Realtime: the app runs as one long-lived server, so the listeners are
// kept in memory. Only the event name is sent, never data; the page reloads what it needs
// through the usual, RLS-checked server functions.
//
// With more than one server instance, a page would only hear the events of its own instance;
// the app is deployed as a single Railway service, so that is not the case now.

type Listener = (event: "blocks") => void;

const listeners = new Map<string, Set<Listener>>();

export function subscribeLiveEvents(userId: string, listener: Listener): () => void {
  const set = listeners.get(userId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(userId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(userId);
  };
}

export function publishBlocksChanged(userId: string): void {
  for (const listener of listeners.get(userId) ?? []) {
    try {
      listener("blocks");
    } catch (error) {
      console.error("live events: a listener failed", error);
    }
  }
}

/** For tests: how many pages listen for this user. */
export function listenerCount(userId: string): number {
  return listeners.get(userId)?.size ?? 0;
}
