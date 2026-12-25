// Path-based tenant resolution: /t/<slug> -> tenant via tenant_slugs, cross-checked with the session.
// tenant_id is never read from body, query or a client header (T-130 design s3).
import { lookupTenantIdBySlug, parseTenantId, type TenantId } from "../db";
import { RESERVED_SLUGS } from "./reserved-slugs";
import type { SessionPort, SessionProvider } from "./session-port";

export type TenantResolution =
  { ok: true; tenantId: TenantId; slug: string } | { ok: false; status: 404 | 403 };

export const SLUG = /^[a-z0-9][a-z0-9-]{1,38}$/;

/** First segment after /t/, lowercased. Only `/t/<slug>` or `/t/<slug>/...`; anything else is null. */
export function parseSlugFromPath(pathname: string): string | null {
  const m = /^\/t\/([^/]+)(?:\/.*)?$/.exec(pathname);
  if (!m) return null;
  let seg: string;
  try {
    seg = decodeURIComponent(m[1] ?? "").toLowerCase();
  } catch {
    return null;
  }
  return SLUG.test(seg) ? seg : null;
}

export type SlugLookup = (slug: string) => Promise<string | null>;

export async function resolveTenant(
  slug: string,
  lookup: SlugLookup = lookupTenantIdBySlug,
): Promise<TenantResolution> {
  if (RESERVED_SLUGS.has(slug) || !SLUG.test(slug)) return { ok: false, status: 404 };
  const id = await lookup(slug);
  if (!id) return { ok: false, status: 404 };
  return { ok: true, tenantId: parseTenantId(id), slug };
}

/** Unknown tenant stays 404 (evaluated first). No session, or a tenant outside the memberships, is a bare 403. */
export function authorizeTenant(
  res: TenantResolution,
  session: SessionPort | null,
): TenantResolution {
  if (!res.ok) return res;
  if (!session || !session.tenantIds.includes(res.tenantId)) return { ok: false, status: 403 };
  return res;
}

const notFound = () =>
  new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } });
const unauthenticated = () => new Response(null, { status: 401 });
/** Empty body and no content-type: nothing to learn from a 403. */
const forbidden = () => new Response(null, { status: 403 });

/** Tenant plus the authenticated session for this request, or the Response to return (T-135 guard builds on this). */
export async function requireTenantSession(
  req: Request,
  sessions?: SessionProvider,
  lookup: SlugLookup = lookupTenantIdBySlug,
): Promise<{ tenantId: TenantId; slug: string; session: SessionPort } | Response> {
  const slug = parseSlugFromPath(new URL(req.url).pathname);
  if (!slug) return notFound();
  const resolved = await resolveTenant(slug, lookup);
  if (!resolved.ok) return notFound();
  // Real provider by default (T-133). Dynamic import keeps the module graph acyclic (provider imports this file).
  const provider =
    sessions ?? (await import("../identity/session-provider")).createSessionProvider();
  const session = await provider.get(req);
  // No session (never signed in, expired, or membership deactivated) is 401; a session for another tenant is 403.
  if (!session) return unauthenticated();
  const res = authorizeTenant(resolved, session);
  if (res.ok) return { tenantId: res.tenantId, slug, session };
  return res.status === 404 ? notFound() : forbidden();
}

/** Route-handler helper: the tenant for this request, or the Response to return. */
export async function requireTenant(
  req: Request,
  sessions?: SessionProvider,
  lookup: SlugLookup = lookupTenantIdBySlug,
): Promise<{ tenantId: TenantId } | Response> {
  const r = await requireTenantSession(req, sessions, lookup);
  return r instanceof Response ? r : { tenantId: r.tenantId };
}
