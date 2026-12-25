// A fresh in-memory database for a test file, migrated like production.
import { sql } from "drizzle-orm";

import { connectPglite, setConnectionForTests } from "@/lib/db/client.server";
import { readMigrationFiles, runMigrations } from "@/lib/db/migrate.server";

export async function freshDatabase() {
  const connection = await connectPglite();
  await runMigrations(connection.migrationTarget, await readMigrationFiles());
  setConnectionForTests(connection);
  return connection;
}

/** A user as the sign-in library would create one (the trigger adds the profile). */
export async function createUser(
  db: Awaited<ReturnType<typeof freshDatabase>>["db"],
  email: string,
): Promise<string> {
  const rows = await db.execute<{ id: string }>(
    sql`insert into auth.users (email, email_verified) values (${email}, true) returning id`,
  );
  const list = Array.isArray(rows) ? rows : (rows as { rows: { id: string }[] }).rows;
  return list[0]!.id;
}
