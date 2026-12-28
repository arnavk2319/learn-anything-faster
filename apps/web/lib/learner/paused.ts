// Paused-member check (T-154). A deactivated member whose session row is still present sees a static "access paused"
// page. Deactivation normally revokes sessions in the same transaction (then the guard redirects to login), so this
// covers the window before revocation and stale rows. It runs BEFORE the guard because the session provider deletes
// the row of a non-active member. Returns a boolean only: no tenant data crosses this function.
import { eq } from "drizzle-orm";
import { memberships } from "../../db/schema";
import { parseTenantId, withTenant } from "../db";
import { runtimeExec } from "../db/identity-exec";
import { cookieName, readCookie } from "../identity/cookie";
import { validateSession } from "../identity/sessions";
import { hashToken } from "../identity/tokens";

export async function isPausedMember(
  slug: string,
  tenantId: string,
  cookieHeader: string,
): Promise<boolean> {
  const token = readCookie(cookieHeader, cookieName(slug));
  if (!token) return false;
  const row = await validateSession(await runtimeExec(), hashToken(token), new Date());
  // A session for another tenant never pauses this one (the guard answers it).
  if (!row || row.tenantId !== tenantId) return false;
  const m = await withTenant(parseTenantId(tenantId), async (tx) =>
    (await tx.from(memberships).where(eq(memberships.id, row.membershipId))).at(0),
  );
  return m?.status === "deactivated" && m.userId === row.userId;
}
