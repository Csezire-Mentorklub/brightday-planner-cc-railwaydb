import { createFileRoute } from "@tanstack/react-router";

// Better Auth's endpoints: sign-up, sign-in, sign-out, email confirmation, password reset,
// Google sign-in and its return (/api/auth/callback/google). See src/lib/auth.server.ts.
async function handle({ request }: { request: Request }): Promise<Response> {
  const { getAuth } = await import("@/lib/auth.server");
  return (await getAuth()).handler(request);
}

export const Route = createFileRoute("/api/auth/$")({
  server: { handlers: { GET: handle, POST: handle } },
});
