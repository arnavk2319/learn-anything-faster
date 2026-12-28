// T-152 security checks that need no database: nothing from the three routes is logged, response shapes carry no
// tenant id, and a stored logo URL only ever reaches the DOM as an escaped src attribute for a validated https URL.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemberStateResponseSchema } from "../../apps/web/lib/members/schemas";
import { BrandingSchema, sanitizeBranding } from "../../apps/web/lib/tenant/branding-schemas";

const read = (p: string) => readFileSync(p, "utf8");
const ROUTE_FILES = [
  "apps/web/lib/tenant/branding-handler.ts",
  "apps/web/lib/tenant/branding-deps.ts",
  "apps/web/lib/members/service.ts",
  "apps/web/lib/members/deps.ts",
  "apps/web/app/t/[slug]/api/branding/route.ts",
  "apps/web/app/t/[slug]/api/members/[id]/deactivate/route.ts",
  "apps/web/app/t/[slug]/api/members/[id]/reactivate/route.ts",
];

describe("T-152 routes leak nothing", () => {
  it.each(ROUTE_FILES)("%s has no console output and no Sentry message with data", (f) => {
    const text = read(f);
    expect(/console\./.test(text)).toBe(false);
    // Sentry is only used with a fixed error string and tags (limiter store errors), never request data.
    for (const m of text.matchAll(/Sentry\.\w+\(([^)]*)\)/g))
      expect(m[1]).not.toMatch(/req|body|url|logo|accent/i);
  });
  it("response schemas carry no tenant id", () => {
    expect(Object.keys(BrandingSchema.shape)).toEqual(["logoUrl", "accentColor"]);
    expect(Object.keys(MemberStateResponseSchema.shape)).toEqual(["id", "status"]);
  });
});

describe("a stored URL only reaches src as validated data", () => {
  it.each([
    "javascript:alert(1)",
    'https://acme.com/a.png" onerror="x',
    "https://acme.com/a.png'><script>x</script>",
    "data:text/html,<script>x</script>",
  ])("%s is dropped before it can reach src", (v) => {
    expect(sanitizeBranding({ logoUrl: v }).logoUrl).toBeNull();
  });
});
