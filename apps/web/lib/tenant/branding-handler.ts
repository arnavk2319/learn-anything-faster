// PUT /t/[slug]/api/branding (T-152 design 6.1). Runs inside the T-135 guard: flag, session, origin, role and the
// in-transaction admin re-check already passed. The target is always the session tenant; nothing identity-like is read
// from the body. Never logs the URL or the colour, and never fetches the URL.
import type { AuthzCtx } from "../authz/guard";
import { organisations } from "../../db/schema";
import type { TenantTx } from "../db";
import { BrandingSchema, PutBrandingBodySchema, brandingErrorCode } from "./branding-schemas";
import { json, readJsonBody, tooMany } from "./route-http";

export const BRANDING_WRITES_PER_ADMIN_PER_HOUR = 20;
export const BRANDING_WINDOW_SECONDS = 3600;

export interface BrandingDeps {
  /** false = over the limit or the store failed (fail closed). Runs on the guard's transaction. */
  limit: (membershipId: string, tx: TenantTx) => Promise<boolean>;
  /** Outcome tag only. */
  report: (tag: string) => void;
}

export async function putBranding(c: AuthzCtx<unknown>, deps: BrandingDeps): Promise<Response> {
  const b = await readJsonBody(c.req);
  if (!b.ok) return b.res;
  const body = PutBrandingBodySchema.safeParse(b.body);
  if (!body.success) return json(400, { error: brandingErrorCode(body.error) });
  if (!(await deps.limit(c.session.membershipId, c.tx))) {
    deps.report("branding_limited");
    return tooMany(BRANDING_WINDOW_SECONDS);
  }
  const rows = await c.tx
    .update(organisations)
    .set({ logoUrl: body.data.logoUrl, accentColor: body.data.accentColor });
  const row = rows[0];
  if (!row) return json(404, { error: "not_found" });
  deps.report("branding_updated");
  return json(200, BrandingSchema.parse({ logoUrl: row.logoUrl, accentColor: row.accentColor }));
}
