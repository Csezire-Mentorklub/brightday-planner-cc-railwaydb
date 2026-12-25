import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";

import { LogoMark } from "@/components/todo/Logo";
import { fieldClass } from "@/components/todo/fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { authErrorKeys, MIN_PASSWORD_LENGTH, newPasswordRefusal } from "@/lib/password";

// The emailed link goes through /api/auth/reset-password/<token>, which checks it and comes
// back here with ?token=… (or ?error=INVALID_TOKEN).
export const Route = createFileRoute("/reset-password")({
  validateSearch: (s: Record<string, unknown>): { token?: string } =>
    typeof s["token"] === "string" && !s["error"] ? { token: s["token"] } : {},
  head: () => ({
    meta: [
      { title: "Set a new password — Teendők" },
      { name: "description", content: "Choose a new password for your Teendők account." },
      { property: "og:title", content: "Set a new password — Teendők" },
      { property: "og:description", content: "Choose a new password for your Teendők account." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { token } = Route.useSearch();
  const [state, setState] = useState<"checking" | "ready" | "invalid">("checking");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setState(token ? "ready" : "invalid");
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const refusal = await newPasswordRefusal(password);
    if (refusal) {
      setBusy(false);
      return setError(t(refusal));
    }
    const { error: err } = await authClient.resetPassword({
      newPassword: password,
      token: token ?? "",
    });
    setBusy(false);
    if (err) {
      console.warn("Password not saved:", err.code ?? err.status);
      if (err.code === "INVALID_TOKEN") return setState("invalid");
      return setError(
        authErrorKeys(err)
          .map((key) => t(key))
          .join(" "),
      );
    }
    // Every session ends with a reset: sign in with the new password.
    toast.success(t("auth.passwordUpdated"));
    await navigate({ to: "/auth", replace: true });
  }

  return (
    <div className="flex min-h-dvh flex-col items-center bg-background px-5 py-8 sm:justify-center">
      <Link to="/" className="flex items-center gap-2 font-display text-2xl font-black">
        <LogoMark />
        {t("app.name")}
      </Link>
      <main className="mt-6 w-full max-w-md rounded-3xl border border-border bg-card p-5 shadow-card sm:p-7">
        <h1 className="text-2xl font-black">{t("auth.setNewPassword")}</h1>
        {state === "checking" ? (
          <p role="status" className="mt-3 text-muted-foreground">
            {t("common.loading")}
          </p>
        ) : state === "invalid" ? (
          <>
            <p
              role="alert"
              className="mt-3 rounded-xl bg-destructive/10 px-4 py-3 font-semibold text-destructive"
            >
              {t("auth.invalidLink")}
            </p>
            <Link
              to="/auth"
              className="mt-4 inline-flex h-12 w-full items-center justify-center rounded-full bg-primary font-bold text-primary-foreground"
            >
              {t("auth.backToSignIn")}
            </Link>
          </>
        ) : (
          <form onSubmit={submit} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-password" className="font-semibold">
                {t("auth.newPassword")}
              </Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={fieldClass}
              />
              <p className="text-sm text-muted-foreground">{t("auth.passwordMin")}</p>
            </div>
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-destructive/10 px-4 py-3 font-semibold text-destructive"
              >
                {error}
              </p>
            ) : null}
            <Button type="submit" disabled={busy} className="h-12 w-full rounded-full text-base">
              {t("auth.setNewPassword")}
            </Button>
          </form>
        )}
      </main>
    </div>
  );
}
