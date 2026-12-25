// Rules for a new password (sign-up, settings, reset link) and for answering the
// server when it refuses one.
import type { TranslationKey } from "@/i18n";
import { isPwnedPassword } from "@/lib/pwned";

// The server checks the same rules (src/lib/auth.server.ts), so they hold for every request.
export const MIN_PASSWORD_LENGTH = 10;

/** What breaks the password rules, or null when it meets them. */
export function newPasswordProblem(password: string): TranslationKey | null {
  if (password.length < MIN_PASSWORD_LENGTH) return "auth.weakLength";
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return "auth.weakCharacters";
  }
  return null;
}

/**
 * The rules first, then the data-leak check. A leak check that cannot be made
 * does not block the password.
 */
export async function newPasswordRefusal(
  password: string,
  isPwned: (password: string) => Promise<boolean | null> = isPwnedPassword,
): Promise<TranslationKey | null> {
  const problem = newPasswordProblem(password);
  if (problem) return problem;
  return (await isPwned(password)) === true ? "auth.weakPwned" : null;
}

/** "set" for accounts made with Google only (no password yet), "change" for email accounts. */
export type PasswordMode = "set" | "change";

/** From the sign-in methods of the account ("credential" is a password). */
export function passwordMode(providerIds: unknown): PasswordMode {
  return Array.isArray(providerIds) && providerIds.includes("credential") ? "change" : "set";
}

export interface PasswordForm {
  mode: PasswordMode;
  current: string;
  next: string;
  confirm: string;
}

/** What is wrong with the form before anything is sent, or null when it can be saved. */
export function passwordFormProblem(form: PasswordForm): TranslationKey | null {
  if (form.mode === "change" && form.current === "") return "settings.currentMissing";
  const problem = newPasswordProblem(form.next);
  if (problem) return problem;
  if (form.next !== form.confirm) return "settings.passwordMismatch";
  return null;
}

const WEAK_REASON_KEYS: Record<string, TranslationKey> = {
  length: "auth.weakLength",
  characters: "auth.weakCharacters",
  pwned: "auth.weakPwned",
};

/** The server's own reasons for a rejected password, one message each. */
export function weakPasswordKeys(reasons: unknown): TranslationKey[] {
  const keys = Array.isArray(reasons)
    ? reasons.flatMap((reason) => {
        const key = typeof reason === "string" ? WEAK_REASON_KEYS[reason] : undefined;
        return key ? [key] : [];
      })
    : [];
  return keys.length > 0 ? [...new Set(keys)] : ["auth.errWeak"];
}

/** What to tell the user about a refusal from the sign-in server (Better Auth error codes). */
export function authErrorKeys(error: {
  code?: string | undefined;
  reasons?: unknown;
}): TranslationKey[] {
  switch (error.code) {
    case "INVALID_EMAIL_OR_PASSWORD":
      return ["auth.errInvalid"];
    case "EMAIL_NOT_VERIFIED":
      return ["auth.errNotConfirmed"];
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return ["auth.errExists"];
    case "WEAK_PASSWORD":
      return weakPasswordKeys(error.reasons);
    case "PASSWORD_TOO_SHORT":
      return ["auth.weakLength"];
    case "PASSWORD_COMPROMISED":
      return ["auth.weakPwned"];
    case "PASSWORD_TOO_LONG":
      return ["auth.errWeak"];
    // Changing a password: the current one was wrong.
    case "INVALID_PASSWORD":
      return ["settings.currentWrong"];
    case "INVALID_TOKEN":
    case "TOKEN_EXPIRED":
      return ["auth.invalidLink"];
    default:
      return ["common.errorGeneric"];
  }
}
