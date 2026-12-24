// Membership deactivation (T-133 design s7): status change, session revoke and unused-link delete in ONE transaction.
import { eq } from "drizzle-orm";
import { memberships } from "../../db/schema";
import { deleteUnusedLoginTokens } from "../db/identity-login-tokens";
import { parseTenantId, withTenant } from "../db";
import { revokeAllForMembership } from "./sessions";

/** Returns true when a membership row was updated. Rolls back everything if any step throws. */
export async function deactivateMembership(
  tenantId: string,
  membershipId: string,
  now: Date = new Date(),
): Promise<boolean> {
  return withTenant(parseTenantId(tenantId), async (tx) => {
    const rows = await tx
      .update(memberships)
      .set({ status: "deactivated", deactivatedAt: now })
      .where(eq(memberships.id, membershipId));
    // tenant-raw: sessions and login_tokens are identity class; revoked in the same tx as the status change
    await revokeAllForMembership(tx.raw, membershipId);
    // tenant-raw: same transaction, unused sign-in links of this membership
    await deleteUnusedLoginTokens(tx.raw, membershipId);
    return rows.length > 0;
  });
}
