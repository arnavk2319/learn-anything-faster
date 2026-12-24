import { describe, expect, it, vi } from "vitest";
import type { TenantId } from "../db";
import { authorizeTenant, parseSlugFromPath, requireTenant, resolveTenant } from "./resolve";
import { stubSessionProvider } from "./session-port";

const ID = "11111111-1111-4111-8111-111111111111" as TenantId;
const OTHER = "22222222-2222-4222-8222-222222222222" as TenantId;
const lookup = vi.fn(async (slug: string) => (slug === "acme" ? ID : null));
const member = (ids: TenantId[]) => stubSessionProvider({ userId: "u", tenantIds: ids });

describe("parseSlugFromPath", () => {
  it("accepts /t/<slug> and /t/<slug>/...", () => {
    expect(parseSlugFromPath("/t/acme")).toBe("acme");
    expect(parseSlugFromPath("/t/Acme/learn/x")).toBe("acme");
  });
  it("rejects other shapes", () => {
    const bad = ["/", "/t", "/t/", "/x/acme", "/t/a", "/t/-bad", "/t/%E0%A4%A", "/t/a_b"];
    for (const p of [...bad, `/t/${"a".repeat(40)}`]) expect(parseSlugFromPath(p)).toBeNull();
  });
});

describe("resolveTenant", () => {
  it("resolves a valid slug", async () => {
    expect(await resolveTenant("acme", lookup)).toEqual({ ok: true, tenantId: ID, slug: "acme" });
  });
  it("404s a reserved slug without a lookup, and an unknown slug", async () => {
    lookup.mockClear();
    expect(await resolveTenant("admin", lookup)).toEqual({ ok: false, status: 404 });
    expect(lookup).not.toHaveBeenCalled();
    expect(await resolveTenant("nope", lookup)).toEqual({ ok: false, status: 404 });
  });
});

describe("authorizeTenant / requireTenant", () => {
  const ok = { ok: true, tenantId: ID, slug: "acme" } as const;
  it("allows a member, 403s a mismatch or missing session, keeps 404", () => {
    expect(authorizeTenant(ok, { userId: "u", tenantIds: [ID] })).toEqual(ok);
    expect(authorizeTenant(ok, { userId: "u", tenantIds: [OTHER] })).toEqual({
      ok: false,
      status: 403,
    });
    expect(authorizeTenant(ok, null)).toEqual({ ok: false, status: 403 });
    expect(authorizeTenant({ ok: false, status: 404 }, null)).toEqual({ ok: false, status: 404 });
  });
  it("returns tenantId for a member", async () => {
    const r = await requireTenant(new Request("http://x/t/acme/home"), member([ID]), lookup);
    expect(r).toEqual({ tenantId: ID });
  });
  it("403 has an empty body and no content-type; 404 is generic", async () => {
    const r = (await requireTenant(
      new Request("http://x/t/acme"),
      member([OTHER]),
      lookup,
    )) as Response;
    expect(r.status).toBe(403);
    expect(await r.text()).toBe("");
    expect(r.headers.get("content-type")).toBeNull();
    for (const path of ["/t/admin", "/t/nope", "/t/!!"]) {
      const n = (await requireTenant(
        new Request(`http://x${path}`),
        member([ID]),
        lookup,
      )) as Response;
      expect(n.status).toBe(404);
      expect(await n.text()).toBe("Not found");
    }
  });
  it("no session is a bare 401 (never signed in, expired or deactivated)", async () => {
    const r = (await requireTenant(
      new Request("http://x/t/acme"),
      stubSessionProvider(null),
      lookup,
    )) as Response;
    expect(r.status).toBe(401);
    expect(await r.text()).toBe("");
  });
  it("ignores tenant_id in query or headers", async () => {
    const req = new Request(`http://x/t/acme?tenant_id=${OTHER}`, {
      headers: { "x-tenant-id": OTHER },
    });
    const r = (await requireTenant(req, member([OTHER]), lookup)) as Response;
    expect(r.status).toBe(403);
  });
});
