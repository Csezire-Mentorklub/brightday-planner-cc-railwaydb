// Read-only access to a user's primary Google Calendar, with the app's own OAuth client
// (src/lib/google-oauth.server.ts). The stored connection key is the user's refresh token.
// Events are only read (GET); the only other requests create and stop the push channel
// that tells us when the calendar changed. Nothing is created or changed in the calendar,
// and no event content, time or ID is ever stored or logged.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";

import { appOriginFor } from "@/lib/app-origin";
import {
  deleteConnectionKeyForUser,
  getConnectionForUser,
  getConnectionKeyForUser,
  markReconnectRequired,
} from "@/lib/appUserConnections.server";
import { decryptConnectionKey } from "@/lib/connectionKeyCrypto.server";
import { asService } from "@/lib/db/client.server";
import {
  appUserConnections,
  googleCalendarChannelsByApp as channels,
  profiles,
  tasks,
  timeBlocks,
} from "@/lib/db/schema";
import {
  forgetGoogleAccessToken,
  GOOGLE_CALENDAR_SCOPE,
  GoogleAuthError,
  googleAccessToken,
  revokeGoogleToken,
} from "@/lib/google-oauth.server";
import {
  busyEvents,
  conflictingBlockIds,
  errorReason,
  eventInterval,
  isRateLimited,
  withBackoff,
  zonedDayStart,
  type GoogleEvent,
  type RawGoogleEvent,
} from "@/lib/google-events";
import type { Interval } from "@/lib/planner";
import { publishBlocksChanged } from "@/lib/live-events.server";
import { safeTimeZone } from "@/lib/recurrence";

export type { GoogleEvent };

const GOOGLE_API = "https://www.googleapis.com";
// The connection is stored under this connector_id, and the push channel in
// google_calendar_channels_by_app under APP_NAME (migration 0013; the table was made for
// the shared database of the earlier variants, and one app name is all this one needs).
export const GOOGLE_CALENDAR_ID = "google_calendar";
export const APP_NAME = "railwaydb";
export const GOOGLE_CALENDAR_SCOPES = [GOOGLE_CALENDAR_SCOPE];

/** "busy" means Google kept asking us to slow down, even after retrying. */
export type GoogleState = "connected" | "disconnected" | "reconnect" | "busy" | "error";

type Outcome<T> = { state: "connected"; value: T } | { state: Exclude<GoogleState, "connected"> };

const MAX_PAGES = 4;
const DAY = 86_400_000;
const MAX_RANGE_MS = 62 * DAY;
const CHANNEL_TTL_SECONDS = 7 * 86_400;
const RENEW_BEFORE_MS = 2 * DAY;
const MAX_RENEWALS = 100;
const CHECK_STALE_MS = 60_000;
const PUSH_PATH = "/api/public/google-calendar/push";

/** One authorized request to the Google API, with a fresh access token. */
async function send(refreshToken: string, path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${await googleAccessToken(refreshToken)}`);
  return fetch(`${GOOGLE_API}${path}`, { ...init, headers });
}

/** One request to Google, retried with growing pauses when Google asks to slow down. */
async function call<T>(
  userId: string,
  key: string,
  path: string,
  init?: RequestInit,
): Promise<Outcome<T>> {
  let res: Response;
  try {
    res = await withBackoff(
      () => send(key, path, init),
      async (r) =>
        isRateLimited(
          r.status,
          await r
            .clone()
            .json()
            .catch(() => null),
        ),
    );
    if (res.status === 401) {
      // The access token in memory may have been revoked early: try once with a new one.
      forgetGoogleAccessToken(key);
      res = await send(key, path, init);
    }
  } catch (error) {
    if (error instanceof GoogleAuthError && error.reconnect) {
      // The refresh token was revoked or expired: the user has to grant access again.
      await markReconnectRequired(userId, GOOGLE_CALENDAR_ID);
      return { state: "reconnect" };
    }
    console.error(
      "Google Calendar: request not sent",
      error instanceof GoogleAuthError ? error.code : error,
    );
    return { state: "error" };
  }
  if (res.status === 401) {
    await markReconnectRequired(userId, GOOGLE_CALENDAR_ID);
    return { state: "reconnect" };
  }
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    if (isRateLimited(res.status, body)) return { state: "busy" };
    // Status and reason only: the response body is never logged.
    console.error(`Google Calendar request failed [${res.status}]: ${errorReason(body)}`);
    return { state: "error" };
  }
  const text = await res.text();
  return { state: "connected", value: (text ? JSON.parse(text) : null) as T };
}

interface EventPage {
  nextPageToken?: string;
  items?: RawGoogleEvent[];
}

/** Busy events of the primary calendar between two moments. */
async function fetchEvents(
  userId: string,
  key: string,
  from: string,
  to: string,
): Promise<Outcome<GoogleEvent[]>> {
  const events = new Map<string, GoogleEvent>();
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({
      timeMin: from,
      timeMax: to,
      singleEvents: "true",
      orderBy: "startTime",
      maxResults: "250",
      fields:
        "nextPageToken,items(id,summary,status,transparency,start,end,attendees(self,responseStatus))",
    });
    if (pageToken) query.set("pageToken", pageToken);
    const result = await call<EventPage>(
      userId,
      key,
      `/calendar/v3/calendars/primary/events?${query.toString()}`,
    );
    if (result.state !== "connected") return result;
    for (const event of busyEvents(result.value.items ?? [])) events.set(event.id, event);
    pageToken = result.value.nextPageToken;
    if (!pageToken) break;
    // Never plan around a silently incomplete busy calendar.
    if (page === MAX_PAGES - 1) return { state: "error" };
  }
  return { state: "connected", value: [...events.values()] };
}

async function timeZoneOf(userId: string): Promise<string> {
  const [row] = await asService((tx) =>
    tx.select({ time_zone: profiles.time_zone }).from(profiles).where(eq(profiles.id, userId)),
  );
  return safeTimeZone(row?.time_zone);
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The user's planned blocks of open tasks that end after `fromIso`. */
function openBlocksOf(userId: string, fromIso: string) {
  return and(
    eq(timeBlocks.user_id, userId),
    eq(tasks.completed, false),
    gt(timeBlocks.end_at, fromIso),
  );
}

/**
 * Sets or clears the conflict flag on the user's future blocks of open tasks inside a
 * freshly fetched range. Only the flag is written; the events stay in memory.
 * Returns true when a flag changed.
 */
async function reconcileConflicts(
  userId: string,
  fromMs: number,
  toMs: number,
  events: ReadonlyArray<GoogleEvent>,
): Promise<boolean> {
  const now = Date.now();
  const from = Math.max(fromMs, now);
  if (toMs <= from) return false;
  const rows = await asService((tx) =>
    tx
      .select({
        id: timeBlocks.id,
        start_at: timeBlocks.start_at,
        end_at: timeBlocks.end_at,
        google_conflict_at: timeBlocks.google_conflict_at,
      })
      .from(timeBlocks)
      .innerJoin(tasks, eq(timeBlocks.task_id, tasks.id))
      .where(
        and(
          openBlocksOf(userId, new Date(from).toISOString()),
          lt(timeBlocks.start_at, new Date(toMs).toISOString()),
        ),
      )
      .orderBy(asc(timeBlocks.start_at))
      .limit(1000),
  );
  if (rows.length === 0) return false;

  const zone = await timeZoneOf(userId);
  const busy = events
    .map((event) => eventInterval(event, (date) => zonedDayStart(date, zone)))
    .filter((slot): slot is Interval => slot !== null);
  const blocks = rows.map((row) => ({
    id: row.id,
    start: Math.max(Date.parse(row.start_at), now),
    end: Date.parse(row.end_at),
    flagged: row.google_conflict_at !== null,
  }));
  const hit = conflictingBlockIds(blocks, busy);
  const flag = blocks.filter((b) => hit.has(b.id) && !b.flagged).map((b) => b.id);
  // A block reaching outside the fetched range may overlap something we did not see.
  const clear = blocks
    .filter((b) => !hit.has(b.id) && b.flagged && b.start >= from && b.end <= toMs)
    .map((b) => b.id);

  await asService(async (tx) => {
    for (const ids of chunks(flag, 100)) {
      await tx
        .update(timeBlocks)
        .set({ google_conflict_at: new Date().toISOString() })
        .where(and(eq(timeBlocks.user_id, userId), inArray(timeBlocks.id, ids)));
    }
    for (const ids of chunks(clear, 100)) {
      await tx
        .update(timeBlocks)
        .set({ google_conflict_at: null })
        .where(and(eq(timeBlocks.user_id, userId), inArray(timeBlocks.id, ids)));
    }
  });
  const changed = flag.length + clear.length > 0;
  // Open pages of this user show the new flags at once (src/lib/live-events.server.ts).
  if (changed) publishBlocksChanged(userId);
  return changed;
}

/** Connection state from our own records: no request is sent to Google. */
export async function googleCalendarState(userId: string): Promise<GoogleState> {
  const connection = await getConnectionForUser(userId, GOOGLE_CALENDAR_ID);
  if (!connection) return "disconnected";
  return connection.reconnectRequired ? "reconnect" : "connected";
}

/**
 * The user's busy events between two moments, for display and planning in the browser.
 * Every fetch also checks the user's planned blocks in that range for overlaps.
 */
export async function googleCalendarEvents(
  userId: string,
  from: string,
  to: string,
): Promise<{ state: GoogleState; events: GoogleEvent[]; flagsChanged: boolean }> {
  const connection = await getConnectionForUser(userId, GOOGLE_CALENDAR_ID);
  if (!connection) return { state: "disconnected", events: [], flagsChanged: false };
  if (!connection.key) return { state: "reconnect", events: [], flagsChanged: false };
  const result = await fetchEvents(userId, connection.key, from, to);
  if (result.state !== "connected") return { state: result.state, events: [], flagsChanged: false };
  let flagsChanged = false;
  try {
    flagsChanged = await reconcileConflicts(userId, Date.parse(from), Date.parse(to), result.value);
  } catch (error) {
    console.error("Google Calendar: updating conflict flags failed", error);
  }
  return { state: "connected", events: result.value, flagsChanged };
}

// ---------------------------------------------------------------------------
// Push channel: Google tells us when the primary calendar changed.

/** The address Google sends its notifications to. */
export function pushAddress(request: Request): string {
  return `${appOriginFor(request)}${PUSH_PATH}`;
}

export function hashPushToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function pushTokenMatches(storedHash: string, token: string): boolean {
  const given = Buffer.from(hashPushToken(token), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return given.length === stored.length && timingSafeEqual(given, stored);
}

async function stopChannel(userId: string, key: string, channelId: string, resourceId: string) {
  try {
    await call<null>(userId, key, "/calendar/v3/channels/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: channelId, resourceId }),
    });
  } catch (error) {
    console.error("Google Calendar: stopping the push channel failed", error);
  }
}

interface Channel {
  resourceId?: string;
  expiration?: string;
}

const thisApp = eq(channels.app, APP_NAME);

async function channelOf(userId: string) {
  const [row] = await asService((tx) =>
    tx
      .select({ channel_id: channels.channel_id, resource_id: channels.resource_id })
      .from(channels)
      .where(and(thisApp, eq(channels.user_id, userId))),
  );
  return row ?? null;
}

/** Creates the user's push channel (replacing and stopping an earlier one). */
export async function startGoogleWatch(
  userId: string,
  key: string,
  address: string,
): Promise<boolean> {
  const old = await channelOf(userId);

  const channelId = randomUUID();
  const token = randomBytes(32).toString("base64url");
  const created = await call<Channel>(userId, key, "/calendar/v3/calendars/primary/events/watch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: channelId,
      type: "web_hook",
      address,
      token,
      params: { ttl: String(CHANNEL_TTL_SECONDS) },
    }),
  });
  if (created.state !== "connected") return false;
  const resourceId = created.value.resourceId;
  const expiresMs = Number(created.value.expiration);
  if (!resourceId || !Number.isFinite(expiresMs)) return false;

  const row = {
    channel_id: channelId,
    resource_id: resourceId,
    token_hash: hashPushToken(token),
    expires_at: new Date(expiresMs).toISOString(),
    checking_since: null,
    check_again: false,
    updated_at: new Date().toISOString(),
  };
  try {
    await asService((tx) =>
      tx
        .insert(channels)
        .values({ app: APP_NAME, user_id: userId, ...row })
        .onConflictDoUpdate({ target: [channels.app, channels.user_id], set: row }),
    );
  } catch (error) {
    console.error(
      "Google Calendar: saving the push channel failed",
      error instanceof Error ? error.message : error,
    );
    await stopChannel(userId, key, channelId, resourceId);
    return false;
  }
  if (old) await stopChannel(userId, key, old.channel_id, old.resource_id);
  return true;
}

/** Checks the user's future planned blocks against the calendar, in one request range. */
async function checkFutureBlocks(userId: string): Promise<void> {
  const connection = await getConnectionForUser(userId, GOOGLE_CALENDAR_ID);
  if (!connection?.key || connection.reconnectRequired) return;
  const key = connection.key;
  const now = Date.now();
  const future = openBlocksOf(userId, new Date(now).toISOString());
  const [firstRow, lastRow] = await asService(async (tx) => {
    const span = { start_at: timeBlocks.start_at, end_at: timeBlocks.end_at };
    const base = () =>
      tx
        .select(span)
        .from(timeBlocks)
        .innerJoin(tasks, eq(timeBlocks.task_id, tasks.id))
        .where(future);
    const [first] = await base().orderBy(asc(timeBlocks.start_at)).limit(1);
    const [last] = await base().orderBy(desc(timeBlocks.end_at)).limit(1);
    return [first, last] as const;
  });
  if (!firstRow || !lastRow) return;

  const from = Math.max(now, Date.parse(firstRow.start_at));
  const to = Math.min(Date.parse(lastRow.end_at), from + MAX_RANGE_MS);
  const result = await fetchEvents(
    userId,
    key,
    new Date(from).toISOString(),
    new Date(to).toISOString(),
  );
  if (result.state === "connected") {
    await reconcileConflicts(userId, from, to, result.value);
  } else if (result.state === "busy" || result.state === "error") {
    throw new Error(`Google Calendar check did not complete (${result.state})`);
  }
}

/**
 * Runs the check after a notification. Notifications that arrive while a check is
 * running are merged: they only ask the running check to look once more.
 */
async function recheckAfterPush(userId: string): Promise<void> {
  const mine = and(thisApp, eq(channels.user_id, userId));
  for (let round = 0; round < 3; round++) {
    const stale = new Date(Date.now() - CHECK_STALE_MS).toISOString();
    const claimed = await asService((tx) =>
      tx
        .update(channels)
        .set({ checking_since: new Date().toISOString(), check_again: false })
        .where(and(mine, or(isNull(channels.checking_since), lt(channels.checking_since, stale))))
        .returning({ user_id: channels.user_id }),
    );

    if (claimed.length === 0) {
      const asked = await asService((tx) =>
        tx
          .update(channels)
          .set({ check_again: true })
          .where(and(mine, gte(channels.checking_since, stale)))
          .returning({ user_id: channels.user_id }),
      );
      if (asked.length > 0) return;
      continue; // The running check just finished: take over.
    }

    let again = false;
    try {
      await checkFutureBlocks(userId);
    } finally {
      const released = await asService((tx) =>
        tx
          .update(channels)
          .set({ checking_since: null })
          .where(mine)
          .returning({ check_again: channels.check_again }),
      ).catch(() => []);
      again = released[0]?.check_again === true;
    }
    if (!again) return;
  }
}

/** Handles one notification from Google. Returns the HTTP status to answer with. */
export async function handleGooglePush(input: {
  channelId: string;
  token: string;
  resourceId: string;
  state: string;
}): Promise<number> {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID.test(input.channelId)) return 404;
  let channel: { user_id: string; resource_id: string; token_hash: string } | undefined;
  try {
    [channel] = await asService((tx) =>
      tx
        .select({
          user_id: channels.user_id,
          resource_id: channels.resource_id,
          token_hash: channels.token_hash,
        })
        .from(channels)
        .where(and(thisApp, eq(channels.channel_id, input.channelId))),
    );
  } catch {
    return 503;
  }
  if (!channel) return 404;
  if (!pushTokenMatches(channel.token_hash, input.token)) return 401;
  if (channel.resource_id !== input.resourceId) return 401;
  // The first message only confirms that the channel exists.
  if (input.state === "sync") return 200;
  try {
    await recheckAfterPush(channel.user_id);
  } catch (e) {
    console.error("Google Calendar: check after a notification failed", e);
    return 503; // Google sends the notification again later.
  }
  return 200;
}

/** Daily: renews channels that expire soon and creates missing ones. Counts only. */
export async function renewGoogleChannels(address: string) {
  const result = { checked: 0, renewed: 0, failed: 0 };
  const limit = new Date(Date.now() + RENEW_BEFORE_MS).toISOString();
  let lastId: string | null = null;
  pages: for (;;) {
    const after: string | null = lastId;
    const connections: { user_id: string; connection_key_ciphertext: string }[] = await asService(
      (tx) =>
        tx
          .select({
            user_id: appUserConnections.user_id,
            connection_key_ciphertext: appUserConnections.connection_key_ciphertext,
          })
          .from(appUserConnections)
          .where(
            and(
              eq(appUserConnections.connector_id, GOOGLE_CALENDAR_ID),
              eq(appUserConnections.reconnect_required, false),
              after ? gt(appUserConnections.user_id, after) : undefined,
            ),
          )
          .orderBy(asc(appUserConnections.user_id))
          .limit(100),
    );
    if (connections.length === 0) break;
    lastId = connections[connections.length - 1]?.user_id ?? null;

    const freshRows = await asService((tx) =>
      tx
        .select({ user_id: channels.user_id })
        .from(channels)
        .where(
          and(
            thisApp,
            inArray(
              channels.user_id,
              connections.map((c) => c.user_id),
            ),
            gte(channels.expires_at, limit),
          ),
        ),
    );
    const fresh = new Set(freshRows.map((c) => c.user_id));

    for (const connection of connections) {
      result.checked += 1;
      if (fresh.has(connection.user_id)) continue;
      if (result.renewed + result.failed >= MAX_RENEWALS) break pages;
      try {
        const key = decryptConnectionKey(connection.connection_key_ciphertext);
        const ok = await startGoogleWatch(connection.user_id, key, address);
        if (ok) result.renewed += 1;
        else result.failed += 1;
      } catch (e) {
        console.error("Google Calendar: renewing a push channel failed", e);
        result.failed += 1;
      }
    }
  }
  return result;
}

/** Unknown, revoked or expired grants have no live connection left to end. */
export function isAlreadyDisconnectedError(error: unknown): boolean {
  return error instanceof GoogleAuthError && (error.code === "invalid_token" || error.reconnect);
}

/** Stops the push channel, revokes the grant at Google and forgets both. */
export async function disconnectGoogleCalendarFor(userId: string): Promise<void> {
  const key = await getConnectionKeyForUser(userId, GOOGLE_CALENDAR_ID);
  const channel = await channelOf(userId);
  if (key && channel) await stopChannel(userId, key, channel.channel_id, channel.resource_id);
  await asService((tx) => tx.delete(channels).where(and(thisApp, eq(channels.user_id, userId))));
  if (key) {
    try {
      await revokeGoogleToken(key);
    } catch (error) {
      if (!isAlreadyDisconnectedError(error)) throw error;
    }
  }
  // A key this app cannot use (see appUserConnections.server.ts) is simply forgotten.
  await deleteConnectionKeyForUser(userId, GOOGLE_CALENDAR_ID);
  // Without a connection no overlap can be known any more.
  await asService((tx) =>
    tx
      .update(timeBlocks)
      .set({ google_conflict_at: null })
      .where(and(eq(timeBlocks.user_id, userId), isNotNull(timeBlocks.google_conflict_at))),
  );
  publishBlocksChanged(userId);
}
