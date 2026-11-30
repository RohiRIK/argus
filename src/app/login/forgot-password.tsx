"use client";

import { useState } from "react";
import { Button, Input, Label } from "@/components/ui/primitives";

type Step = "username" | "code" | "password";

/**
 * Forgot password: username → code (by email, or in the Argus log when Argus has no
 * sender mailbox) → new password. The server enforces the order (the password step
 * needs the cookie that only an accepted code sets).
 */
export function ForgotPassword({
  initialUsername,
  minLength,
  channel,
  containerName,
  onClose,
}: {
  initialUsername: string;
  minLength: number;
  channel: "email" | "log";
  containerName: string;
  /** `done` is set after a successful reset: the message to show and the name to prefill. */
  onClose: (done?: { message: string; username: string }) => void;
}) {
  const [step, setStep] = useState<Step>("username");
  const [username, setUsername] = useState(initialUsername);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function post(url: string, body: unknown): Promise<boolean> {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const b = await res.json();
      if (b.success) return true;
      const field = b.error?.fields ? (Object.values(b.error.fields)[0] as string) : undefined;
      setError(field ?? b.error?.message ?? "Something went wrong");
    } catch {
      setError("Could not reach Argus");
    } finally {
      setBusy(false);
    }
    return false;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (step === "username") {
      if (await post("/api/auth/forgot", { username })) setStep("code");
    } else if (step === "code") {
      if (await post("/api/auth/forgot/verify", { username, code })) setStep("password");
    } else if (password !== confirm) {
      setError("Passwords don't match");
    } else if (await post("/api/auth/forgot/reset", { newPassword: password })) {
      onClose({ message: "Your password was changed. Sign in with the new one.", username });
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" data-testid="forgot-form">
      {step === "username" && (
        <div>
          <Label htmlFor="reset-username">Username</Label>
          <Input
            id="reset-username"
            autoComplete="username"
            autoFocus
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </div>
      )}
      {step === "code" && (
        <div>
          {channel === "log" ? (
            <p role="status" className="mb-3 text-xs text-fg-muted" data-testid="reset-code-log-hint">
              If this is a password account, Argus wrote an 8-digit code to its log. It works for 10 minutes. On the host
              run{" "}
              <code className="font-mono">docker logs {containerName} 2&gt;&amp;1 | grep &apos;reset code&apos;</code>
            </p>
          ) : (
            <p role="status" className="mb-3 text-xs text-fg-muted">
              If password reset is turned on for this account, we emailed it an 8-digit code. It works for 10 minutes.
            </p>
          )}
          <Label htmlFor="reset-code">{channel === "log" ? "Code from the log" : "Code from the email"}</Label>
          <Input
            id="reset-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            required
            maxLength={16}
            className="font-mono tracking-widest"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
      )}
      {step === "password" && (
        <>
          <div>
            <Label htmlFor="reset-new">New password</Label>
            <Input
              id="reset-new"
              type="password"
              autoComplete="new-password"
              autoFocus
              required
              minLength={minLength}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <p className="mt-1.5 text-xs text-fg-muted">At least {minLength} characters.</p>
          </div>
          <div>
            <Label htmlFor="reset-confirm">Confirm new password</Label>
            <Input
              id="reset-confirm"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy}>
        {busy ? "Working…" : step === "username" ? (channel === "log" ? "Get a code" : "Email me a code") : step === "code" ? "Check code" : "Set new password"}
      </Button>
      <div className="flex justify-between text-xs">
        <button type="button" className="text-fg-muted hover:text-fg" onClick={() => onClose()}>
          Back to sign in
        </button>
        {step !== "username" && (
          <button
            type="button"
            className="text-fg-muted hover:text-fg"
            onClick={() => {
              setStep("username");
              setCode("");
              setError(null);
            }}
          >
            Request a new code
          </button>
        )}
      </div>
    </form>
  );
}
