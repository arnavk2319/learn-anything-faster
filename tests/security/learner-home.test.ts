// T-154: learner home guard behaviour, paused state and leakage (no database, no Next runtime).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { TenantId, TenantTx } from "../../apps/web/lib/db";
import { createGuard, tenantResource } from "../../apps/web/lib/authz/guard";
import type { AuthedSession } from "../../apps/web/lib/tenant/session-port";

const A = "11111111-1111-4111-8111-111111111111" as TenantId;
const B = "22222222-2222-4222-8222-222222222222" as TenantId;
const ORIGIN = "http://app.test";
const session = (tenant: TenantId, role: AuthedSession["role"] = "learner"): AuthedSession => ({
  userId: "u",
  tenantIds: [tenant],
  sessionTenantId: tenant,
  membershipId: "m",
  role,
});

class Redirected extends Error {}
class Missing extends Error {}

function page(s: AuthedSession | null, opts: { enabled?: boolean; paused?: boolean } = {}) {
  const handler = vi.fn(async () => "HOME");
  const before = vi.fn(async () => (opts.paused ? "PAUSED" : undefined));
  const redirect = vi.fn((url: string): never => {
    throw new Redirected(url);
  });
  const g = createGuard({
    sessions: { get: async () => s },
    lookup: async (slug) => (slug === "alpha" ? A : null),
    run: async (_t, fn) => fn({} as TenantTx),
    membership: async () => ({ status: "active", role: s?.role ?? "learner" }),
    appOrigin: () => ORIGIN,
    enabled: () => opts.enabled ?? true,
    next: {
      cookieHeader: async () => "c=1",
      notFound: () => {
        throw new Missing();
      },
      redirect,
    },
  });
  const Page = g.withAuthzPage("paths.read_assigned", tenantResource, handler, { before });
  const run = (slug = "alpha") => Page({ params: Promise.resolve({ slug }) });
  return { run, handler, before, redirect };
}

describe("learner home guard", () => {
  it("page is wired to paths.read_assigned through withAuthzPage with a before hook", () => {
    const src = readFileSync("apps/web/app/t/[slug]/page.tsx", "utf8");
    expect(src).toMatch(/export default withAuthzPage\(\s*"paths\.read_assigned"/);
    expect(src).toMatch(/before:/);
  });

  it("unauthenticated request redirects to the tenant login", async () => {
    const p = page(null);
    await expect(p.run()).rejects.toThrow(Redirected);
    expect(p.redirect).toHaveBeenCalledWith("/t/alpha/login");
    expect(p.handler).not.toHaveBeenCalled();
  });

  it("learner and admin both load it", async () => {
    for (const role of ["learner", "tenant_admin"] as const) {
      const p = page(session(A, role));
      await expect(p.run()).resolves.toBe("HOME");
    }
  });

  it("tenant B member cannot load tenant A home; handler never runs", async () => {
    const p = page(session(B));
    await expect(p.run()).rejects.toThrow(Missing);
    expect(p.handler).not.toHaveBeenCalled();
  });

  it("flag off and unknown tenant are not found; before hook never runs", async () => {
    const off = page(session(A), { enabled: false });
    await expect(off.run()).rejects.toThrow(Missing);
    const unknown = page(session(A));
    await expect(unknown.run("ghost")).rejects.toThrow(Missing);
    expect(off.before).not.toHaveBeenCalled();
    expect(unknown.before).not.toHaveBeenCalled();
    expect(off.handler).not.toHaveBeenCalled();
  });

  it("a paused member gets the paused result and the handler (tenant data) never runs", async () => {
    const p = page(session(A), { paused: true });
    await expect(p.run()).resolves.toBe("PAUSED");
    expect(p.handler).not.toHaveBeenCalled();
    expect(p.redirect).not.toHaveBeenCalled();
  });
});
