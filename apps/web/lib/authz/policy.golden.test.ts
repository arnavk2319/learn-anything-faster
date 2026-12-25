// Changing a permission requires editing permissions.golden.json by hand in the same PR (no auto-update).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTIONS, PERMISSIONS, ROLES, SELF_FORBIDDEN } from "./policy";

interface Golden {
  roles: string[];
  actions: string[];
  cells: Record<string, Record<string, string>>;
  selfForbidden: string[];
}
const golden = JSON.parse(
  readFileSync(new URL("./permissions.golden.json", import.meta.url), "utf8"),
) as Golden;

describe("permission matrix golden", () => {
  it("roles and actions equal the golden lists", () => {
    expect([...ROLES].sort()).toEqual(golden.roles);
    expect([...ACTIONS].sort()).toEqual(golden.actions);
  });

  it("every cell equals the golden cell (changed cells are listed)", () => {
    const changed: string[] = [];
    for (const a of ACTIONS)
      for (const r of ROLES) {
        const want = golden.cells[a]?.[r];
        const got = (PERMISSIONS as Record<string, Record<string, string>>)[a]?.[r];
        if (want !== got) changed.push(`${a} x ${r}: golden=${want} code=${got}`);
      }
    expect(changed).toEqual([]);
    expect(Object.keys(golden.cells).sort()).toEqual(golden.actions);
  });

  it("golden cells only use none, self or tenant, and platform_admin is none everywhere", () => {
    for (const row of Object.values(golden.cells)) {
      expect(Object.keys(row).sort()).toEqual(golden.roles);
      for (const v of Object.values(row)) expect(["none", "self", "tenant"]).toContain(v);
      expect(row.platform_admin).toBe("none");
    }
  });

  it("selfForbidden equals the golden list", () => {
    expect([...SELF_FORBIDDEN].sort()).toEqual(golden.selfForbidden);
  });
});
