import { tenantResource, withAuthz } from "@/lib/authz";
import { putBranding } from "@/lib/tenant/branding-handler";
import { brandingDeps } from "@/lib/tenant/branding-deps";

export const dynamic = "force-dynamic";

export const PUT = withAuthz("branding.update", tenantResource, async (c) =>
  putBranding(c, brandingDeps()),
);
