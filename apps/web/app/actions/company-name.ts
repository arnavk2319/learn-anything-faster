"use server";
// T-164: server action behind the company not-found page. Goes through the same guard as every tenant action
// (flag, slug -> tenant, per-company session cookie, expiry, active membership under RLS, suspended tenant, policy),
// so a signed-out visitor, another company's member, a deactivated member, an expired cookie and an unknown slug
// all get a non-ok result and never the name. The handler returns the name only; the result depends on slug + cookie,
// never on whether the missing object was denied or nonexistent.
import { tenantResource, withAuthzAction } from "../../lib/authz";
import { getBranding } from "../../lib/tenant/branding";

export const memberCompanyName = withAuthzAction(
  "branding.read",
  tenantResource,
  async ({ tenantId }): Promise<string | null> => (await getBranding(tenantId))?.name ?? null,
);
