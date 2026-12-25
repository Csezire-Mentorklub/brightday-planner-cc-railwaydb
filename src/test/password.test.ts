import { describe, expect, it } from "vitest";

import { authErrorKeys, passwordFormProblem, passwordMode, weakPasswordKeys } from "@/lib/password";

describe("password mode", () => {
  it("lets Google-only accounts set a first password", () => {
    expect(passwordMode(["google"])).toBe("set");
    expect(passwordMode(undefined)).toBe("set");
  });

  it("asks email accounts to change their password", () => {
    expect(passwordMode(["credential"])).toBe("change");
    expect(passwordMode(["google", "credential"])).toBe("change");
  });
});

describe("password form", () => {
  const ok = {
    mode: "change" as const,
    current: "old-secret",
    next: "New-secret-42",
    confirm: "New-secret-42",
  };

  it("accepts a valid form", () => {
    expect(passwordFormProblem(ok)).toBeNull();
  });

  it("needs the current password only when changing", () => {
    expect(passwordFormProblem({ ...ok, current: "" })).toBe("settings.currentMissing");
    expect(passwordFormProblem({ ...ok, mode: "set", current: "" })).toBeNull();
  });

  it("applies the new-password rules", () => {
    expect(passwordFormProblem({ ...ok, next: "Short1", confirm: "Short1" })).toBe(
      "auth.weakLength",
    );
  });

  it("needs both new passwords to match", () => {
    expect(passwordFormProblem({ ...ok, confirm: "New-secret-43" })).toBe(
      "settings.passwordMismatch",
    );
  });
});

describe("sign-in server errors", () => {
  it("explains wrong credentials, an unconfirmed address and a taken address", () => {
    expect(authErrorKeys({ code: "INVALID_EMAIL_OR_PASSWORD" })).toEqual(["auth.errInvalid"]);
    expect(authErrorKeys({ code: "EMAIL_NOT_VERIFIED" })).toEqual(["auth.errNotConfirmed"]);
    expect(authErrorKeys({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" })).toEqual([
      "auth.errExists",
    ]);
  });

  it("says when the current password is wrong or the link is no longer valid", () => {
    expect(authErrorKeys({ code: "INVALID_PASSWORD" })).toEqual(["settings.currentWrong"]);
    expect(authErrorKeys({ code: "INVALID_TOKEN" })).toEqual(["auth.invalidLink"]);
  });

  it("names each reason the server gives for a weak password", () => {
    expect(authErrorKeys({ code: "WEAK_PASSWORD", reasons: ["pwned"] })).toEqual([
      "auth.weakPwned",
    ]);
    expect(authErrorKeys({ code: "WEAK_PASSWORD", reasons: ["length", "characters"] })).toEqual([
      "auth.weakLength",
      "auth.weakCharacters",
    ]);
    expect(authErrorKeys({ code: "PASSWORD_COMPROMISED" })).toEqual(["auth.weakPwned"]);
    expect(authErrorKeys({ code: "PASSWORD_TOO_SHORT" })).toEqual(["auth.weakLength"]);
  });

  it("uses the general weak password message when no known reason is given", () => {
    expect(authErrorKeys({ code: "WEAK_PASSWORD" })).toEqual(["auth.errWeak"]);
    expect(weakPasswordKeys(["something_new"])).toEqual(["auth.errWeak"]);
  });

  it("does not call other errors a weak password", () => {
    expect(authErrorKeys({ code: "UNEXPECTED" })).toEqual(["common.errorGeneric"]);
    expect(authErrorKeys({})).toEqual(["common.errorGeneric"]);
  });
});
