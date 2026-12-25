// The app's database connection, server only.
//
// - DATABASE_URL set (Railway): PostgreSQL through postgres.js.
// - Otherwise, outside production: PGlite, an embedded PostgreSQL kept in PGLITE_DIR
//   (default .data/pglite), migrated on first use. Nothing to install for local work.
//
// Every query on behalf of a user runs through asUser(): one transaction with the role
// `authenticated` and auth.uid() set to that user, so the row-level security policies of the
// migrations decide what it may read and write. asService() runs as `service_role` (bypasses
// RLS, still limited by grants) for the scheduled jobs and Google push handling. The sign-in
// library uses the connection directly, as the database owner, for the auth schema only.
import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";

import { readMigrationFiles, runMigrations, type MigrationTarget } from "./migrate.server";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

type Connection = { db: Db; migrationTarget: MigrationTarget; close(): Promise<void> };

let connection: Promise<Connection> | undefined;

export async function connectPostgres(url: string): Promise<Connection> {
  const { default: postgres } = await import("postgres");
  const { drizzle } = await import("drizzle-orm/postgres-js");
  const client = postgres(url, {
    max: Number(process.env["DATABASE_POOL_SIZE"] ?? 10),
    // Railway's private network has no TLS; a public proxy address does.
    ssl:
      /\.railway\.internal(:\d+)?\//.test(url) || /localhost|127\.0\.0\.1/.test(url)
        ? false
        : "prefer",
    onnotice: () => {},
  });
  return {
    db: drizzle(client, { schema }) as unknown as Db,
    migrationTarget: {
      transaction: (fn) =>
        client.begin((t) =>
          fn({
            exec: async (text) => {
              await t.unsafe(text);
            },
            query: async (text, params = []) =>
              (await t.unsafe(text, params as never[])) as unknown as Record<string, unknown>[],
          }),
        ) as never,
    },
    close: () => client.end({ timeout: 5 }),
  };
}

/** An embedded database: in memory without `dataDir`, else kept in that folder. */
export async function connectPglite(dataDir?: string): Promise<Connection> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  await client.waitReady;
  return {
    db: drizzle(client, { schema }) as unknown as Db,
    migrationTarget: {
      transaction: (fn) =>
        client.transaction((t) =>
          fn({
            exec: async (text) => {
              await t.exec(text);
            },
            query: async (text, params = []) =>
              (await t.query<Record<string, unknown>>(text, params as unknown[])).rows,
          }),
        ),
    },
    close: () => client.close(),
  };
}

async function connect(): Promise<Connection> {
  const url = process.env["DATABASE_URL"];
  if (url) return connectPostgres(url);
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("DATABASE_URL is not set. Set it in the Railway service variables.");
  }
  const { mkdir } = await import("node:fs/promises");
  const dir = process.env["PGLITE_DIR"] ?? ".data/pglite";
  await mkdir(dir, { recursive: true });
  const local = await connectPglite(dir);
  await runMigrations(local.migrationTarget, await readMigrationFiles(), (line) =>
    console.info(`[db] ${line}`),
  );
  return local;
}

async function current(): Promise<Connection> {
  connection ??= connect().catch((error) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

export async function getDb(): Promise<Db> {
  return (await current()).db;
}

export async function getMigrationTarget(): Promise<MigrationTarget> {
  return (await current()).migrationTarget;
}

/** Tests: use this connection instead of the configured one. */
export function setConnectionForTests(next: Connection | undefined) {
  connection = next ? Promise.resolve(next) : undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Runs `fn` as the signed-in user: role `authenticated`, auth.uid() = userId, RLS on. */
export async function asUser<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!UUID.test(userId)) throw new Error("asUser: not a user id");
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('request.jwt.claim.sub', ${userId}, true)`);
    await tx.execute(sql`set local role authenticated`);
    return fn(tx);
  });
}

/** Runs `fn` as `service_role`: no RLS, but only what the migrations grant that role. */
export async function asService<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role service_role`);
    return fn(tx);
  });
}
