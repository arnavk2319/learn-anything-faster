import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLIC_ROUTES } from "../../apps/web/lib/authz/public-routes";
import { scanSource } from "./authz-guard";

const FIX = "tests/tools/fixtures/authz";
const SKIP = new Set(["node_modules", ".next", "migrations"]);
const fix = (n: string) => readFileSync(join(FIX, n), "utf8");
const rules = (path: string, name: string) =>
  new Set(scanSource(path, fix(name)).map((v) => v.rule));

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(e.name)) acc.push(p);
  }
  return acc;
}
const rel = (p: string) => relative(process.cwd(), p).split(sep).join("/");

describe("authz guard fixtures prove the check can fail", () => {
  it("an unwrapped route trips A1", () => {
    expect(rules("apps/web/app/t/[slug]/x/route.ts", "unwrapped-route.ts.txt").has("A1")).toBe(
      true,
    );
  });
  it("an unwrapped page trips A2", () => {
    expect(rules("apps/web/app/t/[slug]/x/page.tsx", "unwrapped-page.tsx.txt").has("A2")).toBe(
      true,
    );
  });
  it("an unwrapped server action trips A3", () => {
    expect(rules("apps/web/app/actions/x.ts", "unwrapped-action.ts.txt").has("A3")).toBe(true);
  });
  it("a wrapped server action (even with the call on the next line) passes A3", () => {
    const src =
      '"use server";\nexport const a =\n  withAuthzAction("branding.read", r, async () => 1);\n';
    expect(scanSource("apps/web/app/actions/x.ts", src)).toEqual([]);
  });
  it("a raw withTenant import in app code trips A6", () => {
    expect(rules("apps/web/app/t/[slug]/x/route.ts", "raw-with-tenant.ts.txt").has("A6")).toBe(
      true,
    );
  });
  it("the wrapped form is clean", () => {
    expect(scanSource("apps/web/app/t/[slug]/x/route.ts", fix("wrapped-route.ts.txt"))).toEqual([]);
  });
  it("re-exporting a handler is rejected (only the literal form is accepted)", () => {
    expect(
      scanSource("apps/web/app/t/[slug]/x/route.ts", 'export { GET } from "../other";\n'),
    ).not.toEqual([]);
  });
});

describe("public-routes allowlist", () => {
  it("entries exist, are unique, and carry a reason", () => {
    const seen = new Set<string>();
    for (const e of PUBLIC_ROUTES) {
      expect(existsSync(e.file), `stale entry ${e.file}`).toBe(true);
      expect(e.reason.trim().length, `no reason ${e.file}`).toBeGreaterThan(0);
      expect(e.file.includes("*"), `glob ${e.file}`).toBe(false);
      expect(seen.has(e.file), `duplicate ${e.file}`).toBe(false);
      seen.add(e.file);
    }
  });
});

describe("real tree", () => {
  const allow = new Set(PUBLIC_ROUTES.map((e) => e.file));
  const files = walk("apps/web").map(rel);
  const tenantFiles = files.filter(
    (f) => f.startsWith("apps/web/app/t/") && /\/(route\.ts|page\.tsx)$/.test(f),
  );
  const actionFiles = files.filter((f) =>
    /^\s*(?:\/\/[^\n]*\n\s*)*["']use server["']/.test(readFileSync(f, "utf8")),
  );

  it("scans a non-empty set (an empty scan cannot pass)", () => {
    expect(tenantFiles.length).toBeGreaterThanOrEqual(6);
    expect(actionFiles.length).toBeGreaterThanOrEqual(1);
    for (const e of PUBLIC_ROUTES) expect(files).toContain(e.file);
  });

  it("every tenant route, page, server action and app file is wrapped or allowlisted", () => {
    const bad = files
      .filter((f) => !allow.has(f))
      .flatMap((f) => scanSource(f, readFileSync(f, "utf8")))
      .map((v) => `${v.rule} ${v.file}:${v.line}`);
    expect(bad).toEqual([]);
  });
});
