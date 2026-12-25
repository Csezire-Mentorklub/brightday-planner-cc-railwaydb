import { describe, expect, it } from "vitest";

import { shouldClearCache } from "@/lib/session-cache";

const A = "adb754be-0000-4000-8000-000000000001";
const B = "20636a14-0000-4000-8000-000000000002";

describe("shouldClearCache", () => {
  it("clears whenever the session ends, however it ended", () => {
    expect(shouldClearCache(A, null)).toBe(true);
  });

  it("clears when a different person signs in on the same tab", () => {
    expect(shouldClearCache(A, B)).toBe(true);
  });

  it("keeps the cache while it stays the same person", () => {
    expect(shouldClearCache(A, A)).toBe(false);
  });

  it("keeps the cache on the first session of the page", () => {
    expect(shouldClearCache(null, A)).toBe(false);
    expect(shouldClearCache(null, null)).toBe(false);
  });
});
