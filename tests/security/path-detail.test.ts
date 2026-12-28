// T-155: path detail guard wiring (no database, no Next runtime). Data-level 404s are in tests/integration/path-detail.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { TenantId, TenantTx } from "../../apps/web/lib/db";
import { createGuard } from "../../apps/web/lib/authz/guard";
import type { AuthedSession } from "../../apps/web/lib/tenant/session-port";

const A = "11111111-1111-4111-8111-111111111111" as TenantId;
const B = "22222222-2222-4222-8222-222222222222" as TenantId;
const session = (tenant: TenantId): AuthedSession => ({
  userId: "u",
  tenantIds: [tenant],
  sessionTenantId: tenant,
  membershipId: "m",
  role: "learner",
});
class Redirected extends Error {}
class Missing extends Error {}

function page(s: AuthedSession | null, assigned: boolean) {
  const handler = vi.fn(async () => "DETAIL");
  const redirect = vi.fn((url: string): never => {
    throw new Redirected(url);
  });
  const g = createGuard({
    sessions: { get: async () => s },
    lookup: async (slug) => (slug === "alpha" ? A : null),
    run: async (_t, fn) => fn({} as TenantTx),
    membership: async () => ({ status: "active", role: "learner" }),
    appOrigin: () => "http://app.test",
    enabled: () => true,
    next: {
      cookieHeader: async () => "c=1",
      notFound: () => {
        throw new Missing();
      },
      redirect,
    },
  });
  const Page = g.withAuthzPage(
    "paths.read_assigned",
    async ({ tenantId }) => (assigned ? { tenantId } : null),
    handler,
  );
  return {
    handler,
    redirect,
    run: () => Page({ params: Promise.resolve({ slug: "alpha", from: "a", to: "b" }) }),
  };
}

describe("path detail guard", () => {
  it("page uses withAuthzPage on paths.read_assigned with the assigned-pair resolver", () => {
    const src = readFileSync("apps/web/app/t/[slug]/paths/[from]/[to]/page.tsx", "utf8");
    expect(src).toMatch(/export default withAuthzPage\(\s*"paths\.read_assigned"/);
    expect(src).toMatch(/assignedPairResource/);
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("unauthenticated redirects to login; handler never runs", async () => {
    const p = page(null, true);
    await expect(p.run()).rejects.toThrow(Redirected);
    expect(p.redirect).toHaveBeenCalledWith("/t/alpha/login");
    expect(p.handler).not.toHaveBeenCalled();
  });

  it("an unassigned pair (resolver null) is not found and the handler never runs", async () => {
    const p = page(session(A), false);
    await expect(p.run()).rejects.toThrow(Missing);
    expect(p.handler).not.toHaveBeenCalled();
  });

  it("assigned pair loads for the tenant member; another tenant's member is not found", async () => {
    await expect(page(session(A), true).run()).resolves.toBe("DETAIL");
    const b = page(session(B), true);
    await expect(b.run()).rejects.toThrow(Missing);
    expect(b.handler).not.toHaveBeenCalled();
  });

  it("toggle route is the self-only progress route and ignores a forged body identity", () => {
    const src = readFileSync("apps/web/app/t/[slug]/api/progress/[topicId]/route.ts", "utf8");
    expect(src).toMatch(/withAuthz\("progress\.update", ownProgress/);
    const client = readFileSync("apps/web/components/learner/PathTopics.tsx", "utf8");
    expect(client).not.toMatch(/membershipId|tenantId/);
  });
});
