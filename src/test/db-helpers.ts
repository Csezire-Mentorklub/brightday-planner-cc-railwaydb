// A fresh in-memory database for a test file, migrated like production. It is reached the
// way Railway's Postgres is, through postgres.js over the Postgres protocol (PGlite behind a
// local socket), so the tests also cover how that driver sends values.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { sql } from "drizzle-orm";

import { connectPostgres, setConnectionForTests } from "@/lib/db/client.server";
import { readMigrationFiles, runMigrations } from "@/lib/db/migrate.server";

export async function freshDatabase() {
  const pglite = await PGlite.create();
  const server = new PGLiteSocketServer({ db: pglite, host: "127.0.0.1", port: 0 });
  await server.start();
  const address = server.getServerConn();
  // PGlite serves one session at a time.
  process.env["DATABASE_POOL_SIZE"] = "1";
  const connection = await connectPostgres(`postgres://postgres:postgres@${address}/postgres`);
  await runMigrations(connection.migrationTarget, await readMigrationFiles());
  setConnectionForTests(connection);
  return {
    ...connection,
    async close() {
      await connection.close();
      await server.stop();
      await pglite.close();
    },
  };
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
