// Identity-class SQL for `login_tokens`. Redeeming is one atomic UPDATE ... RETURNING, so a double POST has one winner.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { rowsOf, type IdentityExec } from "./identity-exec";

export async function insertLoginTokenRow(
  exec: IdentityExec,
  r: {
    tokenHash: string;
    tenantId: string;
    membershipId: string;
    userId: string;
    now: Date;
    expiresAt: Date;
  },
): Promise<void> {
  await exec.execute(sql`
    INSERT INTO login_tokens (token_hash, tenant_id, membership_id, user_id, created_at, expires_at)
    VALUES (${r.tokenHash}, ${r.tenantId}::uuid, ${r.membershipId}::uuid, ${r.userId}::uuid,
      ${r.now}::timestamptz, ${r.expiresAt}::timestamptz)`);
}

export async function deleteUnusedLoginTokens(
  exec: IdentityExec,
  membershipId: string,
): Promise<void> {
  await exec.execute(
    sql`DELETE FROM login_tokens WHERE membership_id = ${membershipId}::uuid AND used_at IS NULL`,
  );
}

const Redeemed = z.object({ membershipId: z.uuid(), userId: z.uuid() });

/** Marks the token used if it is unused, unexpired and belongs to this tenant. Null for every other case. */
export async function redeemLoginTokenRow(
  exec: IdentityExec,
  tokenHash: string,
  tenantId: string,
  now: Date,
): Promise<{ membershipId: string; userId: string } | null> {
  const row = rowsOf(
    await exec.execute(sql`
      UPDATE login_tokens SET used_at = ${now}::timestamptz
      WHERE token_hash = ${tokenHash} AND tenant_id = ${tenantId}::uuid AND used_at IS NULL
        AND expires_at > ${now}::timestamptz
      RETURNING membership_id AS "membershipId", user_id AS "userId"`),
  )[0];
  return row ? Redeemed.parse(row) : null;
}

/** Bounded delete of tokens expired or spent more than a day ago (design s8). */
export async function pruneLoginTokenRows(
  exec: IdentityExec,
  now: Date,
  limit: number,
): Promise<void> {
  await exec.execute(sql`DELETE FROM login_tokens WHERE ctid IN (
    SELECT ctid FROM login_tokens
    WHERE expires_at < ${now}::timestamptz - interval '1 day' OR used_at < ${now}::timestamptz - interval '1 day'
    LIMIT ${limit})`);
}
