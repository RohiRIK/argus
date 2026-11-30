import { cn } from "@/lib/utils";
import type { Notice } from "./types";

export function NoticeBanner({ notice }: { notice: Notice }) {
  if (!notice) return null;
  return (
    <div
      role="status"
      data-testid="users-notice"
      className={cn(
        "rounded-lg border px-3 py-2 text-xs",
        notice.tone === "ok" && "border-success/30 bg-success/5 text-fg",
        notice.tone === "warn" && "border-warning/30 bg-warning/5 text-fg",
        notice.tone === "error" && "border-danger/30 bg-danger/5 text-danger",
      )}
    >
      {notice.text}
    </div>
  );
}
