// T-158: every admin page is guarded by an action learners cannot hold; the tenant layout renders no company name.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PERMISSIONS, type Action } from "../../apps/web/lib/authz/policy";

const ADMIN_PAGES: Record<string, Action> = {
  "admin/page.tsx": "branding.update",
  "admin/members/page.tsx": "members.read",
  "admin/paths/page.tsx": "paths.assign",
};

describe("admin pages", () => {
  for (const [file, action] of Object.entries(ADMIN_PAGES)) {
    it(`${file} is guarded by ${action}, which learners cannot hold`, () => {
      const src = readFileSync(`apps/web/app/t/[slug]/${file}`, "utf8");
      expect(src).toContain(
        `withAuthzPage(${file === "admin/members/page.tsx" ? "\n  " : ""}"${action}"`,
      );
      expect(PERMISSIONS[action].learner).toBe("none");
      expect(PERMISSIONS[action].tenant_admin).not.toBe("none");
    });
  }
});

describe("tenant layout", () => {
  it("renders no company name or logo (it runs before any guard)", () => {
    const src = readFileSync("apps/web/app/t/[slug]/layout.tsx", "utf8");
    expect(src).not.toMatch(/branding\.name|TenantLogo|orgName/);
  });
});
