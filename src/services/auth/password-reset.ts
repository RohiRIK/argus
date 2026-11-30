import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { usersDao, normalizeUsername } from "@/db/dao/users";
import { auditDao } from "@/db/dao/audit";
import { getEnv } from "@/config/env";
import { UnauthorizedError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import type { User } from "@/db/schema";
import type { EmailTransport } from "@/services/dispatch/email";
import { clearFailures, hashPassword, validatePassword } from "./accounts";
import { accountMailSender } from "./mail";
import { escapeHtml, layout, sendAccountEmail } from "./users";

/**
 * Forgot password for password accounts:
 *   1. requestReset      username → 8-digit code by email, or to the Argus log
 *                        when Argus has no sender mailbox (see resetChannel)
 *   2. verifyResetCode   code     → one-time ticket (the route keeps it in an HttpOnly cookie)
 *   3. completeReset     ticket + new password
 *
 * The current password keeps working until step 3. Codes and tickets remember the
 * account's `updatedAt`: any later change to the account (switch off, email, password,
 * disable, host reset, delete) rejects them, so no caller has to cancel anything.
 *
 * State is in memory (one web process); a restart cancels pending resets.
 */
export const CODE_TTL_MS = 10 * 60_000;
export const TICKET_TTL_MS = 10 * 60_000;
const MAX_TRIES = 5;
const COOLDOWN_MS = 60_000;
const WINDOW_MS = 60 * 60_000;
const PER_USERNAME = 5;
// Higher than per username: behind a proxy or NAT many people share one address.
const PER_ADDRESS = 20;
const MAX_ENTRIES = 10_000;

/**
 * How a code reaches its owner. "email": opted-in accounts with an address, once a sender
 * mailbox is set up. "log": with no sender mailbox, any active password account gets its
 * code in the Argus log, which only someone with host access can read (like the setup
 * code). null: no self-service reset; the host CLI `auth:reset-password` still works.
 */
export type ResetChannel = "email" | "log";

export function resetChannel(): ResetChannel | null {
  if (accountMailSender()) return "email";
  return getEnv().ARGUS_RESET_CODE_LOG === "on" ? "log" : null;
}

interface Grant {
  userId: string;
  stamp: string;
  expiresAt: number;
  channel: ResetChannel;
}
interface ResetState {
  codes: Map<string, Grant & { hash: Buffer; tries: number }>;
  tickets: Map<string, Grant>;
  requests: Map<string, number[]>;
}
const g = globalThis as unknown as { __argusReset?: ResetState };
const state: ResetState = (g.__argusReset ??= { codes: new Map(), tickets: new Map(), requests: new Map() });

/** Drop dead entries, then the oldest ones, so a flood can't grow memory without end. */
function bound<V>(map: Map<string, V>, dead: (v: V) => boolean): void {
  if (map.size < MAX_ENTRIES) return;
  for (const [k, v] of map) if (dead(v)) map.delete(k);
  for (const k of map.keys()) {
    if (map.size < MAX_ENTRIES / 2) return;
    map.delete(k);
  }
}

function hashCode(userId: string, code: string): Buffer {
  const key = getEnv().ARGUS_MASTER_KEY;
  if (!key) throw new UnauthorizedError("Password reset is unavailable until ARGUS_MASTER_KEY is set");
  return createHmac("sha256", Buffer.from(key, "hex")).update(`argus:reset-code:v1:${userId}:${code}`).digest();
}

const hashTicket = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

/** Where reset codes go: the recovery email, else the main one. */
const codeAddress = (user: User) => user.recoveryEmail || user.email;

/** The account, if it may still reset its own password through this channel. */
function eligible(user: User | undefined, channel: ResetChannel): User | undefined {
  if (!user || user.authSource !== "local" || user.disabledAt) return undefined;
  if (channel === "log") return user;
  return user.selfResetEnabled && codeAddress(user) ? user : undefined;
}

/** The account a code or ticket was issued for, if nothing about it changed since. */
function unchanged(grant: Grant, now: number): User | undefined {
  if (now >= grant.expiresAt) return undefined;
  const user = eligible(usersDao.findById(grant.userId), grant.channel);
  return user?.updatedAt === grant.stamp ? user : undefined;
}

function audit(action: string, username: string, outcome: "success" | "error" = "success") {
  auditDao.record({ action, outcome, detail: { username } });
}

/** Counts the request against both limits, or refuses it. Same for known and unknown names. */
function assertRequestAllowed(username: string, ip: string | undefined, now: number): void {
  const recent = (key: string) => (state.requests.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
  const userKey = `user|${username}`;
  const ipKey = `ip|${ip ?? "unknown"}`;
  const byUser = recent(userKey);
  const byIp = recent(ipKey);
  const waits = [
    byUser.length ? byUser.at(-1)! + COOLDOWN_MS - now : 0,
    byUser.length >= PER_USERNAME ? byUser[0]! + WINDOW_MS - now : 0,
    byIp.length >= PER_ADDRESS ? byIp[0]! + WINDOW_MS - now : 0,
  ];
  const waitMs = Math.max(...waits);
  if (waitMs > 0) {
    const secs = Math.ceil(waitMs / 1000);
    const when = secs >= 120 ? `${Math.ceil(secs / 60)} minutes` : `${secs} seconds`;
    throw new UnauthorizedError(`Too many requests — try again in ${when}`);
  }
  bound(state.requests, (times) => times.every((t) => now - t >= WINDOW_MS));
  state.requests.set(userKey, [...byUser, now]);
  state.requests.set(ipKey, [...byIp, now]);
}

function codeEmail(username: string, code: string) {
  return {
    subject: "Your Argus password reset code",
    html: layout(
      `<p>Hi,</p>
<p>Use this code to reset the password of the Argus account <strong>${escapeHtml(username)}</strong>:</p>
<p style="font-family:Consolas,monospace;font-size:22px;letter-spacing:3px"><strong>${code}</strong></p>
<p style="color:#57606a;font-size:13px">It works once, for 10 minutes. If you didn't ask for it, ignore this email: your password has not changed.</p>`,
    ),
  };
}

/** Send after the current request has been answered, so reply time says nothing about the account. */
async function sendLater(
  action: string,
  username: string,
  to: string[],
  mail: { subject: string; html: string },
  transport: EmailTransport | undefined,
): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  // One message per address, so one bad mailbox doesn't stop the other.
  for (const address of new Set(to)) {
    const res = await sendAccountEmail(address, mail, { transport });
    if (!res.emailSent) logger.warn(`auth: ${action} email was not sent: ${res.emailError}`);
    audit(action, username, res.emailSent ? "success" : "error");
  }
}

/**
 * Step 1. Throws only for rate limits. `delivery` resolves when the email (if any) has
 * gone; the route does not wait for it.
 */
export function requestReset(
  username: string,
  opts: { ip?: string; now?: number; transport?: EmailTransport } = {},
): { delivery: Promise<void> } {
  const now = opts.now ?? Date.now();
  const name = normalizeUsername(username);
  assertRequestAllowed(name, opts.ip, now);
  const channel = resetChannel();
  const user = channel ? eligible(usersDao.findByUsername(name), channel) : undefined;
  if (!channel || !user) return { delivery: Promise.resolve() };
  const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
  bound(state.codes, (c) => now >= c.expiresAt);
  state.codes.set(name, {
    userId: user.id,
    stamp: user.updatedAt,
    expiresAt: now + CODE_TTL_MS,
    hash: hashCode(user.id, code),
    tries: 0,
    channel,
  });
  if (channel === "log") {
    // stdout on purpose, like the setup code: `docker logs <container> | grep 'reset code'`.
    console.log(
      `[argus] Password reset code for "${user.username}": ${code} (works once, for 10 minutes; enter it on the sign-in page)`,
    );
    audit("auth.reset_request", user.username);
    return { delivery: Promise.resolve() };
  }
  const mail = codeEmail(user.username, code);
  return { delivery: sendLater("auth.reset_request", user.username, [codeAddress(user)!], mail, opts.transport) };
}

const BAD_CODE = "That code is not right or has expired. Check it, or request a new one.";

/** Step 2. Consumes the code and returns a one-time ticket. */
export function verifyResetCode(username: string, code: string, opts: { now?: number } = {}): string {
  const now = opts.now ?? Date.now();
  const name = normalizeUsername(username);
  const pending = state.codes.get(name);
  const user = pending && unchanged(pending, now);
  if (!pending || !user) {
    state.codes.delete(name);
    throw new UnauthorizedError(BAD_CODE);
  }
  if (!timingSafeEqual(pending.hash, hashCode(user.id, code.replace(/\s/gu, "")))) {
    pending.tries += 1;
    if (pending.tries >= MAX_TRIES) {
      state.codes.delete(name);
      audit("auth.reset_lockout", name, "error");
    }
    throw new UnauthorizedError(BAD_CODE);
  }
  state.codes.delete(name);
  const ticket = randomBytes(32).toString("base64url");
  bound(state.tickets, (t) => now >= t.expiresAt);
  state.tickets.set(hashTicket(ticket), {
    userId: user.id,
    stamp: user.updatedAt,
    expiresAt: now + TICKET_TTL_MS,
    channel: pending.channel,
  });
  return ticket;
}

const BAD_TICKET = "This reset has expired. Start again from “Forgot password?”.";

/** Step 3. Sets the new password and signs the user out everywhere. */
export async function completeReset(
  ticket: string,
  newPassword: string,
  opts: { now?: number; transport?: EmailTransport } = {},
): Promise<{ delivery: Promise<void> }> {
  const now = opts.now ?? Date.now();
  const key = hashTicket(ticket);
  const grant = state.tickets.get(key);
  if (!grant || !unchanged(grant, now)) {
    state.tickets.delete(key);
    throw new UnauthorizedError(BAD_TICKET);
  }
  // A refused password keeps the ticket, so the user can pick another one.
  validatePassword(newPassword, "newPassword");
  // Taken before the first await: a second submission finds nothing.
  state.tickets.delete(key);
  const hash = await hashPassword(newPassword);
  const user = unchanged(grant, now);
  if (!user) throw new UnauthorizedError(BAD_TICKET);
  usersDao.setPassword(user.id, hash, false);
  usersDao.revokeSessions(user.id);
  clearFailures(user.username);
  audit("auth.reset_complete", user.username);
  const notice = {
    subject: "Your Argus password was changed",
    html: layout(
      `<p>Hi,</p>
<p>The password of the Argus account <strong>${escapeHtml(user.username)}</strong> was reset with ${grant.channel === "log" ? "a code from the Argus log" : "an emailed code"}. Every signed-in browser was signed out.</p>
<p style="color:#57606a;font-size:13px">If this wasn't you, contact your Argus administrator now.</p>`,
    ),
  };
  const both = [user.email, user.recoveryEmail].filter((a): a is string => Boolean(a));
  return { delivery: sendLater("auth.reset_notice", user.username, both, notice, opts.transport) };
}

/** Tests only. */
export function resetPasswordResetState(): void {
  state.codes.clear();
  state.tickets.clear();
  state.requests.clear();
}
