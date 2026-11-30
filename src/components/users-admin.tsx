"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Segmented } from "@/components/ui/primitives";
import { RelativeTime } from "@/components/ui/relative-time";
import { ROLE_LABEL } from "@/lib/auth/roles";
import { useCurrentUser } from "@/lib/use-current-user";
import { cn } from "@/lib/utils";
import { AddUser } from "./users/add-user";
import { NoticeBanner } from "./users/notice-banner";
import { UserAvatar } from "./users/user-avatar";
import { UserPanel } from "./users/user-panel";
import { STATUS_META, call, statusOf, type CallResult, type Notice, type UserRow } from "./users/types";

type Filter = "all" | "admins" | "disabled";

const FILTERS: Record<Filter, { label: string; match: (u: UserRow) => boolean }> = {
  all: { label: "All", match: () => true },
  admins: { label: "Admins", match: (u) => u.role === "admin" },
  disabled: { label: "Disabled", match: (u) => Boolean(u.disabledAt) },
};

/** Users page (/users, admin): who can sign in. Click a person to manage them in the side panel. */
export function UsersAdmin() {
  const me = useCurrentUser();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  // Whether Argus has a mailbox to send reset codes and one-time passwords from.
  const [canMail, setCanMail] = useState(true);

  const load = useCallback(async () => {
    const r = await call("/api/users");
    if (r.ok) setUsers(r.data as UserRow[]);
    else setNotice({ tone: "error", text: r.message ?? "Could not load users" });
  }, []);

  const isAdmin = me?.role === "admin";
  useEffect(() => {
    if (!isAdmin) return;
    void load();
    void call("/api/auth/providers").then((r) => {
      if (r.ok) setCanMail(Boolean((r.data as { passwordReset?: boolean }).passwordReset));
    });
  }, [isAdmin, load]);

  if (!me) return <p className="text-sm text-fg-muted">Loading…</p>;
  if (!isAdmin) {
    return (
      <Card data-testid="users-not-admin">
        <CardContent className="py-6 text-sm text-fg-muted">
          Only admins can manage users. Your role is <span className="font-medium text-fg">{ROLE_LABEL[me.role]}</span>.
        </CardContent>
      </Card>
    );
  }

  async function act(fn: () => Promise<CallResult>, success: string) {
    const r = await fn();
    setNotice(r.ok ? { tone: "ok", text: success } : { tone: "error", text: r.message ?? "Failed" });
    if (r.ok) await load();
    return r;
  }

  const all = users ?? [];
  const term = query.trim().toLowerCase();
  const shown = all.filter(
    (u) =>
      FILTERS[filter].match(u) &&
      [u.username, u.displayName, u.email, u.recoveryEmail].some((v) => v?.toLowerCase().includes(term)),
  );
  const open = all.find((u) => u.id === selected);

  return (
    <Card data-testid="users-admin">
      <CardHeader>
        <CardTitle>Users</CardTitle>
        <Button
          size="sm"
          variant="primary"
          className="shrink-0 whitespace-nowrap"
          onClick={() => setAdding((v) => !v)}
          data-testid="user-add-toggle"
        >
          {adding ? "Cancel" : "Add user"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {adding && (
          <AddUser
            onDone={async (n) => {
              setAdding(false);
              setNotice(n);
              await load();
            }}
          />
        )}

        {!canMail && (
          <p className="text-xs text-fg-muted" data-testid="users-no-sender">
            No sender mailbox is set up (Settings → Integrations), so Argus can&apos;t email passwords or reset codes.
          </p>
        )}

        {/* While the panel is open it shows the notice itself (the dialog covers the page). */}
        {!open && <NoticeBanner notice={notice} />}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Segmented<Filter>
            options={(Object.keys(FILTERS) as Filter[]).map((f) => ({
              value: f,
              label: `${FILTERS[f].label} ${all.filter(FILTERS[f].match).length}`,
            }))}
            value={filter}
            onChange={setFilter}
            testIdPrefix="users-filter-"
          />
          <Input
            type="search"
            aria-label="Search users"
            placeholder="Search name or email…"
            className="h-8 w-full py-0 text-xs sm:w-64"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="overflow-x-auto rounded-lg border border-border/60">
          <table className="w-full text-sm" data-testid="users-table">
            <thead className="whitespace-nowrap bg-surface-2/50 text-left text-[11px] uppercase tracking-wider text-fg-muted">
              <tr>
                <th className="px-3 py-2 font-medium">User</th>
                <th className="hidden px-3 py-2 font-medium sm:table-cell">Email</th>
                <th className="px-3 py-2 font-medium">Role</th>
                <th className="hidden px-3 py-2 font-medium md:table-cell">Self reset</th>
                <th className="hidden px-3 py-2 font-medium md:table-cell">Last sign-in</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40">
              {shown.map((u) => (
                <UserTableRow key={u.id} user={u} self={u.username === me.username} onOpen={() => {
                  setNotice(null);
                  setSelected(u.id);
                }} />
              ))}
              {users && shown.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-6 text-center text-xs text-fg-muted">
                    No users match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
      {open && (
        <UserPanel
          key={open.id}
          user={open}
          self={open.username === me.username}
          canMail={canMail}
          notice={notice}
          setNotice={setNotice}
          act={act}
          onClose={() => setSelected(null)}
        />
      )}
    </Card>
  );
}

function UserTableRow({ user: u, self, onOpen }: { user: UserRow; self: boolean; onOpen: () => void }) {
  const status = statusOf(u);
  const noAddress = !u.email && !u.recoveryEmail;
  return (
    <tr className="cursor-pointer transition-colors hover:bg-surface-2/40" onClick={onOpen} data-testid={`user-row-${u.username}`}>
      <td className="px-3 py-3">
        <div className="flex items-center gap-3">
          <UserAvatar user={u} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {/* The keyboard way in: the whole row is also clickable. */}
              <button type="button" className="text-left font-medium text-fg hover:underline" data-testid={`user-open-${u.username}`}>
                {u.displayName ?? u.username}
              </button>
              {self && <span className="text-[11px] text-fg-muted">(you)</span>}
              <span
                data-testid={`user-status-${u.username}`}
                className={cn("rounded-full border px-2 text-[10px] font-medium", STATUS_META[status].cls)}
              >
                {STATUS_META[status].label}
              </span>
            </div>
            <div className="text-[11px] text-fg-muted">{u.authSource === "entra" ? "Microsoft" : "Password"}</div>
          </div>
        </div>
      </td>
      <td className="hidden px-3 py-3 text-xs sm:table-cell">
        <div className={cn("break-all", u.email ? "text-fg" : "text-warning")}>{u.email ?? "Not set"}</div>
        {u.recoveryEmail && (
          <div className="mt-0.5 break-all text-[11px] text-fg-muted" data-testid={`user-recovery-${u.username}`}>
            Recovery: {u.recoveryEmail}
          </div>
        )}
      </td>
      <td className="px-3 py-3 text-xs text-fg">{ROLE_LABEL[u.role]}</td>
      <td className="hidden whitespace-nowrap px-3 py-3 text-xs md:table-cell">
        {u.authSource === "entra" ? (
          <span className="text-fg-muted">Microsoft</span>
        ) : (
          <span className={cn(!u.selfResetEnabled ? "text-fg-muted" : noAddress ? "text-warning" : "text-success")}>
            {u.selfResetEnabled ? (noAddress ? "● On, no email" : "● On") : "○ Off"}
          </span>
        )}
      </td>
      <td className="hidden whitespace-nowrap px-3 py-3 text-xs text-fg-muted md:table-cell">
        {u.lastLoginAt ? <RelativeTime iso={u.lastLoginAt} /> : "Never"}
      </td>
      <td className="px-3 py-3 text-right text-fg-muted" aria-hidden>
        ›
      </td>
    </tr>
  );
}
