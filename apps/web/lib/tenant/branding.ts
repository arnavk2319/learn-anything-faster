// Reads a tenant's branding for the layout and the admin settings page (T-152 design 4). No session needed: the
// login page is branded too. Both values are re-validated here; the server never fetches the logo URL.
import { cache } from "react";
import { organisations } from "../../db/schema";
import { withTenant, parseTenantId } from "../db";
import { sanitizeBranding, type BrandingT } from "./branding-schemas";

export type TenantBranding = BrandingT & { name: string };

export const getBranding = cache(async (tenantId: string): Promise<TenantBranding | null> => {
  const rows = await withTenant(parseTenantId(tenantId), (tx) => tx.from(organisations));
  const org = rows[0];
  if (!org) return null;
  return {
    name: org.name,
    ...sanitizeBranding({ logoUrl: org.logoUrl, accentColor: org.accentColor }),
  };
});
