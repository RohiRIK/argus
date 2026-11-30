import type { Role } from "@/lib/auth/roles";

export interface UserRow {
  id: string;
  username: string;
  role: Role;
  disabledAt: string | null;
  authSource: "local" | "entra";
  displayName: string | null;
  email: string | null;
  recoveryEmail: string | null;
  selfResetEnabled: boolean;
  lastLoginAt: string | null;
  invitedAt: string | null;
}

export type Notice = { tone: "ok" | "warn" | "error"; text: string } | null;

export type MailResult = { emailSent: boolean; emailError?: string };

export type CallResult = { ok: boolean; data?: unknown; message?: string };

/** Tell the admin whether the email went out, without ever showing a password. */
export function mailNotice(r: MailResult | undefined, sent: string, what: string): Notice {
  return r?.emailSent
    ? { tone: "ok", text: sent }
    : { tone: "warn", text: `${what}, but the email wasn't sent: ${r?.emailError ?? "unknown error"}` };
}

export type Status = "active" | "invited" | "disabled";

export function statusOf(u: UserRow): Status {
  if (u.disabledAt) return "disabled";
  if (u.authSource === "entra" && !u.lastLoginAt) return "invited";
  return "active";
}

export const STATUS_META: Record<Status, { label: string; cls: string }> = {
  active: { label: "Active", cls: "border-success/30 text-success" },
  invited: { label: "Invited", cls: "border-info/30 text-info" },
  disabled: { label: "Disabled", cls: "border-border text-fg-muted" },
};

export async function call(url: string, init?: RequestInit): Promise<CallResult> {
  try {
    const res = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
    const b = await res.json().catch(() => ({}));
    if (b.success) return { ok: true, data: b.data };
    const field = b.error?.fields ? (Object.values(b.error.fields)[0] as string) : undefined;
    return { ok: false, message: field ?? b.error?.message ?? `Request failed (${res.status})` };
  } catch {
    return { ok: false, message: "Could not reach Argus" };
  }
}
