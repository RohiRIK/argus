"use client";

import { useState } from "react";
import { Button, Input, Label, Segmented, Select } from "@/components/ui/primitives";
import { ROLES, ROLE_DESCRIPTION, ROLE_LABEL, type Role } from "@/lib/auth/roles";
import { EntraPersonPicker, type EntraPerson } from "./entra-person-picker";
import { call, mailNotice, type MailResult, type Notice } from "./types";

type AddMode = "entra" | "local";

export function AddUser({ onDone }: { onDone: (n: Notice) => Promise<void> }) {
  const [mode, setMode] = useState<AddMode>("entra");
  const [role, setRole] = useState<Role>("viewer");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // From Entra ID
  const [picked, setPicked] = useState<EntraPerson | null>(null);
  const [sendEmail, setSendEmail] = useState(true);
  // With password (one-time password is emailed; never shown here)
  const [email, setEmail] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body =
      mode === "entra" ? { source: "entra", entraId: picked?.id, role, sendEmail } : { source: "local", email, role };
    const r = await call("/api/users", { method: "POST", body: JSON.stringify(body) });
    setBusy(false);
    if (!r.ok) {
      setError(r.message ?? "Could not add user");
      return;
    }
    const d = r.data as MailResult;
    if (mode === "local") {
      const to = email.trim().toLowerCase();
      await onDone(mailNotice(d, `Added ${to} and emailed them a one-time password.`, `Added ${to}`));
    } else if (!sendEmail) {
      await onDone({ tone: "ok", text: `Added ${picked?.displayName}. They can sign in with Microsoft.` });
    } else {
      await onDone(mailNotice(d, `Invitation sent to ${picked?.email}.`, `Added ${picked?.displayName}`));
    }
  }

  const canSubmit = mode === "entra" ? Boolean(picked) : /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email.trim());

  return (
    <form onSubmit={submit} data-testid="user-add-form" className="space-y-3 rounded-lg border border-border/60 bg-surface-2/30 p-3">
      <Segmented<AddMode>
        options={[
          { value: "entra", label: "From Entra ID" },
          { value: "local", label: "With password" },
        ]}
        value={mode}
        onChange={(m) => {
          setMode(m);
          setError(null);
        }}
        testIdPrefix="user-add-"
      />

      <div className="grid gap-3 sm:grid-cols-[1fr_160px_auto] sm:items-end">
        {mode === "entra" ? (
          <div>
            <Label>Person</Label>
            <EntraPersonPicker value={picked} onChange={setPicked} />
          </div>
        ) : (
          <div>
            <Label htmlFor="new-email">Email</Label>
            <Input
              id="new-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="dana@contoso.com"
            />
          </div>
        )}
        <div>
          <Label htmlFor="new-role">Role</Label>
          <Select id="new-role" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant="primary" disabled={busy || !canSubmit} data-testid="user-add-submit">
          {busy ? "Adding…" : mode === "entra" ? (sendEmail ? "Invite" : "Add") : "Add & email password"}
        </Button>
      </div>

      {mode === "entra" ? (
        <label className="flex items-center gap-2 text-xs text-fg">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
            checked={sendEmail}
            onChange={(e) => setSendEmail(e.target.checked)}
            data-testid="user-add-send-email"
          />
          Email them an invitation to sign in with Microsoft
        </label>
      ) : (
        <p className="text-[11px] text-fg-muted">
          Argus emails them a one-time password. It works for one sign-in, then they must choose their own.
        </p>
      )}
      <p className="text-[11px] text-fg-muted" data-testid="user-add-role-hint">
        {ROLE_LABEL[role]}: {ROLE_DESCRIPTION[role]}
      </p>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
