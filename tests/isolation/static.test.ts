// T-131: ADR-0021 s7 static checks. Reuses the T-130 guard (tests/tools/tenant-guard.ts) and its allowlist; needs no DB.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { scanSource } from "../tools/tenant-guard";

const SKIP = new Set(["node_modules", ".next", "migrations"]);
function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

describe("static tenant checks", () => {
  const allow = JSON.parse(readFileSync("tests/tools/tenant-guard-allowlist.json", "utf8")) as {
    path: string;
    rules: string[];
  }[];
  const allowed = new Map(allow.map((a) => [a.path, new Set(a.rules)]));

  it("app code has no raw client imports, SET app.tenant_id, set_config(false), or neon-http transactions outside the allowlist", () => {
    const bad: string[] = [];
    for (const f of walk("apps/web")) {
      const rel = relative(".", f).split(sep).join("/");
      for (const v of scanSource(rel, readFileSync(f, "utf8"))) {
        if (!allowed.get(rel)?.has(v.rule)) bad.push(`${rel}:${v.line} ${v.rule}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("no source file outside lib/db sets the tenant at session level", () => {
    const bad: string[] = [];
    for (const f of walk("apps/web")) {
      const rel = relative(".", f).split(sep).join("/");
      if (rel.startsWith("apps/web/lib/db/")) continue;
      const text = readFileSync(f, "utf8");
      if (/set_config\(\s*'app\.tenant_id'[^)]*,\s*false\s*\)/i.test(text)) bad.push(rel);
      if (/\bSET\s+(LOCAL\s+|SESSION\s+)?app\.tenant_id/i.test(text)) bad.push(rel);
    }
    expect(bad).toEqual([]);
  });
});
