import { eq } from "drizzle-orm";

import { asService } from "@/lib/db/client.server";
import { profiles } from "@/lib/db/schema";

/**
 * A request that arrives while its account is being deleted may still pass the session
 * check. The profile goes with the account, so its absence means the account is gone.
 */
export async function requireExistingAccount(userId: string): Promise<void> {
  let found: { id: string }[];
  try {
    found = await asService((tx) =>
      tx.select({ id: profiles.id }).from(profiles).where(eq(profiles.id, userId)),
    );
  } catch (error) {
    console.error("requireExistingAccount: reading the profile failed", error);
    throw new Error("Could not verify the account");
  }
  if (found.length === 0) throw new Error("Unauthorized: this account no longer exists");
}

/**
 * Deletes the user's sign-in record. Everything else goes with it in the same statement:
 * sessions and sign-in methods (auth schema), and through the profile every list, task,
 * repeat rule, planned block, Google connection and push channel (ON DELETE CASCADE, see
 * migration 0006). Runs as the database owner: no app role may touch auth.users.
 */
export async function deleteUserAccount(userId: string): Promise<void> {
  const { getDb } = await import("@/lib/db/client.server");
  const { users } = await import("@/lib/db/schema");
  const db = await getDb();
  await db.delete(users).where(eq(users.id, userId));
}
