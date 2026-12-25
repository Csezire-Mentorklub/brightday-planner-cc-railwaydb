// Applies drizzle/bootstrap.sql and then drizzle/migrations/NNNN_*.sql in order, each once,
// each in its own transaction, and records them in app_meta.applied_migrations. Used by
// `bun run migrate` (Railway's pre-deploy step), by the local PGlite database on first use,
// and by the tests.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export type MigrationFile = { name: string; sql: string };

/** One transaction: `exec` runs a whole SQL file, `query` one statement with parameters. */
export type MigrationTx = {
  exec(sql: string): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
};

export type MigrationTarget = {
  transaction<T>(fn: (tx: MigrationTx) => Promise<T>): Promise<T>;
};

export const BOOTSTRAP_NAME = "bootstrap";

/** The migrations in a repository checkout: bootstrap first, then the numbered files. */
export async function readMigrationFiles(root = process.cwd()): Promise<MigrationFile[]> {
  const dir = path.join(root, "drizzle", "migrations");
  const names = (await readdir(dir)).filter((n) => /^\d{4}_[a-z0-9_]+\.sql$/.test(n)).sort();
  const bootstrap = await readFile(path.join(root, "drizzle", "bootstrap.sql"), "utf8");
  const numbered = await Promise.all(
    names.map(async (n) => ({
      name: n.replace(/\.sql$/, ""),
      sql: await readFile(path.join(dir, n), "utf8"),
    })),
  );
  return [{ name: BOOTSTRAP_NAME, sql: bootstrap }, ...numbered];
}

// Any fixed number; every runner takes the same lock, so two deploys never migrate at once.
const LOCK_KEY = 7_311_204_525;

/** Applies the files not applied yet. Returns the names it applied. */
export async function runMigrations(
  target: MigrationTarget,
  files: MigrationFile[],
  log: (line: string) => void = () => {},
): Promise<string[]> {
  await target.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
    await tx.exec(`
      CREATE SCHEMA IF NOT EXISTS app_meta;
      REVOKE ALL ON SCHEMA app_meta FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS app_meta.applied_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);
  });

  const applied: string[] = [];
  for (const file of files) {
    const done = await target.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
      const rows = await tx.query(
        "SELECT 1 AS found FROM app_meta.applied_migrations WHERE name = $1",
        [file.name],
      );
      if (rows.length > 0) return false;
      await tx.exec(file.sql);
      await tx.query("INSERT INTO app_meta.applied_migrations (name) VALUES ($1)", [file.name]);
      return true;
    });
    if (done) {
      applied.push(file.name);
      log(`migrate: applied ${file.name}`);
    }
  }
  return applied;
}
