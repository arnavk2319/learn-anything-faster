// T-149: the CSV export route is admin-only, flag-gated and wired to the shared guard (no database).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { TenantId, TenantTx } from "../../apps/web/lib/db";
import { createGuard, tenantResource } from "../../apps/web/lib/authz/guard";
import type { AuthedSession } from "../../apps/web/lib/tenant/session-port";

const A = "11111111-1111-4111-8111-111111111111" as TenantId;
const ORIGIN = "http://app.test";
const session = (role: AuthedSession["role"]): AuthedSession => ({
  userId: "u",
  tenantIds: [A],
  sessionTenantId: A,
  membershipId: "m",
  role,
});

function call(s: AuthedSession | null, enabled = true) {
  const handler = vi.fn(async () => new Response("csv"));
  const g = createGuard({
    sessions: { get: async () => s },
    lookup: async (slug) => (slug === "alpha" ? A : null),
    run: async (_t, fn) => fn({} as TenantTx),
    membership: async () => ({ status: "active", role: s?.role ?? "learner" }),
    appOrigin: () => ORIGIN,
    enabled: () => enabled,
  });
  const route = g.withAuthz("members.read", tenantResource, handler);
  const run = (slug = "alpha") =>
    route(new Request(`${ORIGIN}/t/${slug}/api/members/export`), { params: Promise.resolve({}) });
  return { run, handler };
}

describe("members export route guard", () => {
  it("route is wired to members.read through withAuthz", () => {
    const src = readFileSync("apps/web/app/t/[slug]/api/members/export/route.ts", "utf8");
    expect(src).toMatch(/withAuthz\(\s*"members\.read"/);
    expect(src).toMatch(/export const GET/);
  });
  it("learner 403, anonymous 401, unknown tenant 404, flag off 404; handler never runs", async () => {
    const l = call(session("learner"));
    expect((await l.run()).status).toBe(403);
    const anon = call(null);
    expect((await anon.run()).status).toBe(401);
    const admin = call(session("tenant_admin"));
    expect((await admin.run("ghost")).status).toBe(404);
    const off = call(session("tenant_admin"), false);
    expect((await off.run()).status).toBe(404);
    for (const c of [l, anon, off]) expect(c.handler).not.toHaveBeenCalled();
    expect(admin.handler).not.toHaveBeenCalled();
    expect((await admin.run()).status).toBe(200);
  });
});
