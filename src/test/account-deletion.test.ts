import { beforeEach, describe, expect, it, vi } from "vitest";

import { safeInlineJson } from "@/lib/inline-json";

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  deleteUserAccount: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const builder = {
      middleware: () => builder,
      handler: (handler: unknown) => handler,
    };
    return builder;
  },
}));
vi.mock("@/lib/auth-middleware", () => ({ requireAuth: {} }));
vi.mock("@/lib/google-calendar.server", () => ({
  disconnectGoogleCalendarFor: mocks.disconnect,
}));
vi.mock("@/lib/account.server", () => ({ deleteUserAccount: mocks.deleteUserAccount }));

import { deleteAccount } from "@/lib/account.functions";

type DeleteAccountHandler = (input: { context: { userId: string } }) => Promise<{ ok: boolean }>;

describe("account deletion when Google disconnect fails", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteUserAccount.mockResolvedValue(undefined);
    mocks.disconnect.mockRejectedValue(new Error("Google unavailable"));
  });

  it("logs the failure and still deletes the account", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const handler = deleteAccount as unknown as DeleteAccountHandler;
    await expect(
      handler({ context: { userId: "00000000-0000-4000-8000-000000000001" } }),
    ).resolves.toEqual({ ok: true });

    expect(log).toHaveBeenCalledWith(
      "deleteAccount: disconnecting Google Calendar failed",
      expect.any(Error),
    );
    expect(mocks.deleteUserAccount).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    log.mockRestore();
  });
});

describe("inline OAuth JSON", () => {
  it("escapes every less-than sign without changing the parsed value", () => {
    const value = { error: '</script><script>alert("x")</script>' };
    const serialized = safeInlineJson(value);
    expect(serialized).not.toContain("<");
    expect(serialized).toContain("\\u003c/script>");
    expect(JSON.parse(serialized)).toEqual(value);
  });
});
