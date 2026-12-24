// Identity-class reads (no RLS, no tenant context): the only one T-130 needs is slug -> tenant.
import { eq } from "drizzle-orm";
import { tenantSlugs, users } from "../../db/schema";
import { getRuntimeHandle } from "./pool";

export async function lookupTenantIdBySlug(slug: string): Promise<string | null> {
  const { db } = await getRuntimeHandle();
  const rows = await db
    .select({ tenantId: tenantSlugs.tenantId })
    .from(tenantSlugs)
    .where(eq(tenantSlugs.slug, slug))
    .limit(1);
  return rows[0]?.tenantId ?? null;
}

/** Users are identity class (no tenant). Email must already be lowercased by the caller. */
export async function findUserIdByEmail(email: string): Promise<string | null> {
  const { db } = await getRuntimeHandle();
  const rows = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  return rows[0]?.id ?? null;
}
