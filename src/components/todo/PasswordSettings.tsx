import { useEffect, useId, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { fieldClass } from "@/components/todo/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n, type TranslationKey } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import {
  authErrorKeys,
  MIN_PASSWORD_LENGTH,
  newPasswordRefusal,
  passwordFormProblem,
  passwordMode,
  type PasswordMode,
} from "@/lib/password";

/**
 * Change the password while signed in. Accounts made with Google have none yet: they get
 * an emailed link to choose one, so only the owner of the address can add a password.
 */
export function PasswordSettings({ email }: { email: string }) {
  const { t } = useI18n();
  const id = useId();
  const [mode, setMode] = useState<PasswordMode | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [linkSent, setLinkSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey[] | null>(null);

  useEffect(() => {
    let active = true;
    void authClient.listAccounts().then(({ data }) => {
      if (active) setMode(passwordMode((data ?? []).map((account) => account.providerId)));
    });
    return () => {
      active = false;
    };
  }, []);

  if (!mode) return null;

  async function sendLink(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { error: failed } = await authClient.requestPasswordReset({
        email,
        redirectTo: "/reset-password",
      });
      if (failed) return setError(["common.errorGeneric"]);
      setLinkSent(true);
    } catch (err) {
      console.error(err);
      setError(["common.errorGeneric"]);
    } finally {
      setBusy(false);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const problem = passwordFormProblem({ mode: "change", current, next, confirm });
    if (problem) return setError([problem]);
    if (next === current) return setError(["settings.passwordSame"]);

    setBusy(true);
    try {
      const refusal = await newPasswordRefusal(next);
      if (refusal) return setError([refusal]);

      const { error: failed } = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        // Anyone signed in elsewhere with the old password is signed out.
        revokeOtherSessions: true,
      });
      if (failed) {
        // The server's code only (never the password), so a rejection can be explained later.
        console.warn("Password not saved:", failed.code ?? failed.status);
        return setError(authErrorKeys(failed));
      }

      toast.success(t("auth.passwordUpdated"));
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (err) {
      console.error(err);
      setError(["common.errorGeneric"]);
    } finally {
      setBusy(false);
    }
  }

  const errorBox = error ? (
    <p
      role="alert"
      className="rounded-xl bg-destructive/10 px-4 py-3 font-semibold text-destructive"
    >
      {error.map((key) => t(key)).join(" ")}
    </p>
  ) : null;

  return (
    <section className="mt-4 rounded-3xl border border-border bg-card p-5 shadow-card">
      <h2 className="text-xl font-black">{t("settings.password")}</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {t(mode === "set" ? "settings.passwordSetHelp" : "settings.passwordChangeHelp")}
      </p>

      {mode === "set" ? (
        <form onSubmit={sendLink} className="mt-4 space-y-4">
          {linkSent ? (
            <p role="status" className="rounded-xl bg-accent px-4 py-3 font-semibold">
              {t("settings.passwordLinkSent", { email })}
            </p>
          ) : null}
          {errorBox}
          <Button type="submit" disabled={busy} className="h-12 w-full rounded-full text-base">
            {t("settings.passwordSetBtn")}
          </Button>
        </form>
      ) : (
        <form onSubmit={save} className="mt-4 space-y-4">
          {/* Lets password managers file the new password under the right account. */}
          <input type="email" autoComplete="username" value={email} readOnly hidden />

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-current`} className="font-semibold">
              {t("settings.currentPassword")}
            </Label>
            <Input
              id={`${id}-current`}
              type="password"
              autoComplete="current-password"
              value={current}
              disabled={busy}
              onChange={(e) => setCurrent(e.target.value)}
              className={fieldClass}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-next`} className="font-semibold">
              {t("auth.newPassword")}
            </Label>
            <Input
              id={`${id}-next`}
              type="password"
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              value={next}
              disabled={busy}
              onChange={(e) => setNext(e.target.value)}
              className={fieldClass}
            />
            <p className="text-sm text-muted-foreground">{t("auth.passwordMin")}</p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-confirm`} className="font-semibold">
              {t("settings.confirmPassword")}
            </Label>
            <Input
              id={`${id}-confirm`}
              type="password"
              autoComplete="new-password"
              value={confirm}
              disabled={busy}
              onChange={(e) => setConfirm(e.target.value)}
              className={fieldClass}
            />
          </div>

          {errorBox}

          <Button type="submit" disabled={busy} className="h-12 w-full rounded-full text-base">
            {t("settings.passwordChangeBtn")}
          </Button>
        </form>
      )}
    </section>
  );
}
