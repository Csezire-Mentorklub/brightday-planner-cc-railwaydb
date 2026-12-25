import { createServerFn } from "@tanstack/react-start";

import { requireAuth } from "@/lib/auth-middleware";

/** Deletes the signed-in user's account and, with it, all of their data. */
export const deleteAccount = createServerFn({ method: "POST" })
  .middleware([requireAuth])
  .handler(async ({ context }) => {
    // End the Google Calendar connection first, so nothing of it outlives the account.
    try {
      const { disconnectGoogleCalendarFor } = await import("@/lib/google-calendar.server");
      await disconnectGoogleCalendarFor(context.userId);
    } catch (error) {
      // A failed or revoked Google grant must not strand the account. The local
      // connection and channel rows go with the account below.
      console.error("deleteAccount: disconnecting Google Calendar failed", error);
    }

    const { deleteUserAccount } = await import("@/lib/account.server");
    try {
      await deleteUserAccount(context.userId);
    } catch (error) {
      console.error("deleteAccount: removing the account failed", error);
      throw new Error("Could not delete account");
    }
    return { ok: true };
  });
