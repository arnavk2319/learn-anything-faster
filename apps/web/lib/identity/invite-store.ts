// Shared invitation insert (T-134 handler and T-138 provisioning script). One upsert on the partial unique index:
// a resend replaces the token. Returns the raw token, which the caller may put only into the email body.
import { sql } from "drizzle-orm";
import type { TenantTx } from "../db";
import { INVITE_TTL_MS } from "./invite-config";
import { generateToken } from "./tokens";

export async function insertInvitation(
  tx: TenantTx,
  i: {
    tenantId: string;
    email: string;
    role: "learner" | "tenant_admin";
    invitedBy: string;
    now: Date;
  },
): Promise<string> {
  const { token, hash } = generateToken();
  const expiresAt = new Date(i.now.getTime() + INVITE_TTL_MS);
  // tenant-raw: ON CONFLICT upsert on the partial unique index (resend replaces); tenant_id set explicitly, RLS WITH CHECK applies
  await tx.raw.execute(sql`
      INSERT INTO invitations (tenant_id, email, role, invited_by, token_hash, expires_at, created_at)
      VALUES (${i.tenantId}::uuid, ${i.email}, ${i.role}::membership_role, ${i.invitedBy}::uuid, ${hash},
        ${expiresAt}::timestamptz, ${i.now}::timestamptz)
      ON CONFLICT (tenant_id, email) WHERE used_at IS NULL DO UPDATE SET
        token_hash = excluded.token_hash, role = excluded.role, invited_by = excluded.invited_by,
        expires_at = excluded.expires_at, created_at = excluded.created_at`);
  return token;
}
