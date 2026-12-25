// Expected results are computed from the golden file, not from PERMISSIONS, so a bug in authorize() is caught.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { TenantId } from "../db";
import type { AuthedSession } from "../tenant/session-port";
import { authorize, canEver, type Action, type ResourceRef } from "./policy";

const golden = JSON.parse(
  readFileSync(new URL("./permissions.golden.json", import.meta.url), "utf8"),
) as {
  roles: string[];
  actions: string[];
  cells: Record<string, Record<string, string>>;
  selfForbidden: string[];
};
const T1 = "11111111-1111-4111-8111-111111111111" as TenantId;
const T2 = "22222222-2222-4222-8222-222222222222" as TenantId;
const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const sess = (role: string): AuthedSession => ({
  userId: "u",
  tenantIds: [T1],
  sessionTenantId: T1,
  membershipId: ME,
  role: role as AuthedSession["role"], // test-only: also feeds unknown roles
});
const act = (a: string) => a as Action;

describe("authorize matrix", () => {
  for (const action of golden.actions)
    for (const role of golden.roles) {
      const scope = golden.cells[action]![role]!;
      const forbidden = golden.selfForbidden.includes(action);
      const s = sess(role);
      it(`${role} x ${action} (${scope})`, () => {
        const own: ResourceRef = { tenantId: T1, ownerMembershipId: ME };
        const other: ResourceRef = { tenantId: T1, ownerMembershipId: OTHER };
        const foreign: ResourceRef = { tenantId: T2, ownerMembershipId: ME };
        const none: ResourceRef = { tenantId: T1 };
        const ok = (r: ResourceRef) => authorize(s, act(action), r).allow;
        expect(ok(foreign)).toBe(false);
        expect(ok(own)).toBe(scope !== "none" && !forbidden);
        expect(ok(other)).toBe(scope === "tenant");
        expect(ok(none)).toBe(scope === "tenant" && !forbidden);
        expect(canEver(role, action)).toBe(scope !== "none");
      });
    }

  it("null session denies", () => {
    expect(authorize(null, act("profile.read"), { tenantId: T1 })).toEqual({
      allow: false,
      reason: "no_session",
    });
  });

  it("unknown or prototype-key role and action deny without throwing", () => {
    for (const bad of ["", "root", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(
        authorize(sess(bad), act("profile.read"), { tenantId: T1, ownerMembershipId: ME }).allow,
      ).toBe(false);
      expect(authorize(sess("tenant_admin"), act(bad), { tenantId: T1 }).allow).toBe(false);
      expect(canEver(bad, "profile.read")).toBe(false);
      expect(canEver("tenant_admin", bad)).toBe(false);
    }
    expect(canEver(undefined, undefined)).toBe(false);
    expect(canEver(42, {})).toBe(false);
  });

  it("platform_admin is denied on every action", () => {
    for (const a of golden.actions)
      expect(
        authorize(sess("platform_admin"), act(a), { tenantId: T1, ownerMembershipId: ME }).allow,
      ).toBe(false);
  });

  it("an admin cannot change role or deactivate themselves, but can for others", () => {
    for (const a of golden.selfForbidden) {
      expect(
        authorize(sess("tenant_admin"), act(a), { tenantId: T1, ownerMembershipId: ME }),
      ).toEqual({
        allow: false,
        reason: "self_forbidden",
      });
      expect(
        authorize(sess("tenant_admin"), act(a), { tenantId: T1, ownerMembershipId: OTHER }).allow,
      ).toBe(true);
    }
  });
});
