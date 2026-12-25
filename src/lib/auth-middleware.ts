import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

// Server functions that act for the signed-in user. The browser sends the session cookie
// with every call; this reads it and hands the user's id on. Database access then goes
// through asUser(userId, ...) so that row-level security applies.
export const requireAuth = createMiddleware({ type: "function" }).server(async ({ next }) => {
  const request = getRequest();
  const { getSessionUserId } = await import("@/lib/auth.server");
  const userId = request?.headers ? await getSessionUserId(request.headers) : null;
  if (!userId) throw new Error("Unauthorized");
  return next({ context: { userId } });
});
