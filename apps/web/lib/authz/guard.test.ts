import { describe, expect, it, vi } from "vitest";
import type { TenantId, TenantTx } from "../db";
import type { AuthedSession } from "../tenant/session-port";
import { createGuard, tenantResource } from "./guard";

const T = "11111111-1111-4111-8111-111111111111" as TenantId;
const s: AuthedSession = {
  userId: "u",
  tenantIds: [T],
  sessionTenantId: T,
  membershipId: "m",
  role: "learner",
};

describe("guard", () => {
  it("GET skips the in-transaction membership re-check; the handler gets the scoped context", async () => {
    const membership = vi.fn(async () => undefined);
    const g = createGuard({
      sessions: { get: async () => s },
      lookup: async () => T,
      run: async (_t, fn) => fn({} as TenantTx),
      membership,
    });
    const res = await g.withAuthz("branding.read", tenantResource, async (c) =>
      Response.json({ tenant: c.tenantId, scope: c.decision.scope }),
    )(new Request("http://x.test/t/alpha/branding"), { params: Promise.resolve({}) });
    expect(await res.json()).toEqual({ tenant: T, scope: "tenant" });
    expect(membership).not.toHaveBeenCalled();
  });
});
