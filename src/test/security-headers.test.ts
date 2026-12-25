import { describe, expect, it } from "vitest";

import {
  contentSecurityPolicy,
  securityHeaders,
  withSecurityHeaders,
} from "@/lib/security-headers";

function directive(csp: string, name: string): string[] {
  const part = csp.split("; ").find((d) => d.startsWith(`${name} `));
  return part ? part.split(" ").slice(1) : [];
}

describe("contentSecurityPolicy", () => {
  it("lets the page talk only to its own server and the leaked-password check", () => {
    const csp = contentSecurityPolicy({ dev: false });
    expect(directive(csp, "connect-src")).toEqual(["'self'", "https://api.pwnedpasswords.com"]);
  });

  it("refuses framing, plugins and foreign scripts", () => {
    const csp = contentSecurityPolicy({ dev: false });
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(directive(csp, "base-uri")).toEqual(["'self'"]);
  });

  it("allows the local hot-reload websockets only in development", () => {
    const dev = directive(contentSecurityPolicy({ dev: true }), "connect-src");
    const prod = directive(contentSecurityPolicy({ dev: false }), "connect-src");
    expect(dev).toContain("ws://127.0.0.1:*");
    expect(prod.some((source) => source.startsWith("ws:"))).toBe(false);
  });
});

describe("securityHeaders", () => {
  it("sends HSTS only outside development", () => {
    expect(securityHeaders({ dev: false })["Strict-Transport-Security"]).toBeDefined();
    expect(securityHeaders({ dev: true })["Strict-Transport-Security"]).toBeUndefined();
  });

  it("never sets an opener policy, which would break the Google consent window", () => {
    expect(securityHeaders({ dev: false })["Cross-Origin-Opener-Policy"]).toBeUndefined();
  });
});

describe("withSecurityHeaders", () => {
  it("adds the headers and keeps status, body and the route's own headers", async () => {
    const original = new Response("hello", {
      status: 201,
      headers: { "Content-Type": "text/plain", "X-Frame-Options": "SAMEORIGIN" },
    });
    const secured = withSecurityHeaders(original, securityHeaders({ dev: false }));
    expect(secured.status).toBe(201);
    expect(await secured.text()).toBe("hello");
    expect(secured.headers.get("Content-Type")).toBe("text/plain");
    expect(secured.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(secured.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(secured.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });
});
