> [!IMPORTANT]
> This repository (`Csezire-Mentorklub/brightday-planner-cc-railwaydb`) is the
> Railway variant of `brightday-planner-cc` with **its own database**: a Railway
> PostgreSQL service, separate from the shared Supabase project of the other
> variants. It depends on no Supabase or Lovable service. A push to `main` deploys
> to Railway once the Railway service is connected. Avoid rewriting published git
> history (force pushing, or rebasing/amending/squashing pushed commits).

## Database and authentication

- **Database.** Plain PostgreSQL: on Railway the Postgres service
  (`DATABASE_URL`, postgres.js), locally and in tests a built-in PGlite database
  (`.data/pglite`, or in memory in tests) when `DATABASE_URL` is empty. The code is
  in `src/lib/db/`: `schema.ts` (Drizzle tables, the query builder), `client.server.ts`
  (connection, `asUser`, `asService`), `migrate.server.ts` (the migration runner).
- **Schema.** `drizzle/bootstrap.sql` first recreates what the migrations expect
  from Supabase: the roles `anon`, `authenticated` and `service_role` (BYPASSRLS),
  the `auth` schema, `auth.users` and `auth.uid()`. Then every
  `drizzle/migrations/NNNN_name.sql` runs once, each in its own transaction, recorded
  in `app_meta.applied_migrations`. Railway runs `bun run migrate`
  (`scripts/migrate.ts`) as the pre-deploy command; the local PGlite database
  migrates itself on start. Change the schema with a new, numbered migration and
  never edit one that has already run. Numbers 0011 and 0012 are gaps (they only
  scheduled jobs on Supabase). No other variant shares this database.
- **Who may see what.** Row-level security does the per-user isolation, as on
  Supabase. `asUser(userId, fn)` runs `fn` in a transaction as the `authenticated`
  role with `auth.uid()` set to the user; `asService(fn)` runs as `service_role`
  (scheduled jobs, unsubscribe, Google connections). The owner connection (`getDb()`)
  is only for sign-in (Better Auth) and deleting an account.
- **Authentication.** Better Auth (`src/lib/auth.server.ts`, routes under
  `/api/auth/*`, browser client `src/lib/auth-client.ts`): email and password with
  a confirmation link, password reset by emailed link, and Google sign-in. Its tables
  live in the `auth` schema (migration 0014: `users`, `sessions`, `accounts`,
  `verifications`), which no app role may read. Sessions are cookies signed with
  `BETTER_AUTH_SECRET`; links and the Google return use `SITE_URL`. Server functions
  get the signed-in user from `requireAuth` (`src/lib/auth-middleware.ts`). Locally
  without `RESEND_API_KEY` the confirmation and reset links are printed to the dev
  server log instead of being emailed.

## Services and settings

All settings are environment variables: `.env.local` locally, the Railway
service's Variables in production. `.env.example` lists them without values.

- **Hosting.** Railway (Railpack, detected from `bun.lock`) runs `bun run build`
  (`vite build`, Nitro `node-server` preset in `vite.config.ts`), then
  `bun run migrate` (pre-deploy), and starts one always-on server with
  `bun run start` (`.output/server/index.mjs`, listens on Railway's `PORT`).
  Railway's healthcheck path is `/api/public/health` (a plain 200, no data).
  **One instance only:** live updates (`/api/live`, server-sent events, in
  `src/lib/live-events.server.ts`) are passed around in memory, so a second replica
  would miss the other's changes.
- **Email.** The sign-in emails (confirmation, password reset: template
  `auth-link`) and the daily summary are sent through Resend
  (`src/lib/email-templates/send-email.ts`, `RESEND_API_KEY`, `EMAIL_FROM`).
  Every email carries a signed unsubscribe link (`src/lib/unsubscribe-token.ts`,
  `UNSUBSCRIBE_SECRET`): the `/unsubscribe` page asks for a click, and
  `/api/public/unsubscribe` (POST only) turns `profiles.digest_enabled` off.
- **Scheduled jobs.** `/api/public/jobs/*` take `Authorization: Bearer
  <CRON_SECRET>`. Two Railway cron services run `bun run trigger-job`
  (`scripts/trigger-job.ts`, `JOB_URL`, `CRON_SECRET`; schedules in UTC):
  `daily-summary` every hour and `google-calendar-channels` once a day. This
  database has its own users, so it does not clash with the other variants' jobs.
- **Google Calendar.** The app's own OAuth client (`src/lib/google-oauth.server.ts`,
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`): signed `state`, offline access,
  the refresh token stored encrypted with `APP_USER_CONNECTION_KEY_SECRET` in
  `app_user_connections`; access tokens live in memory only. The redirect URI
  `<app address>/api/oauth/google/return` must be listed in Google Cloud for
  each address, next to Google sign-in's `<app address>/api/auth/callback/google`
  (the same OAuth client serves both). Push channels are stored in
  `google_calendar_channels_by_app` with `app = 'railwaydb'`.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated (for example `src/routeTree.gen.ts`). `src/lib/db/types.ts` (row types
  the pages use) and `src/lib/db/schema.ts` follow the migrations: update both by
  hand after a migration.
- **Secrets.** Do not put secret values in the repo. `.env.local` is ignored by
  git and stays that way; production secrets live in the Railway service's Variables.

## Running locally

Run the dev server with Bun on port 8080 (`bun run dev`) and open
`http://localhost:8080` (sign-in trusts that address, not `127.0.0.1`). No
database setup: PGlite keeps its data in `.data/pglite`; delete the folder for a
fresh start. Bun's server-side
`navigator` has no `language`; `src/i18n/index.ts` reads it only through
`browserLanguage()`, so no preload shim is needed. A production build runs
with `bun run build` and `bun run start`. On the P: drive (exFAT) the last
Nitro step of `vite build` fails (`EISDIR` on `readlink`); build from a copy
on an NTFS drive to check it locally. Railway (Linux) is not affected.

## Project rules

- All user-facing text lives in `src/i18n/en.ts` and `src/i18n/hu.ts`; components read it with `useI18n()`. Why: the UI must stay fully bilingual.
- Signed-in pages live under `src/routes/_authenticated/` and read/write through the server functions in `src/lib/todo-data.functions.ts` (inputs checked by the zod schemas in `src/lib/todo-inputs.ts`), which run every query inside `asUser` (queries in `src/lib/todo-data.server.ts`); `asService` is only for the scheduled jobs, the email unsubscribe and Google connections, and the owner connection only for sign-in and account deletion. Why: per-user isolation is enforced in the database, not in app code.
- Task ordering, overdue, countdown and duration rules live in `src/lib/ranking.ts` with tests in `src/test/ranking.test.ts`. Why: one tested source for the sorting rules.
- A list's color reaches its children through the `lc-<color>` wrapper class and the `--lc*` CSS variables in `src/styles.css`. Why: tasks inherit their list's color without per-component color code.
- Repeat rules live in `src/lib/recurrence.ts` (tests in `src/test/recurrence.test.ts`); closing an occurrence (completed, skipped, missed) always goes through the `advance_recurring_task` database function. Why: one atomic step shared by the browser and the scheduled job.
- The notification center is computed from open tasks in `src/lib/notifications.ts`; "read" is one timestamp on the profile, with no notifications table. Why: notices can never drift from the tasks.
- The daily email is sent by the hourly scheduled route `/api/public/jobs/daily-summary` (logic in `src/lib/daily-summary.server.ts`), which picks users by their own hour and time zone. Why: one schedule serves every time zone.
- Whether a summary is due is decided by `summaryDue` in `src/lib/recurrence.ts` (tests in `src/test/daily-summary.test.ts`), and a profiles trigger converts the last-sent day when the time zone changes. Why: one summary per day survives time zone changes.

- Calendar planning rules live in `src/lib/planner.ts` with tests in `src/test/planner.test.ts`; planned blocks go through the data server functions under RLS, while Google calls use authenticated server functions and encrypted per-user connection storage. Why: approvals persist only private task time, and provider credentials never reach the browser.
- Google events are read only in `src/lib/google-calendar.server.ts` (pure rules in `src/lib/google-events.ts`, tests in `src/test/google-events.test.ts`) and live in memory only; the database holds just the push channel (`google_calendar_channels_by_app`, server only) and `time_blocks.google_conflict_at`. Why: no Google event data may be stored or logged.
- Google is never polled: the client query has no interval or focus refetch, changes arrive at `/api/public/google-calendar/push`, and the daily route `/api/public/jobs/google-calendar-channels` renews channels. Why: calls happen only on the user's actions and on push notifications.
- A migration that creates a table always includes, for that table: `GRANT` only to the roles that need it (only the operations and columns they use; `anon` gets nothing unless a page works signed out), `ALTER TABLE … ENABLE ROW LEVEL SECURITY`, and its policies. Why: migration 0007 revokes broad access, and a new table without these is either open to everyone or unusable.
- Every per-user table's `user_id` references `public.profiles(id) ON DELETE CASCADE`, and Google server functions call `requireExistingAccount` (`src/lib/account.server.ts`). Deleting an account deletes its `auth.users` row, which cascades to everything. Why: a request that is under way while the account is deleted must not save or connect anything for it.
- Addresses handed to an outside service as a return target come from `appOriginFor` / `trustedAppOrigin` in `src/lib/app-origin.ts` (tests in `src/test/app-origin.test.ts`): `SITE_URL`, Railway's own public domain (`RAILWAY_PUBLIC_DOMAIN`), and a custom domain added through the `APP_TRUSTED_ORIGINS` setting; localhost only off Railway; behind Railway's proxy the request's http address becomes https only through `X-Forwarded-Proto` (`visitorRequestUrl`). Why: the request's own host is named by the caller.
- A migration may use only what `drizzle/bootstrap.sql` and plain PostgreSQL provide (no Supabase extensions, `pg_cron`, `storage` or `realtime` schemas); test it with `src/test/db-rls.test.ts`, which runs every migration on PGlite. The database tests reach PGlite through postgres.js over a local socket (`src/test/db-helpers.ts`), the driver Railway uses; keep it that way, since the direct PGlite driver accepts values (such as a `Date` for a timestamp) that postgres.js does not. Why: the same files must run on Railway Postgres and in the local database.
