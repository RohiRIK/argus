import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ValidationError } from "@/lib/errors";

/**
 * Outbound URL guard (SSRF). Argus calls URLs that an admin typed in: webhook
 * targets and AI model servers. Without a check, such a URL can reach the
 * container's own loopback services, the LAN, or a cloud metadata endpoint
 * (169.254.169.254) and hand back credentials.
 *
 * Two policies:
 * - "public" (webhooks): loopback, private, link-local, CGNAT, multicast and
 *   reserved addresses are refused, unless the host is in
 *   ARGUS_ALLOWED_PRIVATE_HOSTS.
 * - "model-server" (AI base URLs): a local Ollama or LM Studio on the LAN is
 *   normal, so only link-local addresses (cloud metadata) and 0.0.0.0 are refused.
 *
 * The check resolves the host name and inspects every address it returns. A
 * name that does not resolve passes, because the request will fail anyway.
 */

export type OutboundPolicy = "public" | "model-server";

export type LookupFn = (host: string) => Promise<string[]>;

const defaultLookup: LookupFn = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

function v4ToInt(ip: string): number {
  return ip.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
}

function inV4(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return (v4ToInt(ip) & mask) === (v4ToInt(base) & mask);
}

const V4_BLOCKED = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3", // multicast + reserved + broadcast
];

/** Expand an IPv6 address to its 8 groups (no zone id). */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/gu, "").split("%")[0] ?? "";
  // Trailing dotted IPv4 (::ffff:1.2.3.4) → two hex groups.
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/u.exec(s);
  if (dotted) {
    const n = v4ToInt(dotted[1]);
    s = s.slice(0, -dotted[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array(Math.max(fill, 0)).fill("0"), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}

/** The embedded IPv4 address of an IPv4-mapped or NAT64 IPv6 address, if any. */
function embeddedV4(g: number[]): string | null {
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0);
  if (!mapped && !nat64) return null;
  return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff].join(".");
}

/** Link-local, including the cloud metadata addresses (169.254.169.254, fd00:ec2::254). */
export function isLinkLocalAddress(ip: string): boolean {
  if (isIP(ip) === 4) return inV4(ip, "169.254.0.0/16") || inV4(ip, "0.0.0.0/32");
  const g = v6Groups(ip);
  if (!g) return true;
  const v4 = embeddedV4(g);
  if (v4) return isLinkLocalAddress(v4);
  const metadata = g[0] === 0xfd00 && g[1] === 0x0ec2 && g.slice(2, 7).every((x) => x === 0) && g[7] === 0x254;
  return (g[0] & 0xffc0) === 0xfe80 || metadata || g.every((x) => x === 0);
}

/** True for any address that is not on the public internet. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 4) return V4_BLOCKED.some((c) => inV4(ip, c));
  const g = v6Groups(ip);
  if (!g) return true;
  const v4 = embeddedV4(g);
  if (v4) return isPrivateAddress(v4);
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

function allowedHosts(): Set<string> {
  return new Set(
    (process.env.ARGUS_ALLOWED_PRIVATE_HOSTS ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  );
}

function refuse(field: string, message: string): never {
  throw new ValidationError(message, { [field]: message });
}

/**
 * Throw a ValidationError when `raw` may not be called under `policy`.
 * `field` names the form field in the error (url, baseUrl).
 */
export async function assertOutboundUrl(
  raw: string,
  policy: OutboundPolicy,
  opts: { field?: string; lookup?: LookupFn } = {},
): Promise<void> {
  const field = opts.field ?? "url";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    refuse(field, "Enter a full URL, starting with https://");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") refuse(field, "The URL must start with http:// or https://");
  if (url.username || url.password) refuse(field, "Put credentials in the secret field, not in the URL");

  const host = url.hostname.replace(/^\[|\]$/gu, "").toLowerCase();
  if (allowedHosts().has(host)) return;

  const bad = policy === "public" ? isPrivateAddress : isLinkLocalAddress;
  const hint =
    policy === "public"
      ? "Argus does not send to internal or private addresses. To allow this host, add it to ARGUS_ALLOWED_PRIVATE_HOSTS."
      : "Argus does not call link-local addresses such as the cloud metadata service.";

  if (isIP(host)) {
    if (bad(host)) refuse(field, `${host} is not allowed. ${hint}`);
    return;
  }
  if (policy === "public" && (host === "localhost" || host.endsWith(".localhost"))) {
    refuse(field, `${host} is not allowed. ${hint}`);
  }

  let addresses: string[];
  try {
    addresses = await (opts.lookup ?? defaultLookup)(host);
  } catch {
    return; // does not resolve: the request itself will fail with a clear error
  }
  const hit = addresses.find(bad);
  if (hit) refuse(field, `${host} resolves to ${hit}, which is not allowed. ${hint}`);
}
