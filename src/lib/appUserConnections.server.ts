// Each user's encrypted connection handle for a connected service. Server only: no app
// role but service_role may read this table (migration 0007).
import { and, eq } from "drizzle-orm";

import { decryptConnectionKey, encryptConnectionKey } from "@/lib/connectionKeyCrypto.server";
import { asService } from "@/lib/db/client.server";
import { appUserConnections as connections } from "@/lib/db/schema";

/** The stored key, or null when it was encrypted with another secret: connect again. */
function usableKey(ciphertext: string): string | null {
  try {
    return decryptConnectionKey(ciphertext);
  } catch {
    return null;
  }
}

const of = (userId: string, connectorId: string) =>
  and(eq(connections.user_id, userId), eq(connections.connector_id, connectorId));

export async function saveConnectionKeyForUser(
  userId: string,
  connectorId: string,
  connectionAPIKey: string,
) {
  const row = {
    connection_key_ciphertext: encryptConnectionKey(connectionAPIKey),
    reconnect_required: false,
    updated_at: new Date().toISOString(),
  };
  await asService((tx) =>
    tx
      .insert(connections)
      .values({ user_id: userId, connector_id: connectorId, ...row })
      .onConflictDoUpdate({ target: [connections.user_id, connections.connector_id], set: row }),
  );
}

async function readConnection(userId: string, connectorId: string) {
  const [row] = await asService((tx) =>
    tx
      .select({
        connection_key_ciphertext: connections.connection_key_ciphertext,
        reconnect_required: connections.reconnect_required,
      })
      .from(connections)
      .where(of(userId, connectorId)),
  );
  return row ?? null;
}

export async function getConnectionKeyForUser(userId: string, connectorId: string) {
  const row = await readConnection(userId, connectorId);
  return row ? usableKey(row.connection_key_ciphertext) : null;
}

/** The stored handle and whether the user has to renew their access first. */
export async function getConnectionForUser(userId: string, connectorId: string) {
  const row = await readConnection(userId, connectorId);
  if (!row) return null;
  const key = usableKey(row.connection_key_ciphertext);
  return key
    ? { key, reconnectRequired: row.reconnect_required }
    : { key: null, reconnectRequired: true };
}

/** Remembers that this user's access must be renewed; cleared when they reconnect. */
export async function markReconnectRequired(userId: string, connectorId: string) {
  await asService((tx) =>
    tx.update(connections).set({ reconnect_required: true }).where(of(userId, connectorId)),
  );
}

export async function deleteConnectionKeyForUser(userId: string, connectorId: string) {
  await asService((tx) => tx.delete(connections).where(of(userId, connectorId)));
}
