// Identity-class reads (no RLS, no tenant context): the only one T-130 needs is slug -> tenant.
import { eq } from "drizzle-orm";
import { tenantSlugs } from "../../db/schema";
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
