import { describe, expect, it, vi } from "vitest";
import { createGuard, tenantResource } from "../authz/guard";
import { deactivateMember, memberResolver, type MemberDeps } from "./service";

const ID = "11111111-1111-4111-8111-111111111111";

const deps = (): MemberDeps => ({
  limit: async () => true,
  checkAllowed: async () => ({ ok: true }),
  report: () => undefined,
});

// Minimal fake transaction: the locked admin ids and the target row are all deactivateMember reads.
function fakeCtx(locked: string[], target: Record<string, unknown>, caller: string) {
  const tx = {
    tenantId: "t",
    raw: { execute: async () => ({ rows: locked.map((id) => ({ id })) }) },
    from: () => ({ where: async () => [target] }),
    update: () => ({ set: () => ({ where: async () => [target] }) }),
  };
  return { tx, session: { membershipId: caller }, params: { id: ID } } as never;
}

describe("deactivateMember last-admin rule", () => {
  it("refuses to remove the only active admin (409 last_admin)", async () => {
    const r = await deactivateMember(
      fakeCtx([ID], { id: ID, role: "tenant_admin", status: "active" }, ID),
      deps(),
    );
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "last_admin" });
  });
  it("401 when the caller is no longer an active admin after waiting for the lock", async () => {
    const r = await deactivateMember(
      fakeCtx(["other"], { id: ID, role: "tenant_admin", status: "active" }, "gone"),
      deps(),
    );
    expect(r.status).toBe(401);
  });
  it("400 on a non-uuid id before any DB work", async () => {
    const ctx = fakeCtx([], {}, "x") as { params: { id: unknown } };
    ctx.params.id = "nope";
    expect((await deactivateMember(ctx as never, deps())).status).toBe(400);
  });
});

describe("flag off", () => {
  it("answers an empty 404 before any session or DB call", async () => {
    const spy = vi.fn();
    const guard = createGuard({
      enabled: () => false,
      lookup: spy,
      run: spy,
      sessions: { get: spy },
    });
    for (const [action, resolve] of [
      ["members.deactivate", memberResolver],
      ["members.reactivate", memberResolver],
      ["branding.update", tenantResource],
    ] as const) {
      const route = guard.withAuthz(action, resolve as never, spy as never);
      const res = await route(new Request("http://x/t/acme/api/x", { method: "POST" }), {
        params: Promise.resolve({ slug: "acme", id: ID }) as never,
      });
      expect(res.status).toBe(404);
      expect(await res.text()).toBe("");
    }
    expect(spy).not.toHaveBeenCalled();
  });
});
