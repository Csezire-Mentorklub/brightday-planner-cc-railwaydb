// When the browser's cached data must be thrown away, so that one person's lists
// never show, even for a moment, to the next person signing in on the same tab.

/**
 * true when a session ended for any reason (sign-out button, another tab, expiry)
 * or the signed-in person changed; false while it stays the same person, and on
 * the first session the page sees.
 */
export function shouldClearCache(
  previousUserId: string | null,
  nextUserId: string | null,
): boolean {
  return previousUserId !== null && previousUserId !== nextUserId;
}
