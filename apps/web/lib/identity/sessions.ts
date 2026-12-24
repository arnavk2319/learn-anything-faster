// Session service (T-133 design s7). Executor-parameterised so it runs on the runtime db or inside withTenant (the raw transaction handle).
// Pure time rules first, then thin wrappers over the identity SQL in lib/db.
import {
  deleteSessionRow,
  deleteSessionsForMembership,
  deleteSessionsForUser,
  insertSessionRow,
  pruneSessionRows,
  selectSessionRow,
  touchSessionRow,
} from "../db/identity-sessions";
import { pruneLoginTokenRows } from "../db/identity-login-tokens";
import { runtimeExec, type IdentityExec } from "../db/identity-exec";
import { PRUNE_BATCH, SESSION_LIFETIMES, TOUCH_INTERVAL_MS, type SessionRole } from "./lifetimes";
import { generateToken, hashToken } from "./tokens";
import type { SessionRowT } from "./schemas";

/** Expired at or after either limit. */
export function evaluateSession(
  row: { expiresAt: Date; idleExpiresAt: Date },
  now: Date,
): "valid" | "expired" {
  return now >= row.expiresAt || now >= row.idleExpiresAt ? "expired" : "valid";
}

export function newSessionTimes(
  role: SessionRole,
  now: Date,
): { expiresAt: Date; idleExpiresAt: Date } {
  const { absoluteMs, idleMs } = SESSION_LIFETIMES[role];
  const expiresAt = new Date(now.getTime() + absoluteMs);
  return {
    expiresAt,
    idleExpiresAt: new Date(Math.min(now.getTime() + idleMs, expiresAt.getTime())),
  };
}

/** Slide the idle expiry at most once per TOUCH_INTERVAL_MS, never past the absolute expiry. Null: skip. */
export function planTouch(
  row: { lastSeenAt: Date; expiresAt: Date },
  role: SessionRole,
  now: Date,
): { lastSeenAt: Date; idleExpiresAt: Date } | null {
  if (now.getTime() - row.lastSeenAt.getTime() < TOUCH_INTERVAL_MS) return null;
  const idle = Math.min(now.getTime() + SESSION_LIFETIMES[role].idleMs, row.expiresAt.getTime());
  return { lastSeenAt: now, idleExpiresAt: new Date(idle) };
}

export async function createSession(
  exec: IdentityExec,
  i: { tenantId: string; membershipId: string; userId: string; role: SessionRole; now: Date },
): Promise<{ token: string; expiresAt: Date }> {
  const { token, hash } = generateToken();
  const t = newSessionTimes(i.role, i.now);
  await insertSessionRow(exec, { tokenHash: hash, ...i, ...t });
  return { token, expiresAt: t.expiresAt };
}

/** Row if present and unexpired; an expired row is deleted. */
export async function validateSession(
  exec: IdentityExec,
  tokenHash: string,
  now: Date,
): Promise<SessionRowT | null> {
  const row = await selectSessionRow(exec, tokenHash);
  if (!row) return null;
  if (evaluateSession(row, now) === "expired") {
    await deleteSessionRow(exec, tokenHash);
    return null;
  }
  return row;
}

export async function touchSession(
  exec: IdentityExec,
  row: SessionRowT,
  role: SessionRole,
  now: Date,
): Promise<void> {
  const plan = planTouch(row, role, now);
  if (plan) await touchSessionRow(exec, row.tokenHash, plan.lastSeenAt, plan.idleExpiresAt);
}

export async function revokeSession(tokenHash: string, exec?: IdentityExec): Promise<void> {
  await deleteSessionRow(exec ?? (await runtimeExec()), tokenHash);
}
export const revokeAllForMembership = deleteSessionsForMembership;
export async function revokeAllForUser(userId: string, exec?: IdentityExec): Promise<void> {
  await deleteSessionsForUser(exec ?? (await runtimeExec()), userId);
}

/** Bounded delete of expired sessions and spent or old tokens. Never throws: a sign-in must not fail on housekeeping.
 *  Call it outside any open transaction (an error would abort the transaction). */
export async function pruneExpired(
  exec: IdentityExec,
  now: Date,
  onError?: (e: unknown) => void,
): Promise<void> {
  try {
    await pruneSessionRows(exec, now, PRUNE_BATCH);
    await pruneLoginTokenRows(exec, now, PRUNE_BATCH);
  } catch (e) {
    try {
      onError?.(e);
    } catch {
      // reporting must never break a sign-in
    }
  }
}

export { hashToken };
