// The database tables as Drizzle sees them, for queries from server code. The SQL in
// drizzle/bootstrap.sql and drizzle/migrations/ is the source of truth: keep these in step
// with it (column names, nullability, defaults), never the other way round.
//
// Row values keep the shapes the app used with Supabase: snake_case keys, dates as
// "YYYY-MM-DD", times as "HH:MM:SS", and timestamps as ISO strings.
import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  date,
  integer,
  jsonb,
  pgSchema,
  pgTable,
  smallint,
  text,
  time,
  uuid,
} from "drizzle-orm/pg-core";

import type { Json } from "./types";

/** "2026-12-25 10:00:00.5+00" or a Date → "2026-12-25T10:00:00.500Z". */
export function toIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const text = String(value);
  const m =
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(
      text,
    );
  if (!m) return new Date(text).toISOString();
  let zone = m[3] ?? "Z";
  if (zone !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    zone = `${zone[0]}${digits.slice(0, 2)}:${digits.slice(2, 4) || "00"}`;
  }
  return new Date(`${m[1]}T${m[2]}${zone}`).toISOString();
}

/** timestamptz read as an ISO string (written as given). */
const timestamptz = customType<{ data: string; driverData: string | Date }>({
  dataType: () => "timestamp with time zone",
  fromDriver: toIsoTimestamp,
  // Better Auth hands over Date objects; postgres.js (through Drizzle) sends values as they are.
  // The type says string, but at run time it may be a Date.
  toDriver: (value) => {
    const given: unknown = value;
    return given instanceof Date ? given.toISOString() : value;
  },
});

const day = (name: string) => date(name, { mode: "string" });

// ---- auth schema (sign-in; Better Auth's models, camelCase keys as it expects) ----

const auth = pgSchema("auth");

export const users = auth.table("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().default(""),
  email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const sessions = auth.table("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  token: text("token").notNull(),
  expiresAt: timestamptz("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const accounts = auth.table("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamptz("access_token_expires_at"),
  refreshTokenExpiresAt: timestamptz("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

export const verifications = auth.table("verifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamptz("expires_at").notNull(),
  createdAt: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updatedAt: timestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

// ---- public schema (the app's data) ----

export const profiles = pgTable("profiles", {
  id: uuid("id").primaryKey(),
  plan: text("plan").notNull().default("free"),
  language: text("language"),
  last_list_id: uuid("last_list_id"),
  time_zone: text("time_zone"),
  digest_enabled: boolean("digest_enabled").notNull().default(true),
  digest_hour: smallint("digest_hour").notNull().default(7),
  digest_last_sent: day("digest_last_sent"),
  notifications_seen_at: timestamptz("notifications_seen_at")
    .notNull()
    .default(sql`now()`),
  // Defaults here only mark a column as optional on insert; the SQL default is what applies.
  availability: jsonb("availability")
    .$type<NonNullable<Json>>()
    .notNull()
    .default(sql`default`),
  daily_max_minutes: integer("daily_max_minutes").notNull().default(240),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const lists = pgTable("lists", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id")
    .notNull()
    .default(sql`auth.uid()`),
  name: text("name").notNull(),
  color: text("color").notNull().default("violet"),
  icon: text("icon").notNull().default("list"),
  position: integer("position").notNull().default(0),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const taskSeries = pgTable("task_series", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id")
    .notNull()
    .default(sql`auth.uid()`),
  frequency: text("frequency").notNull(),
  interval_days: integer("interval_days").notNull().default(1),
  weekdays: smallint("weekdays")
    .array()
    .notNull()
    .default(sql`'{}'`),
  month_day: smallint("month_day"),
  end_date: day("end_date"),
  missed_policy: text("missed_policy").notNull().default("stay"),
  active: boolean("active").notNull().default(true),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id")
    .notNull()
    .default(sql`auth.uid()`),
  list_id: uuid("list_id").notNull(),
  title: text("title").notNull(),
  importance: text("importance").notNull().default("medium"),
  deadline_date: day("deadline_date"),
  deadline_time: time("deadline_time"),
  duration_minutes: integer("duration_minutes"),
  notes: text("notes").notNull().default(""),
  type: text("type").notNull().default("normal"),
  completed: boolean("completed").notNull().default(false),
  completed_at: timestamptz("completed_at"),
  series_id: uuid("series_id"),
  series_base: jsonb("series_base").$type<Json>(),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const subtasks = pgTable("subtasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id")
    .notNull()
    .default(sql`auth.uid()`),
  task_id: uuid("task_id").notNull(),
  title: text("title").notNull(),
  done: boolean("done").notNull().default(false),
  duration_minutes: integer("duration_minutes"),
  deadline_date: day("deadline_date"),
  deadline_time: time("deadline_time"),
  notes: text("notes").notNull().default(""),
  position: integer("position").notNull().default(0),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const taskOccurrences = pgTable("task_occurrences", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id")
    .notNull()
    .default(sql`auth.uid()`),
  series_id: uuid("series_id").notNull(),
  task_id: uuid("task_id"),
  due_date: day("due_date").notNull(),
  status: text("status").notNull(),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const timeBlocks = pgTable("time_blocks", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id")
    .notNull()
    .default(sql`auth.uid()`),
  task_id: uuid("task_id").notNull(),
  subtask_id: uuid("subtask_id"),
  start_at: timestamptz("start_at").notNull(),
  end_at: timestamptz("end_at").notNull(),
  google_conflict_at: timestamptz("google_conflict_at"),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
});

export const appUserConnections = pgTable("app_user_connections", {
  id: uuid("id").primaryKey().defaultRandom(),
  user_id: uuid("user_id").notNull(),
  connector_id: text("connector_id").notNull(),
  connection_key_ciphertext: text("connection_key_ciphertext").notNull(),
  reconnect_required: boolean("reconnect_required").notNull().default(false),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updated_at: timestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
});

const channelColumns = {
  user_id: uuid("user_id").notNull(),
  channel_id: uuid("channel_id").notNull(),
  resource_id: text("resource_id").notNull(),
  token_hash: text("token_hash").notNull(),
  expires_at: timestamptz("expires_at").notNull(),
  checking_since: timestamptz("checking_since"),
  check_again: boolean("check_again").notNull().default(false),
  created_at: timestamptz("created_at")
    .notNull()
    .default(sql`now()`),
  updated_at: timestamptz("updated_at")
    .notNull()
    .default(sql`now()`),
};

export const googleCalendarChannelsByApp = pgTable("google_calendar_channels_by_app", {
  app: text("app").notNull(),
  ...channelColumns,
});
