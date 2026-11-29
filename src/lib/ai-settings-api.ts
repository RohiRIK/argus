/** Fetch a checked Argus AI settings response without exposing provider credentials. */
export async function aiSettingsApi<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.success) throw new Error(payload?.error?.message ?? "Could not complete the request. Try again.");
  return payload.data as T;
}
