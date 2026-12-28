// T-157: route-enumeration matrix for /t/[slug]. Every page.tsx and route.ts under the tenant tree must have a
// declared policy here; a new route without one fails this test. "guarded" routes must be wrapped in the authz guard
// with exactly the listed action; "auth" routes are the sign-in plumbing and "public" pages carry no tenant data.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(process.cwd(), "apps/web/app/t/[slug]");

type Policy =
  | { kind: "guarded"; wrapper: "withAuthz" | "withAuthzPage"; actions: string[] }
  | { kind: "auth" }
  | { kind: "public" };
const page = (...actions: string[]): Policy => ({
  kind: "guarded",
  wrapper: "withAuthzPage",
  actions,
});
const api = (...actions: string[]): Policy => ({ kind: "guarded", wrapper: "withAuthz", actions });

const POLICY: Record<string, Policy> = {
  // Learner pages (T-154, T-155, T-156)
  "page.tsx": page("paths.read_assigned"),
  "paths/[from]/[to]/page.tsx": page("paths.read_assigned"),
  // Learner progress API (T-146)
  "api/progress/route.ts": api("progress.read"),
  "api/progress/[topicId]/route.ts": api("progress.update"),
  "api/progress/import/route.ts": api("progress.update"),
  // Admin pages and APIs
  "admin/page.tsx": page("branding.update"),
  "admin/members/page.tsx": page("members.read"),
  "admin/paths/page.tsx": page("paths.assign"),
  "api/branding/route.ts": api("branding.update"),
  "api/invitations/route.ts": api("members.invite"),
  "api/invitations/[id]/route.ts": api("members.invite"),
  "api/members/[id]/deactivate/route.ts": api("members.deactivate"),
  "api/members/[id]/reactivate/route.ts": api("members.reactivate"),
  "api/members/export/route.ts": api("members.read"),
  "api/paths/route.ts": api("paths.assign", "paths.read_assigned"),
  "api/paths/[id]/route.ts": api("paths.assign"),
  // Sign-in plumbing (own token and session checks, tests in identity suites) and pre-login pages
  "auth/accept-invite/route.ts": { kind: "auth" },
  "auth/logout/route.ts": { kind: "auth" },
  "auth/logout-all/route.ts": { kind: "auth" },
  "auth/request/route.ts": { kind: "auth" },
  "auth/verify/route.ts": { kind: "auth" },
  "invite/page.tsx": { kind: "public" },
  "login/page.tsx": { kind: "public" },
  "login/verify/page.tsx": { kind: "public" },
};

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? walk(join(dir, e.name))
      : e.name === "page.tsx" || e.name === "route.ts"
        ? [join(dir, e.name)]
        : [],
  );
}
const found = walk(ROOT)
  .map((f) => relative(ROOT, f))
  .sort();

describe("tenant route enumeration", () => {
  it("every page and route handler under /t/[slug] has a declared policy, and none is stale", () => {
    expect(found).toEqual(Object.keys(POLICY).sort());
  });

  it("includes both learner pages", () => {
    expect(found).toContain("page.tsx");
    expect(found).toContain("paths/[from]/[to]/page.tsx");
  });

  for (const [file, p] of Object.entries(POLICY)) {
    if (p.kind !== "guarded") continue;
    it(`${file} is wrapped in ${p.wrapper} for ${p.actions.join(", ")}`, () => {
      const src = readFileSync(join(ROOT, file), "utf8");
      const used = [...src.matchAll(/withAuthz(?:Page|Action)?\(\s*"([a-z_]+\.[a-z_]+)"/g)].map(
        (m) => m[1],
      );
      expect([...new Set(used)].sort()).toEqual([...p.actions].sort());
      expect(src).toMatch(new RegExp(`\\b${p.wrapper}\\(`));
    });
  }
});
