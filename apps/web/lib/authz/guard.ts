// Guard wrappers: the only door from a tenant route, page or server action to tenant data (T-135 design s4-5).
// Order is fixed and reviewed here: session -> origin -> coarse role check -> transaction { re-check, resolve, authorize, handler }.
// Denials never reveal why: role denial is a bare 403 before any lookup, object denial is the same 404 as a missing id.
import { eq } from "drizzle-orm";
import { memberships } from "../../db/schema";
import { lookupTenantIdBySlug, withTenant, type TenantId, type TenantTx } from "../db";
import { sameAppOrigin } from "../identity/login-link";
import {
  parseSlugFromPath,
  requireTenantSession,
  resolveTenant,
  type SlugLookup,
} from "../tenant/resolve";
import type { AuthedSession, SessionProvider } from "../tenant/session-port";
import { authorize, canEver, type Action, type Decision, type ResourceRef } from "./policy";

export type Allowed = Decision & { allow: true };

export interface AuthzCtx<P> {
  tx: TenantTx;
  session: AuthedSession;
  tenantId: TenantId;
  decision: Allowed;
  resource: ResourceRef;
  params: P;
  req: Request;
}

/** Runs inside the tenant transaction. Returns the target, or null when it does not exist in this tenant. */
export type Resolver<P> = (c: {
  tx: TenantTx;
  req: Request;
  params: P;
  tenantId: TenantId;
  session: AuthedSession;
}) => Promise<ResourceRef | null>;

/** Default resolver for collection actions: the tenant itself. */
export const tenantResource: Resolver<unknown> = async ({ tenantId }) => ({ tenantId });

export type ActionResult<T> =
  { ok: true; data: T } | { ok: false; code: "unauthenticated" | "forbidden" | "not_found" };

export interface NextBindings {
  cookieHeader(): Promise<string>;
  notFound(): never;
  redirect(url: string): never;
}

export interface GuardDeps {
  sessions?: SessionProvider;
  lookup?: SlugLookup;
  run?: <T>(tenantId: TenantId, fn: (tx: TenantTx) => Promise<T>) => Promise<T>;
  /** Current status and role of a membership, read inside the transaction. */
  membership?: (tx: TenantTx, id: string) => Promise<{ status: string; role: string } | undefined>;
  appOrigin?: () => string | undefined;
  /** Next.js bindings (injected by default-guard.ts so this file and its tests never load Next types). */
  next?: NextBindings;
  /** Feature flag gate: false answers an empty 404 before any session or DB work. Unset = always on. */
  enabled?: () => boolean;
  /** Error class tag only (for Sentry); never a message or stack. */
  report?: (errorClass: string) => void;
}

type Core<T> =
  { ok: true; value: T } | { ok: false; status: 401 | 403 | 404; body: "empty" | "nf" };

const MUTATING = (method: string) => method !== "GET" && method !== "HEAD";
const NO_STORE = "private, no-store";

function isAuthed(s: unknown): s is AuthedSession {
  const o = s as Partial<AuthedSession> | null;
  return !!o && typeof o.role === "string" && !!o.membershipId && !!o.sessionTenantId;
}

function toResponse(status: number, body: "empty" | "nf"): Response {
  return body === "nf"
    ? new Response("Not found", { status, headers: { "content-type": "text/plain" } })
    : new Response(null, { status });
}

function noStore(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("cache-control", NO_STORE);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const defaultMembership: NonNullable<GuardDeps["membership"]> = async (tx, id) =>
  (await tx.from(memberships).where(eq(memberships.id, id))).at(0);

export function createGuard(deps: GuardDeps = {}) {
  const lookup = deps.lookup ?? lookupTenantIdBySlug;
  const run = deps.run ?? withTenant;
  const readMembership = deps.membership ?? defaultMembership;
  const origin = deps.appOrigin ?? (() => process.env.APP_ORIGIN?.trim() || undefined);

  /** Steps 1-7 of the design. `handler` runs only after an allow. */
  async function core<P, T>(
    req: Request,
    action: Action,
    resolve: Resolver<P>,
    params: P,
    handler: (c: AuthzCtx<P>) => Promise<T>,
  ): Promise<Core<T>> {
    if (deps.enabled && !deps.enabled()) return { ok: false, status: 404, body: "empty" };
    const t = await requireTenantSession(req, deps.sessions, lookup);
    if (t instanceof Response)
      return {
        ok: false,
        status: t.status as 401 | 403 | 404,
        body: t.status === 404 ? "nf" : "empty",
      };
    const { session, tenantId } = t;
    if (!isAuthed(session)) return { ok: false, status: 403, body: "empty" };
    const mutating = MUTATING(req.method);
    if (mutating && !sameAppOrigin(req, origin())) return { ok: false, status: 403, body: "empty" };
    // Coarse check first: a role that can never do this learns nothing about any object.
    if (!canEver(session.role, action)) return { ok: false, status: 403, body: "empty" };

    return run(tenantId, async (tx): Promise<Core<T>> => {
      if (mutating) {
        // Close the gap between the provider's read and this write (demoted or deactivated mid-request).
        const m = await readMembership(tx, session.membershipId);
        if (!m || m.status !== "active" || m.role !== session.role)
          return { ok: false, status: 401, body: "empty" };
      }
      const resource = await resolve({ tx, req, params, tenantId, session });
      if (!resource) return { ok: false, status: 404, body: "nf" };
      const decision = authorize(session, action, resource);
      if (!decision.allow) {
        const objectLevel =
          decision.reason === "not_owner" ||
          decision.reason === "missing_owner" ||
          decision.reason === "tenant_mismatch";
        return objectLevel
          ? { ok: false, status: 404, body: "nf" }
          : { ok: false, status: 403, body: "empty" };
      }
      const value = await handler({ tx, session, tenantId, decision, resource, params, req });
      return { ok: true, value };
    });
  }

  function withAuthz<P>(
    action: Action,
    resolve: Resolver<P>,
    handler: (c: AuthzCtx<P>) => Promise<Response>,
  ): (req: Request, routeCtx: { params: Promise<P> }) => Promise<Response> {
    return async (req, routeCtx) => {
      try {
        const params = await routeCtx.params;
        const r = await core(req, action, resolve, params, handler);
        return noStore(r.ok ? r.value : toResponse(r.status, r.body));
      } catch (e) {
        deps.report?.(e instanceof Error ? e.constructor.name : "unknown");
        return noStore(
          new Response(JSON.stringify({ error: "internal" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        );
      }
    };
  }

  /** Server actions have no Request: a synthetic one for /t/<slug>/ carries the cookie header to the provider. */
  async function syntheticRequest(slug: string): Promise<Request> {
    if (!deps.next) throw new Error("next bindings missing");
    const base = process.env.APP_ORIGIN?.trim() || "http://localhost";
    return new Request(new URL(`/t/${encodeURIComponent(slug)}/`, base), {
      method: "POST",
      headers: { cookie: await deps.next.cookieHeader(), origin: new URL(base).origin },
    });
  }

  function withAuthzAction<I, T>(
    action: Action,
    resolve: Resolver<{ slug: string; input: I }>,
    handler: (c: AuthzCtx<{ slug: string; input: I }>) => Promise<T>,
  ): (slug: string, input: I) => Promise<ActionResult<T>> {
    return async (slug, input) => {
      try {
        if (!(await resolveTenant(String(slug), lookup)).ok)
          return { ok: false, code: "not_found" };
        const req = await syntheticRequest(slug);
        const r = await core(req, action, resolve, { slug, input }, handler);
        if (r.ok) return { ok: true, data: r.value };
        return {
          ok: false,
          code: r.status === 401 ? "unauthenticated" : r.status === 404 ? "not_found" : "forbidden",
        };
      } catch (e) {
        deps.report?.(e instanceof Error ? e.constructor.name : "unknown");
        return { ok: false, code: "forbidden" };
      }
    };
  }

  function withAuthzPage<P extends { slug: string }>(
    action: Action,
    resolve: Resolver<P>,
    Page: (c: AuthzCtx<P>) => Promise<unknown> | unknown,
    opts: {
      /**
       * T-154: runs after the flag and tenant checks but BEFORE the session is read, so a page can answer a state the
       * session provider would erase (a deactivated member). A non-undefined result is rendered as is; it must carry
       * no tenant data. Anything thrown is not caught here.
       */
      before?: (c: { slug: string; tenantId: TenantId; cookieHeader: string }) => Promise<unknown>;
    } = {},
  ): (props: {
    params: Promise<P>;
    searchParams?: Promise<Record<string, string | string[] | undefined>>;
  }) => Promise<unknown> {
    return async ({ params, searchParams }) => {
      const next = deps.next;
      if (!next) throw new Error("next bindings missing");
      const { notFound, redirect } = next;
      const p = await params;
      const slug = parseSlugFromPath(`/t/${p.slug}`);
      if (!slug) return notFound();
      const req = await syntheticRequest(slug);
      if (opts.before && (!deps.enabled || deps.enabled())) {
        const t = await resolveTenant(slug, lookup);
        if (t.ok) {
          const early = await opts.before({
            slug,
            tenantId: t.tenantId,
            cookieHeader: req.headers.get("cookie") ?? "",
          });
          if (early !== undefined) return early;
        }
      }
      // Pages read the cookie like a GET: use a GET request so the origin check does not apply.
      // Search params (T-148 paging and sort) reach the page as `c.req.url`'s query; they are untrusted input.
      const url = new URL(req.url);
      for (const [k, v] of Object.entries((await searchParams) ?? {}))
        for (const one of Array.isArray(v) ? v : v === undefined ? [] : [v])
          url.searchParams.append(k, one);
      const getReq = new Request(url, { method: "GET", headers: req.headers });
      const r = await core(getReq, action, resolve, p, async (c) => Page(c));
      if (r.ok) return r.value;
      if (r.status === 401) redirect(`/t/${slug}/login`);
      return notFound();
    };
  }

  return { withAuthz, withAuthzAction, withAuthzPage };
}
