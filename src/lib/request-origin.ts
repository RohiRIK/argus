/** Derive external origin behind a reverse proxy (X-Forwarded-Host/Proto), falling back to req.url. */
export function getPublicOrigin(req: Request): string {
  const fwdHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const fwdProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (fwdHost) {
    const proto = fwdProto || new URL(req.url).protocol.replace(":", "");
    return `${proto}://${fwdHost}`;
  }
  return new URL(req.url).origin;
}

/**
 * The client's address, for sign-in throttling. Inside the container the HTTPS front
 * replaces X-Forwarded-For with the real peer address; behind another reverse proxy
 * the right-most entry is the one that proxy added. Undefined when unknown.
 */
export function getClientIp(req: Request): string | undefined {
  const xff = req.headers.get("x-forwarded-for");
  const last = xff?.split(",").map((s) => s.trim()).filter(Boolean).at(-1);
  return last || req.headers.get("x-real-ip")?.trim() || undefined;
}
