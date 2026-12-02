"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { safeNextPath } from "@/lib/auth/access";
import { ArgusMark } from "@/components/icons";
import { Button, Card, CardContent, Input, Label } from "@/components/ui/primitives";
import { ForgotPassword } from "./forgot-password";

type Mode = "loading" | "login" | "setup";

interface ApiBody {
  success: boolean;
  data?: { needsSetup?: boolean; minPasswordLength?: number };
  error?: { message?: string; fields?: Record<string, string> };
}

export function LoginForm() {
  const params = useSearchParams();
  const [mode, setMode] = useState<Mode>("loading");
  const [minLen, setMinLen] = useState(10);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [setupCode, setSetupCode] = useState("");
  // Errors from the Microsoft sign-in callback arrive as ?error=…
  const [error, setError] = useState<string | null>(params.get("error"));
  const [busy, setBusy] = useState(false);
  const [microsoft, setMicrosoft] = useState(false);
  const [canReset, setCanReset] = useState(false);
  const [resetChannel, setResetChannel] = useState<"email" | "log">("email");
  const [containerName, setContainerName] = useState("argus");
  const [forgot, setForgot] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState("");

  useEffect(() => {
    void fetch("/api/auth/setup")
      .then((r) => r.json() as Promise<ApiBody>)
      .then((b) => {
        if (b.data?.minPasswordLength) setMinLen(b.data.minPasswordLength);
        setMode(b.data?.needsSetup ? "setup" : "login");
      })
      .catch(() => setMode("login"));
    void fetch("/api/auth/providers")
      .then((r) => r.json())
      .then((b) => {
        setMicrosoft(Boolean(b.data?.microsoft));
        setCanReset(Boolean(b.data?.passwordReset));
        if (b.data?.resetChannel === "log") setResetChannel("log");
        if (typeof b.data?.containerName === "string") setContainerName(b.data.containerName);
      })
      .catch(() => undefined);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (mode === "setup" && password !== confirm) {
      setError("Passwords don't match");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(mode === "setup" ? "/api/auth/setup" : "/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(mode === "setup" ? { username, password, setupCode, email } : { username, password }),
      });
      const body = (await res.json()) as ApiBody;
      if (!res.ok || !body.success) {
        const field = body.error?.fields ? Object.values(body.error.fields)[0] : undefined;
        setError(field ?? body.error?.message ?? "Sign-in failed");
        return;
      }
      window.location.assign(safeNextPath(params.get("next")));
    } catch {
      setError("Could not reach Argus");
    } finally {
      setBusy(false);
    }
  }

  const isSetup = mode === "setup";
  const title = forgot ? "Reset your password" : isSetup ? "Create the admin account" : "Sign in to Argus";
  const subtitle = forgot
    ? resetChannel === "log"
      ? "Argus writes a code to its log, then you choose a new password."
      : "We email you a code, then you choose a new password."
    : isSetup
    ? "First run: choose the username and password you will sign in with."
    : microsoft
      ? "Use your Microsoft 365 account, or an Argus account."
      : "Enter your username and password.";

  return (
    <Card className="w-full max-w-sm">
      <CardContent className="p-6">
        <div className="mb-6 flex items-center gap-3">
          <ArgusMark className="h-8 w-8 shrink-0" />
          <div>
            <h1 className="text-base font-semibold leading-none text-fg">{title}</h1>
            <p className="mt-1.5 text-xs text-fg-muted">{subtitle}</p>
          </div>
        </div>

        {forgot ? (
          <ForgotPassword
            initialUsername={username}
            minLength={minLen}
            channel={resetChannel}
            containerName={containerName}
            onClose={(done) => {
              setForgot(false);
              setNotice(done?.message ?? null);
              if (done) {
                setUsername(done.username);
                setPassword("");
              }
              setError(null);
            }}
          />
        ) : (
        <>
          {notice && (
            <p role="status" className="mb-4 rounded-lg border border-success/30 bg-success/5 px-3 py-2 text-xs text-success">
              {notice}
            </p>
          )}
          {microsoft && !isSetup && (
            <div className="mb-5 space-y-4">
              <a
                href={`/api/auth/microsoft/start?next=${encodeURIComponent(safeNextPath(params.get("next")))}`}
                data-testid="sign-in-microsoft"
                className="flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-border bg-surface text-sm font-medium text-fg transition-colors hover:bg-surface-2"
              >
                <svg aria-hidden viewBox="0 0 21 21" className="h-4 w-4">
                  <rect x="1" y="1" width="9" height="9" fill="#f25022" />
                  <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
                  <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
                  <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
                </svg>
                Sign in with Microsoft
              </a>
              <div className="flex items-center gap-3 text-[11px] uppercase tracking-wider text-fg-muted">
                <span className="h-px flex-1 bg-border" />
                or with an Argus account
                <span className="h-px flex-1 bg-border" />
              </div>
            </div>
          )}
          <form onSubmit={submit} className="flex flex-col gap-4" data-testid="login-form">
            {isSetup && (
              <div>
                <Label htmlFor="setup-code">Setup code</Label>
                <Input
                  id="setup-code"
                  name="setup-code"
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  required
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  className="font-mono"
                  value={setupCode}
                  onChange={(e) => setSetupCode(e.target.value)}
                  aria-describedby="setup-code-hint"
                />
                <p id="setup-code-hint" className="mt-1.5 text-xs text-fg-muted">
                  Proves you run this server. It&apos;s in the Argus log, or run{" "}
                  <code className="font-mono text-fg">docker exec argus bun run auth:setup-code</code>.
                </p>
              </div>
            )}
            <div>
              <Label htmlFor="username">Username</Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                autoFocus={!isSetup}
                required
                disabled={mode === "loading"}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete={isSetup ? "new-password" : "current-password"}
                required
                minLength={isSetup ? minLen : undefined}
                disabled={mode === "loading"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-describedby={isSetup ? "password-hint" : undefined}
              />
              {isSetup && (
                <p id="password-hint" className="mt-1.5 text-xs text-fg-muted">
                  At least {minLen} characters.
                </p>
              )}
            </div>
            {isSetup && (
              <div>
                <Label htmlFor="confirm">Confirm password</Label>
                <Input
                  id="confirm"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              </div>
            )}
            {isSetup && (
              <div>
                <Label htmlFor="setup-email">Email (optional)</Label>
                <Input
                  id="setup-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-describedby="setup-email-hint"
                />
                <p id="setup-email-hint" className="mt-1.5 text-xs text-fg-muted">
                  Where password reset codes go.
                </p>
              </div>
            )}
            {error && (
              <p id="login-error" role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
            <Button type="submit" disabled={busy || mode === "loading" || !username || !password || (isSetup && !setupCode)}>
              {busy ? (isSetup ? "Creating…" : "Signing in…") : isSetup ? "Create account" : "Sign in"}
            </Button>
            {!isSetup && mode === "login" && canReset && (
              <button
                type="button"
                className="self-center text-xs font-medium text-primary hover:underline"
                data-testid="forgot-password-link"
                onClick={() => {
                  setForgot(true);
                  setNotice(null);
                }}
              >
                Forgot password?
              </button>
            )}
            {!isSetup && mode === "login" && !canReset && (
              <p className="text-[11px] text-fg-muted">
                Forgot your password? On the host run{" "}
                <code className="font-mono" data-testid="reset-cli-hint">
                  docker exec {containerName} bun run auth:reset-password &lt;username&gt;
                </code>
                .
              </p>
            )}
          </form>
        </>
        )}
      </CardContent>
    </Card>
  );
}
