import { createFileRoute } from "@tanstack/react-router";

import { verifyUnsubscribeToken } from "@/lib/unsubscribe-token";

// Turns the daily summary off for the user a signed token names. Mail apps call this for a
// one-click unsubscribe (RFC 8058); the /unsubscribe page calls it after the user confirms.
// Only POST changes anything, so link scanners that open the email's links do not.
export const Route = createFileRoute("/api/public/unsubscribe")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const token = new URL(request.url).searchParams.get("token") ?? "";
        const userId = await verifyUnsubscribeToken(process.env["UNSUBSCRIBE_SECRET"] ?? "", token);
        if (!userId) return Response.json({ ok: false }, { status: 400 });

        const { eq } = await import("drizzle-orm");
        const { asService } = await import("@/lib/db/client.server");
        const { profiles } = await import("@/lib/db/schema");
        try {
          await asService((tx) =>
            tx.update(profiles).set({ digest_enabled: false }).where(eq(profiles.id, userId)),
          );
        } catch (error) {
          console.error(
            "unsubscribe: could not turn the daily summary off",
            error instanceof Error ? error.message : error,
          );
          return Response.json({ ok: false }, { status: 500 });
        }
        return Response.json({ ok: true });
      },
    },
  },
});
