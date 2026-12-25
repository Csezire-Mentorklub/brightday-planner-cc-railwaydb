// Brings the database up to date: drizzle/bootstrap.sql, then every numbered file in
// drizzle/migrations/ that has not run yet (each in its own transaction, recorded in
// app_meta.applied_migrations). Railway runs it before each deploy (`bun run migrate`,
// pre-deploy command), with DATABASE_URL from the Postgres service. Locally the built-in
// database (PGlite) is migrated by the app itself, so this is only needed for a real Postgres.
import { connectPostgres } from "../src/lib/db/client.server";
import { readMigrationFiles, runMigrations } from "../src/lib/db/migrate.server";

const url = process.env["DATABASE_URL"];
if (!url) {
  console.error("migrate: DATABASE_URL must be set.");
  process.exit(1);
}

const connection = await connectPostgres(url);
try {
  await runMigrations(connection.migrationTarget, await readMigrationFiles(), (line) =>
    console.log(`migrate: ${line}`),
  );
  console.log("migrate: the database is up to date.");
} catch (error) {
  console.error("migrate: failed, nothing of the failing file was kept.", error);
  process.exitCode = 1;
} finally {
  await connection.close();
}
