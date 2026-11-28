"use client";

import { useCallback, useEffect, useState } from "react";
import { IconCloud, IconSave } from "@/components/icons";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, Label, Segmented, Skeleton } from "@/components/ui/primitives";
import { useCurrentUser } from "@/lib/use-current-user";
import { cn } from "@/lib/utils";
import type { RemoteBackupView } from "@/services/backup-remote/config";

interface Snapshot {
  name: string;
  reason: "daily" | "pre-migrate" | "manual";
  takenAt: string;
  bytes: number;
}

interface BackupsView {
  dir: string;
  schedule: string;
  keepDaily: number;
  snapshots: Snapshot[];
  remote: RemoteBackupView;
}

type Msg = { ok: boolean; text: string } | null;
type Target = "aws" | "s3compat" | "azure";

const REASON_LABEL: Record<Snapshot["reason"], string> = {
  daily: "Daily",
  "pre-migrate": "Before upgrade",
  manual: "Manual",
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function api<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(url, init);
    const b = await res.json();
    return b.success ? { ok: true, data: b.data as T } : { ok: false, error: b.error?.message ?? "Request failed" };
  } catch {
    return { ok: false, error: "Request failed" };
  }
}

function Help({ target }: { target: Target }) {
  const steps: Record<Target, React.ReactNode> = {
    aws: (
      <>
        In AWS: create a bucket (turn on versioning), then an IAM user or role with a policy that allows only{" "}
        <code>s3:PutObject</code> on <code>arn:aws:s3:::BUCKET/PREFIX*</code>, and create an access key for it. Add a
        lifecycle rule to expire old copies: Argus only writes, it never deletes.
      </>
    ),
    s3compat: (
      <>
        Works with Cloudflare R2, Backblaze B2, Wasabi, MinIO and other S3-compatible storage. Create a bucket and an
        access key that can write objects to it (R2: an API token with Object Read &amp; Write on that bucket). Use the
        provider&apos;s S3 endpoint URL and region (R2 uses <code>auto</code>). Expire old copies with the
        provider&apos;s lifecycle rules.
      </>
    ),
    azure: (
      <>
        In Azure: create a storage account and a container. On the container, open <em>Shared access tokens</em>, allow
        only <strong>Create</strong> and <strong>Write</strong>, pick an expiry (for example a year; set a reminder to
        renew it) and generate the SAS. Paste the Blob SAS URL, or the container URL and the token separately. Use a
        lifecycle management rule to delete old copies.
      </>
    ),
  };
  return <p className="rounded-lg border border-border/60 bg-surface-2/60 px-3 py-2 text-[11px] leading-relaxed text-fg-muted">{steps[target]}</p>;
}

export default function BackupsSettingsPage() {
  const me = useCurrentUser();
  const isAdmin = me?.role === "admin";

  const [view, setView] = useState<BackupsView | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [target, setTarget] = useState<Target>("aws");
  const [enabled, setEnabled] = useState(true);
  const [encrypt, setEncrypt] = useState(true);
  const [prefix, setPrefix] = useState("argus/");
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [containerUrl, setContainerUrl] = useState("");
  const [sasToken, setSasToken] = useState("");

  const [busy, setBusy] = useState<null | "save" | "test" | "now" | "remove">(null);
  const [msg, setMsg] = useState<Msg>(null);
  const [nowMsg, setNowMsg] = useState<Msg>(null);

  const applyRemote = useCallback((r: RemoteBackupView) => {
    setEnabled(r.provider ? r.enabled : true);
    setEncrypt(r.encrypt);
    setPrefix(r.prefix);
    if (r.provider === "azure") {
      setTarget("azure");
      setContainerUrl(r.azure?.containerUrl ?? "");
    } else if (r.provider === "s3") {
      setTarget(r.s3?.endpoint ? "s3compat" : "aws");
      setBucket(r.s3?.bucket ?? "");
      setRegion(r.s3?.region ?? "");
      setEndpoint(r.s3?.endpoint ?? "");
    }
    setAccessKeyId("");
    setSecretAccessKey("");
    setSasToken("");
  }, []);

  const reload = useCallback(async () => {
    const r = await api<BackupsView>("/api/db-backups");
    if (r.ok) setView(r.data);
  }, []);

  useEffect(() => {
    if (!me || !isAdmin) return;
    void api<BackupsView>("/api/db-backups").then((r) => {
      if (!r.ok) return setLoadErr(r.error);
      setView(r.data);
      applyRemote(r.data.remote);
    });
  }, [me, isAdmin, applyRemote]);

  async function test(): Promise<void> {
    setBusy("test");
    const r = await api<{ ok: boolean; error: string | null; object: string; latencyMs: number }>("/api/db-backups/remote/test", { method: "POST" });
    setBusy(null);
    if (!r.ok) setMsg({ ok: false, text: r.error });
    else if (r.data.ok) setMsg({ ok: true, text: `Wrote ${r.data.object} in ${(r.data.latencyMs / 1000).toFixed(1)}s.` });
    else setMsg({ ok: false, text: r.data.error ?? "Test failed" });
    await reload();
  }

  async function save() {
    setBusy("save");
    setMsg(null);
    const body =
      target === "azure"
        ? { provider: "azure", enabled, encrypt, prefix, azure: { containerUrl, ...(sasToken.trim() ? { sasToken } : {}) } }
        : {
            provider: "s3",
            enabled,
            encrypt,
            prefix,
            s3: {
              bucket,
              region,
              endpoint: target === "s3compat" ? endpoint : null,
              ...(accessKeyId.trim() ? { accessKeyId } : {}),
              ...(secretAccessKey.trim() ? { secretAccessKey } : {}),
            },
          };
    const r = await api<RemoteBackupView>("/api/db-backups/remote", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    setBusy(null);
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    applyRemote(r.data);
    await test();
  }

  async function remove() {
    setBusy("remove");
    const r = await api<RemoteBackupView>("/api/db-backups/remote", { method: "DELETE" });
    setBusy(null);
    if (r.ok) {
      applyRemote(r.data);
      setMsg({ ok: true, text: "Remote storage removed and its credentials deleted." });
      await reload();
    }
  }

  async function backupNow() {
    setBusy("now");
    setNowMsg(null);
    const r = await api<BackupsView & { taken: { name: string; bytes: number } | null; upload: { object: string } | null; uploadError: string | null }>(
      "/api/db-backups",
      { method: "POST" },
    );
    setBusy(null);
    if (!r.ok) return setNowMsg({ ok: false, text: r.error });
    setView(r.data);
    if (r.data.uploadError) setNowMsg({ ok: false, text: `Snapshot saved, but the upload failed: ${r.data.uploadError}` });
    else setNowMsg({ ok: true, text: r.data.upload ? `Saved and uploaded as ${r.data.upload.object}.` : "Snapshot saved." });
  }

  if (me && !isAdmin) {
    return (
      <p className="text-sm text-fg-muted" data-testid="backups-readonly">
        Only admins can see and change backups.
      </p>
    );
  }
  if (loadErr) return <p className="text-sm text-danger">{loadErr}</p>;
  if (!view) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-40" />
        <Skeleton className="h-80" />
      </div>
    );
  }

  const remote = view.remote;
  const s3 = target !== "azure";
  const keyStored = remote.credentials.s3AccessKey && remote.credentials.s3Secret;
  const canSave =
    !busy &&
    (s3
      ? bucket.trim() !== "" && (target === "aws" || endpoint.trim() !== "") && (keyStored || (accessKeyId.trim() !== "" && secretAccessKey.trim() !== ""))
      : containerUrl.trim() !== "" && (remote.credentials.azureSas || sasToken.trim() !== "" || containerUrl.includes("sig=")));
  const last = remote.lastUpload;

  return (
    <div className="space-y-6" data-testid="backups-panel">
      <Card>
        <CardHeader>
          <CardTitle>Database snapshots</CardTitle>
          <Button size="sm" onClick={() => void backupNow()} disabled={busy !== null} data-testid="backup-now">
            <IconSave className="h-3.5 w-3.5" />
            {busy === "now" ? "Backing up…" : "Back up now"}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-xs leading-relaxed text-fg-muted">
            Argus copies its whole database every day at 03:17 and before each upgrade, keeping the newest {view.keepDaily}{" "}
            daily copies in <code className="text-[11px]">{view.dir}</code>. A copy restores only with the same{" "}
            <code className="text-[11px]">ARGUS_MASTER_KEY</code>, so keep that key somewhere other than this server.
          </p>
          {nowMsg && <p className={cn("text-xs", nowMsg.ok ? "text-success" : "text-danger")} data-testid="backup-now-result">{nowMsg.text}</p>}
          {view.snapshots.length === 0 ? (
            <p className="text-xs text-fg-muted/70">No snapshots yet. The first one is taken tonight, or now with Back up now.</p>
          ) : (
            <table className="w-full text-left text-xs" data-testid="backup-list">
              <thead className="text-[10px] uppercase tracking-wider text-fg-muted/70">
                <tr>
                  <th className="py-1.5 font-medium">Taken</th>
                  <th className="py-1.5 font-medium">Kind</th>
                  <th className="py-1.5 text-right font-medium">Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40">
                {view.snapshots.slice(0, 12).map((s) => (
                  <tr key={s.name} title={s.name}>
                    <td className="py-1.5 text-fg">{fmtDate(s.takenAt)}</td>
                    <td className="py-1.5 text-fg-muted">{REASON_LABEL[s.reason]}</td>
                    <td className="py-1.5 text-right tabular-nums text-fg-muted">{fmtSize(s.bytes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <IconCloud className="h-4 w-4 text-accent" />
            <CardTitle>Off-server copy</CardTitle>
          </div>
          <Badge
            className={cn(
              remote.enabled && remote.configured && last?.ok && "border-success/20 bg-success/10 text-success",
              last && !last.ok && "border-danger/20 bg-danger/10 text-danger",
            )}
            data-testid="remote-status"
          >
            {!remote.provider ? "Off" : !remote.enabled ? "Paused" : last ? (last.ok ? "On" : "Last upload failed") : "Not uploaded yet"}
          </Badge>
        </CardHeader>
        <CardContent className="space-y-5">
          <p className="text-xs leading-relaxed text-fg-muted">
            Optional. After each snapshot, Argus also uploads it to storage you own, so a lost disk or volume doesn&apos;t
            take the backups with it. Argus holds a key that can only write there.
          </p>
          {last && (
            <p className={cn("text-[11px]", last.ok ? "text-fg-muted" : "text-danger")} data-testid="remote-last">
              Last upload {fmtDate(last.at)}: {last.ok ? `${last.object}${last.bytes ? ` (${fmtSize(last.bytes)})` : ""}` : last.error}
            </p>
          )}

          <div>
            <Label>Storage</Label>
            <Segmented<Target>
              options={[
                { value: "aws", label: "Amazon S3" },
                { value: "s3compat", label: "S3-compatible" },
                { value: "azure", label: "Azure Blob" },
              ]}
              value={target}
              onChange={(t) => {
                setTarget(t);
                setMsg(null);
              }}
              testIdPrefix="remote-"
            />
          </div>

          <Help target={target} />

          {s3 ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {target === "s3compat" && (
                <div className="sm:col-span-2">
                  <Label htmlFor="bk-endpoint">Endpoint URL</Label>
                  <Input id="bk-endpoint" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://<account>.r2.cloudflarestorage.com" data-testid="bk-endpoint" />
                </div>
              )}
              <div>
                <Label htmlFor="bk-bucket">Bucket</Label>
                <Input id="bk-bucket" value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="argus-backups" data-testid="bk-bucket" />
              </div>
              <div>
                <Label htmlFor="bk-region">Region</Label>
                <Input id="bk-region" value={region} onChange={(e) => setRegion(e.target.value)} placeholder={target === "aws" ? "eu-west-1" : "auto"} data-testid="bk-region" />
              </div>
              <div>
                <Label htmlFor="bk-akid">Access key ID</Label>
                <Input id="bk-akid" autoComplete="off" value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} placeholder={remote.credentials.s3AccessKey ? "•••••••• stored" : "AKIA…"} data-testid="bk-akid" />
              </div>
              <div>
                <Label htmlFor="bk-secret">Secret access key</Label>
                <Input id="bk-secret" type="password" autoComplete="off" value={secretAccessKey} onChange={(e) => setSecretAccessKey(e.target.value)} placeholder={remote.credentials.s3Secret ? "•••••••• stored" : ""} data-testid="bk-secret" />
              </div>
            </div>
          ) : (
            <div className="grid gap-4">
              <div>
                <Label htmlFor="bk-container">Container URL or Blob SAS URL</Label>
                <Input id="bk-container" value={containerUrl} onChange={(e) => setContainerUrl(e.target.value)} placeholder="https://<account>.blob.core.windows.net/argus-backups" data-testid="bk-container" />
              </div>
              <div>
                <Label htmlFor="bk-sas">SAS token</Label>
                <Input id="bk-sas" type="password" autoComplete="off" value={sasToken} onChange={(e) => setSasToken(e.target.value)} placeholder={remote.credentials.azureSas ? "•••••••• stored. Paste a new token to replace it." : "sv=…&sp=cw&…&sig=…  (not needed if the URL above has it)"} data-testid="bk-sas" />
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="bk-prefix">Folder (prefix)</Label>
              <Input id="bk-prefix" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="argus/" data-testid="bk-prefix" />
            </div>
            <div className="space-y-2 pt-6">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-fg">
                <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} className="h-4 w-4 accent-accent" data-testid="bk-encrypt" />
                Encrypt before upload
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm text-fg">
                <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="h-4 w-4 accent-accent" data-testid="bk-enabled" />
                Upload after each snapshot
              </label>
            </div>
          </div>
          <p className="-mt-2 text-[11px] text-fg-muted/60">
            Credentials are encrypted in the Argus vault and never shown again. Encrypted copies (<code>.db.enc</code>) open
            only with this server&apos;s master key: <code>bun run db:backup --decrypt in.db.enc out.db</code>.
          </p>

          <div className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-4">
            <Button onClick={() => void save()} disabled={!canSave} data-testid="bk-save">
              {busy === "save" ? "Saving…" : busy === "test" ? "Testing…" : "Save and test"}
            </Button>
            <Button variant="secondary" onClick={() => void test()} disabled={!remote.configured || busy !== null} data-testid="bk-test">
              Test connection
            </Button>
            {remote.provider && (
              <Button variant="ghost" onClick={() => void remove()} disabled={busy !== null} data-testid="bk-remove">
                Remove
              </Button>
            )}
            {msg && <span className={cn("text-xs", msg.ok ? "text-success" : "text-danger")} data-testid="bk-result">{msg.text}</span>}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
