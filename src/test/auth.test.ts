// @vitest-environment node
// Better Auth on the own database: sign-up needs a confirmed address, the app's password
// rules hold on the server, and a new user gets a profile.
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuth, type Auth } from "@/lib/auth.server";
import { profiles, users } from "@/lib/db/schema";

import { freshDatabase } from "./db-helpers";

let connection: Awaited<ReturnType<typeof freshDatabase>>;
let auth: Auth;
const sent: { to: string; subject: string; html: string }[] = [];

const env = {
  NODE_ENV: "test",
  SITE_URL: "https://app.example.com",
  BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-123",
};

beforeAll(async () => {
  connection = await freshDatabase();
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://api.resend.com/")) {
        const body = JSON.parse(String(init?.body)) as {
          to: string[];
          subject: string;
          html: string;
        };
        sent.push({ to: body.to[0]!, subject: body.subject, html: body.html });
        return new Response(JSON.stringify({ id: "email-1" }), { status: 200 });
      }
      if (url.startsWith("https://api.pwnedpasswords.com/")) {
        return new Response("", { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
  auth = createAuth(connection.db, env);
}, 60_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await connection?.close();
});

beforeEach(() => {
  sent.length = 0;
});

function linkIn(html: string): string {
  const match = /href="([^"]*\/api\/auth\/verify-email[^"]*)"/.exec(html);
  if (!match?.[1]) throw new Error("no verification link");
  return match[1].replace(/&amp;/g, "&");
}

describe("email + password sign-in", () => {
  it("refuses a password that breaks the rules, with the reason", async () => {
    await expect(
      auth.api.signUpEmail({
        body: { email: "weak@example.com", password: "alllowercase1", name: "" },
      }),
    ).rejects.toMatchObject({ body: { code: "WEAK_PASSWORD", reasons: ["characters"] } });
  });

  it("sends a confirmation link and signs in only after it is used", async () => {
    await auth.api.signUpEmail({
      body: { email: "New.User@Example.com", password: "Correct-Horse-9", name: "" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("new.user@example.com");

    const [user] = await connection.db
      .select()
      .from(users)
      .where(eq(users.email, "new.user@example.com"));
    expect(user?.emailVerified).toBe(false);
    const [profile] = await connection.db.select().from(profiles).where(eq(profiles.id, user!.id));
    expect(profile).toBeDefined();

    await expect(
      auth.api.signInEmail({
        body: { email: "new.user@example.com", password: "Correct-Horse-9" },
      }),
    ).rejects.toMatchObject({ body: { code: "EMAIL_NOT_VERIFIED" } });

    const link = linkIn(sent.at(-1)!.html);
    const confirmed = await auth.handler(new Request(link));
    expect(confirmed.status).toBe(302);
    const cookie = confirmed.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("better-auth.session_token");

    const signedIn = await auth.api.signInEmail({
      body: { email: "new.user@example.com", password: "Correct-Horse-9" },
      asResponse: true,
    });
    expect(signedIn.status).toBe(200);
    const sessionCookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
    const session = await auth.api.getSession({ headers: new Headers({ cookie: sessionCookie }) });
    expect(session?.user.id).toBe(user!.id);
  });

  it("does not tell whether an address has an account when a reset is asked", async () => {
    const answer = await auth.api.requestPasswordReset({
      body: { email: "nobody@example.com", redirectTo: "https://app.example.com/reset-password" },
    });
    expect(answer.status).toBe(true);
    expect(sent).toHaveLength(0);
  });
});
