"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/primitives";

export interface EntraPerson {
  id: string;
  displayName: string;
  email: string;
}

/** Search people in Entra ID and pick one. */
export function EntraPersonPicker({ value, onChange }: { value: EntraPerson | null; onChange: (p: EntraPerson | null) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<EntraPerson[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The query the shown results belong to; while it differs from q we are searching.
  const [doneFor, setDoneFor] = useState("");

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return;
    const t = setTimeout(() => {
      void fetch(`/api/directory?kind=users&q=${encodeURIComponent(q.trim())}`)
        .then((r) => r.json())
        .then((b) => {
          if (b.success) {
            setError(null);
            setResults(b.data as EntraPerson[]);
          } else {
            setError(b.error?.message ?? "Search failed");
          }
        })
        .catch(() => setError("Search failed"))
        .finally(() => setDoneFor(term));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  if (value) {
    return (
      <div
        className="flex h-9 items-center justify-between rounded-md border border-border/60 bg-surface px-3 text-sm"
        data-testid="entra-person-picked"
      >
        <span className="truncate">
          <span className="text-fg">{value.displayName}</span>
          <span className="ml-2 text-xs text-fg-muted">{value.email}</span>
        </span>
        <button type="button" className="text-xs text-fg-muted hover:text-fg" onClick={() => onChange(null)}>
          Change
        </button>
      </div>
    );
  }
  return (
    <div className="relative">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or email…" data-testid="entra-person-search" />
      {q.trim().length >= 2 && (
        <ul
          className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-md border border-border/70 bg-surface py-1 shadow-lg"
          data-testid="entra-person-results"
        >
          {doneFor !== q.trim() ? (
            <li className="px-3 py-1.5 text-xs text-fg-muted">Searching Entra ID…</li>
          ) : error ? (
            <li className="px-3 py-1.5 text-xs text-danger">{error}</li>
          ) : results.length === 0 ? (
            <li className="px-3 py-1.5 text-xs text-fg-muted">No one in Entra ID matches “{q.trim()}”.</li>
          ) : (
            results.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="w-full px-3 py-1.5 text-left hover:bg-surface-2"
                  onClick={() => {
                    onChange(p);
                    setQ("");
                    setResults([]);
                  }}
                >
                  <span className="text-sm text-fg">{p.displayName}</span>
                  <span className="ml-2 text-xs text-fg-muted">{p.email}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
