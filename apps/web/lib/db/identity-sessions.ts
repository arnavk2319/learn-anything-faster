// Identity-class SQL for `sessions` (no RLS; read before a tenant is known). Every statement is parameterised.
// `now` is always passed in so tests can use a fake clock. Only sha256 hashes cross this boundary.
import { sql } from "drizzle-orm";
import { SessionRowSchema, type SessionRowT } from "../identity/schemas";
import { rowsOf, type IdentityExec } from "./identity-exec";

const COLS = sql`token_hash AS "tokenHash", tenant_id AS "tenantId", membership_id AS "membershipId",
  user_id AS "userId", auth_method AS "authMethod", created_at AS "createdAt", last_seen_at AS "lastSeenAt",
  expires_at AS "expiresAt", idle_expires_at AS "idleExpiresAt"`;

export async function insertSessionRow(
  exec: IdentityExec,
  r: {
    tokenHash: string;
    tenantId: string;
    membershipId: string;
    userId: string;
    now: Date;
    expiresAt: Date;
    idleExpiresAt: Date;
  },
): Promise<void> {
  await exec.execute(sql`
    INSERT INTO sessions (token_hash, tenant_id, membership_id, user_id, auth_method, created_at, last_seen_at, expires_at, idle_expires_at)
    VALUES (${r.tokenHash}, ${r.tenantId}::uuid, ${r.membershipId}::uuid, ${r.userId}::uuid, 'email_link',
      ${r.now}::timestamptz, ${r.now}::timestamptz, ${r.expiresAt}::timestamptz, ${r.idleExpiresAt}::timestamptz)`);
}

export async function selectSessionRow(
  exec: IdentityExec,
  tokenHash: string,
): Promise<SessionRowT | null> {
  const row = rowsOf(
    await exec.execute(sql`SELECT ${COLS} FROM sessions WHERE token_hash = ${tokenHash}`),
  )[0];
  return row ? SessionRowSchema.parse(row) : null;
}

export async function touchSessionRow(
  exec: IdentityExec,
  tokenHash: string,
  lastSeenAt: Date,
  idleExpiresAt: Date,
): Promise<void> {
  await exec.execute(sql`UPDATE sessions SET last_seen_at = ${lastSeenAt}::timestamptz,
    idle_expires_at = ${idleExpiresAt}::timestamptz WHERE token_hash = ${tokenHash}`);
}

export async function deleteSessionRow(exec: IdentityExec, tokenHash: string): Promise<void> {
  await exec.execute(sql`DELETE FROM sessions WHERE token_hash = ${tokenHash}`);
}

export async function deleteSessionsForMembership(
  exec: IdentityExec,
  membershipId: string,
): Promise<void> {
  await exec.execute(sql`DELETE FROM sessions WHERE membership_id = ${membershipId}::uuid`);
}

export async function deleteSessionsForUser(exec: IdentityExec, userId: string): Promise<void> {
  await exec.execute(sql`DELETE FROM sessions WHERE user_id = ${userId}::uuid`);
}

/** Bounded delete of expired sessions (design s8). */
export async function pruneSessionRows(
  exec: IdentityExec,
  now: Date,
  limit: number,
): Promise<void> {
  await exec.execute(sql`DELETE FROM sessions WHERE ctid IN (
    SELECT ctid FROM sessions WHERE expires_at < ${now}::timestamptz OR idle_expires_at < ${now}::timestamptz
    LIMIT ${limit})`);
}
