// Sign-in, server only: Better Auth on the app's own database (auth schema).
//
// - Email + password: the address must be confirmed before the first sign-in; reset links;
//   the password rules of src/lib/password.ts and the leaked-password check run here too,
//   so they hold even for requests that skip the app's pages.
// - Google: the same OAuth client as the Google Calendar connection (GOOGLE_CLIENT_ID /
//   GOOGLE_CLIENT_SECRET), returning to <app>/api/auth/callback/google.
// - Sessions: an http-only cookie. Server functions read it with getSessionUserId().
//
// Settings: BETTER_AUTH_SECRET (32+ random bytes, required in production), SITE_URL (the
// app's public address), RESEND_API_KEY / EMAIL_FROM for the emails.
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { haveIBeenPwned } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";

import type { Lang } from "@/i18n";
import { appTrustedOrigins, onRailway } from "@/lib/app-origin";
import { getDb, type Db } from "@/lib/db/client.server";
import * as schema from "@/lib/db/schema";
import { maskEmails, sendTemplateEmail } from "@/lib/email-templates/send-email";
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from "@/lib/password";

const LOCAL_URL = "http://localhost:8080";

/** The address Better Auth builds its links and Google return address from. */
export function authBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const site = env["SITE_URL"]?.replace(/\/+$/, "");
  if (site) return site;
  if (env["NODE_ENV"] === "production" || onRailway(env)) {
    throw new Error("SITE_URL is not set. Set it in the Railway service variables.");
  }
  return LOCAL_URL;
}

/** The email language: the account's saved choice, else the browser's, else Hungarian. */
async function emailLang(db: Db, userId: string, request: Request | undefined): Promise<Lang> {
  const [profile] = await db
    .select({ language: schema.profiles.language })
    .from(schema.profiles)
    .where(eq(schema.profiles.id, userId));
  if (profile?.language === "en" || profile?.language === "hu") return profile.language;
  const header = request?.headers.get("accept-language")?.toLowerCase() ?? "";
  return header.startsWith("en") ? "en" : "hu";
}

function isLocalRun(env: Record<string, string | undefined>): boolean {
  return env["NODE_ENV"] !== "production" && !onRailway(env);
}

async function sendLink(
  db: Db,
  kind: "verify" | "reset",
  user: { id: string; email: string },
  url: string,
  request: Request | undefined,
) {
  // A local run without Resend: the link goes to the dev server's log instead. Never on
  // Railway or in a production build, where a missing key is a configuration error.
  if (!process.env["RESEND_API_KEY"] && isLocalRun(process.env)) {
    console.info(`[auth] local run, no RESEND_API_KEY: ${kind} link: ${url}`);
    return;
  }
  try {
    await sendTemplateEmail("auth-link", user.email, {
      templateData: { kind, url, lang: await emailLang(db, user.id, request) },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[auth] ${kind} email not sent: ${maskEmails(message)}`);
    throw error;
  }
}

const WEAK_REASONS = { "auth.weakLength": "length", "auth.weakCharacters": "characters" } as const;

/** Refuses a new password that breaks the app's rules, with the reason the pages show. */
export function assertPasswordRules(password: unknown) {
  if (typeof password !== "string") return;
  const problem = newPasswordProblem(password);
  if (!problem) return;
  throw new APIError("BAD_REQUEST", {
    code: "WEAK_PASSWORD",
    message: "The password does not meet the requirements",
    reasons: [WEAK_REASONS[problem as keyof typeof WEAK_REASONS] ?? "length"],
  });
}

const NEW_PASSWORD_FIELD: Record<string, "password" | "newPassword"> = {
  "/sign-up/email": "password",
  "/reset-password": "newPassword",
  "/change-password": "newPassword",
};

export function createAuth(db: Db, env: Record<string, string | undefined> = process.env) {
  const baseURL = authBaseUrl(env);
  const local = !env["SITE_URL"] && baseURL === LOCAL_URL;
  const googleId = env["GOOGLE_CLIENT_ID"];
  const googleSecret = env["GOOGLE_CLIENT_SECRET"];

  return betterAuth({
    appName: "Teendők",
    baseURL,
    basePath: "/api/auth",
    secret: env["BETTER_AUTH_SECRET"],
    trustedOrigins: [...new Set([new URL(baseURL).origin, ...appTrustedOrigins(env)])],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    advanced: {
      database: { generateId: "uuid" },
      // Railway's proxy names the visitor in X-Forwarded-For; used for rate limits only.
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      sendResetPassword: async ({ user, url }, request) => {
        await sendLink(db, "reset", user, url, request);
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60,
      sendVerificationEmail: async ({ user, url }, request) => {
        await sendLink(db, "verify", user, url, request);
      },
    },
    socialProviders:
      googleId && googleSecret
        ? { google: { clientId: googleId, clientSecret: googleSecret, prompt: "select_account" } }
        : {},
    account: {
      accountLinking: { enabled: true, trustedProviders: ["google"] },
    },
    rateLimit: { enabled: !local, window: 60, max: 100 },
    plugins: [haveIBeenPwned()],
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const field = NEW_PASSWORD_FIELD[ctx.path];
        if (field) assertPasswordRules((ctx.body as Record<string, unknown> | undefined)?.[field]);
      }),
    },
    databaseHooks: {
      account: {
        create: {
          // Someone may have signed up with this address and a password, without ever
          // confirming it. When the real owner then signs in with Google, the accounts are
          // joined: drop that unconfirmed password so it cannot be used to get in.
          before: async (account) => {
            if (account.providerId !== "google") return;
            const [user] = await db
              .select({ verified: schema.users.emailVerified })
              .from(schema.users)
              .where(eq(schema.users.id, account.userId));
            if (user && !user.verified) {
              await db
                .delete(schema.accounts)
                .where(
                  and(
                    eq(schema.accounts.userId, account.userId),
                    eq(schema.accounts.providerId, "credential"),
                  ),
                );
            }
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Promise<Auth> | undefined;

export function getAuth(): Promise<Auth> {
  instance ??= getDb()
    .then((db) => createAuth(db))
    .catch((error) => {
      instance = undefined;
      throw error;
    });
  return instance;
}

/** Tests: start over with the current database connection. */
export function resetAuthForTests() {
  instance = undefined;
}

/** The signed-in user's id for a request, or null. */
export async function getSessionUserId(headers: Headers): Promise<string | null> {
  const auth = await getAuth();
  const session = await auth.api.getSession({ headers });
  return session?.user.id ?? null;
}
