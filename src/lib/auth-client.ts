// Sign-in from the browser: talks to the app's own /api/auth endpoints (Better Auth).
// The session is an http-only cookie, so no token is ever kept in the page.
import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();
