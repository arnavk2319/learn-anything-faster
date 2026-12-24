import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { scanSource } from "./tenant-guard";

const FIX = "tests/tools/fixtures/tenant-guard";
const SKIP = new Set(["node_modules", ".next", "migrations"]);

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

const rulesFor = (name: string, path = "apps/web/lib/example.ts") =>
  new Set(scanSource(path, readFileSync(join(FIX, name), "utf8")).map((v) => v.rule));

describe("tenant guard fixtures", () => {
  for (const [file, rule] of [
    ["G1.txt", "G1"],
    ["G1b.txt", "G1"],
    ["G2.txt", "G2"],
    ["G3.txt", "G3"],
    ["G4.txt", "G4"],
    ["G5.txt", "G5"],
    ["G6.txt", "G6"],
    ["G7.txt", "G7"],
  ] as const) {
    it(`${file} trips ${rule}`, () => {
      expect(rulesFor(file).has(rule)).toBe(true);
    });
  }

  it("G6 is satisfied by a tenant-raw comment on the same or previous line", () => {
    expect(scanSource("apps/web/lib/a.ts", "// tenant-raw: join\nconst x = tx.raw;\n")).toEqual([]);
    expect(scanSource("apps/web/lib/a.ts", "const x = tx.raw; // tenant-raw: join\n")).toEqual([]);
  });

  it("allowed locations do not trip", () => {
    expect(scanSource("apps/web/lib/db/x.ts", 'import pg from "pg";\nneon(u);\n')).toEqual([]);
    expect(scanSource("apps/web/db/x.ts", "const u = process.env.DATABASE_URL;\n")).toEqual([]);
    expect(
      scanSource(
        "apps/web/lib/a.ts",
        "const q = sql`select set_config('app.tenant_id', ${id}, true)`;\n",
      ),
    ).toEqual([]);
  });

  it("flags the owner db module through relative and alias imports", () => {
    expect(scanSource("apps/web/lib/a/b.ts", 'import { getDb } from "../../db";\n')).toHaveLength(
      1,
    );
    expect(scanSource("apps/web/lib/a.ts", 'import { getDb } from "@/db/index";\n')).toHaveLength(
      1,
    );
    expect(scanSource("apps/web/lib/a.ts", 'import { withTenant } from "@/lib/db";\n')).toEqual([]);
  });
});

describe("tenant guard on the real tree", () => {
  const allow = JSON.parse(readFileSync("tests/tools/tenant-guard-allowlist.json", "utf8")) as {
    path: string;
    rules: string[];
    reason: string;
  }[];

  it("has no violations outside the allowlist, and every allowlist entry is still needed", () => {
    const found = new Map<string, Set<string>>();
    for (const f of walk("apps/web")) {
      const rel = relative(".", f).split(sep).join("/");
      for (const v of scanSource(rel, readFileSync(f, "utf8"))) {
        found.set(rel, (found.get(rel) ?? new Set()).add(v.rule));
      }
    }
    const allowed = new Map(allow.map((a) => [a.path, new Set(a.rules)]));
    const unexpected = [...found].flatMap(([p, rules]) =>
      [...rules].filter((r) => !allowed.get(p)?.has(r)).map((r) => `${p}: ${r}`),
    );
    const stale = allow.flatMap((a) =>
      a.rules.filter((r) => !found.get(a.path)?.has(r)).map((r) => `${a.path}: ${r}`),
    );
    expect(unexpected).toEqual([]);
    expect(stale).toEqual([]);
  });

  it("the allowlist stays empty (T-132 retired every owner-connection exception)", () => {
    expect(allow).toEqual([]);
  });

  it("every allowlist entry has a reason", () => {
    for (const a of allow) expect(a.reason.length).toBeGreaterThan(5);
  });
});
