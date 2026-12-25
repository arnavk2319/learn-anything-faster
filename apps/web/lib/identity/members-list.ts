// Admin members list (T-137). Read-only; runs inside the guard's tenant transaction after a members.read allow.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { rowsOf } from "../db/identity-exec";
import type { TenantTx } from "../db";

export const MemberListItemSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(["learner", "tenant_admin"]),
  status: z.enum(["invited", "active", "deactivated"]),
  createdAt: z.coerce.date(),
});
export type MemberListItem = z.infer<typeof MemberListItemSchema>;

const LIMIT = 500;

export async function listMembers(tx: TenantTx): Promise<MemberListItem[]> {
  // tenant-raw: users is identity class; joined to this tenant's memberships in the guard's transaction
  const res = await tx.raw.execute(sql`
    SELECT m.id, u.email, m.role, m.status, m.created_at AS "createdAt"
    FROM memberships m JOIN users u ON u.id = m.user_id
    WHERE m.tenant_id = ${tx.tenantId}::uuid
    ORDER BY m.created_at ASC LIMIT ${LIMIT}`);
  return rowsOf(res).map((r) => MemberListItemSchema.parse(r));
}
