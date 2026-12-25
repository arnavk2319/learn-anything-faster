// T-135: guard behaviour with fake provider and runner (no DB). Denials must not leak existence, roles or actions.
import { describe, expect, it, vi } from "vitest";
import type { TenantId, TenantTx } from "../../apps/web/lib/db";
import { createGuard, type Resolver } from "../../apps/web/lib/authz/guard";
import { ACTIONS, PERMISSIONS, type Action } from "../../apps/web/lib/authz/policy";
import type { AuthedSession } from "../../apps/web/lib/tenant/session-port";

const A = "11111111-1111-4111-8111-111111111111" as TenantId;
const B = "22222222-2222-4222-8222-222222222222" as TenantId;
const ORIGIN = "http://app.test";
const session = (role: AuthedSession["role"], membershipId: string, t = A): AuthedSession => ({
  userId: `u-${membershipId}`,
  tenantIds: [t],
  sessionTenantId: t,
  membershipId,
  role,
});
const tx = {} as TenantTx;

function harness(
  s: AuthedSession | null,
  member: { status: string; role: string } = { status: "active", role: s?.role ?? "learner" },
) {
  const resolver = vi.fn<Resolver<{ id: string }>>(async ({ params, tenantId }) =>
    params.id === "mine"
      ? { tenantId, ownerMembershipId: "m-a" }
      : params.id === "theirs"
        ? { tenantId, ownerMembershipId: "m-b" }
        : null,
  );
  const g = createGuard({
    sessions: { get: async () => s },
    lookup: async (slug) => (slug === "alpha" ? A : slug === "bravo" ? B : null),
    run: async (_t, fn) => fn(tx),
    membership: async () => member,
    appOrigin: () => ORIGIN,
  });
  const handler = vi.fn(async () => Response.json({ ok: true }));
  const route = (action: Action) => g.withAuthz(action, resolver, handler);
  const call = (action: Action, id: string, slug = "alpha", method = "GET") =>
    route(action)(
      new Request(`${ORIGIN}/t/${slug}/x/${id}`, { method, headers: { origin: ORIGIN } }),
      { params: Promise.resolve({ id }) },
    );
  return { call, handler, resolver };
}

const snap = async (r: Response) => ({
  status: r.status,
  body: await r.text(),
  type: r.headers.get("content-type"),
  cache: r.headers.get("cache-control"),
});

describe("authz guard (security)", () => {
  it("learner reading another learner's progress is indistinguishable from a missing id", async () => {
    const h = harness(session("learner", "m-a"));
    const theirs = await snap(await h.call("progress.read", "theirs"));
    const missing = await snap(await h.call("progress.read", "nope"));
    expect(theirs).toEqual(missing);
    expect(theirs.status).toBe(404);
    expect(h.handler).not.toHaveBeenCalled();
    expect((await h.call("progress.read", "mine")).status).toBe(200);
  });

  it("learner on every admin-only action gets an empty 403 and the resolver never runs", async () => {
    const h = harness(session("learner", "m-a"));
    const adminOnly = ACTIONS.filter((a) => PERMISSIONS[a].learner === "none");
    expect(adminOnly.length).toBeGreaterThan(5);
    for (const a of adminOnly) {
      const r = await h.call(a, "theirs", "alpha", "POST");
      expect(r.status).toBe(403);
      expect(await r.text()).toBe("");
    }
    expect(h.resolver).not.toHaveBeenCalled();
    expect(h.handler).not.toHaveBeenCalled();
  });

  it("a session of tenant A on /t/B is an empty 403; no session is 401; unknown tenant is 404", async () => {
    const h = harness(session("tenant_admin", "m-a"));
    const cross = await h.call("members.read", "mine", "bravo");
    expect(cross.status).toBe(403);
    expect(await cross.text()).toBe("");
    expect((await h.call("members.read", "mine", "ghost")).status).toBe(404);
    const anon = harness(null);
    expect((await anon.call("members.read", "mine")).status).toBe(401);
  });

  it("every response is private, no-store, and bodies never name roles or actions", async () => {
    for (const role of ["learner", "tenant_admin"] as const) {
      const h = harness(session(role, "m-a"));
      for (const a of ACTIONS) {
        const r = await h.call(a, "theirs");
        expect(r.headers.get("cache-control")).toBe("private, no-store");
        const body = await r.text();
        expect(body).not.toMatch(/learner|tenant_admin|platform_admin|\.read|\.update/);
      }
    }
  });

  it("mutations need the same origin; a foreign origin is an empty 403", async () => {
    const h = harness(session("tenant_admin", "m-a"));
    const r = await createGuard({
      sessions: { get: async () => session("tenant_admin", "m-a") },
      lookup: async () => A,
      run: async (_t, fn) => fn(tx),
      membership: async () => ({ status: "active", role: "tenant_admin" }),
      appOrigin: () => ORIGIN,
    }).withAuthz(
      "branding.update",
      async ({ tenantId }) => ({ tenantId }),
      async () => Response.json({}),
    )(
      new Request(`${ORIGIN}/t/alpha/x`, {
        method: "POST",
        headers: { origin: "http://evil.test" },
      }),
      { params: Promise.resolve({}) },
    );
    expect(r.status).toBe(403);
    expect(await r.text()).toBe("");
    expect(h.handler).not.toHaveBeenCalled();
  });

  it("a mutation by a member whose role changed or who was deactivated is 401 with no handler call", async () => {
    for (const member of [
      { status: "deactivated", role: "tenant_admin" },
      { status: "active", role: "learner" },
    ]) {
      const h = harness(session("tenant_admin", "m-a"), member);
      const r = await h.call("members.invite", "mine", "alpha", "POST");
      expect(r.status).toBe(401);
      expect(h.handler).not.toHaveBeenCalled();
    }
  });

  it("an admin acting on their own membership for a SELF_FORBIDDEN action is an empty 403", async () => {
    const h = harness(session("tenant_admin", "m-a"));
    const r = await h.call("members.deactivate", "mine", "alpha", "POST");
    expect(r.status).toBe(403);
    expect(await r.text()).toBe("");
    expect((await h.call("members.deactivate", "theirs", "alpha", "POST")).status).toBe(200);
  });

  it("a handler exception is a generic 500 with only an error class reported", async () => {
    const report = vi.fn();
    const g = createGuard({
      sessions: { get: async () => session("learner", "m-a") },
      lookup: async () => A,
      run: async (_t, fn) => fn(tx),
      report,
    });
    const r = await g.withAuthz(
      "branding.read",
      async ({ tenantId }) => ({ tenantId }),
      async () => {
        throw new Error("secret detail");
      },
    )(new Request(`${ORIGIN}/t/alpha/x`), { params: Promise.resolve({}) });
    expect(r.status).toBe(500);
    expect(await r.text()).toBe('{"error":"internal"}');
    expect(report).toHaveBeenCalledWith("Error");
  });

  it("an unknown action or role never throws and is denied", async () => {
    const h = harness(session("tenant_tourist" as never, "m-a"));
    expect((await h.call("branding.read", "mine")).status).toBe(403);
    const h2 = harness(session("learner", "m-a"));
    expect((await h2.call("nope.nothing" as Action, "mine")).status).toBe(403);
  });
});
